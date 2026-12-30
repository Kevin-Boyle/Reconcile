import {
  billingPeriods,
  type Charge,
  draftInvoice,
  type InvoiceDraft,
  usageCharge,
} from "@/core/billing";
import type { Contract } from "@/core/contract";
import { addDays, addMonths, formatDate, type IsoDate, monthEnd, monthStart } from "@/core/dates";
import { lateCharge, lateChargeLine } from "@/core/late-charges";
import { credit, debit, invoiceEntry, revenueEntry } from "@/core/ledger";
import { type Cents, formatCents, formatCount, sum } from "@/core/money";
import { earnedIn, earnedThrough } from "@/core/revenue";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import {
  type ContractRecord,
  contractBalances,
  findPurchaseOrder,
  listContracts,
  listPurchaseOrders,
  NO_BALANCES,
  periodStarting,
} from "./contracts";
import type { Client, Db } from "./db";
import { listLateInvoices } from "./late-charges";
import { nextNumber, postEntry } from "./ledger";

/** Usage this far from its average needs a review. The plan sets it at 20%. */
export const USAGE_LIMIT = 0.2;

export interface UsageMonth {
  lineId: string;
  month: IsoDate;
  quantity: number;
  amount: Cents;
}

/** Lists the months of usage for a contract, oldest first. */
export async function listUsageMonths(
  db: Db,
  contractId: string,
  only: "all" | "not billed" = "all",
): Promise<UsageMonth[]> {
  const { rows } = await db.query(
    `select line_id as "lineId", month, quantity, amount from company.usage_months
     where contract_id = $1 and ($2 = 'all' or invoice_number is null) order by month`,
    [contractId, only],
  );
  return rows;
}

/**
 * Compares a month with the average of up to three months before it. The
 * result is null if there is too little history to compare with.
 */
export function usageChange(months: readonly UsageMonth[], month: IsoDate): number | null {
  const current = months.find((m) => m.month === month);
  const before = months.filter((m) => m.month < month).slice(-3);
  const average = sum(before.map((m) => m.quantity)) / 3;
  if (!current || before.length < 3 || average === 0) return null;
  return current.quantity / average - 1;
}

/**
 * Lists the usage of a contract together with the term before it and the term after it.
 * A renewal splits one month between two contracts, and the customer's use did not change.
 */
async function listUsageOfTerms(db: Db, record: ContractRecord): Promise<UsageMonth[]> {
  const { rows } = await db.query(
    `select min(line_id) as "lineId", month, sum(quantity)::bigint as quantity,
       sum(amount)::bigint as amount
     from company.usage_months
     where contract_id = $1 or contract_id = $2
       or contract_id in (select id from company.contracts where document ->> 'renews' = $1)
     group by month order by month`,
    [record.id, record.contract.renews ?? null],
  );
  return rows;
}

type Review = { reason: "usage" | "purchase order"; detail: string };

/** Decides if a person must look at an invoice before it is issued. */
async function findReview(
  db: Db,
  record: ContractRecord,
  draft: InvoiceDraft,
): Promise<Review | null> {
  if (record.needsPurchaseOrder) {
    const orders = await listPurchaseOrders(db, record.id);
    if (!findPurchaseOrder(orders, draft)) {
      return {
        reason: "purchase order",
        detail: `No purchase order has ${formatCents(draft.total)} left for this invoice.`,
      };
    }
  }
  if (!draft.charges.some((charge) => charge.kind === "usage")) return null;
  const all = await listUsageOfTerms(db, record);
  for (const charge of draft.charges) {
    if (charge.kind !== "usage" || !charge.period) continue;
    const change = usageChange(all, monthStart(charge.period.start));
    if (change === null) {
      return { reason: "usage", detail: "There are fewer than three earlier months of usage." };
    }
    if (Math.abs(change) > USAGE_LIMIT) {
      const percent = Math.round(Math.abs(change) * 100);
      return {
        reason: "usage",
        detail: `Usage was ${percent}% ${change > 0 ? "above" : "below"} its three-month average.`,
      };
    }
  }
  return null;
}

interface Prepared {
  draft: InvoiceDraft;
  /** The months of usage on the invoice. */
  months: IsoDate[];
}

