import { billingPeriods, recurringCharges } from "./billing";
import type { Contract, RecurringLine, Segment } from "./contract";
import { addDays, daysInclusive, type IsoDate, minDate } from "./dates";
import { type Cents, divideRounded, sum } from "./money";

/** A fixed amount that is earned evenly by day between two dates. */
export interface RevenueSchedule {
  lineId: string;
  quantity: number;
  start: IsoDate;
  end: IsoDate;
  total: Cents;
}

/**
 * Builds the revenue schedules for one line. Units that start on the same day
 * share a schedule. For example, 50 seats that rise to 80 give one schedule for
 * the first 50 and one for the added 30. A free period stays in its schedule,
 * so revenue is earned during the free months too.
 */
function lineSchedules(contract: Contract, line: RecurringLine): RevenueSchedule[] {
  const segments = [...line.segments].sort((a, b) => (a.start < b.start ? -1 : 1));
  const levels = [...new Set(segments.map((s) => s.quantity))].sort((a, b) => a - b);
  const schedules: RevenueSchedule[] = [];

  levels.forEach((level, i) => {
    const quantity = level - (levels[i - 1] ?? 0);
    if (quantity <= 0) return;
    let run: Segment[] = [];
    const finish = () => {
      const first = run[0];
      const last = run.at(-1);
      if (!first || !last) return;
      const band: Contract = {
        ...contract,
        recurring: [{ ...line, segments: run.map((s) => ({ ...s, quantity })) }],
      };
      const total = sum(
        billingPeriods(band).flatMap((p) => recurringCharges(band, p).map((c) => c.amount)),
      );
      schedules.push({ lineId: line.id, quantity, start: first.start, end: last.end, total });
      run = [];
    };
    for (const segment of segments) {
      const previous = run.at(-1);
      const touches = !previous || addDays(previous.end, 1) === segment.start;
      if (segment.quantity < level || !touches) finish();
      if (segment.quantity >= level) run.push(segment);
    }
    finish();
  });
  return schedules;
}

const cache = new WeakMap<Contract, RevenueSchedule[]>();

/** Builds the revenue schedules for a contract. Do not change a contract after this call. */
export function revenueSchedules(contract: Contract): RevenueSchedule[] {
  const saved = cache.get(contract);
  if (saved) return saved;
  const schedules = contract.recurring.flatMap((line) => lineSchedules(contract, line));
  cache.set(contract, schedules);
  return schedules;
}

/**
 * Calculates the fixed fees earned from the start of the contract through a
 * date. The exact amounts are added as fractions and rounded once. This keeps
 * the contract total correct to the cent on every date.
 */
export function earnedThrough(contract: Contract, date: IsoDate): Cents {
  let numerator = 0n;
  let denominator = 1n;
  for (const schedule of revenueSchedules(contract)) {
    if (date < schedule.start) continue;
    const days = daysInclusive(schedule.start, minDate(date, schedule.end));
    const allDays = BigInt(daysInclusive(schedule.start, schedule.end));
    numerator = numerator * allDays + BigInt(schedule.total) * BigInt(days) * denominator;
    denominator *= allDays;
  }
  return Number(divideRounded(numerator, denominator));
}

/** Calculates the fixed fees earned in a period. Rounding never adds or loses a cent over time. */
export function earnedIn(contract: Contract, start: IsoDate, end: IsoDate): Cents {
  return earnedThrough(contract, end) - earnedThrough(contract, addDays(start, -1));
}

/** Calculates the fixed fees on every invoice issued before a date. */
export function billedBefore(contract: Contract, date: IsoDate): Cents {
  return sum(
    billingPeriods(contract)
      .filter((period) => period.start < date)
      .flatMap((period) => recurringCharges(contract, period).map((charge) => charge.amount)),
  );
}

/**
 * Calculates fixed fees earned less fixed fees billed, just before a date.
 * A positive result is a contract asset. A negative result is deferred revenue.
 */
export function contractPosition(contract: Contract, before: IsoDate): Cents {
  return earnedThrough(contract, addDays(before, -1)) - billedBefore(contract, before);
}
