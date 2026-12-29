import type { IsoDate } from "@/core/dates";
import type { Cents } from "@/core/money";
import type { Db } from "./db";

export interface LateInvoice {
  number: string;
  /** The amount without earlier late charges, because interest earns no interest. */
  amount: Cents;
  due: IsoDate;
  payments: { date: IsoDate; amount: Cents }[];
  disputes: { opened: IsoDate; closed: IsoDate | null; amount: Cents }[];
  /** The interest that was billed or waived so far. */
  settled: Cents;
  settledThrough: IsoDate | null;
  hasUnmatchedCash: boolean;
}

/** Reads the invoices that are past their due date and can have interest to bill. */
export async function listLateInvoices(
  db: Db,
  filter: { contractId: string } | { number: string },
  asOf: IsoDate,
): Promise<LateInvoice[]> {
  const [column, value] =
    "number" in filter ? ["number", filter.number] : ["contract_id", filter.contractId];
  const { rows } = await db.query(
    `select i.number, i.due,
       i.amount - (select coalesce(sum(amount), 0)::bigint from company.invoice_lines
                   where invoice_number = i.number and kind = 'late charge') as amount,
       (select coalesce(json_agg(json_build_object('date', day, 'amount', amount)), '[]') from (
          select p.received as day, a.amount + a.fee as amount
          from company.applications a join company.payments p on p.id = a.payment_id
          where a.invoice_number = i.number
          union all
          select decided, amount from company.adjustments
          where invoice_number = i.number and status = 'approved'
            and kind in ('credit memo', 'write-off')) paid) as payments,
       (select coalesce(json_agg(json_build_object(
            'opened', opened, 'closed', closed, 'amount', amount)), '[]')
        from company.disputes where invoice_number = i.number) as disputes,
       (select coalesce(sum(amount), 0)::bigint from company.late_charges
        where late_invoice = i.number) as settled,
       (select max(through) from company.late_charges
        where late_invoice = i.number) as "settledThrough",
       exists (select 1 from company.payment_balances p
               where p.customer_id = i.customer_id and p.unapplied > 0) as "hasUnmatchedCash"
     from company.invoice_balances i
     where i.${column} = $1 and i.due < $2 and (
       i.balance > 0
       or exists (select 1 from company.applications a join company.payments p on p.id = a.payment_id
                  where a.invoice_number = i.number and p.received > i.due
                    and p.received > coalesce((select max(through) from company.late_charges
                                               where late_invoice = i.number), i.due)))
     order by i.due, i.number`,
    [value, asOf],
  );
  return rows;
}
