import { randomUUID } from "node:crypto";
import type { Charge } from "@/core/billing";
import { addDays, addMonths, type IsoDate } from "@/core/dates";
import { lateCharge } from "@/core/late-charges";
import { type AccountKey, credit, debit } from "@/core/ledger";
import { type Cents, dollars, formatCents } from "@/core/money";
import {
  type Actor,
  applyByRules,
  type DecisionResult,
  getPayment,
  getToday,
  lockCompany,
  recordAudit,
} from "./cash";
import { listContracts } from "./contracts";
import type { Client, Db } from "./db";
import { listLateInvoices } from "./late-charges";
import { postEntry } from "./ledger";
import type { Role } from "./roles";

export const REASONS = {
  "credit memo": ["Meter error", "Wrong quantity or price", "Service problem", "Goodwill"],
  waiver: ["Goodwill", "The payment was held by the bank", "Our invoice was late"],
  refund: ["Paid twice", "Paid too much", "Sent by mistake"],
  "write-off": ["The customer cannot pay", "The cost of collection is too high"],
} as const;

export type AdjustmentKind = keyof typeof REASONS;

/** Up to this amount, the controller decides alone. */
export const APPROVAL_LIMIT = dollars(5000);
/** An invoice can be written off this many days after its due date. */
const WRITE_OFF_AFTER = 30;

export interface Adjustment {
  id: string;
  kind: AdjustmentKind;
  customerId: number | null;
  customer: string;
  invoiceNumber: string | null;
  lineNumber: number | null;
  paymentId: string | null;
  disputeId: string | null;
  amount: Cents;
  reason: string;
  status: "waiting" | "approved" | "rejected";
  requested: IsoDate;
  decisions: { role: Role; visitorNumber: number; date: IsoDate }[];
  entryId: number | null;
}

const COLUMNS = `a.id, a.kind, a.customer_id as "customerId",
  coalesce(c.name, 'an unknown sender') as customer, a.invoice_number as "invoiceNumber",
  a.line_number as "lineNumber", a.payment_id as "paymentId", a.dispute_id as "disputeId",
  a.amount, a.reason, a.status, a.requested, a.decisions, a.entry_id as "entryId"`;

async function select(db: Db, where: string, values: unknown[] = []): Promise<Adjustment[]> {
  const { rows } = await db.query(
    `select ${COLUMNS} from company.adjustments a
     left join company.customers c on c.id = a.customer_id
     where ${where} order by a.requested, a.id`,
    values,
  );
  return rows;
}

export const listWaitingAdjustments = (db: Db) => select(db, "a.status = 'waiting'");
export const listInvoiceAdjustments = (db: Db, number: string) =>
  select(db, "a.invoice_number = $1", [number]);
export const listPaymentAdjustments = (db: Db, id: string) => select(db, "a.payment_id = $1", [id]);
export async function getAdjustment(db: Db, id: string): Promise<Adjustment | null> {
  return (await select(db, "a.id = $1", [id]))[0] ?? null;
}

/** Gives the interest on a late invoice that was not billed or waived yet. */
export async function accruedInterest(db: Db, number: string, asOf: IsoDate): Promise<Cents> {
  const { rows } = await db.query("select contract_id from company.invoices where number = $1", [
    number,
  ]);
  const id = rows[0]?.contract_id;
  const [record] = id ? await listContracts(db, id) : [];
  const terms = record?.contract.lateCharge;
  const [invoice] = terms ? await listLateInvoices(db, { number }, asOf) : [];
  if (!terms || !invoice) return 0;
  const { total } = lateCharge(invoice, invoice.payments, asOf, terms, invoice.disputes);
  return Math.max(0, total - invoice.settled);
}

export type Target = {
  kind: AdjustmentKind;
  invoiceNumber?: string | null;
  lineNumber?: number | null;
  paymentId?: string | null;
};

