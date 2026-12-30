import { ACCOUNTS, type AccountKey } from "./ledger";
import { type Cents, formatWhole, sum } from "./money";

/** Debits less credits for each account. An account with no entries is absent. */
export type Balances = Partial<Record<AccountKey, Cents>>;

const KEYS = Object.keys(ACCOUNTS) as AccountKey[];
const DEBIT_TYPES: string[] = ["asset", "expense"];

/** Gives a balance the sign that people expect. Income and liabilities are credits. */
export function natural(account: AccountKey, balance: Cents): Cents {
  // Adding 0 turns a negative zero into zero.
  return (DEBIT_TYPES.includes(ACCOUNTS[account].type) ? balance : -balance) + 0;
}

export interface StatementLine {
  account: AccountKey;
  amounts: Cents[];
}

/** Puts periods side by side, for the accounts of one type that have an amount. */
export function statementLines(type: string, periods: readonly Balances[]): StatementLine[] {
  return KEYS.filter((key) => ACCOUNTS[key].type === type)
    .map((account) => ({
      account,
      amounts: periods.map((period) => natural(account, period[account] ?? 0)),
    }))
    .filter(({ amounts }) => amounts.some((amount) => amount !== 0));
}

export const totalOf = (lines: readonly StatementLine[], period: number): Cents =>
  sum(lines.map((line) => line.amounts[period] ?? 0));

/** What the company earned less what it spent. */
export function netIncome(period: Balances): Cents {
  const income = statementLines("income", [period]);
  return totalOf(income, 0) - totalOf(statementLines("expense", [period]), 0);
}

/** One cause of a movement, such as a customer or a kind of entry. */
export interface Driver {
  label: string;
  change: Cents;
}

export interface Movement {
  account: AccountKey;
  before: Cents;
  after: Cents;
  /** Null if there was nothing before. */
  percent: number | null;
  /** The largest changes come first. */
  drivers: Driver[];
}

/** A change needs an explanation above both limits. These are assumptions for the demo. */
export const MOVEMENT_LIMITS = { amount: 100_000, percent: 10 };

/** Finds the accounts that moved a lot. Income and expenses compare two months. The others compare two balances. */
export function findMovements(
  accounts: readonly { account: AccountKey; before: Cents; after: Cents; drivers: Driver[] }[],
): Movement[] {
  return accounts
    .flatMap((item): Movement[] => {
      const change = item.after - item.before;
      const share = item.before === 0 ? null : (change / Math.abs(item.before)) * 100;
      if (Math.abs(change) < MOVEMENT_LIMITS.amount) return [];
      if (share !== null && Math.abs(share) < MOVEMENT_LIMITS.percent) return [];
      const drivers = item.drivers
        .filter((driver) => driver.change !== 0)
        .sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.label.localeCompare(b.label))
        .slice(0, 3);
      return [{ ...item, percent: share === null ? null : Math.round(share), drivers }];
    })
    .sort((a, b) => KEYS.indexOf(a.account) - KEYS.indexOf(b.account));
}

export interface Explanation {
  account: AccountKey;
  text: string;
}

const upOrDown = (change: Cents) =>
  `${change > 0 ? "up" : "down"} ${formatWhole(Math.abs(change))}`;

/** States the facts of a movement. It is used when no model is available. */
export function describeMovement(movement: Movement): string {
  const { account, after, before, drivers, percent } = movement;
  const change = after - before;
  const first =
    `${ACCOUNTS[account].name} ${change > 0 ? "rose" : "fell"} by ${formatWhole(Math.abs(change))}` +
    `${percent === null ? "" : ` (${Math.abs(percent)}%)`}, from ${formatWhole(before)} to ${formatWhole(after)}.`;
  if (drivers.length === 0) return first;
  const list = drivers.map((driver) => `${driver.label}, ${upOrDown(driver.change)}`).join("; ");
  return `${first} Largest ${drivers.length === 1 ? "cause" : "causes"}: ${list}.`;
}

const numbersIn = (text: string) =>
  (text.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Finds what is wrong with explanations. Each number in them must come from the facts. */
export function checkExplanations(
  explanations: readonly Explanation[],
  movements: readonly Movement[],
): string[] {
  const problems: string[] = [];
  for (const movement of movements) {
    const { account, after, before, drivers } = movement;
    const { name, number } = ACCOUNTS[account];
    const found = explanations.filter((item) => item.account === account);
    const [item] = found;
    if (!item || found.length > 1) {
      problems.push(`${name} needs one explanation.`);
      continue;
    }
    if (item.text.trim().length === 0 || item.text.length > 500) {
      problems.push(`The explanation of ${name} must have 1 to 500 letters.`);
    }
    const amounts = [before, after, after - before, ...drivers.map((driver) => driver.change)];
    const known = new Set([
      ...amounts.flatMap((cents) => [Math.abs(cents) / 100, Math.round(Math.abs(cents) / 100)]),
      Math.abs(movement.percent ?? 0),
      Number(number),
      // A customer's name can hold a number.
      ...drivers.flatMap((driver) => numbersIn(driver.label)),
    ]);
    for (const value of numbersIn(item.text)) {
      if (!known.has(value)) problems.push(`${name}: ${value} is not in the facts.`);
    }
  }
  const expected = new Set(movements.map((movement) => movement.account));
  if (explanations.some((item) => !expected.has(item.account))) {
    problems.push("There is an explanation for an account that did not move.");
  }
  return problems;
}

/** The three parts of a balance sheet. Assets equal the other two together. */
export function balanceOf(balances: Balances): {
  assets: Cents;
  liabilities: Cents;
  /** All income less all expenses since the company began. It has no other equity. */
  earnings: Cents;
} {
  return {
    assets: totalOf(statementLines("asset", [balances]), 0),
    liabilities: totalOf(statementLines("liability", [balances]), 0),
    earnings: netIncome(balances),
  };
}
