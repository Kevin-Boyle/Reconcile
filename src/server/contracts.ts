import { billingPeriods, type InvoiceDraft } from "@/core/billing";
import type { Contract, Period } from "@/core/contract";
import type { IsoDate } from "@/core/dates";
import type { Cents } from "@/core/money";
import type { Db } from "./db";

export interface ContractRecord {
  id: string;
  customerId: number;
  needsPurchaseOrder: boolean;
  contract: Contract;
}

// A contract does not change, so the same text always gives the same object. The
// revenue schedules are kept with the object, and a long simulation uses them often.
const parsed = new Map<string, Contract>();

function parse(text: string): Contract {
  let contract = parsed.get(text);
  if (!contract) {
    contract = JSON.parse(text) as Contract;
    parsed.set(text, contract);
  }
  return contract;
}

export async function listContracts(db: Db, id: string | null = null): Promise<ContractRecord[]> {
  const { rows } = await db.query(
    `select id, customer_id, needs_purchase_order, document::text as text
     from company.contracts where $1::text is null or id = $1 order by id`,
    [id],
  );
  return rows.map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    needsPurchaseOrder: row.needs_purchase_order,
    contract: parse(row.text),
  }));
}

const periods = new WeakMap<Contract, Map<IsoDate, Period>>();

/** Gives the billing period that starts on a date, if there is one. */
export function periodStarting(contract: Contract, date: IsoDate): Period | undefined {
  let byStart = periods.get(contract);
  if (!byStart) {
    byStart = new Map(billingPeriods(contract).map((period) => [period.start, period]));
    periods.set(contract, byStart);
  }
  return byStart.get(date);
}

export interface ContractBalances {
  deferred: Cents;
  contractAsset: Cents;
  unbilled: Cents;
}

/** Reads what the ledger holds for each contract. */
export async function contractBalances(
  db: Db,
  id: string | null = null,
): Promise<Map<string, ContractBalances>> {
  const { rows } = await db.query(
    `select e.contract_id as id,
       coalesce(sum(l.credit - l.debit) filter (where l.account = 'deferred'), 0)::bigint as deferred,
       coalesce(sum(l.debit - l.credit) filter (where l.account = 'contractAsset'), 0)::bigint
         as "contractAsset",
       coalesce(sum(l.debit - l.credit) filter (where l.account = 'unbilled'), 0)::bigint as unbilled
     from company.entries e join company.entry_lines l on l.entry_id = e.id
     where e.contract_id is not null and ($1::text is null or e.contract_id = $1)
     group by e.contract_id`,
    [id],
  );
  return new Map(rows.map(({ id: key, ...balances }) => [key, balances]));
}

export const NO_BALANCES: ContractBalances = { deferred: 0, contractAsset: 0, unbilled: 0 };

export interface PurchaseOrder {
  number: string;
  value: Cents;
  starts: IsoDate;
  ends: IsoDate;
  used: Cents;
}

export async function listPurchaseOrders(db: Db, contractId: string): Promise<PurchaseOrder[]> {
  const { rows } = await db.query(
    `select number, value, starts, ends,
       (select coalesce(sum(amount), 0)::bigint from company.invoices
        where purchase_order = p.number) as used
     from company.purchase_orders p where contract_id = $1 order by starts, number`,
    [contractId],
  );
  return rows;
}

/** Finds an order that is valid on the date and can pay the whole invoice. */
export function findPurchaseOrder(
  orders: readonly PurchaseOrder[],
  draft: Pick<InvoiceDraft, "issued" | "total">,
): PurchaseOrder | undefined {
  return orders.find(
    (order) =>
      order.starts <= draft.issued &&
      draft.issued <= order.ends &&
      order.value - order.used >= draft.total,
  );
}
