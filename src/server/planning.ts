import { natural } from "@/core/close";
import { addDays, addMonths, type IsoDate, monthEnd, monthStart } from "@/core/dates";
import {
  type Assumptions,
  buildForecast,
  type ForecastContract,
  type ForecastMonth,
  type Receipt,
  SIGNED_ONLY,
} from "@/core/forecast";
import { ACCOUNTS, type AccountKey } from "@/core/ledger";
import { type Cents, sum } from "@/core/money";
import { BUDGET_ACCOUNTS, budgetFor } from "@/demo/budget";
import { bankTotals } from "./bank";
import { recordedThrough } from "./billing";
import { listContracts, listPurchaseOrders } from "./contracts";
import type { Db } from "./db";

/** The forecast covers this many months, with the current one. */
export const FORECAST_MONTHS = 12;

/** Spending that takes cash. An expected loss on an invoice takes none. */
const CASH_COSTS: AccountKey[] = ["hosting", "contractors", "rent", "equipment", "processingFees"];

export interface ForecastInputs {
  contracts: ForecastContract[];
  open: Receipt[];
  cash: Cents;
  spending: Cents;
}

/** Reads what the forecast starts from: the contracts, the open invoices, the cash and the spending. */
export async function getForecastInputs(db: Db, today: IsoDate): Promise<ForecastInputs> {
  const records = await listContracts(db);
  const lastFull = monthStart(recordedThrough(today));
  const [habits, usage, invoices, unapplied, costs, bank] = await Promise.all([
    // How long each customer takes to pay, from the invoices that are paid.
    db.query(
      `select i.customer_id as id, round(avg(paid.on_date - i.issued))::int as days
       from company.invoice_balances i
       cross join lateral (select max(p.received) as on_date from company.applications a
                           join company.payments p on p.id = a.payment_id
                           where a.invoice_number = i.number) paid
       where i.balance = 0 and paid.on_date is not null group by i.customer_id`,
    ),
    // The usage charge of an average month, from the last three months of each customer.
    db.query(
      `select id, round(avg(amount))::bigint as amount from (
         select c.customer_id as id, m.amount,
           row_number() over (partition by c.customer_id order by m.month desc) as age
         from company.usage_months m join company.contracts c on c.id = m.contract_id) recent
       where age <= 3 group by id`,
    ),
    db.query(
      `select customer_id as id, issued, due, balance from company.invoice_balances
       where balance > 0 order by issued, number`,
    ),
    db.query(
      `select customer_id as id, sum(unapplied)::bigint as amount from company.payment_balances
       where unapplied > 0 and customer_id is not null group by customer_id`,
    ),
    db.query(
      `select coalesce(sum(l.debit - l.credit), 0)::bigint as amount
       from company.entry_lines l join company.entries e on e.id = l.entry_id
       where l.account = any ($1) and e.date between $2 and $3`,
      [CASH_COSTS, addMonths(lastFull, -2), monthEnd(lastFull)],
    ),
    bankTotals(db),
  ]);
  const daysToPay = new Map(habits.rows.map((row) => [row.id as number, row.days as number]));
  const usageOf = new Map(usage.rows.map((row) => [row.id as number, row.amount as Cents]));
  // Money that arrived and is not matched yet is in the cash already. It pays the oldest invoices.
  const waiting = new Map(unapplied.rows.map((row) => [row.id as number, row.amount as Cents]));
  const open: Receipt[] = [];
  for (const { balance, due, id, issued } of invoices.rows as {
    id: number;
    issued: IsoDate;
    due: IsoDate;
    balance: Cents;
  }[]) {
    const here = Math.min(balance, waiting.get(id) ?? 0);
    waiting.set(id, (waiting.get(id) ?? 0) - here);
    const days = daysToPay.get(id);
    if (balance > here) {
      open.push({ date: days === undefined ? due : addDays(issued, days), amount: balance - here });
    }
  }
  const contracts = await Promise.all(
    records.map(
      async ({ contract, customerId, id, needsPurchaseOrder }): Promise<ForecastContract> => {
        const orders = needsPurchaseOrder ? await listPurchaseOrders(db, id) : undefined;
        return {
          contract,
          usage: contract.usage.length > 0 ? (usageOf.get(customerId) ?? 0) : 0,
          daysToPay: Math.max(0, daysToPay.get(customerId) ?? contract.netDays),
          weight: 1,
          orders: orders?.map(({ ends, starts, used, value }) => ({
            starts,
            ends,
            left: value - used,
          })),
        };
      },
    ),
  );
  return {
    contracts,
    open,
    cash: bank.cash,
    spending: Math.round(costs.rows[0].amount / 3),
  };
}

export interface Forecast {
  /** Only what customers signed. */
  signed: ForecastMonth[];
  /** The same months with the assumptions. */
  assumed: ForecastMonth[];
}

export async function getForecast(
  db: Db,
  today: IsoDate,
  assumptions: Assumptions,
): Promise<Forecast> {
  const inputs = await getForecastInputs(db, today);
  const build = (using: Assumptions) =>
    buildForecast({ ...inputs, today, months: FORECAST_MONTHS, assumptions: using });
  return { signed: build(SIGNED_ONLY), assumed: build(assumptions) };
}

export interface BudgetLine {
  account: AccountKey;
  isIncome: boolean;
  month: { budget: Cents; actual: Cents };
  year: { budget: Cents; actual: Cents };
}

/** Compares the budget with the ledger, for the last full month and for its year so far. */
export async function getBudgetReport(
  db: Db,
  today: IsoDate,
): Promise<{ month: IsoDate; lines: BudgetLine[] }> {
  const month = monthStart(recordedThrough(today));
  const first = `${month.slice(0, 4)}-01-01`;
  const { rows } = await db.query(
    `select l.account, sum(l.debit - l.credit)::bigint as year,
       coalesce(sum(l.debit - l.credit) filter (where e.date >= $2), 0)::bigint as month
     from company.entry_lines l join company.entries e on e.id = l.entry_id
     where e.date between $1 and $3 and l.account = any ($4) group by l.account`,
    [first, month, monthEnd(month), BUDGET_ACCOUNTS],
  );
  const months: IsoDate[] = [];
  for (let m = first; m <= month; m = addMonths(m, 1)) months.push(m);
  return {
    month,
    lines: BUDGET_ACCOUNTS.map((account) => {
      const row = rows.find((r) => r.account === account);
      return {
        account,
        isIncome: ACCOUNTS[account].type === "income",
        month: { budget: budgetFor(account, month), actual: natural(account, row?.month ?? 0) },
        year: {
          budget: sum(months.map((m) => budgetFor(account, m))),
          actual: natural(account, row?.year ?? 0),
        },
      };
    }),
  };
}
