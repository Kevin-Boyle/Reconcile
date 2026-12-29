import { createHash } from "node:crypto";
import type { IsoDate } from "@/core/dates";
import { applyPaymentEntry, credit, debit, type OpenInvoice } from "@/core/ledger";
import { bankFee, checkMatch, matchPayment } from "@/core/matching";
import type { Cents } from "@/core/money";
import type { Client, Db } from "./db";
import { postEntry } from "./ledger";
import type { Role } from "./roles";

export interface PaymentRecord {
  id: string;
  /** This is null if nobody knows who sent the money. */
  customerId: number | null;
  customer: string;
  received: IsoDate;
  amount: Cents;
  unapplied: Cents;
  memo: string;
  method: "bank" | "card";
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
    `select p.*, coalesce(c.name, 'an unknown sender') as customer from company.payment_balances p
     left join company.customers c on c.id = p.customer_id where p.id = $1`,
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
    method: row.method,
  };
}

export async function getOpenInvoices(db: Db, customerId: number | null): Promise<OpenInvoice[]> {
  const { rows } = await db.query(
    `select number, issued, due, balance from company.invoice_balances
     where customer_id = $1 and balance > 0 order by issued, number`,
    [customerId],
  );
  return rows;
}

export async function getEarlierPayments(
  db: Db,
  customerId: number | null,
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

/**
 * Lets one change to the books run at a time, until its transaction ends. Every
 * change takes this lock first, so two changes can never wait for each other.
 */
export async function lockCompany(client: Client): Promise<void> {
  await client.query("select pg_advisory_xact_lock(hashtext('company'))");
}

/** Records an invoice for one-time work with no contract. It is earned when it is issued. */
export async function issueServiceInvoice(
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
        credit("serviceRevenue", invoice.amount, invoice.number),
      ],
    },
    { type: "invoice", id: invoice.number },
  );
}

