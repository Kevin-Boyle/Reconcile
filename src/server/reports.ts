import { arrOn } from "@/core/arr";
import type { Charge } from "@/core/billing";
import { addMonths, type IsoDate, monthEnd, monthStart } from "@/core/dates";
import { type Cents, sum } from "@/core/money";
import { listContracts } from "./contracts";
import type { Db } from "./db";

export interface MonthReport {
  month: IsoDate;
  arr: Cents;
  subscription: Cents;
  usage: Cents;
  service: Cents;
  /** Billed and not earned yet, at the end of the month. */
  deferred: Cents;
}

/** Gives the last 12 full months, newest first. ARR comes from contracts, the rest from the ledger. */
export async function monthlyReport(db: Db, today: IsoDate): Promise<MonthReport[]> {
  const contracts = await listContracts(db);
  const { rows } = await db.query(
    `with months as (
       select date_trunc('month', e.date)::date as month,
         coalesce(sum(l.credit - l.debit) filter (where l.account in ('revenue', 'promoCredits')), 0)
           as subscription,
         coalesce(sum(l.credit - l.debit) filter (where l.account = 'usageRevenue'), 0) as usage,
         coalesce(sum(l.credit - l.debit) filter (where l.account = 'serviceRevenue'), 0) as service,
         coalesce(sum(l.credit - l.debit) filter (where l.account = 'deferred'), 0) as deferred
       from company.entries e join company.entry_lines l on l.entry_id = e.id group by 1)
     select month, subscription::bigint, usage::bigint, service::bigint,
       (sum(deferred) over (order by month))::bigint as deferred
     from months order by month desc`,
  );
  const last = monthEnd(today) === today ? monthStart(today) : addMonths(monthStart(today), -1);
  return (rows as Omit<MonthReport, "arr">[])
    .filter((row) => row.month <= last)
    .slice(0, 12)
    .map((row) => ({
      ...row,
      arr: sum(contracts.map(({ contract }) => arrOn(contract, monthEnd(row.month)))),
    }));
}

export interface IssuedInvoice {
  number: string;
  contractId: string | null;
  customer: string;
  issued: IsoDate;
  due: IsoDate;
  amount: Cents;
  balance: Cents;
  purchaseOrder: string | null;
  charges: Charge[];
}

export async function listInvoices(
  db: Db,
  filter: { number: string } | { contractId: string },
): Promise<IssuedInvoice[]> {
  const [column, value] =
    "number" in filter ? ["number", filter.number] : ["contract_id", filter.contractId];
  const { rows } = await db.query(
    `select i.number, i.contract_id as "contractId", c.name as customer, i.issued, i.due, i.amount,
       i.balance, i.purchase_order as "purchaseOrder",
       coalesce((select json_agg(l.charge order by l.line_number) from company.invoice_lines l
                 where l.invoice_number = i.number), '[]') as charges
     from company.invoice_balances i join company.customers c on c.id = i.customer_id
     where i.${column} = $1 order by i.issued desc, i.number desc`,
    [value],
  );
  return rows;
}

export interface AgingRow {
  label: string;
  invoices: number;
  amount: Cents;
}

const AGES = [
  "Not due yet",
  "1 to 30 days late",
  "31 to 60 days late",
  "61 to 90 days late",
  "More than 90 days late",
];

/** Groups what customers owe by how late it is. */
export async function receivablesAging(db: Db, today: IsoDate): Promise<AgingRow[]> {
  const { rows } = await db.query(
    `select case when due >= $1 then 0 else least(4, ceil(($1::date - due) / 30.0)::int) end as age,
       count(*)::int as invoices, sum(balance)::bigint as amount
     from company.invoice_balances where balance > 0 group by age`,
    [today],
  );
  return AGES.map((label, age) => {
    const row = rows.find((r) => r.age === age);
    return { label, invoices: row?.invoices ?? 0, amount: row?.amount ?? 0 };
  });
}
