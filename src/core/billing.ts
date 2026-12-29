import {
  type Contract,
  contractMonthOf,
  contractMonths,
  coversWholeMonths,
  type Period,
  type RecurringLine,
  type Segment,
  type UsageLine,
} from "./contract";
import {
  addDays,
  daysInclusive,
  formatPeriod,
  type IsoDate,
  maxDate,
  minDate,
  monthEnd,
  monthStart,
} from "./dates";
import {
  type Cents,
  extend,
  formatCents,
  formatCount,
  formatUnitPrice,
  prorate,
  sum,
} from "./money";

export interface Charge {
  lineId: string;
  description: string;
  kind: "recurring" | "usage" | "credit" | "late charge";
  period: Period | null;
  amount: Cents;
  /** Shows how the amount was calculated, in words that a customer can check. */
  working: string;
  clause?: string;
}

export interface UsageSummary {
  lineId: string;
  /** Any date in the calendar month of the usage. */
  month: IsoDate;
  quantity: number;
}

export interface InvoiceDraft {
  contractId: string;
  customer: string;
  issued: IsoDate;
  due: IsoDate;
  charges: Charge[];
  total: Cents;
  creditUsed: Cents;
}

/** Lists the billing periods, limited to the contract dates. */
export function billingPeriods(contract: Contract): Period[] {
  if (contract.alignment === "anniversary") {
    return contractMonths(contract).map(({ start, end }) => ({
      start,
      end: minDate(end, contract.end),
    }));
  }
  const periods: Period[] = [];
  let start = contract.start;
  while (start <= contract.end) {
    const end = minDate(monthEnd(start), contract.end);
    periods.push({ start, end });
    start = addDays(end, 1);
  }
  return periods;
}

/** Finds the full length of the period that a partial charge is measured against. */
function fullPeriod(contract: Contract, date: IsoDate): Period {
  if (contract.alignment === "calendar") return { start: monthStart(date), end: monthEnd(date) };
  return contractMonthOf(contract, date);
}

function overlap(a: Period, b: Period): Period | null {
  const start = maxDate(a.start, b.start);
  const end = minDate(a.end, b.end);
  return start <= end ? { start, end } : null;
}

function chargeSegment(
  contract: Contract,
  line: RecurringLine,
  segment: Segment,
  period: Period,
): Charge | null {
  const covered = overlap(segment, period);
  if (!covered) return null;

  const monthly = extend(segment.quantity, segment.unitPrice);
  const full = fullPeriod(contract, covered.start);
  const days = daysInclusive(covered.start, covered.end);
  const fullDays = daysInclusive(full.start, full.end);
  const base = {
    lineId: line.id,
    kind: "recurring" as const,
    description: segment.quantity === 1 ? line.name : `${segment.quantity} ${line.name}`,
    period: covered,
    clause: segment.clause,
  };

  if (days === fullDays) {
    return { ...base, amount: monthly, working: `Full month at ${formatCents(monthly)}.` };
  }

  // A price that covers whole contract months must add up to whole months.
  // The last partial month is one month less the first partial month.
  const isLast = covered.end === segment.end && covered.start !== segment.start;
  if (isLast && coversWholeMonths(contract, segment)) {
    const firstFull = fullPeriod(contract, segment.start);
    const firstDays = daysInclusive(segment.start, firstFull.end);
    const firstFullDays = daysInclusive(firstFull.start, firstFull.end);
    const first = prorate(monthly, firstDays, firstFullDays);
    const restDays = firstFullDays - firstDays;
    return {
      ...base,
      amount: monthly - first,
      working:
        `${formatCents(monthly)} × ${restDays} ÷ ${firstFullDays}. ` +
        `This price began on ${formatPeriod(segment.start, segment.start)}, and that month was charged ` +
        `${firstDays} of ${firstFullDays} days. The last part charges the other ${restDays}.`,
    };
  }

  return {
    ...base,
    amount: prorate(monthly, days, fullDays),
    working: `${formatCents(monthly)} × ${days} ÷ ${fullDays}.`,
  };
}

/** Calculates the fixed charges for one billing period. Free periods give no charge. */
export function recurringCharges(contract: Contract, period: Period): Charge[] {
  return contract.recurring.flatMap((line) =>
    line.segments
      .map((segment) => chargeSegment(contract, line, segment, period))
      .filter((charge): charge is Charge => charge !== null && charge.amount !== 0),
  );
}

/** Calculates the usage charge for one calendar month. */
export function usageCharge(
  contract: Contract,
  line: UsageLine,
  month: IsoDate,
  quantity: number,
): Charge {
  const full = { start: monthStart(month), end: monthEnd(month) };
  const covered = overlap(contract, full);
  if (!covered) throw new RangeError(`${month} is outside the contract.`);
  const days = daysInclusive(covered.start, covered.end);
  const fullDays = daysInclusive(full.start, full.end);
  const allowance = Math.round((line.allowance * days) / fullDays);
  const over = Math.max(0, quantity - allowance);
  return {
    lineId: line.id,
    kind: "usage",
    description: line.name,
    period: covered,
    amount: extend(over, line.overagePrice),
    working:
      `${formatCount(quantity)} used less ${formatCount(allowance)} included ` +
      `leaves ${formatCount(over)}, ` +
      `at ${formatUnitPrice(line.overagePrice)} each.`,
    clause: line.clause,
  };
}

/**
 * Prepares the invoice for one billing period. Fixed fees are billed in
 * advance. Usage is billed after its month ends.
 */
export function draftInvoice(
  contract: Contract,
  issued: IsoDate,
  usage: readonly UsageSummary[],
  creditBalance: Cents,
): InvoiceDraft {
  const period = billingPeriods(contract).find((p) => p.start === issued);
  const charges = period ? recurringCharges(contract, period) : [];
  for (const summary of usage) {
    if (monthEnd(summary.month) >= issued) {
      throw new RangeError("Usage can be billed only after its month ends.");
    }
    const line = contract.usage.find((l) => l.id === summary.lineId);
    if (!line) throw new RangeError(`Unknown usage line: ${summary.lineId}`);
    const charge = usageCharge(contract, line, summary.month, summary.quantity);
    if (charge.amount !== 0) charges.push(charge);
  }
  const subtotal = sum(charges.map((charge) => charge.amount));
  const creditUsed = Math.min(creditBalance, subtotal);
  if (creditUsed > 0) {
    charges.push({
      lineId: "promo-credit",
      kind: "credit",
      description: "Promotional credit",
      period: null,
      amount: -creditUsed,
      working: `Uses ${formatCents(creditUsed)} of a ${formatCents(creditBalance)} balance.`,
    });
  }
  return {
    contractId: contract.id,
    customer: contract.customer,
    issued,
    due: addDays(issued, contract.netDays),
    charges,
    total: subtotal - creditUsed,
    creditUsed,
  };
}

/** Adds up every fixed fee over the full contract. */
export function totalContractValue(contract: Contract): Cents {
  return sum(
    billingPeriods(contract).flatMap((period) =>
      recurringCharges(contract, period).map((charge) => charge.amount),
    ),
  );
}