type Plan =
  | {
      ok: true;
      customerId: number | null;
      contractId: string | null;
      /** The most that this correction can be. Only a credit memo can be for less. */
      most: Cents;
      /** The account that moves against the customer's balance. It is null if nothing is posted. */
      accounts: { debit: AccountKey; credit: AccountKey } | null;
    }
  | { ok: false; reason: string };

const refuse = (reason: string) => ({ ok: false as const, reason });

/** Works out what a correction can change. It runs at the request and again at the approval. */
export async function planAdjustment(db: Db, target: Target): Promise<Plan> {
  const today = await getToday(db);
  if (target.paymentId) {
    const payment = await getPayment(db, target.paymentId);
    if (!payment || payment.unapplied <= 0) return refuse("This payment has no money to return.");
    if (target.kind !== "refund") return refuse("A payment can only be returned.");
    const { customerId, unapplied: most } = payment;
    const accounts = { debit: "unapplied", credit: "cash" } as const;
    return { ok: true, customerId, contractId: null, most, accounts };
  }
  const { rows } = await db.query(
    `select customer_id, contract_id, due, balance from company.invoice_balances where number = $1`,
    [target.invoiceNumber],
  );
  const invoice = rows[0];
  if (!invoice) return refuse("The invoice does not exist.");
  const base = {
    ok: true as const,
    customerId: invoice.customer_id,
    contractId: invoice.contract_id,
  };

  if (target.kind === "refund") {
    if (invoice.balance >= 0) return refuse("The customer has not paid too much on this invoice.");
    return { ...base, most: -invoice.balance, accounts: { debit: "receivable", credit: "cash" } };
  }
  if (target.kind === "write-off") {
    if (invoice.balance <= 0) return refuse("Nothing is owed on this invoice.");
    if (addDays(invoice.due, WRITE_OFF_AFTER) > today) {
      return refuse(`An invoice can be written off ${WRITE_OFF_AFTER} days after its due date.`);
    }
    return {
      ...base,
      most: invoice.balance,
      accounts: { debit: "allowance", credit: "receivable" },
    };
  }
  if (target.kind === "waiver" && !target.lineNumber) {
    const most = await accruedInterest(db, target.invoiceNumber ?? "", today);
    if (most === 0) return refuse("There is no interest to waive on this invoice.");
    return { ...base, most, accounts: null };
  }

  const lines = await db.query(
    `select l.kind, l.amount - (
       select coalesce(sum(amount), 0)::bigint from company.adjustments a
       where a.invoice_number = l.invoice_number and a.line_number = l.line_number
         and a.status = 'approved') as left
     from company.invoice_lines l where invoice_number = $1 and line_number = $2`,
    [target.invoiceNumber, target.lineNumber],
  );
  const line = lines.rows[0] as { kind: Charge["kind"]; left: Cents } | undefined;
  if (!line) return refuse("Choose a line of the invoice.");
  if (line.left <= 0) return refuse("This line has nothing left to correct.");
  const income = {
    recurring: "revenue",
    usage: "usageRevenue",
    "late charge": "lateCharges",
    credit: null,
  } as const;
  const account = income[line.kind];
  if (!account || (line.kind === "late charge") !== (target.kind === "waiver")) {
    return refuse("A credit memo is for a fee or usage, and a waiver is for a late charge.");
  }
  return { ...base, most: line.left, accounts: { debit: account, credit: "receivable" } };
}

const ONE_AT_A_TIME = "A correction already waits for a decision. Decide that one first.";

