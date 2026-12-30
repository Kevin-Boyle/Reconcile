import { type IsoDate, parts } from "@/core/dates";
import type { AccountKey } from "@/core/ledger";
import { type Cents, dollars } from "@/core/money";

/** The month from which the invented budget counts. */
const FROM = { year: 2026, month: 1 };
/** The month of the planned move to a larger office and a larger engineering team. */
const STEP = 6;

/** The budget of one account for month n, counted from 0. All of it is invented. */
const BUDGET: Partial<Record<AccountKey, (n: number) => number>> = {
  revenue: (n) => 104_000 + 3500 * n,
  usageRevenue: (n) => 11_000 + 900 * n,
  serviceRevenue: () => 8000,
  hosting: (n) => (n < STEP ? 14_200 : 17_000),
  contractors: (n) => (n < STEP ? 18_000 : 30_000),
  rent: (n) => (n < STEP ? 9200 : 9500),
  equipment: () => 1000,
  processingFees: () => 150,
};

export const BUDGET_ACCOUNTS = Object.keys(BUDGET) as AccountKey[];

/** Gives the budget of an account for a month. Income and expenses are both positive. */
export function budgetFor(account: AccountKey, month: IsoDate): Cents {
  const { year, month: number } = parts(month);
  const n = (year - FROM.year) * 12 + number - FROM.month;
  return n < 0 ? 0 : dollars(BUDGET[account]?.(n) ?? 0);
}