/** Gives one invoice line for each late invoice of a contract with interest to bill. */
async function pendingLateCharges(db: Db, contract: Contract, asOf: IsoDate): Promise<Charge[]> {
  const terms = contract.lateCharge;
  if (!terms) return [];
  const late = await listLateInvoices(db, { contractId: contract.id }, asOf);
  return late.flatMap((invoice) => {
    // The money can be here already. The next invoice bills the interest, when it is matched.
    if (invoice.hasUnmatchedCash) return [];
    const result = lateCharge(invoice, invoice.payments, asOf, terms, invoice.disputes);
    return (
      lateChargeLine(
        invoice.number,
        result,
        { amount: invoice.settled, through: invoice.settledThrough },
        terms,
      ) ?? []
    );
  });
}

async function prepareDraft(
  db: Db,
  contract: Contract,
  billingDate: IsoDate,
  issued = billingDate,
): Promise<Prepared> {
  const { rows } = await db.query(
    `select coalesce(sum(credit_used), 0)::bigint as used from company.invoices
     where contract_id = $1`,
    [contract.id],
  );
  const waiting = await db.query(
    `select max(billing_date) as date from company.invoice_drafts
     where contract_id = $1 and invoice_number is null and billing_date < $2`,
    [contract.id, billingDate],
  );
  // An invoice takes the usage since the one before it. That one can still wait for
  // a review, and then its usage is not billed yet but belongs to it.
  const from: IsoDate = waiting.rows[0].date ?? "";
  const months = (await listUsageMonths(db, contract.id, "not billed")).filter(
    ({ month }) => monthEnd(month) < billingDate && monthEnd(month) >= from,
  );
  const credit =
    billingDate >= (contract.promoCreditFrom ?? contract.start) ? contract.promoCredit : 0;
  const draft = draftInvoice(contract, billingDate, months, credit - rows[0].used);
  for (const line of await pendingLateCharges(db, contract, issued)) {
    draft.charges.push(line);
    draft.total += line.amount;
  }
  return {
    draft: { ...draft, issued, due: addDays(issued, contract.netDays) },
    months: months.map(({ month }) => month),
  };
}

/** Gives the invoice its number, posts its entry and saves its lines. */
async function issue(
  client: Client,
  record: ContractRecord,
  billingDate: IsoDate,
  { draft, months }: Prepared,
): Promise<string> {
  const { contract } = record;
  const order = record.needsPurchaseOrder
    ? findPurchaseOrder(await listPurchaseOrders(client, contract.id), draft)
    : undefined;
  const number = `INV-${await nextNumber(client, "invoice")}`;
  await client.query(
    `insert into company.invoices (number, customer_id, issued, due, amount, source_system,
       source_id, contract_id, billing_date, credit_used, purchase_order)
     values ($1, $2, $3, $4, $5, 'billing', $1, $6, $7, $8, $9)`,
    [
      number,
      record.customerId,
      draft.issued,
      draft.due,
      draft.total,
      contract.id,
      billingDate,
      draft.creditUsed,
      order?.number ?? null,
    ],
  );
  await client.query(
    `insert into company.invoice_lines (invoice_number, line_number, kind, amount, charge)
     select $1, position, charge ->> 'kind', (charge ->> 'amount')::bigint, charge
     from jsonb_array_elements($2::jsonb) with ordinality as c (charge, position)`,
    [number, JSON.stringify(draft.charges)],
  );
  await client.query(
    `update company.usage_months set invoice_number = $1
     where contract_id = $2 and month = any ($3::date[])`,
    [number, contract.id, months],
  );
  await client.query(
    `insert into company.late_charges (late_invoice, through, amount, billed_on)
     select charge ->> 'lineId', $2, (charge ->> 'amount')::bigint, $1
     from jsonb_array_elements($3::jsonb) as charge where charge ->> 'kind' = 'late charge'`,
    [number, draft.issued, JSON.stringify(draft.charges)],
  );
  const balances = (await contractBalances(client, contract.id)).get(contract.id) ?? NO_BALANCES;
  await postEntry(
    client,
    { ...invoiceEntry(draft, balances.contractAsset), description: `Issue ${number}` },
    { type: "invoice", id: number, contractId: contract.id },
  );
  return number;
}

/**
 * Prepares the invoices for one day. Fixed fees and ordinary usage are issued
 * at once. The others wait for a person, unless this is the starting history.
 */