/** Saves a correction that another role must approve. Nothing is posted yet. */
export async function requestAdjustment(
  client: Client,
  input: Target & { amount?: Cents; reason: string; disputeId?: string; actor: Actor },
): Promise<DecisionResult & { id?: string }> {
  const { actor, kind, reason } = input;
  if (actor.role !== "billing_specialist") {
    return refuse("Only a billing specialist can prepare a correction.");
  }
  if (!input.disputeId && !(REASONS[kind] as readonly string[]).includes(reason)) {
    return refuse("Choose a reason from the list.");
  }
  await lockCompany(client);
  const waiting = await client.query(
    `select 1 from company.adjustments
     where status = 'waiting' and (invoice_number = $1 or payment_id = $2)`,
    [input.invoiceNumber ?? null, input.paymentId ?? null],
  );
  if (waiting.rows.length > 0) return refuse(ONE_AT_A_TIME);
  if (input.invoiceNumber && !input.disputeId) {
    const dispute = await client.query(
      "select 1 from company.disputes where invoice_number = $1 and status = 'open'",
      [input.invoiceNumber],
    );
    if (dispute.rows.length > 0) return refuse("Decide the open dispute on this invoice first.");
  }
  const plan = await planAdjustment(client, input);
  if (!plan.ok) return plan;
  const amount = kind === "credit memo" ? (input.amount ?? plan.most) : plan.most;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > plan.most) {
    return refuse(`Enter an amount up to ${formatCents(plan.most)}.`);
  }
  const id = randomUUID();
  await client.query(
    `insert into company.adjustments (id, kind, customer_id, invoice_number, line_number,
       payment_id, dispute_id, amount, reason, requested, prepared_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      kind,
      plan.customerId,
      input.invoiceNumber ?? null,
      input.lineNumber ?? null,
      input.paymentId ?? null,
      input.disputeId ?? null,
      amount,
      reason,
      await getToday(client),
      actor.visitorNumber,
    ],
  );
  await recordAudit(client, {
    actor,
    action: `asked for a ${kind}`,
    subject: input.invoiceNumber ?? input.paymentId ?? "",
    detail: { amount, reason },
  });
  return { ok: true, id };
}

/**
 * Gives the roles that must approve, in order. Credit memos to one customer add
 * up over a quarter, so a large one cannot be split to stay under the limit.
 */
export async function approversFor(db: Db, adjustment: Adjustment): Promise<Role[]> {
  let amount = adjustment.amount;
  if (adjustment.kind === "credit memo") {
    const { rows } = await db.query(
      `select coalesce(sum(amount), 0)::bigint as total from company.adjustments
       where kind = 'credit memo' and status = 'approved' and customer_id = $1 and id <> $2
         and date_trunc('quarter', decided) = date_trunc('quarter', $3::date)`,
      [adjustment.customerId, adjustment.id, await getToday(db)],
    );
    amount += rows[0].total;
  }
  if (amount <= APPROVAL_LIMIT) return ["controller"];
  const isReturned = adjustment.kind === "credit memo" || adjustment.kind === "refund";
  return isReturned ? ["controller", "cfo"] : ["cfo"];
}

/** Records one decision. The last approval posts the entry. */
export async function decideAdjustment(
  client: Client,
  input: { id: string; approve: boolean; actor: Actor },
): Promise<DecisionResult> {
  const { actor, id } = input;
  await lockCompany(client);
  const adjustment = await getAdjustment(client, id);
  if (adjustment?.status !== "waiting") {
    return refuse("Someone else decided this first. Load the page again to see the result.");
  }
  const approvers = await approversFor(client, adjustment);
  const next = approvers[adjustment.decisions.length];
  if (actor.role !== next) {
    return refuse(`The ${next === "cfo" ? "CFO" : "controller"} must decide this.`);
  }
  const today = await getToday(client);
  const { kind, amount, invoiceNumber } = adjustment;
  const subject = invoiceNumber ?? adjustment.paymentId ?? "";
  const decisions = JSON.stringify([
    ...adjustment.decisions,
    { role: actor.role, visitorNumber: actor.visitorNumber, date: today },
  ]);
  const audit = (action: string, detail: object = {}) =>
    recordAudit(client, { actor, action, subject, detail: { adjustment: id, amount, ...detail } });

  if (!input.approve) {
    await client.query(
      `update company.adjustments set status = 'rejected', decided = $2, decisions = $3
       where id = $1`,
      [id, today, decisions],
    );
    await closeDispute(client, adjustment.disputeId, today);
    await audit(`rejected a ${kind}`);
    return { ok: true };
  }
  const plan = await planAdjustment(client, adjustment);
  if (!plan.ok) return plan;
  if (amount > plan.most || (kind !== "credit memo" && kind !== "waiver" && amount !== plan.most)) {
    return refuse("The balance changed after this was prepared. Reject it and prepare it again.");
  }
  if (approvers.length > adjustment.decisions.length + 1) {
    await client.query("update company.adjustments set decisions = $2 where id = $1", [
      id,
      decisions,
    ]);
    await audit(`approved a ${kind}, and the CFO must decide next`);
    return { ok: true };
  }

  let entry: { id: number; number: string } | null = null;
  if (plan.accounts) {
    entry = await postEntry(
      client,
      {
        date: today,
        description: `${kind[0]?.toUpperCase()}${kind.slice(1)} for ${subject}`,
        lines: [
          debit(plan.accounts.debit, amount, adjustment.reason),
          credit(plan.accounts.credit, amount, subject),
        ],
      },
      { type: "adjustment", id, contractId: plan.contractId ?? undefined },
    );
  }
  await client.query(
    `update company.adjustments set status = 'approved', decided = $2, decisions = $3, entry_id = $4
     where id = $1`,
    [id, today, decisions, entry?.id ?? null],
  );
  if (!plan.accounts) {
    await client.query(
      `insert into company.late_charges (late_invoice, through, amount, waived_by)
       values ($1, $2, $3, $4)`,
      [invoiceNumber, today, amount, id],
    );
  }
  if (kind === "refund") {
    await client.query(
      "insert into company.bank_lines (date, amount, description) values ($1, $2, $3)",
      [today, -amount, `REFUND ${subject}`],
    );
  }
  await closeDispute(client, adjustment.disputeId, today);
  if (entry && kind !== "refund" && invoiceNumber) {
    await payLess(client, invoiceNumber, amount);
  }
  await audit(`approved a ${kind}`, { entry: entry?.number });
  return { ok: true, entryNumber: entry?.number };
}

/** The simulated customer pays what it owes after a correction, and not the first amount. */
export async function payLess(client: Client, invoice: string, amount: Cents): Promise<void> {
  await client.query(
    `delete from company.planned_payments where not sent and $1 = any (invoices) and amount <= $2`,
    [invoice, amount],
  );
  await client.query(
    `update company.planned_payments set amount = amount - $2
     where not sent and $1 = any (invoices)`,
    [invoice, amount],
  );
}

export interface Dispute {
  id: string;
  invoiceNumber: string;
  customer: string;
  lineNumber: number;
  amount: Cents;
  reason: string;
  opened: IsoDate;
  status: "open" | "accepted" | "closed";
}

/** Lists the disputes that are open, or every dispute on one invoice. */
export async function listDisputes(db: Db, invoice: string | null = null): Promise<Dispute[]> {
  const { rows } = await db.query(
    `select d.id, d.invoice_number as "invoiceNumber", c.name as customer,
       d.line_number as "lineNumber", d.amount, d.reason, d.opened, d.status
     from company.disputes d join company.invoices i on i.number = d.invoice_number
     join company.customers c on c.id = i.customer_id
     where case when $1::text is null then d.status = 'open' else d.invoice_number = $1 end
     order by d.opened, d.id`,
    [invoice],
  );
  return rows;
}

/** Records what the customer says is wrong. The customer pays nothing until it is decided. */
export async function openDispute(
  client: Client,
  input: { invoiceNumber: string; lineNumber: number; amount: Cents; reason: string },
): Promise<void> {
  const today = await getToday(client);
  await client.query(
    `insert into company.disputes (invoice_number, line_number, amount, reason, opened)
     values ($1, $2, $3, $4, $5)`,
    [input.invoiceNumber, input.lineNumber, input.amount, input.reason, today],
  );
  await client.query(
    `update company.planned_payments set pay_on = greatest(pay_on, $2)
     where not sent and $1 = any (invoices)`,
    [input.invoiceNumber, addMonths(today, 3)],
  );
}

async function closeDispute(client: Client, id: string | null, today: IsoDate): Promise<void> {
  if (!id) return;
  const { rows } = await client.query(
    `update company.disputes set status = 'closed', closed = $2 where id = $1
     returning invoice_number`,
    [id, today],
  );
  await client.query(
    `update company.planned_payments set pay_on = least(pay_on, $2)
     where not sent and $1 = any (invoices)`,
    [rows[0]?.invoice_number, addDays(today, 5)],
  );
}

/** Accepts a dispute, which prepares a credit memo, or refuses it. */
export async function decideDispute(
  client: Client,
  input: { id: string; accept: boolean; actor: Actor },
): Promise<DecisionResult & { id?: string }> {
  const { actor } = input;
  if (actor.role !== "billing_specialist") {
    return refuse("Only a billing specialist can decide a dispute.");
  }
  await lockCompany(client);
  const { rows } = await client.query(
    "select * from company.disputes where id = $1 and status = 'open'",
    [input.id],
  );
  const dispute = rows[0];
  if (!dispute) {
    return refuse("Someone else decided this first. Load the page again to see the result.");
  }
  if (!input.accept) {
    await closeDispute(client, dispute.id, await getToday(client));
    await recordAudit(client, {
      actor,
      action: "refused a dispute",
      subject: dispute.invoice_number,
      detail: { amount: dispute.amount },
    });
    return { ok: true };
  }
  const result = await requestAdjustment(client, {
    kind: "credit memo",
    invoiceNumber: dispute.invoice_number,
    lineNumber: dispute.line_number,
    amount: dispute.amount,
    reason: `Dispute: ${dispute.reason}`,
    disputeId: dispute.id,
    actor,
  });
  if (result.ok) {
    await client.query("update company.disputes set status = 'accepted' where id = $1", [
      dispute.id,
    ]);
  }
  return result;
}

/** Lists the customers that could have sent a payment. An exact amount comes first. */
export async function listPossibleSenders(
  db: Db,
  amount: Cents,
): Promise<{ id: number; name: string; invoice: string | null }[]> {
  const { rows } = await db.query(
    `select * from (
       select c.id, c.name, (select min(number) from company.invoice_balances
         where customer_id = c.id and balance = $1) as invoice
       from company.customers c) possible
     order by invoice is null, name`,
    [amount],
  );
  return rows;
}

/** Records who sent a payment. Then the matching rules try it again. */
export async function identifySender(
  client: Client,
  input: { paymentId: string; customerId: number; actor: Actor },
): Promise<DecisionResult> {
  const { actor, customerId, paymentId } = input;
  if (actor.role !== "billing_specialist") {
    return refuse("Only a billing specialist can say who sent a payment.");
  }
  await lockCompany(client);
  const { rows } = await client.query(
    `update company.payments set customer_id = $2
     where id = $1 and customer_id is null and exists (select 1 from company.customers where id = $2)
       and not exists (select 1 from company.adjustments a
                       where a.payment_id = $1 and a.status <> 'rejected')
     returning id`,
    [paymentId, customerId],
  );
  if (rows.length === 0) {
    return refuse("This payment has a sender, or it is on its way back. Load the page again.");
  }
  const matched = await applyByRules(client, paymentId, await getToday(client));
  await recordAudit(client, {
    actor,
    action: "found the sender of a payment",
    subject: paymentId,
    detail: { customerId, matched },
  });
  return { ok: true };
}
