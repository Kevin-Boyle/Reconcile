import { addDays, daysBetween, type IsoDate } from "./dates";
import { type Cents, divideRounded, sum } from "./money";

export interface LateChargeTerms {
  /** The yearly rate in hundredths of a percent. For example, 18% is 1800. */
  annualRateBps: number;
  graceDays: number;
}

export interface LateChargePart {
  from: IsoDate;
  to: IsoDate;
  balance: Cents;
  days: number;
  amount: Cents;
}

/**
 * Calculates simple daily interest on an unpaid invoice. The day a payment
 * arrives counts as a late day. If the balance is paid within the grace period,
 * nothing is charged. After the grace period, interest counts from the day
 * after the due date. Interest is never charged on earlier interest.
 */
export function lateCharge(
  invoice: { amount: Cents; due: IsoDate },
  payments: readonly { date: IsoDate; amount: Cents }[],
  asOf: IsoDate,
  terms: LateChargeTerms | null,
): { total: Cents; parts: LateChargePart[] } {
  if (!terms) return { total: 0, parts: [] };
  const received = [...payments]
    .filter((payment) => payment.date <= asOf)
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  const graceEnd = addDays(invoice.due, terms.graceDays);
  const paidInGrace = sum(received.filter((p) => p.date <= graceEnd).map((p) => p.amount));
  if (asOf <= graceEnd || paidInGrace >= invoice.amount) return { total: 0, parts: [] };

  const parts: LateChargePart[] = [];
  let from = invoice.due;
  let balance = invoice.amount;
  const close = (to: IsoDate) => {
    const days = daysBetween(from, to);
    if (days <= 0 || balance <= 0) return;
    const numerator = BigInt(balance) * BigInt(terms.annualRateBps) * BigInt(days);
    const amount = Number(divideRounded(numerator, 10_000n * 365n));
    parts.push({ from, to, balance, days, amount });
    from = to;
  };
  for (const payment of received) {
    if (payment.date > invoice.due) close(payment.date);
    balance -= payment.amount;
  }
  close(asOf);
  return { total: sum(parts.map((part) => part.amount)), parts };
}
