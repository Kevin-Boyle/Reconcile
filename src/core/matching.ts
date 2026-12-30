import type { OpenInvoice } from "./ledger";
import { type Cents, formatCents, sum } from "./money";

export const MAX_SET_SIZE = 5;

export interface Payment {
  amount: Cents;
  memo: string;
}

export type MatchResult =
  /** The rules found one answer, so code can apply it. */
  | { kind: "applied"; rule: "memo" | "exact" | "set"; invoices: string[] }
  /** More than one set of invoices adds up. An agent or a person must choose. */
  | { kind: "ambiguous"; sets: string[][] }
  /** The rules found nothing. The cash stays in unapplied cash. */
  | { kind: "none"; reason: string };

/** Finds every set of invoices, up to the size limit, that adds up to the amount. */
export function setsThatAddUp(
  invoices: readonly OpenInvoice[],
  amount: Cents,
  maxSize = MAX_SET_SIZE,
): string[][] {
  const sorted = byAge(invoices);
  const found: string[][] = [];
  const search = (from: number, left: Cents, chosen: string[]) => {
    if (left === 0 && chosen.length > 0) {
      found.push(chosen);
      return;
    }
    if (left < 0 || chosen.length === maxSize) return;
    for (let i = from; i < sorted.length; i++) {
      const invoice = sorted[i] as OpenInvoice;
      search(i + 1, left - invoice.balance, [...chosen, invoice.number]);
    }
  };
  search(0, amount, []);
  return found;
}

function byAge(invoices: readonly OpenInvoice[]): OpenInvoice[] {
  return [...invoices].sort((a, b) =>
    a.issued === b.issued ? (a.number < b.number ? -1 : 1) : a.issued < b.issued ? -1 : 1,
  );
}

/**
 * Matches one payment to the open invoices of one customer. The rules run in
 * this order: invoice numbers in the memo, one invoice for the exact amount,
 * then a set of invoices that adds up. A set is applied only if no other set
 * also adds up.
 */
export function matchPayment(payment: Payment, open: readonly OpenInvoice[]): MatchResult {
  const named = [...new Set(payment.memo.toUpperCase().match(/\bINV-\d+\b/g) ?? [])];
  if (named.length > 0) {
    const invoices = open.filter((invoice) => named.includes(invoice.number));
    if (invoices.length < named.length) {
      return { kind: "none", reason: "The memo names an invoice that is not open." };
    }
    if (sum(invoices.map((i) => i.balance)) === payment.amount) {
      return { kind: "applied", rule: "memo", invoices: byAge(invoices).map((i) => i.number) };
    }
    return { kind: "none", reason: "The amount differs from the invoices in the memo." };
  }

  const exact = byAge(open).find((invoice) => invoice.balance === payment.amount);
  if (exact) return { kind: "applied", rule: "exact", invoices: [exact.number] };

  const sets = setsThatAddUp(open, payment.amount);
  const only = sets[0];
  if (!only) return { kind: "none", reason: "No set of open invoices adds up to the amount." };
  return sets.length === 1
    ? { kind: "applied", rule: "set", invoices: only }
    : { kind: "ambiguous", sets };
}

/** The shortfall that can be accepted as a bank fee. */
export const BANK_FEE_LIMIT: Cents = 2500;

/**
 * Gives the bank fee that was taken from a payment. It is zero unless the memo
 * names the one invoice and the payment is short by no more than the limit.
 */
export function bankFee(payment: Payment, invoices: readonly OpenInvoice[]): Cents {
  const [only, ...rest] = invoices;
  if (!only || rest.length > 0 || !payment.memo.toUpperCase().includes(only.number)) return 0;
  const short = only.balance - payment.amount;
  return short > 0 && short <= BANK_FEE_LIMIT ? short : 0;
}

export interface Check {
  label: string;
  passed: boolean;
}

/** Checks a proposed match. The same checks run before review and again at approval. */
export function checkMatch(input: {
  amount: Cents;
  /** The memo is needed to accept a bank fee. Without it the amounts must be equal. */
  memo?: string;
  proposed: readonly string[];
  /** All open invoices for the customer that made the payment. */
  open: readonly OpenInvoice[];
  periodOpen: boolean;
}): Check[] {
  const found = input.open.filter((invoice) => input.proposed.includes(invoice.number));
  const fee = bankFee({ amount: input.amount, memo: input.memo ?? "" }, found);
  const unique = new Set(input.proposed).size === input.proposed.length;
  return [
    {
      label: "Every invoice is open and belongs to this customer",
      passed: unique && input.proposed.length > 0 && found.length === input.proposed.length,
    },
    {
      label:
        fee > 0
          ? `The invoice is ${formatCents(fee)} more than the payment, which can be a bank fee`
          : "The invoices add up to the payment",
      passed: sum(found.map((invoice) => invoice.balance)) === input.amount + fee,
    },
    { label: "The month is open for posting", passed: input.periodOpen },
  ];
}
