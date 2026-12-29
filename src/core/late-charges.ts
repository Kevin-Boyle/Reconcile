import type { Charge } from "./billing";
import { addDays, daysBetween, type IsoDate, maxDate } from "./dates";
import { type Cents, divideRounded, formatCents, sum } from "./money";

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
 * after the due date. Interest is never charged on earlier interest, and it
 * stops on an amount while the customer disputes it.
 */
export function lateCharge(
  invoice: { amount: Cents; due: IsoDate },
  payments: readonly { date: IsoDate; amount: Cents }[],
  asOf: IsoDate,
  terms: LateChargeTerms | null,
  disputes: readonly { opened: IsoDate; closed: IsoDate | null; amount: Cents }[] = [],
): { total: Cents; parts: LateChargePart[] } {
  if (!terms) return { total: 0, parts: [] };
  const received = payments.filter((payment) => payment.date <= asOf);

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
  const changes = [
    ...received,
    ...disputes.flatMap(({ opened, closed, amount }) => [
      { date: opened, amount },
      ...(closed ? [{ date: closed, amount: -amount }] : []),
    ]),
  ].filter((change) => change.date <= asOf);
  changes.sort((x, y) => x.date.localeCompare(y.date));
  for (const change of changes) {
    if (change.date > invoice.due) {
      close(change.date);
      from = change.date;
    }
    balance -= change.amount;
  }
  close(asOf);
  return { total: sum(parts.map((part) => part.amount)), parts };
}

/** Makes the invoice line for interest that is not billed yet. */
export function lateChargeLine(
  number: string,
  { total, parts }: { total: Cents; parts: LateChargePart[] },
  /** What was billed or waived so far, and the last day that it covers. */
  before: { amount: Cents; through: IsoDate | null },
  terms: LateChargeTerms,
): Charge | null {
  const first = parts[0];
  const last = parts.at(-1);
  if (!first || !last || total <= before.amount) return null;
  const rate = `${terms.annualRateBps / 100}%`;
  const working = parts.map(
    (part) =>
      `${formatCents(part.balance)} × ${rate} × ${part.days} ÷ 365 = ${formatCents(part.amount)}`,
  );
  return {
    lineId: number,
    kind: "late charge",
    description: `Late charge on ${number}`,
    period: { start: addDays(maxDate(first.from, before.through ?? first.from), 1), end: last.to },
    amount: total - before.amount,
    working:
      `${working.join(", plus ")}.` +
      (before.amount > 0
        ? ` ${formatCents(before.amount)} of this was billed or waived before.`
        : ""),
  };
}
