import { totalContractValue } from "./billing";
import type { Contract, RecurringLine } from "./contract";
import { daysInclusive, type IsoDate } from "./dates";
import { type Cents, extend, prorate, sum } from "./money";

function lineArr(line: RecurringLine, date: IsoDate): Cents {
  const segment = line.segments.find((s) => s.start <= date && date <= s.end);
  if (!segment || segment.reason === "temporary burst") return 0;
  return extend(segment.quantity, segment.unitPrice) * 12;
}

/** Calculates the monthly recurring price in force on a date, times 12. Usage is left out. */
export function arrOn(contract: Contract, date: IsoDate): Cents {
  return sum(contract.recurring.map((line) => lineArr(line, date)));
}

/** Lists each date on which ARR changes, with the new value. */
export function arrSteps(contract: Contract): { from: IsoDate; arr: Cents }[] {
  const starts = contract.recurring.flatMap((line) => line.segments.map((s) => s.start));
  const dates = [...new Set([contract.start, ...starts])].sort();
  return dates
    .map((from) => ({ from, arr: arrOn(contract, from) }))
    .filter((step, i, all) => i === 0 || step.arr !== all[i - 1]?.arr);
}

/** Finds the highest ARR that the customer has already agreed to from this date on. */
export function contractedArr(contract: Contract, date: IsoDate): Cents {
  const later = arrSteps(contract).filter((step) => step.from > date);
  return Math.max(arrOn(contract, date), ...later.map((step) => step.arr));
}

/** Calculates the contract value per year of the term. */
export function acv(contract: Contract): Cents {
  const days = daysInclusive(contract.start, contract.end);
  const value = totalContractValue(contract);
  return days <= 366 ? value : prorate(value, 365, days);
}
