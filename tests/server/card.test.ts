import Stripe from "stripe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/stripe/webhook/route.server";
import { samplePaymentEvent } from "@/demo/stripe-samples";
import { bankTotals } from "@/server/bank";
import {
  cardMode,
  checkoutRequest,
  checkSandboxKey,
  payWithSample,
  readEvent,
  recordCardPayment,
} from "@/server/card";
import { checkBooksNow } from "@/server/checks";
import { getPool, transaction } from "@/server/db";
import type { Role } from "@/server/roles";
import * as secrets from "@/server/secrets";
import { restoreStart, saveStart } from "./start";

const SECRET = "whsec_only_for_tests";
const as = (role: Role) => ({ visitorNumber: 12, role });
const sign = (payload: string, secret = SECRET, timestamp?: number) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret, ...(timestamp && { timestamp }) });

describe("Stripe", () => {
  it("accepts only a test key and a known mode", () => {
    expect(checkSandboxKey("rk_test_1")).toBe("rk_test_1");
    expect(() => checkSandboxKey("sk_live_1")).toThrow(/must be a test key/);
    expect(() => checkSandboxKey("sk_live_1")).not.toThrow(/sk_live_1/);
    expect(cardMode("")).toBe("mock");
    expect(() => cardMode("strpe")).toThrow(/must be one of/);
  });

  it("puts the invoice on the payment itself", () => {
    const request = checkoutRequest(
      { number: "INV-1", customer: "Acme", amount: 1234, run: "7" },
      "https://demo.example",
    );
    expect(request.line_items?.[0]?.price_data?.unit_amount).toBe(1234);
    expect(request.payment_intent_data?.metadata).toEqual({ invoice: "INV-1", run: "7" });
  });

  it("reads only a fresh event with a correct signature", () => {
    const body = JSON.stringify(
      samplePaymentEvent({ id: "1", amount: 100, invoice: "INV-1", run: "7" }),
    );
    const old = Math.floor(Date.now() / 1000) - 3600;
    expect(readEvent(body, sign(body), SECRET)?.id).toBe("evt_1");
    expect(readEvent(`${body} `, sign(body), SECRET)).toBeNull();
    expect(readEvent(body, sign(body, "whsec_other"), SECRET)).toBeNull();
    expect(readEvent(body, sign(body, SECRET, old), SECRET)).toBeNull();
    expect(readEvent(body, null, SECRET)).toBeNull();
    expect(readEvent(body, sign(body), null)).toBeNull();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("card payments", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(() => getPool().end());

  const openInvoice = async () => {
    const { rows } = await getPool().query(
      `select number, balance, (select extract(epoch from started_at)::text from company.clock) as run
       from company.invoice_balances where balance > 5000 order by number desc limit 1`,
    );
    return rows[0] as { number: string; balance: number; run: string };
  };
  const balanceOf = async (number: string) =>
    (
      await getPool().query("select balance from company.invoice_balances where number = $1", [
        number,
      ])
    ).rows[0].balance;
  const stripePayments = async () =>
    (await getPool().query("select * from company.payments where source_system = 'stripe'")).rows;
  const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
  const send = (event: object, secret = SECRET) => {
    const body = JSON.stringify(event);
    return POST(
      new Request("http://localhost/api/stripe/webhook", {
        method: "POST",
        body,
        headers: { "stripe-signature": sign(body, secret) },
      }),
    );
  };
  const turnOnStripe = () => {
    vi.stubEnv("CARD_PAYMENTS", "stripe");
    vi.spyOn(secrets, "getSecret").mockReturnValue(SECRET);
  };

  it("pays an invoice once, however often and in whatever way Stripe sends the news", async () => {
    turnOnStripe();
    const { number, balance, run } = await openInvoice();
    const event = samplePaymentEvent({ id: "a", amount: balance, invoice: number, run });
    const before = await bankTotals(getPool());
    const replies = await Promise.all([send(event), send(event), send({ ...event, id: "evt_b" })]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    expect(await stripePayments()).toHaveLength(1);
    expect(await balanceOf(number)).toBe(0);
    const after = await bankTotals(getPool());
    expect(after.clearing - before.clearing).toBe(balance);
    expect(after.cash).toBe(before.cash);
    expect(
      (
        await getPool().query(
          "select 1 from company.planned_payments where not sent and $1 = any (invoices)",
          [number],
        )
      ).rows,
    ).toHaveLength(0);
    expect(await failed()).toEqual([]);
  });

  it("keeps a second payment for the same invoice in the queue", async () => {
    const { number, balance, run } = await openInvoice();
    for (const id of ["a", "b"]) {
      const { data } = samplePaymentEvent({ id, amount: balance, invoice: number, run });
      expect(await transaction((c) => recordCardPayment(c, data.object))).toBe("recorded");
    }
    expect(await balanceOf(number)).toBe(0);
    const { rows } = await getPool().query(
      `select b.unapplied from company.payment_balances b join company.payments p using (id)
       where p.source_system = 'stripe' order by b.unapplied`,
    );
    expect(rows.map((row) => row.unapplied)).toEqual([0, balance]);
    expect(await failed()).toEqual([]);
  });

  it("ignores a payment from before the reset, in real money, or not finished", async () => {
    const { number, balance, run } = await openInvoice();
    const { object } = samplePaymentEvent({ id: "a", amount: balance, invoice: number, run }).data;
    for (const wrong of [
      { ...object, metadata: { invoice: number, run: "1" } },
      { ...object, metadata: {} },
      { ...object, livemode: true },
      { ...object, status: "processing" },
      { ...object, currency: "eur" },
      null,
    ]) {
      expect(await transaction((c) => recordCardPayment(c, wrong))).toBe("not ours");
    }
    expect(await stripePayments()).toHaveLength(0);
  });

  it("refuses a message with a wrong signature, and every message if Stripe is off", async () => {
    const { number, balance, run } = await openInvoice();
    const event = samplePaymentEvent({ id: "a", amount: balance, invoice: number, run });
    expect((await send(event)).status).toBe(404);
    turnOnStripe();
    expect((await send(event, "whsec_other")).status).toBe(400);
    expect(await stripePayments()).toHaveLength(0);
  });

  it("takes a simulated card, and changes nothing for a declined card or an auditor", async () => {
    const { number } = await openInvoice();
    const pay = (card: "good" | "declined", role: Role) =>
      transaction((c) => payWithSample(c, { invoiceNumber: number, card, actor: as(role) }));
    expect(await pay("declined", "controller")).toMatchObject({ ok: false });
    expect(await pay("good", "auditor")).toMatchObject({ ok: false });
    expect(await stripePayments()).toHaveLength(0);
    expect(await pay("good", "controller")).toEqual({ ok: true });
    expect(await balanceOf(number)).toBe(0);
    expect(await pay("good", "controller")).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);
  });
});
