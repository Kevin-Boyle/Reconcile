import { createHash } from "node:crypto";
import type { IsoDate } from "@/core/dates";
import { applyPaymentEntry, credit, debit, type OpenInvoice } from "@/core/ledger";
import { checkMatch } from "@/core/matching";
import { type Cents, sum } from "@/core/money";
import type { Client, Db } from "./db";
import { postEntry } from "./ledger";
import type { Role } from "./roles";

export interface PaymentRecord {
  id: string;
  customerId: number;
  customer: string;
  received: IsoDate;
  amount: Cents;
  unapplied: Cents;
  memo: string;
}

export interface EarlierPayment {
  received: IsoDate;
  invoice: string;
  due: IsoDate;
  amount: Cents;
}

export async function getToday(db: Db): Promise<IsoDate> {
  const { rows } = await db.query("select today from company.clock");
  return rows[0].today;
}

export async function getPayment(db: Db, id: string): Promise<PaymentRecord | null> {
  const { rows } = await db.query(
    `select p.*, c.name as customer from company.payment_balances p
     join company.customers c on c.id = p.customer_id where p.id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    customerId: row.customer_id,
    customer: row.customer,
    received: row.received,
    amount: row.amount,
    unapplied: row.unapplied,
    memo: row.memo,
  };
}

export async function getOpenInvoices(db: Db, customerId: number): Promise<OpenInvoice[]> {
  const { rows } = await db.query(
    `select number, issued, due, balance from company.invoice_balances
     where customer_id = $1 and balance > 0 order by issued, number`,
    [customerId],
  );
  return rows;
}

export async function getEarlierPayments(
  db: Db,
  customerId: number,
  limit = 12,
): Promise<EarlierPayment[]> {
  const { rows } = await db.query(
    `select * from (
       select p.received, a.invoice_number as invoice, i.due, a.amount
       from company.applications a
       join company.payments p on p.id = a.payment_id
       join company.invoices i on i.number = a.invoice_number
       where p.customer_id = $1 order by p.received desc, i.issued desc limit $2
     ) recent order by received, invoice`,
    [customerId, limit],
  );
  return rows;
}

async function isMonthOpen(db: Db, date: IsoDate): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from company.periods
     where month = date_trunc('month', $1::date)::date and status = 'open'`,
    [date],
  );
  return rows.length === 1;
}

