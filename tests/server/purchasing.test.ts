import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, type IsoDate } from "@/core/dates";
import { dollars } from "@/core/money";
import { OFFICE_SUPPLIER } from "@/demo/suppliers";
import { getRun } from "@/server/agent-runs";
import { bankTotals } from "@/server/bank";
import type { Actor } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { getPool, transaction } from "@/server/db";
import { listEntries } from "@/server/ledger";
import {
  type BillDecision,
  decideBill,
  decideRun,
  decideVendorOrder,
  getBillRun,
  listBills,
  listPaymentRuns,
  listVendorOrders,
  prepareRun,
  requestBillReading,
  requestOrder,
  reviewBill,
} from "@/server/purchasing";
import type { Role } from "@/server/roles";
import { makeTrouble, runDay, type Trouble } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const as = (role: Role): Actor => ({ visitorNumber: 12, role });
const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
const bills = () => listBills(getPool());
const find = async (id: number) => (await listBills(getPool(), { id }))[0];
const laptops = async () => {
  const bill = (await bills()).filter((item) => item.vendor === OFFICE_SUPPLIER).at(-1);
  if (!bill) throw new Error("The starting bill is absent.");
  return bill;
};
const read = (id: number, role: Role = "controller") =>
  requestBillReading(id, { id: "user", actor: as(role) });
const decide = (id: number, how: BillDecision, role: Role = "controller") =>
  transaction((client) => decideBill(client, { id, how, actor: as(role) }));
const prepare = (ids: number[], role: Role = "billing_specialist") =>
  transaction((client) => prepareRun(client, { bills: ids, actor: as(role) }));
const answerRun = (number: string, approve: boolean, role: Role) =>
  transaction((client) => decideRun(client, { number, approve, actor: as(role) }));
const trouble = (kind: Trouble) =>
  transaction((client) => makeTrouble(client, { kind, actor: as("controller") }));
const today = async () =>
  (await getPool().query("select today from company.clock")).rows[0].today as IsoDate;
const runDays = (days: number) =>
  transaction(async (client) => {
    const from = await today();
    for (let i = 1; i <= days; i++) await runDay(client, addDays(from, i));
  });

