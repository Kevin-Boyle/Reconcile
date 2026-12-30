import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@/core/dates";
import { alderFinch } from "@/demo/alder-finch";
import { requestMatch } from "@/server/agent-runs";
import { type Actor, getOpenInvoices, getPayment, matchByHand } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { getPool, transaction } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { getClock, getDayChecks, getQueue } from "@/server/queue";
import { hoursToReset, lastReset, resetIfDue } from "@/server/reset";
import { resetCompany } from "@/server/seed";
import {
  type Advance,
  advanceClock,
  FIRST_DAY,
  LAST_DAY,
  makeTrouble,
  runDay,
  type Trouble,
} from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const actor: Actor = { visitorNumber: 12, role: "billing_specialist" };
const auditor: Actor = { visitorNumber: 13, role: "auditor" };

const move = (by: Advance, who = actor) =>
  transaction((client) => advanceClock(client, { by, actor: who }));
const trouble = (kind: Trouble, who = actor) =>
  transaction((client) => makeTrouble(client, { kind, actor: who }));
const byHand = (paymentId: string, invoices: string[], who = actor) =>
  transaction((client) => matchByHand(client, { paymentId, invoices, actor: who }));
const failedChecks = async () => (await checkBooksNow()).filter((check) => !check.passed);

/** Reads everything that the simulator makes. */
async function readBooks() {
  const { rows: payments } = await getPool().query(
    "select id, customer_id, received, amount, memo, unapplied from company.payment_balances order by id",
  );
  const { rows: invoices } = await getPool().query(
    "select number, customer_id, issued, due, balance from company.invoice_balances order by number",
  );
  return { entries: await listEntries(getPool(), { limit: 10_000 }), payments, invoices };
}

