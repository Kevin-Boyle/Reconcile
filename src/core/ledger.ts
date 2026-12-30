import type { InvoiceDraft } from "./billing";
import type { IsoDate } from "./dates";
import { type Cents, sum } from "./money";

export const ACCOUNTS = {
  cash: { number: "1000", name: "Cash", type: "asset" },
  clearing: { number: "1050", name: "Payment clearing", type: "asset" },
  receivable: { number: "1200", name: "Accounts receivable", type: "asset" },
  unbilled: { number: "1210", name: "Unbilled receivable", type: "asset" },
  contractAsset: { number: "1220", name: "Contract asset", type: "asset" },
  allowance: { number: "1290", name: "Allowance for doubtful accounts", type: "asset" },
  payable: { number: "2000", name: "Accounts payable", type: "liability" },
  received: { number: "2050", name: "Received, not billed", type: "liability" },
  unapplied: { number: "2100", name: "Unapplied cash", type: "liability" },
  deferred: { number: "2400", name: "Deferred revenue", type: "liability" },
  revenue: { number: "4000", name: "Subscription revenue", type: "income" },
  usageRevenue: { number: "4010", name: "Usage revenue", type: "income" },
  serviceRevenue: { number: "4020", name: "Service revenue", type: "income" },
  promoCredits: { number: "4090", name: "Promotional credits", type: "income" },
  lateCharges: { number: "4200", name: "Late charge income", type: "income" },
  hosting: { number: "5000", name: "Hosting", type: "expense" },
  contractors: { number: "6000", name: "Contract engineers", type: "expense" },
  rent: { number: "6010", name: "Office rent", type: "expense" },
  equipment: { number: "6020", name: "Office equipment", type: "expense" },
  processingFees: { number: "6100", name: "Processing fees", type: "expense" },
  badDebt: { number: "6200", name: "Bad debt expense", type: "expense" },
} as const;

export type AccountKey = keyof typeof ACCOUNTS;

/** One side of an entry. Exactly one of debit and credit is more than zero. */
export interface EntryLine {
  account: AccountKey;
  debit: Cents;
  credit: Cents;
  note?: string;
}

export interface Entry {
  date: IsoDate;
  description: string;
  lines: EntryLine[];
}

export const debit = (account: AccountKey, amount: Cents, note?: string): EntryLine => ({
  account,
  debit: amount,
  credit: 0,
  note,
});

export const credit = (account: AccountKey, amount: Cents, note?: string): EntryLine => ({
  account,
  debit: 0,
  credit: amount,
  note,
});

export function entryTotals(entry: Pick<Entry, "lines">): { debit: Cents; credit: Cents } {
  return {
    debit: sum(entry.lines.map((line) => line.debit)),
    credit: sum(entry.lines.map((line) => line.credit)),
  };
}

/** Throws an error if an entry must not be posted. The database makes the same checks. */
export function assertPostable(entry: Entry): Entry {
  if (entry.lines.length < 2) throw new Error("An entry needs at least two lines.");
  for (const line of entry.lines) {
    const amounts = [line.debit, line.credit];
    if (!amounts.every((a) => Number.isSafeInteger(a) && a >= 0)) {
      throw new Error("Amounts must be whole cents and must not be negative.");
    }
    if (amounts.filter((a) => a > 0).length !== 1) {
      throw new Error("Each line must have either a debit or a credit.");
    }
  }
  const totals = entryTotals(entry);
  if (totals.debit !== totals.credit) throw new Error("Debits and credits are not equal.");
  return entry;
}

export interface OpenInvoice {
  number: string;
  issued: IsoDate;
  due: IsoDate;
  balance: Cents;
}

/** Applies money that is already in unapplied cash to one or more invoices. */
export function applyPaymentEntry(
  date: IsoDate,
  source: string,
  applications: readonly { invoice: string; amount: Cents }[],
  /** The part of the invoices that the bank kept. */
  fee: Cents = 0,
): Entry {
  return assertPostable({
    date,
    description: `Apply ${source} to ${applications.map((a) => a.invoice).join(", ")}`,
    lines: [
      debit("unapplied", sum(applications.map((a) => a.amount)) - fee, source),
      ...(fee > 0 ? [debit("processingFees", fee, "Taken by the bank")] : []),
      ...applications.map((a) => credit("receivable", a.amount, a.invoice)),
    ],
  });
}

/**
 * Records what a contract earned in a month. Fixed fees use up deferred revenue
 * first. The rest was earned before it was billed, so it is a contract asset.
 * Usage was earned in the month and is billed later. The result is null if
 * nothing was earned.
 */
export function revenueEntry(input: {
  date: IsoDate;
  description: string;
  fixed: Cents;
  usage: Cents;
  deferred: Cents;
}): Entry | null {
  const fromDeferred = Math.min(Math.max(input.deferred, 0), input.fixed);
  const lines = [
    debit("deferred", fromDeferred, "Billed earlier"),
    debit("contractAsset", input.fixed - fromDeferred, "Not billed yet"),
    debit("unbilled", input.usage, "Usage to bill next month"),
    credit("revenue", input.fixed),
    credit("usageRevenue", input.usage),
  ].filter((line) => line.debit !== 0 || line.credit !== 0);
  if (lines.length === 0) return null;
  return assertPostable({ date: input.date, description: input.description, lines });
}

/**
 * Records an issued invoice. Fixed fees first clear the contract asset, which
 * holds revenue earned before it was billed. The rest is deferred revenue.
 * The usage was accrued at month end, so its charge clears that balance.
 */
export function invoiceEntry(invoice: InvoiceDraft, contractAsset: Cents): Entry {
  const total = (kind: string) =>
    sum(invoice.charges.filter((c) => c.kind === kind).map((c) => c.amount));
  const fixed = total("recurring");
  const usage = total("usage");
  const clearsAsset = Math.min(Math.max(contractAsset, 0), fixed);
  const lines = [
    debit("receivable", invoice.total),
    debit("promoCredits", invoice.creditUsed),
    credit("contractAsset", clearsAsset, "Earned before it was billed"),
    credit("deferred", fixed - clearsAsset, "Billed before it is earned"),
    credit("unbilled", usage, "Usage accrued last month"),
    credit("lateCharges", total("late charge"), "Interest on late invoices"),
  ].filter((line) => line.debit !== 0 || line.credit !== 0);
  return assertPostable({ date: invoice.issued, description: "Invoice issued", lines });
}