export async function runBilling(
  client: Client,
  records: readonly ContractRecord[],
  today: IsoDate,
  isHistory: boolean,
): Promise<{ issued: number; inReview: number }> {
  const result = { issued: 0, inReview: 0 };
  for (const record of records) {
    const { contract } = record;
    // After the contract has ended, the first of the month bills the last usage and any interest.
    const isFinal = contract.end < today && today === monthStart(today);
    if (!periodStarting(contract, today) && !isFinal) continue;
    const prepared = await prepareDraft(client, contract, today);
    const { draft } = prepared;
    if (draft.total === 0) continue;
    const review = isHistory ? null : await findReview(client, record, draft);
    if (review) {
      await client.query(
        `insert into company.invoice_drafts (contract_id, billing_date, reason, detail, document)
         values ($1, $2, $3, $4, $5)`,
        [contract.id, today, review.reason, review.detail, JSON.stringify(draft)],
      );
      result.inReview++;
    } else {
      await issue(client, record, today, prepared);
      result.issued++;
    }
  }
  return result;
}

/**
 * Brings a new contract up to date if it began before today. A closed month does not
 * change, so what the contract earned in it is recorded today. The usage before today
 * was never metered, so it is not billed.
 */
export async function catchUpContract(client: Client, record: ContractRecord): Promise<void> {
  const { contract } = record;
  const today = await getToday(client);
  const through = recordedThrough(today);
  if (contract.start <= through) {
    const entry = revenueEntry({
      date: today,
      description: `Earned before it was confirmed, ${contract.id}`,
      fixed: earnedThrough(contract, through),
      usage: 0,
      deferred: 0,
    });
    if (entry) {
      await postEntry(client, entry, {
        type: "revenue",
        id: `${contract.id} start`,
        contractId: contract.id,
      });
    }
  }
  for (const { start } of billingPeriods(contract)) {
    if (start > today) break;
    const prepared = await prepareDraft(client, contract, start, today);
    if (prepared.draft.total > 0) await issue(client, record, start, prepared);
  }
}

/** Gives the last date through which revenue is recorded. */
export function recordedThrough(today: IsoDate): IsoDate {
  return monthEnd(today) === today ? today : addDays(monthStart(today), -1);
}

/** On the last day of a month, records what each contract earned in the month. */
export async function recognizeMonth(
  client: Client,
  records: readonly ContractRecord[],
  today: IsoDate,
): Promise<void> {
  const month = monthStart(today);
  const active = records.filter(({ contract }) => contract.start <= today && contract.end >= month);
  const balances = await contractBalances(client);
  const { rows } = await client.query(
    `select contract_id, line_id, sum(quantity)::bigint as quantity from company.usage_events
     where day between $1 and $2 and not excluded group by contract_id, line_id`,
    [month, today],
  );
  for (const { contract } of active) {
    let usage = 0;
    for (const line of contract.usage) {
      const row = rows.find((r) => r.contract_id === contract.id && r.line_id === line.id);
      const quantity = row?.quantity ?? 0;
      const { amount } = usageCharge(contract, line, month, quantity);
      await client.query(
        `insert into company.usage_months (contract_id, line_id, month, quantity, amount)
         values ($1, $2, $3, $4, $5)`,
        [contract.id, line.id, month, quantity, amount],
      );
      usage += amount;
    }
    const entry = revenueEntry({
      date: today,
      description: `Earned in ${month.slice(0, 7)}, ${contract.id}`,
      fixed: earnedIn(contract, month, today),
      usage,
      deferred: (balances.get(contract.id) ?? NO_BALANCES).deferred,
    });
    if (entry) {
      await postEntry(client, entry, {
        type: "revenue",
        id: `${contract.id} ${month}`,
        contractId: contract.id,
      });
    }
  }
}

/** The share of an open invoice that the company expects to lose, by days late. An assumption. */
const EXPECTED_LOSS = [
  { days: 90, percent: 50 },
  { days: 60, percent: 15 },
  { days: 30, percent: 5 },
  { days: 0, percent: 1 },
];

