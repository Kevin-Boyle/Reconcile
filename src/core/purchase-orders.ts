import { addMonths, type IsoDate, monthStart } from "./dates";
import { type Cents, sum } from "./money";

export interface PurchaseOrderForecast {
  remaining: Cents;
  averageMonthly: number;
  monthlyGrowth: number;
  /** The month in which each forecast reaches zero. Null means after the order ends. */
  runsOutAtAverage: IsoDate | null;
  runsOutAtGrowth: IsoDate | null;
}

/**
 * Forecasts when a purchase order runs out. One forecast uses the average of
 * the last three invoices. The other continues the growth rate from the first
 * invoice to the last. There must be one invoice for each month.
 */
export function forecastPurchaseOrder(input: {
  value: Cents;
  start: IsoDate;
  end: IsoDate;
  invoices: readonly Cents[];
}): PurchaseOrderForecast {
  const { invoices } = input;
  const first = invoices[0];
  const last = invoices.at(-1);
  if (first === undefined || last === undefined)
    throw new RangeError("No invoices to forecast from.");
  const remaining = input.value - sum(invoices);
  const recent = invoices.slice(-3);
  const averageMonthly = sum(recent) / recent.length;
  const monthlyGrowth =
    invoices.length > 1 && first > 0 ? (last / first) ** (1 / (invoices.length - 1)) - 1 : 0;

  const runsOut = (next: (previous: number) => number): IsoDate | null => {
    let left = remaining;
    let month = addMonths(monthStart(input.start), invoices.length);
    let amount = last;
    while (month <= input.end) {
      amount = next(amount);
      left -= amount;
      if (left <= 0) return month;
      month = addMonths(month, 1);
    }
    return null;
  };

  return {
    remaining,
    averageMonthly,
    monthlyGrowth,
    runsOutAtAverage: runsOut(() => averageMonthly),
    runsOutAtGrowth: runsOut((previous) => previous * (1 + monthlyGrowth)),
  };
}