/** Makes a short value that changes if the payment or an open invoice changes. */
export function digestRecords(payment: PaymentRecord, open: readonly OpenInvoice[]): string {
  const facts = [payment.id, payment.unapplied, ...open.map((i) => [i.number, i.balance])];
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

export async function recordAudit(
  client: Client,
  event: { actor: Actor | null; action: string; subject: string; detail?: object },
): Promise<void> {
  await client.query(
    `insert into company.audit_events (visitor_number, role, action, subject, detail)
     values ($1, $2, $3, $4, $5)`,
    [
      event.actor?.visitorNumber ?? null,
      event.actor?.role ?? null,
      event.action,
      event.subject,
      JSON.stringify(event.detail ?? {}),
    ],
  );
}

export interface Actor {
  visitorNumber: number;
  role: Role;
}

/** Records an invoice from a flat fee. The full billing run replaces this in a later phase. */
export async function issueInvoice(
  client: Client,
  invoice: { number: string; customerId: number; issued: IsoDate; due: IsoDate; amount: Cents },
): Promise<void> {
  await client.query(
    `insert into company.invoices
       (number, customer_id, issued, due, amount, source_system, source_id)
     values ($1, $2, $3, $4, $5, 'seed', $1)`,
    [invoice.number, invoice.customerId, invoice.issued, invoice.due, invoice.amount],
  );
  await postEntry(
    client,
    {
      date: invoice.issued,
      description: `Issue ${invoice.number}`,
      lines: [
        debit("receivable", invoice.amount, invoice.number),
        credit("deferred", invoice.amount, invoice.number),
      ],
    },
    { type: "invoice", id: invoice.number },
  );
}

/** Records a bank transfer. The money stays in unapplied cash until it is matched. */
export async function receivePayment(
  client: Client,
  payment: { id: string; customerId: number; received: IsoDate; amount: Cents; memo: string },
): Promise<void> {
  await client.query(
    `insert into company.payments
       (id, customer_id, received, amount, memo, source_system, source_id)
     values ($1, $2, $3, $4, $5, 'simulated bank', $1)`,
    [payment.id, payment.customerId, payment.received, payment.amount, payment.memo],
  );
  await postEntry(
    client,
    {
      date: payment.received,
      description: `Receive ${payment.id}`,
      lines: [
        debit("cash", payment.amount, payment.id),
        credit("unapplied", payment.amount, payment.id),
      ],
    },
    { type: "payment", id: payment.id },
  );
}

/** Applies a payment in full to the named invoices. Code calls this, never an agent. */
export async function applyPayment(
  client: Client,
  input: { payment: PaymentRecord; invoices: readonly OpenInvoice[]; date: IsoDate },
): Promise<{ id: number; number: string }> {
  const { payment, invoices, date } = input;
  const applications = invoices.map((i) => ({ invoice: i.number, amount: i.balance }));
  if (sum(applications.map((a) => a.amount)) !== payment.unapplied) {
    throw new Error("The invoices do not add up to the payment.");
  }
  const entry = await postEntry(client, applyPaymentEntry(date, payment.id, applications), {
    type: "payment",
    id: payment.id,
  });
  for (const { invoice, amount } of applications) {
    await client.query(
      `insert into company.applications (payment_id, invoice_number, amount, entry_id)
       values ($1, $2, $3, $4)`,
      [payment.id, invoice, amount, entry.id],
    );
  }
  return entry;
}

export type DecisionResult = { ok: true; entryNumber?: string } | { ok: false; reason: string };

const TAKEN = "Someone else decided this first. Load the page again to see the result.";

/** Locks a proposal and its payment, so that two people cannot decide at the same time. */
async function lockWaiting(client: Client, proposalId: string) {
  const { rows } = await client.query(
    "select * from company.proposals where id = $1 and status = 'waiting' for update",
    [proposalId],
  );
  return rows[0] ?? null;
}

/**
 * Posts an approved match. The reviewer can select only a set that the
 * proposal shows. The records are read again, and approval fails if they
 * changed after the agent read them.
 */
export async function approveMatch(
  client: Client,
  input: { proposalId: string; invoices: readonly string[]; actor: Actor },
): Promise<DecisionResult> {
  const { actor, invoices } = input;
  if (actor.role !== "billing_specialist") {
    return { ok: false, reason: "Only a billing specialist can approve a payment match." };
  }
  const proposal = await lockWaiting(client, input.proposalId);
  if (!proposal) return { ok: false, reason: TAKEN };

  const same = (a: readonly string[], b: readonly string[]) =>
    [...a].sort().join() === [...b].sort().join();
  const choices = proposal.choices as { invoices: string[] }[];
  if (!choices.some((choice) => same(choice.invoices, invoices))) {
    return { ok: false, reason: "That set of invoices is not in the proposal." };
  }

  // Every approval for a customer takes this lock first. It stops two payments
  // from paying the same invoice.
  await client.query(
    `select 1 from company.customers c join company.payments p on p.customer_id = c.id
     where p.id = $1 for update of c`,
    [proposal.payment_id],
  );
  const payment = await getPayment(client, proposal.payment_id);
  if (!payment) throw new Error("The payment does not exist.");
  const open = await getOpenInvoices(client, payment.customerId);
  if (digestRecords(payment, open) !== proposal.records_digest) {
    return {
      ok: false,
      reason: "The invoices changed after the agent read them. Reject this and ask it again.",
    };
  }

  const today = await getToday(client);
  const checks = checkMatch({
    amount: payment.unapplied,
    proposed: invoices,
    open,
    periodOpen: await isMonthOpen(client, today),
  });
  const failed = checks.find((check) => !check.passed);
  if (failed) return { ok: false, reason: `A check failed: ${failed.label.toLowerCase()}.` };

  const chosen = open.filter((invoice) => invoices.includes(invoice.number));
  const entry = await applyPayment(client, { payment, invoices: chosen, date: today });
  await client.query(
    "update company.proposals set status = 'approved', entry_id = $2 where id = $1",
    [proposal.id, entry.id],
  );
  await recordAudit(client, {
    actor,
    action: "approved a payment match",
    subject: payment.id,
    detail: {
      proposal: proposal.id,
      entry: entry.number,
      invoices,
      changed: !same(choices[0]?.invoices ?? [], invoices),
    },
  });
  return { ok: true, entryNumber: entry.number };
}

export async function rejectMatch(
  client: Client,
  input: { proposalId: string; actor: Actor },
): Promise<DecisionResult> {
  if (input.actor.role !== "billing_specialist") {
    return { ok: false, reason: "Only a billing specialist can reject a payment match." };
  }
  const proposal = await lockWaiting(client, input.proposalId);
  if (!proposal) return { ok: false, reason: TAKEN };
  await client.query("update company.proposals set status = 'rejected' where id = $1", [
    proposal.id,
  ]);
  await recordAudit(client, {
    actor: input.actor,
    action: "rejected a payment match",
    subject: proposal.payment_id,
    detail: { proposal: proposal.id },
  });
  return { ok: true };
}