/** On the last day of a month, brings the allowance to the expected loss on late invoices. */
export async function estimateLosses(client: Client, today: IsoDate): Promise<void> {
  const { rows } = await client.query(
    `select $1::date - due as days, balance from company.invoice_balances
     where balance > 0 and due < $1`,
    [today],
  );
  const target = sum(
    (rows as { days: number; balance: Cents }[]).map(({ days, balance }) => {
      const { percent } = EXPECTED_LOSS.find((step) => days > step.days) ?? { percent: 0 };
      return Math.round((balance * percent) / 100);
    }),
  );
  const held = await client.query(
    `select coalesce(sum(credit - debit), 0)::bigint as amount
     from company.entry_lines where account = 'allowance'`,
  );
  const change = target - held.rows[0].amount;
  if (change === 0) return;
  const [up, down] =
    change > 0 ? (["badDebt", "allowance"] as const) : (["allowance", "badDebt"] as const);
  await postEntry(
    client,
    {
      date: today,
      description: `Expected losses at ${formatDate(today, { year: true })}`,
      lines: [debit(up, Math.abs(change)), credit(down, Math.abs(change))],
    },
    { type: "allowance", id: today },
  );
}

export interface UsageDay {
  day: IsoDate;
  quantity: number;
  excluded: number;
  /** The day is far above the others in its month. */
  isUnusual: boolean;
}

/** Lists each day of usage in a month. A day over three times the middle day is unusual. */
export async function listUsageDays(
  db: Db,
  contractId: string,
  month: IsoDate,
): Promise<UsageDay[]> {
  const { rows } = await db.query(
    `select day, coalesce(sum(quantity) filter (where not excluded), 0)::bigint as quantity,
       coalesce(sum(quantity) filter (where excluded), 0)::bigint as excluded
     from company.usage_events where contract_id = $1 and day between $2 and $3
     group by day order by day`,
    [contractId, monthStart(month), monthEnd(month)],
  );
  const sorted = rows.map((row) => row.quantity as number).sort((a, b) => a - b);
  const middle = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return rows.map((row) => ({ ...row, isUnusual: row.quantity > middle * 3 }));
}

export interface SavedDraft {
  id: string;
  contractId: string;
  billingDate: IsoDate;
  reason: Review["reason"];
  detail: string;
  draft: InvoiceDraft;
  invoiceNumber: string | null;
}

const DRAFT_COLUMNS = `id, contract_id as "contractId", billing_date as "billingDate", reason, detail,
  document as draft, invoice_number as "invoiceNumber"`;

