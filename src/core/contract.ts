import { addDays, addMonths, type IsoDate, parts } from "./dates";
import type { LateChargeTerms } from "./late-charges";
import type { Cents, Micros } from "./money";

export type SegmentReason =
  | "standard"
  | "free period"
  | "promotional price"
  | "step-up"
  | "step-down"
  | "temporary burst"
  | "co-term";

/** One price for one line over one range of dates. Both dates are included. */
export interface Segment {
  start: IsoDate;
  end: IsoDate;
  quantity: number;
  /** The price of one unit for one month. */
  unitPrice: Micros;
  reason: SegmentReason;
  clause?: string;
}

export interface RecurringLine {
  id: string;
  name: string;
  segments: Segment[];
}

export interface UsageLine {
  id: string;
  name: string;
  /** Units included each month at no charge. */
  allowance: number;
  overagePrice: Micros;
  clause?: string;
}

export type Alignment = "calendar" | "anniversary";

export interface Contract {
  id: string;
  customer: string;
  start: IsoDate;
  end: IsoDate;
  alignment: Alignment;
  netDays: number;
  recurring: RecurringLine[];
  usage: UsageLine[];
  promoCredit: Cents;
  /** Without this clause, a late invoice earns no interest. */
  lateCharge?: LateChargeTerms;
  /** The first billing date that can use the credit. Without it, every invoice can. */
  promoCreditFrom?: IsoDate;
  /** The contract that this one continues. A renewal is a new contract, so the old one does not change. */
  renews?: string;
}

export interface Period {
  start: IsoDate;
  end: IsoDate;
}

/** Lists the contract months, counted from the contract's start day. */
export function contractMonths(contract: Pick<Contract, "start" | "end">): Period[] {
  const periods: Period[] = [];
  for (let n = 0; ; n++) {
    const start = addMonths(contract.start, n);
    if (start > contract.end) return periods;
    periods.push({ start, end: addDays(addMonths(contract.start, n + 1), -1) });
  }
}

/** Finds the contract month that a date is in. The first contract month is 0. */
export function contractMonthIndex(contract: Pick<Contract, "start">, date: IsoDate): number {
  const from = parts(contract.start);
  const to = parts(date);
  const index = (to.year - from.year) * 12 + (to.month - from.month);
  return addMonths(contract.start, index) <= date ? index : index - 1;
}

/** Finds the full contract month that a date is in. */
export function contractMonthOf(contract: Pick<Contract, "start">, date: IsoDate): Period {
  const index = contractMonthIndex(contract, date);
  return {
    start: addMonths(contract.start, index),
    end: addDays(addMonths(contract.start, index + 1), -1),
  };
}

/** Tells if a segment starts and ends on the edges of contract months. */
export function coversWholeMonths(
  contract: Pick<Contract, "start">,
  segment: Pick<Segment, "start" | "end">,
): boolean {
  return (
    contractMonthOf(contract, segment.start).start === segment.start &&
    contractMonthOf(contract, segment.end).end === segment.end
  );
}

/** Finds problems that make a contract impossible to bill. */
export function validateContract(contract: Contract): string[] {
  const problems: string[] = [];
  if (contract.end < contract.start) problems.push("The contract ends before it starts.");
  for (const line of contract.recurring) {
    const sorted = [...line.segments].sort((a, b) => (a.start < b.start ? -1 : 1));
    sorted.forEach((segment, i) => {
      if (segment.end < segment.start) {
        problems.push(`${line.name}: a segment ends before it starts.`);
      }
      if (segment.start < contract.start || segment.end > contract.end) {
        problems.push(`${line.name}: a segment is outside the contract dates.`);
      }
      const next = sorted[i + 1];
      if (next && next.start <= segment.end) problems.push(`${line.name}: two segments overlap.`);
    });
  }
  return problems;
}
