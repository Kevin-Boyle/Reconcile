import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, type IsoDate } from "@/core/dates";
import { type Cents, dollars } from "@/core/money";
import {
  accruedInterest,
  decideAdjustment,
  decideDispute,
  identifySender,
  listDisputes,
  listPossibleSenders,
  openDispute,
  requestAdjustment,
  type Target,
} from "@/server/adjustments";
import { type Actor, getOpenInvoices, getPayment } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { getPool, transaction } from "@/server/db";
import { listEntries } from "@/server/ledger";
import type { Role } from "@/server/roles";
import { FIRST_DAY, makeTrouble, runDay } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const as = (role: Role): Actor => ({ visitorNumber: 12, role });
const specialist = as("billing_specialist");
const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
const one = async (sql: string, values: unknown[] = []) =>
  (await getPool().query(sql, values)).rows[0];
const ask = (target: Target & { amount?: Cents; reason?: string }, actor = specialist) =>
  transaction((client) => requestAdjustment(client, { reason: "Goodwill", ...target, actor }));
const decide = (id: string | undefined, role: Role, approve = true) =>
  transaction((client) => decideAdjustment(client, { id: id ?? "", approve, actor: as(role) }));
const balance = async (number: string): Promise<Cents> =>
  (await one("select balance from company.invoice_balances where number = $1", [number])).balance;
const entryFor = async (id: string | undefined) => {
  const [entry] = await listEntries(getPool(), { source: { type: "adjustment", id: id ?? "" } });
  return entry?.lines.map((line) => [line.account, line.debit - line.credit]);
};
const runTo = (day: IsoDate) =>
  transaction(async (client) => {
    let today = (await client.query("select today from company.clock")).rows[0].today as IsoDate;
    while (today < day) {
      today = addDays(today, 1);
      await runDay(client, today);
    }
  });
/** The newest unpaid invoice with a line of this kind. */
const invoiceWith = (kind: string, order = "desc") =>
  one(
    `select i.number, i.amount, l.line_number as line, l.amount as "lineAmount"
     from company.invoice_balances i join company.invoice_lines l on l.invoice_number = i.number
     where l.kind = $1 and i.balance = i.amount order by l.amount ${order}, i.number limit 1`,
    [kind],
  );