export async function getDraft(db: Db, id: string): Promise<SavedDraft | null> {
  const { rows } = await db.query(
    `select ${DRAFT_COLUMNS} from company.invoice_drafts where id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Lists the invoices that wait for a person, oldest first. */
export async function listDrafts(db: Db): Promise<SavedDraft[]> {
  const { rows } = await db.query(
    `select ${DRAFT_COLUMNS} from company.invoice_drafts
     where invoice_number is null order by billing_date, contract_id`,
  );
  return rows;
}

const OWNER_ONLY = "Only an account owner can decide this.";
const TAKEN = "Someone else decided this first. Load the page again to see the result.";

/** Takes the lock and gives a draft that still waits, with its contract. */
async function openDraft(client: Client, id: string) {
  await lockCompany(client);
  const saved = await getDraft(client, id);
  if (!saved || saved.invoiceNumber) return null;
  const [record] = await listContracts(client, saved.contractId);
  if (!record) throw new Error("The contract does not exist.");
  return { saved, record };
}

/** Issues an invoice that waited for a review. It gets today's date and its number now. */
export async function approveInvoice(
  client: Client,
  input: { draftId: string; actor: Actor },
): Promise<DecisionResult & { invoiceNumber?: string }> {
  if (input.actor.role !== "account_owner") return { ok: false, reason: OWNER_ONLY };
  const found = await openDraft(client, input.draftId);
  if (!found) return { ok: false, reason: TAKEN };
  const { record, saved } = found;
  const today = await getToday(client);
  const prepared = await prepareDraft(client, record.contract, saved.billingDate, today);
  if (record.needsPurchaseOrder) {
    const review = await findReview(client, record, prepared.draft);
    if (review?.reason === "purchase order") return { ok: false, reason: review.detail };
  }
  const number = await issue(client, record, saved.billingDate, prepared);
  await client.query("update company.invoice_drafts set invoice_number = $2 where id = $1", [
    saved.id,
    number,
  ]);
  await recordAudit(client, {
    actor: input.actor,
    action: "approved an invoice",
    subject: number,
    detail: { contract: record.id, reason: saved.reason },
  });
  return { ok: true, invoiceNumber: number };
}

/**
 * Leaves out the usage of one unusual day. The events stay on record. The month
 * was accrued already, so the difference is posted as a correction.
 */
export async function excludeUsage(
  client: Client,
  input: { draftId: string; day: IsoDate; actor: Actor },
): Promise<DecisionResult> {
  if (input.actor.role !== "account_owner") return { ok: false, reason: OWNER_ONLY };
  const found = await openDraft(client, input.draftId);
  if (!found) return { ok: false, reason: TAKEN };
  const { record, saved } = found;
  const { contract } = record;
  const month = monthStart(input.day);
  const before = (await listUsageMonths(client, contract.id, "not billed")).find(
    (usage) => usage.month === month,
  );
  const days = await listUsageDays(client, contract.id, month);
  const line = contract.usage.find((l) => l.id === before?.lineId);
  if (!before || !line || !days.some((day) => day.day === input.day && day.isUnusual)) {
    return { ok: false, reason: "Only an unusual day in this invoice can be left out." };
  }
  // The largest event of the day is the meter error. The ordinary reading stays.
  await client.query(
    `update company.usage_events set excluded = true where event_id = (
       select event_id from company.usage_events
       where contract_id = $1 and day = $2 and not excluded order by quantity desc limit 1)`,
    [contract.id, input.day],
  );
  const after = await listUsageDays(client, contract.id, month);
  const quantity = sum(after.map((day) => day.quantity));
  const { amount } = usageCharge(contract, line, month, quantity);
  await client.query(
    `update company.usage_months set quantity = $4, amount = $5
     where contract_id = $1 and line_id = $2 and month = $3`,
    [contract.id, line.id, month, quantity, amount],
  );
  const change = before.amount - amount;
  if (change > 0) {
    const today = await getToday(client);
    await postEntry(
      client,
      {
        date: today,
        description: `Correct ${month.slice(0, 7)} usage, ${contract.id}`,
        lines: [
          debit("usageRevenue", change, `Meter error on ${formatDate(input.day)}`),
          credit("unbilled", change, `${formatCount(before.quantity - quantity)} API calls`),
        ],
      },
      { type: "usage correction", id: `${contract.id} ${input.day}`, contractId: contract.id },
    );
  }
  const { draft } = await prepareDraft(client, contract, saved.billingDate);
  await client.query("update company.invoice_drafts set document = $2, detail = $3 where id = $1", [
    saved.id,
    JSON.stringify(draft),
    `The usage of ${formatDate(input.day)} was corrected. The invoice is calculated again.`,
  ]);
  await recordAudit(client, {
    actor: input.actor,
    action: "left out a meter error",
    subject: contract.id,
    detail: { day: input.day, change },
  });
  return { ok: true };
}

/** The size of a new order: a year at the recent average, rounded up to a thousand dollars. */
export async function suggestedOrder(db: Db, contractId: string, draft: InvoiceDraft) {
  const { rows } = await db.query(
    `select amount from company.invoices where contract_id = $1 order by issued desc limit 3`,
    [contractId],
  );
  const amounts = [draft.total, ...rows.map((row) => row.amount as Cents)];
  return Math.ceil(((sum(amounts) / amounts.length) * 12) / 100_000) * 100_000;
}

/** Records a new purchase order from the customer. The visitor cannot type its value. */
export async function addPurchaseOrder(
  client: Client,
  input: { draftId: string; actor: Actor },
): Promise<DecisionResult> {
  if (input.actor.role !== "account_owner") return { ok: false, reason: OWNER_ONLY };
  const found = await openDraft(client, input.draftId);
  if (!found) return { ok: false, reason: TAKEN };
  const { record, saved } = found;
  const today = await getToday(client);
  const orders = await listPurchaseOrders(client, record.id);
  if (findPurchaseOrder(orders, { ...saved.draft, issued: today })) {
    return { ok: false, reason: "An order can already pay this invoice. Approve it." };
  }
  const number = `PO-${await nextNumber(client, "purchase order")}`;
  await client.query("insert into company.purchase_orders values ($1, $2, $3, $4, $5)", [
    number,
    record.id,
    await suggestedOrder(client, record.id, saved.draft),
    today,
    addDays(addMonths(today, 12), -1),
  ]);
  await recordAudit(client, {
    actor: input.actor,
    action: "recorded a purchase order",
    subject: number,
    detail: { contract: record.id },
  });
  return { ok: true };
}