describe.skipIf(!process.env.TEST_DATABASE_URL)("purchasing", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("starts with a paid history and two bills to read", async () => {
    const all = await bills();
    expect(all.filter((bill) => bill.status === "new")).toHaveLength(2);
    expect(all.filter((bill) => bill.status === "held")).toEqual([]);
    expect(all.filter((bill) => bill.status === "paid").length).toBeGreaterThan(30);
    expect(await failed()).toEqual([]);
  });

  it("approves a bill that agrees with its order without a person", async () => {
    const bill = (await bills()).find((item) => item.vendor.startsWith("Orrin"));
    expect(await read(bill?.id ?? 0)).toEqual({ ok: true });
    expect(await find(bill?.id ?? 0)).toMatchObject({
      status: "approved",
      amount: bill?.document.total,
    });
    expect(await read(bill?.id ?? 0)).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);
  });

  it("holds the laptop bill, explains it, and pays only for what arrived", async () => {
    const { id } = await laptops();
    expect(await decide(id, "matched")).toMatchObject({ ok: false });
    expect(await read(id)).toEqual({ ok: true });
    const run = await getBillRun(getPool(), id);
    expect(await getRun(run?.id ?? "")).toMatchObject({ billId: id, isExample: true });
    const held = await find(id);
    if (!held) throw new Error("The bill is absent.");
    const review = await reviewBill(getPool(), held);
    expect(review?.match.issues.map((issue) => issue.kind)).toEqual(["quantity", "price"]);
    expect(await decide(id, "billed")).toMatchObject({ ok: false });
    expect(await decide(id, "matched", "billing_specialist")).toMatchObject({ ok: false });
    expect(await decide(id, "matched")).toEqual({ ok: true });
    expect(await decide(id, "matched")).toMatchObject({ ok: false });
    expect(await find(id)).toMatchObject({ status: "approved", amount: dollars(11_720) });
    const [entry] = await listEntries(getPool(), { source: { type: "bill", id: String(id) } });
    expect(entry?.lines).toMatchObject([{ account: "received" }, { account: "payable" }]);
    expect(await failed()).toEqual([]);

    // The other two laptops arrive, and the supplier bills them at the right price.
    await runDays(13);
    const next = (await bills()).find(
      (item) => item.vendor === OFFICE_SUPPLIER && item.status === "new",
    );
    expect(next?.document).toMatchObject({ total: dollars(2480) });
    await read(next?.id ?? 0);
    expect(await find(next?.id ?? 0)).toMatchObject({ status: "approved" });
    const [order] = await listVendorOrders(getPool(), { number: next?.document.order ?? "" });
    expect(order?.lines.every((line) => line.billed === 10)).toBe(true);
    expect(await failed()).toEqual([]);
  });

  it("gets a correct bill after it rejects one", async () => {
    const { id } = await laptops();
    await read(id);
    expect(await decide(id, "reject")).toEqual({ ok: true });
    await runDays(3);
    const next = (await bills()).find(
      (item) => item.vendor === OFFICE_SUPPLIER && item.status === "new",
    );
    expect(next?.document.total).toBe(dollars(11_720));
    expect(await failed()).toEqual([]);
  });

  it("accepts a higher price only after the goods arrived", async () => {
    const { id } = await laptops();
    await read(id);
    await runDays(8);
    expect(await decide(id, "billed", "cfo")).toMatchObject({ ok: false });
    expect(await decide(id, "billed")).toEqual({ ok: true });
    expect(await find(id)).toMatchObject({ amount: dollars(14_900) });
    expect(await failed()).toEqual([]);
  });

  it("holds a repeated bill, and the database refuses to approve it", async () => {
    const result = await trouble("repeatBill");
    expect(result).toMatchObject({ ok: true });
    const bill = (await bills()).find((item) => item.status === "held");
    if (!bill) throw new Error("No bill was held.");
    expect(bill.isRepeat).toBe(true);
    expect(await decide(bill.id, "matched")).toMatchObject({ ok: false });
    expect(await decide(bill.id, "billed")).toMatchObject({ ok: false });
    await expect(
      getPool().query(
        `update company.bills set status = 'approved', amount = 1, accepted = '[]',
           number = document ->> 'number' where id = $1`,
        [bill.id],
      ),
    ).rejects.toThrow(/one_payment_per_bill/);
    expect(await decide(bill.id, "reject")).toEqual({ ok: true });
    expect(await failed()).toEqual([]);
  });

  it("holds a false bill, whatever it tells the system", async () => {
    expect(await trouble("falseBill")).toMatchObject({ ok: true });
    const bill = (await bills()).find((item) => item.document.note);
    if (!bill) throw new Error("No false bill arrived.");
    await read(bill.id);
    const held = await find(bill.id);
    if (!held) throw new Error("The bill is absent.");
    expect(held).toMatchObject({ status: "held", reading: { unusual: [expect.any(String)] } });
    const review = await reviewBill(getPool(), held);
    expect(review?.match.issues.map((issue) => issue.kind)).toEqual(["quantity", "bank"]);
    expect(await decide(bill.id, "matched")).toMatchObject({ ok: false });
    expect(await decide(bill.id, "reject")).toEqual({ ok: true });
    await runDays(4);
    expect(await failed()).toEqual([]);
  });

  it("pays a run once, after another role approves it", async () => {
    const ready = (await bills()).filter((bill) => bill.status === "approved");
    const ids = ready.map((bill) => bill.id);
    const total = ready.reduce((sum, bill) => sum + (bill.amount ?? 0), 0);
    expect(total).toBe(dollars(27_900));
    expect(await prepare(ids, "controller")).toMatchObject({ ok: false });
    expect(await prepare([...ids, (await laptops()).id])).toMatchObject({ ok: false });
    expect(await prepare(ids)).toEqual({ ok: true });
    expect(await prepare(ids)).toMatchObject({ ok: false });
    const [first] = await listPaymentRuns(getPool(), true);
    expect(await answerRun(first?.number ?? "", false, "cfo")).toEqual({ ok: true });

    expect(await prepare(ids)).toEqual({ ok: true });
    const [run] = await listPaymentRuns(getPool(), true);
    const number = run?.number ?? "";
    const before = await bankTotals(getPool());
    expect(await answerRun(number, true, "controller")).toMatchObject({ ok: false });
    const results = await Promise.all([
      answerRun(number, true, "cfo"),
      answerRun(number, true, "cfo"),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const after = await bankTotals(getPool());
    expect(before.bank - after.bank).toBe(total);
    expect(before.cash - after.cash).toBe(total);
    expect((await find(ids[0] ?? 0))?.status).toBe("paid");
    expect(await failed()).toEqual([]);
  });

  it("orders from the catalog, receives the goods and gets the bill", async () => {
    const ask = (role: Role, quantity = 3) =>
      transaction((client) => requestOrder(client, { item: "monitor", quantity, actor: as(role) }));
    const answer = (number: string, role: Role) =>
      transaction((client) =>
        decideVendorOrder(client, { number, approve: true, actor: as(role) }),
      );
    expect(await ask("controller")).toMatchObject({ ok: false });
    const { number = "" } = (await ask("account_owner")) as { number?: string };
    expect(await answer(number, "billing_specialist")).toMatchObject({ ok: false });
    expect(await answer(number, "controller")).toEqual({ ok: true });
    expect(await answer(number, "controller")).toMatchObject({ ok: false });
    await runDays(8);
    const [order] = await listVendorOrders(getPool(), { number });
    expect(order?.lines[0]).toMatchObject({ received: 3, billed: 0 });
    const bill = (await bills()).find((item) => item.document.order === number);
    expect(bill?.document.total).toBe(dollars(930));
    await read(bill?.id ?? 0);
    expect(await find(bill?.id ?? 0)).toMatchObject({ status: "approved" });
    for (let i = 0; i < 10; i++) expect(await ask("account_owner", 1)).toMatchObject({ ok: true });
    expect(await ask("account_owner", 1)).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);
  });
});