describe.skipIf(!process.env.TEST_DATABASE_URL)("corrections", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("bills the $268.27 late charge from the plan on the next invoice", async () => {
    // A $12,400 invoice is due 20 days before the first payment and 60 days before the second.
    const contract = await one("select customer_id from company.contracts where id = 'C-0301'");
    const due = addDays("2026-08-31", -60);
    await transaction(async (client) => {
      await client.query("delete from company.planned_payments where customer_id = $1", [
        contract.customer_id,
      ]);
      await client.query(
        `insert into company.invoices (number, customer_id, issued, due, amount, source_system, source_id, contract_id)
         values ('INV-LATE', $1, $2, $3, 1240000, 'test', 'late', 'C-0301')`,
        [contract.customer_id, addDays(due, -30), due],
      );
      // The two payments are saved as part payments, which the app itself does not make.
      const { rows } = await client.query("select id from company.entries limit 1");
      for (const [id, days, amount] of [
        ["T-1", 20, 500_000],
        ["T-2", 60, 740_000],
      ] as const) {
        await client.query(
          `insert into company.payments (id, customer_id, received, amount, memo, source_system, source_id)
             values ($1, $2, $3, $4, 'test', 'test', $1)`,
          [id, contract.customer_id, addDays(due, days), amount],
        );
        await client.query("insert into company.applications values ($1, 'INV-LATE', $2, 0, $3)", [
          id,
          amount,
          rows[0].id,
        ]);
      }
    });
    await runTo("2026-09-01");
    const line = await one(
      `select l.invoice_number as number, l.amount, l.charge from company.invoice_lines l
       where l.kind = 'late charge' and l.charge ->> 'lineId' = 'INV-LATE'`,
    );
    expect(line.amount).toBe(26_827);
    expect(line.charge.working).toContain("$12,400.00 × 18% × 20 ÷ 365 = $122.30");
    const [entry] = await listEntries(getPool(), { source: { type: "invoice", id: line.number } });
    expect(entry?.lines).toContainEqual(
      expect.objectContaining({ account: "lateCharges", credit: 26_827 }),
    );
    // The next invoice does not bill it again.
    await runTo("2026-10-01");
    const again = await one(
      "select count(*)::int as count from company.late_charges where late_invoice = 'INV-LATE'",
    );
    expect(again.count).toBe(1);
  });

  it("bills late customers in the history and never bills interest twice", async () => {
    await runTo(addDays(FIRST_DAY, 60));
    const { rows } = await getPool().query(
      `select sum(amount)::int as amount, count(distinct late_invoice)::int as invoices
       from company.late_charges`,
    );
    expect(rows[0].invoices).toBeGreaterThan(20);
    const lines = await one(
      "select sum(amount)::int as amount from company.invoice_lines where kind = 'late charge'",
    );
    expect(lines.amount).toBe(rows[0].amount);
    // Two lines for one late invoice never cover the same day.
    const overlaps = await one(
      `select count(*)::int as count from company.invoice_lines a join company.invoice_lines b
         on a.charge ->> 'lineId' = b.charge ->> 'lineId' and a.invoice_number < b.invoice_number
       where a.kind = 'late charge' and b.kind = 'late charge'
         and a.charge -> 'period' ->> 'end' >= b.charge -> 'period' ->> 'start'`,
    );
    expect(overlaps.count).toBe(0);
    const income = await one(
      "select sum(credit - debit)::int as amount from company.entry_lines where account = 'lateCharges'",
    );
    expect(income.amount).toBe(rows[0].amount);
    expect(await failed()).toEqual([]);
  });

  it("reduces an invoice after the controller approves, and the customer pays the rest", async () => {
    const invoice = await invoiceWith("usage", "asc");
    const result = await ask({
      kind: "credit memo",
      invoiceNumber: invoice.number,
      lineNumber: invoice.line,
      amount: 1000,
      reason: "Meter error",
    });
    expect(result).toMatchObject({ ok: true });
    expect(await balance(invoice.number)).toBe(invoice.amount);
    // The person who prepared it has a role that cannot approve it.
    expect(await decide(result.id, "billing_specialist")).toMatchObject({ ok: false });
    expect(await decide(result.id, "controller")).toMatchObject({ ok: true });
    expect(await balance(invoice.number)).toBe(invoice.amount - 1000);
    expect(await entryFor(result.id)).toEqual([
      ["usageRevenue", 1000],
      ["receivable", -1000],
    ]);
    expect(await decide(result.id, "controller")).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);
  });

  it("refuses an amount above the line, a wrong reason, and a second request", async () => {
    const invoice = await invoiceWith("usage");
    const target = {
      kind: "credit memo",
      invoiceNumber: invoice.number,
      lineNumber: invoice.line,
    } as const;
    expect(await ask({ ...target, amount: invoice.lineAmount + 1 })).toMatchObject({ ok: false });
    expect(await ask({ ...target, amount: -5 })).toMatchObject({ ok: false });
    expect(await ask({ ...target, reason: "Because" })).toMatchObject({ ok: false });
    expect(await ask(target, as("controller"))).toMatchObject({ ok: false });
    expect(await ask(target)).toMatchObject({ ok: true });
    expect(await ask(target)).toMatchObject({ ok: false });
  });

  it("needs the CFO above $5,000, also when a large credit is split in two", async () => {
    const { rows } = await getPool().query(
      `select i.number, l.line_number as line from company.invoice_balances i
       join company.invoice_lines l on l.invoice_number = i.number
       where i.contract_id = 'C-0318' and l.kind = 'recurring' and l.amount >= 300000
       order by i.issued desc limit 2`,
    );
    const credit = (n: number) =>
      ask({
        kind: "credit memo",
        invoiceNumber: rows[n].number,
        lineNumber: rows[n].line,
        amount: dollars(3000),
      });
    const first = await credit(0);
    expect(await decide(first.id, "cfo")).toMatchObject({ ok: false });
    expect(await decide(first.id, "controller")).toMatchObject({ ok: true });
    const second = await credit(1);
    const before = await balance(rows[1].number);
    expect(await decide(second.id, "controller")).toMatchObject({ ok: true });
    expect(await balance(rows[1].number)).toBe(before);
    expect(await decide(second.id, "controller")).toMatchObject({ ok: false });
    expect(await decide(second.id, "cfo")).toMatchObject({ ok: true });
    expect(await balance(rows[1].number)).toBe(before - dollars(3000));
  });

  it("returns a duplicate payment, and refuses if someone matched it first", async () => {
    const queue = await one(
      `select id, unapplied from company.payment_balances p where unapplied > 0 and exists (
         select 1 from company.payments q where q.memo = p.memo and q.id <> p.id) limit 1`,
    );
    const target = { kind: "refund", paymentId: queue.id, reason: "Paid twice" } as const;
    const request = await ask(target);
    expect(await decide(request.id, "controller", false)).toMatchObject({ ok: true });
    const again = await ask(target);
    if (queue.unapplied > dollars(5000)) await decide(again.id, "controller");
    expect(
      await decide(again.id, queue.unapplied > dollars(5000) ? "cfo" : "controller"),
    ).toMatchObject({ ok: true });
    expect((await getPayment(getPool(), queue.id))?.unapplied).toBe(0);
    expect(await entryFor(again.id)).toEqual([
      ["unapplied", queue.unapplied],
      ["cash", -queue.unapplied],
    ]);
    expect(await ask(target)).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);
  });

  it("refunds a paid invoice after a credit memo", async () => {
    const paid = await one(
      `select i.number, l.line_number as line from company.invoice_balances i
       join company.invoice_lines l on l.invoice_number = i.number
       where i.balance = 0 and l.kind = 'usage' order by i.issued desc limit 1`,
    );
    expect(
      await ask({ kind: "refund", invoiceNumber: paid.number, reason: "Paid too much" }),
    ).toMatchObject({ ok: false });
    const memo = await ask({
      kind: "credit memo",
      invoiceNumber: paid.number,
      lineNumber: paid.line,
      amount: 2500,
    });
    await decide(memo.id, "controller");
    expect(await balance(paid.number)).toBe(-2500);
    const refund = await ask({
      kind: "refund",
      invoiceNumber: paid.number,
      reason: "Paid too much",
    });
    expect(await decide(refund.id, "controller")).toMatchObject({ ok: true });
    expect(await balance(paid.number)).toBe(0);
    expect(await failed()).toEqual([]);
  });

  it("waives interest before and after it is billed", async () => {
    const late = await one(
      `select number from company.invoice_balances where contract_id = 'C-0310' and balance > 0
       and due < $1 order by due limit 1`,
      [addDays(FIRST_DAY, -20)],
    );
    const accrued = await accruedInterest(getPool(), late.number, FIRST_DAY);
    expect(accrued).toBeGreaterThan(0);
    const waiver = await ask({ kind: "waiver", invoiceNumber: late.number });
    const owed = await balance(late.number);
    expect(await decide(waiver.id, "controller")).toMatchObject({ ok: true });
    expect(await accruedInterest(getPool(), late.number, FIRST_DAY)).toBe(0);
    expect(await balance(late.number)).toBe(owed);

    const billed = await invoiceWith("late charge");
    const second = await ask({
      kind: "waiver",
      invoiceNumber: billed.number,
      lineNumber: billed.line,
    });
    expect(await decide(second.id, "controller")).toMatchObject({ ok: true });
    expect(await balance(billed.number)).toBe(billed.amount - billed.lineAmount);
    expect(await entryFor(second.id)).toEqual([
      ["lateCharges", billed.lineAmount],
      ["receivable", -billed.lineAmount],
    ]);
    expect(await failed()).toEqual([]);
  });

  it("writes off an old invoice against the allowance, and not a new one", async () => {
    const old = await one(
      `select number, balance from company.invoice_balances
       where balance > 0 and due <= $1 order by due limit 1`,
      [addDays(FIRST_DAY, -30)],
    );
    const fresh = await invoiceWith("recurring");
    const reason = "The customer cannot pay";
    expect(await ask({ kind: "write-off", invoiceNumber: fresh.number, reason })).toMatchObject({
      ok: false,
    });
    const request = await ask({ kind: "write-off", invoiceNumber: old.number, reason });
    const large = old.balance > dollars(5000);
    expect(await decide(request.id, large ? "controller" : "cfo")).toMatchObject({ ok: false });
    expect(await decide(request.id, large ? "cfo" : "controller")).toMatchObject({ ok: true });
    expect(await balance(old.number)).toBe(0);
    expect(await entryFor(request.id)).toEqual([
      ["allowance", old.balance],
      ["receivable", -old.balance],
    ]);
    await runTo("2026-08-31");
    const allowance = await one(
      "select sum(credit - debit)::int as amount from company.entry_lines where account = 'allowance'",
    );
    expect(allowance.amount).toBeGreaterThanOrEqual(0);
    expect(await failed()).toEqual([]);
  });

  it("stops interest on a disputed amount, and turns an accepted dispute into a credit", async () => {
    const late = await one(
      `select i.number, i.balance, l.line_number as line from company.invoice_balances i
       join company.invoice_lines l on l.invoice_number = i.number and l.kind = 'recurring'
       where i.contract_id = 'C-0310' and i.balance > 0 and i.due < $1 order by i.due limit 1`,
      [addDays(FIRST_DAY, -6)],
    );
    const later = addDays(FIRST_DAY, 20);
    const before = await accruedInterest(getPool(), late.number, later);
    await transaction((client) =>
      openDispute(client, {
        invoiceNumber: late.number,
        lineNumber: late.line,
        amount: 100_000,
        reason: "Service was down",
      }),
    );
    // $1,000 × 18% × 20 ÷ 365 = $9.86
    const during = await accruedInterest(getPool(), late.number, later);
    expect(Math.abs(before - during - 986)).toBeLessThanOrEqual(1);

    const [dispute] = await listDisputes(getPool());
    const id = dispute?.id ?? "";
    expect(
      await ask({ kind: "credit memo", invoiceNumber: late.number, lineNumber: late.line }),
    ).toMatchObject({ ok: false });
    const accepted = await transaction((client) =>
      decideDispute(client, { id, accept: true, actor: specialist }),
    );
    expect(accepted).toMatchObject({ ok: true });
    expect(await decide(accepted.id, "controller")).toMatchObject({ ok: true });
    expect(await balance(late.number)).toBe(late.balance - 100_000);
    const after = await accruedInterest(getPool(), late.number, later);
    expect(Math.abs(after - during)).toBeLessThanOrEqual(1);
    expect(await failed()).toEqual([]);
  });

  it("starts interest again when a dispute is refused", async () => {
    expect(
      await transaction((client) => makeTrouble(client, { kind: "dispute", actor: specialist })),
    ).toMatchObject({ ok: true });
    const [dispute] = await listDisputes(getPool());
    const decideIt = () =>
      transaction((client) =>
        decideDispute(client, { id: dispute?.id ?? "", accept: false, actor: specialist }),
      );
    expect(await decideIt()).toMatchObject({ ok: true });
    expect(await decideIt()).toMatchObject({ ok: false });
    expect(await listDisputes(getPool())).toEqual([]);
  });

  it("keeps money from an unknown sender until a person says who sent it", async () => {
    const trouble = await transaction((client) =>
      makeTrouble(client, { kind: "stranger", actor: specialist }),
    );
    const paymentId = (trouble.ok && trouble.paymentId) || "";
    const payment = await getPayment(getPool(), paymentId);
    expect(payment).toMatchObject({ customerId: null, customer: "an unknown sender" });
    expect(await getOpenInvoices(getPool(), null)).toEqual([]);
    const [likely] = await listPossibleSenders(getPool(), payment?.amount ?? 0);
    expect(likely?.invoice).toBeTruthy();
    const say = () =>
      transaction((client) =>
        identifySender(client, { paymentId, customerId: likely?.id ?? 0, actor: specialist }),
      );
    expect(await say()).toMatchObject({ ok: true });
    expect((await getPayment(getPool(), paymentId))?.unapplied).toBe(0);
    expect(await say()).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);
  });
});