async function simulate90Days() {
  await transaction(async (client) => {
    await resetCompany(client);
    for (let i = 1; i <= 90; i++) await runDay(client, addDays(FIRST_DAY, i));
  });
  return readBooks();
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("the simulator", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("gives identical books when the same 90 days run twice", async () => {
    const first = await simulate90Days();
    expect(await simulate90Days()).toEqual(first);
    expect(await failedChecks()).toEqual([]);
    const later = first.payments.filter((payment) => payment.received > FIRST_DAY);
    expect(later.length).toBeGreaterThan(60);
    expect(later.filter((payment) => payment.unapplied > 0).length).toBeGreaterThan(5);
  }, 30_000);

  it("starts with 18 months of history that needs no work", async () => {
    const { entries, payments } = await readBooks();
    expect(entries.at(-1)?.date).toBe("2025-03-01");
    expect(payments.filter((p) => p.unapplied > 0 && p.received < FIRST_DAY)).toEqual([]);
  });

  it("moves by a day or to the end of the month, and checks each day", async () => {
    expect(await move("day")).toMatchObject({ ok: true, today: "2026-08-13" });
    expect(await move("month")).toMatchObject({ ok: true, today: "2026-08-31" });
    expect(await move("month")).toMatchObject({ ok: true, today: "2026-09-30" });
    expect(await getClock(getPool())).toMatchObject({ today: "2026-09-30", movedBy: 12 });
    const days = await getDayChecks(getPool(), 100);
    // 50 days, and the last day of the month that is not closed yet.
    expect(days).toHaveLength(51);
    expect(days.flatMap((day) => day.failed)).toEqual([]);
    expect(await move("day", auditor)).toMatchObject({ ok: false });
    await getPool().query("update company.clock set today = $1", [LAST_DAY]);
    expect(await move("day")).toMatchObject({ ok: false });
  });

  it("keeps the books right when several visitors act at the same time", async () => {
    const results = await Promise.all([
      move("day"),
      move("month"),
      trouble("short"),
      trouble("memo"),
      move("day"),
      requestMatch(alderFinch.bankLine, { id: "nobody", actor }),
      byHand(alderFinch.bankLine, ["INV-1042", "INV-1063"]),
      byHand(alderFinch.bankLine, ["INV-1042", "INV-1051", "INV-1058"]),
    ]);
    expect(results.slice(0, 5).every((result) => result.ok)).toBe(true);
    expect(results.slice(6).filter((result) => result.ok).length).toBeLessThanOrEqual(1);
    expect(await failedChecks()).toEqual([]);
  });

  it.each(["duplicate", "short", "memo"] as const)(
    "leaves a %s payment in the queue",
    async (kind) => {
      const before = await getOpenInvoices(getPool(), 1);
      const result = await trouble(kind);
      if (!result.ok) throw new Error(result.reason);
      const payment = await getPayment(getPool(), result.paymentId ?? "");
      expect(payment?.unapplied).toBeGreaterThan(0);
      expect(payment?.unapplied).toBe(payment?.amount);
      expect(await getOpenInvoices(getPool(), 1)).toEqual(before);
      expect(await failedChecks()).toEqual([]);
      expect(await trouble(kind, auditor)).toMatchObject({ ok: false });
    },
  );

  it("posts the bank fee when a person accepts a short payment", async () => {
    const result = await trouble("short");
    if (!result.ok) throw new Error(result.reason);
    const payment = await getPayment(getPool(), result.paymentId ?? "");
    const invoice = payment?.memo.replace("ACH ", "") ?? "";
    expect(await byHand(result.paymentId ?? "", [invoice], auditor)).toMatchObject({ ok: false });
    expect(await byHand(result.paymentId ?? "", [invoice])).toMatchObject({ ok: true });
    const [entry] = await listEntries(getPool(), { applies: result.paymentId });
    expect(entry?.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ["unapplied", payment?.amount, 0],
      ["processingFees", 1800, 0],
      ["receivable", 0, (payment?.amount ?? 0) + 1800],
    ]);
    const open = await getOpenInvoices(getPool(), payment?.customerId ?? 0);
    expect(open.map((i) => i.number)).not.toContain(invoice);
    expect(await failedChecks()).toEqual([]);
  });

  it("refuses a match by hand that does not add up or uses another customer’s invoice", async () => {
    expect(await byHand(alderFinch.bankLine, ["INV-1042"])).toMatchObject({ ok: false });
    const { rows } = await getPool().query(
      "select number from company.invoice_balances where customer_id <> 1 and balance > 0 limit 1",
    );
    expect(await byHand(alderFinch.bankLine, [rows[0].number])).toMatchObject({ ok: false });
  });

  it("refuses more usage after the month is closed, and the checks see usage that was missed", async () => {
    await move("month");
    const { today } = await getClock(getPool());
    expect(await trouble("usage")).toMatchObject({ ok: false });
    await getPool().query(
      `insert into company.usage_events (event_id, contract_id, line_id, day, quantity)
       select 'missed', contract_id, line_id, $1, 5000 from company.usage_events limit 1`,
      [today],
    );
    expect((await failedChecks()).map((check) => check.label)).toEqual([
      "Each closed month counts every metered API call",
    ]);
  });

  it("limits the queue, so it cannot grow without end", async () => {
    let last: Awaited<ReturnType<typeof trouble>> = await trouble("duplicate");
    for (let i = 0; i < 25 && last.ok; i++) last = await trouble("duplicate");
    expect(last).toMatchObject({ ok: false });
    expect((await getQueue(getPool())).length).toBeLessThanOrEqual(20);
  });

  it("resets once each night, also after a missed night", async () => {
    await move("day");
    expect(await resetIfDue()).toBe(false);
    await getPool().query("update company.clock set started_at = now() - interval '2 days'");
    expect(await resetIfDue()).toBe(true);
    expect(await resetIfDue()).toBe(false);
    expect((await getClock(getPool())).today).toBe(FIRST_DAY);
  });
});

describe("the reset time", () => {
  it("is the last 8:00 UTC", () => {
    const at = (text: string) => new Date(`2026-08-12T${text}Z`);
    expect(lastReset(at("08:00:00")).toISOString()).toBe("2026-08-12T08:00:00.000Z");
    expect(lastReset(at("07:59:59")).toISOString()).toBe("2026-08-11T08:00:00.000Z");
    expect(hoursToReset(at("07:59:59"))).toBe(1);
    expect(hoursToReset(at("08:00:00"))).toBe(24);
  });
});