/** Records a bank transfer or a card payment. The money stays in unapplied cash until it is matched. */
export async function receivePayment(
  client: Client,
  payment: {
    id: string;
    customerId: number | null;
    received: IsoDate;
    amount: Cents;
    memo: string;
    method?: PaymentRecord["method"];
    /** Where the payment came from, if it was not the simulator. */
    source?: { system: string; id: string };
  },
): Promise<void> {
  const method = payment.method ?? "bank";
  await client.query(
    `insert into company.payments
       (id, customer_id, received, amount, memo, method, source_system, source_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      payment.id,
      payment.customerId,
      payment.received,
      payment.amount,
      payment.memo,
      method,
      payment.source?.system ?? `simulated ${method}`,
      payment.source?.id ?? payment.id,
    ],
  );
  if (method === "bank") {
    await client.query(
      "insert into company.bank_lines (date, amount, description) values ($1, $2, $3)",
      [payment.received, payment.amount, `${payment.id} ${payment.memo}`],
    );
  }
  await postEntry(
    client,
    {
      date: payment.received,
      description: `Receive ${payment.id}`,
      lines: [
        // The processor holds a card payment until it sends a payout.
        debit(method === "card" ? "clearing" : "cash", payment.amount, payment.id),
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
  const fee = bankFee({ amount: payment.unapplied, memo: payment.memo }, invoices);
  const applications = invoices.map((i) => ({ invoice: i.number, amount: i.balance }));
  const entryToPost = applyPaymentEntry(date, payment.id, applications, fee);
  if (entryToPost.lines[0]?.debit !== payment.unapplied) {
    throw new Error("The invoices do not add up to the payment.");
  }
  const entry = await postEntry(client, entryToPost, { type: "payment", id: payment.id });
  for (const { invoice, amount } of applications) {
    // There is a fee only when there is one invoice.
    await client.query(
      `insert into company.applications (payment_id, invoice_number, amount, fee, entry_id)
       values ($1, $2, $3, $4, $5)`,
      [payment.id, invoice, amount - fee, fee, entry.id],
    );
  }
  return entry;
}

/** Applies a payment if the rules find one answer. Otherwise it stays in the queue. */
export async function applyByRules(client: Client, id: string, date: IsoDate): Promise<boolean> {
  const payment = await getPayment(client, id);
  if (!payment) throw new Error("The payment does not exist.");
  if (payment.customerId === null) return false;
  const open = await getOpenInvoices(client, payment.customerId);
  const match = matchPayment({ amount: payment.unapplied, memo: payment.memo }, open);
  if (match.kind !== "applied") return false;
  const invoices = open.filter((invoice) => match.invoices.includes(invoice.number));
  await applyPayment(client, { payment, invoices, date });
  return true;
}

export type DecisionResult = { ok: true; entryNumber?: string } | { ok: false; reason: string };

const TAKEN = "Someone else decided this first. Load the page again to see the result.";

/** Gives a proposal that nobody has decided yet. */
async function getWaiting(client: Client, proposalId: string) {
  const { rows } = await client.query(
    "select * from company.proposals where id = $1 and status = 'waiting'",
    [proposalId],
  );
  return rows[0] ?? null;
}

/** Checks a set of invoices again and posts the match. */
async function postMatch(
  client: Client,
  input: { payment: PaymentRecord; open: OpenInvoice[]; invoices: readonly string[] },
): Promise<{ ok: true; entry: { id: number; number: string } } | { ok: false; reason: string }> {
  const { payment, open, invoices } = input;
  const today = await getToday(client);
  const checks = checkMatch({
    amount: payment.unapplied,
    memo: payment.memo,
    proposed: invoices,
    open,
    periodOpen: await isMonthOpen(client, today),
  });
  const failed = checks.find((check) => !check.passed);
  if (failed) return { ok: false, reason: `A check failed: ${failed.label.toLowerCase()}.` };
  const chosen = open.filter((invoice) => invoices.includes(invoice.number));
  return {
    ok: true,
    entry: await applyPayment(client, { payment, invoices: chosen, date: today }),
  };
}

/** Posts a match that a person made without a proposal. */
export async function matchByHand(
  client: Client,
  input: { paymentId: string; invoices: readonly string[]; actor: Actor },
): Promise<DecisionResult> {
  const { actor, invoices, paymentId } = input;
  if (actor.role !== "billing_specialist") {
    return { ok: false, reason: "Only a billing specialist can match a payment." };
  }
  await lockCompany(client);
  const payment = await getPayment(client, paymentId);
  if (!payment || payment.unapplied === 0) return { ok: false, reason: TAKEN };
  const waiting = await client.query(
    "select 1 from company.proposals where payment_id = $1 and status = 'waiting'",
    [paymentId],
  );
  if (waiting.rows.length > 0) {
    return { ok: false, reason: "The agent has a proposal. Approve it or reject it first." };
  }
  const open = await getOpenInvoices(client, payment.customerId);
  const posted = await postMatch(client, { payment, open, invoices });
  if (!posted.ok) return posted;
  await recordAudit(client, {
    actor,
    action: "matched a payment by hand",
    subject: payment.id,
    detail: { entry: posted.entry.number, invoices },
  });
  return { ok: true, entryNumber: posted.entry.number };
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
  await lockCompany(client);
  const proposal = await getWaiting(client, input.proposalId);
  if (!proposal) return { ok: false, reason: TAKEN };

  const same = (a: readonly string[], b: readonly string[]) =>
    [...a].sort().join() === [...b].sort().join();
  const choices = proposal.choices as { invoices: string[] }[];
  if (!choices.some((choice) => same(choice.invoices, invoices))) {
    return { ok: false, reason: "That set of invoices is not in the proposal." };
  }

  const payment = await getPayment(client, proposal.payment_id);
  if (!payment) throw new Error("The payment does not exist.");
  const open = await getOpenInvoices(client, payment.customerId);
  if (digestRecords(payment, open) !== proposal.records_digest) {
    return {
      ok: false,
      reason: "The invoices changed after the agent read them. Reject this and ask it again.",
    };
  }

  const posted = await postMatch(client, { payment, open, invoices });
  if (!posted.ok) return posted;
  const { entry } = posted;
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
  await lockCompany(client);
  const proposal = await getWaiting(client, input.proposalId);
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
