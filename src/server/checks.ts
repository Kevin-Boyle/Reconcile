import { recurringCharges } from "@/core/billing";
import type { IsoDate } from "@/core/dates";
import type { AccountKey } from "@/core/ledger";
import { type Cents, sum } from "@/core/money";
import { earnedThrough } from "@/core/revenue";
import { bankTotals } from "./bank";
import { recordedThrough } from "./billing";
import { getToday } from "./cash";
import { contractBalances, listContracts, NO_BALANCES, periodStarting } from "./contracts";
import { type Db, getPool } from "./db";
import { FIRST_INVOICE } from "./ledger";

export interface BookCheck {
  label: string;
  passed: boolean;
}

/** Compares the ledger with each contract. */
async function checkContracts(db: Db): Promise<BookCheck[]> {
  const today = await getToday(db);
  const contracts = await listContracts(db);
  const balances = await contractBalances(db);
  const { rows } = await db.query(
    `select i.contract_id as id, array_agg(distinct i.billing_date::text) as dates,
       coalesce(sum(l.amount) filter (where l.kind = 'recurring'), 0)::bigint as fixed
     from company.invoices i join company.invoice_lines l on l.invoice_number = i.number
     where i.contract_id is not null group by i.contract_id`,
  );
  const billed = new Map(rows.map((row) => [row.id, row as { dates: IsoDate[]; fixed: Cents }]));
  const usage = await db.query(
    `select contract_id as id, sum(amount)::bigint as amount from company.usage_months
     where invoice_number is null group by contract_id`,
  );
  const unbilled = new Map(usage.rows.map((row) => [row.id, row.amount as Cents]));

  const counted = await db.query(
    `with counted as (
       select contract_id, line_id, date_trunc('month', day)::date as month, sum(quantity) as total
       from company.usage_events where not excluded and day <= $1 group by 1, 2, 3)
     select count(*)::int as wrong
     from counted full join company.usage_months m using (contract_id, line_id, month)
     where coalesce(counted.total, 0) <> coalesce(m.quantity, 0)`,
    [recordedThrough(today)],
  );

  const right = { position: true, prices: true, usage: true };
  for (const { contract, id } of contracts) {
    const ledger = balances.get(id) ?? NO_BALANCES;
    const { dates, fixed } = billed.get(id) ?? { dates: [], fixed: 0 };
    const earned = earnedThrough(contract, recordedThrough(today));
    if (ledger.contractAsset - ledger.deferred !== earned - fixed) right.position = false;
    const expected = sum(
      dates.flatMap((date) => {
        const period = periodStarting(contract, date);
        return period ? recurringCharges(contract, period).map((charge) => charge.amount) : [];
      }),
    );
    if (expected !== fixed) right.prices = false;
    if (ledger.unbilled !== (unbilled.get(id) ?? 0)) right.usage = false;
  }
  return [
    {
      label: "For each contract, deferred revenue equals billed less earned",
      passed: right.position,
    },
    { label: "Fixed fees on each invoice follow the contract", passed: right.prices },
    {
      label: "Each closed month counts every metered API call",
      passed: counted.rows[0].wrong === 0,
    },
    { label: "Unbilled receivables equal the usage not yet invoiced", passed: right.usage },
  ];
}

/** Compares the ledger with the records behind it. Call it where nothing else can write. */
export async function checkBooks(db: Db): Promise<BookCheck[]> {
  const { rows } = await db.query(
    `select
       (select coalesce(json_object_agg(account, balance), '{}') from (
          select account, sum(debit - credit) as balance
          from company.entry_lines group by account) a) as balances,
       (select coalesce(sum(balance), 0)::bigint from company.invoice_balances) as receivable,
       (select coalesce(sum(unapplied), 0)::bigint from company.payment_balances) as unapplied,
       (select count(*)::int from company.entries) as entries,
       (select last_value - first_value from (
          select last_value,
            (select min(substring(number from 4)::bigint) from company.entries) - 1 as first_value
          from company.counters where name = 'entry') c) as numbers,
       (select count(*)::int from company.invoices where source_system = 'billing') as invoices,
              (select coalesce(sum(amount), 0)::bigint from company.bills where status = 'approved') as payable,
       (select coalesce(sum((d ->> 'quantity')::bigint * (o ->> 'unitPrice')::bigint), 0)::bigint
        from company.deliveries v cross join jsonb_array_elements(v.lines) d
        join company.vendor_orders p on p.number = v.order_number
        cross join jsonb_array_elements(p.lines) o where o ->> 'item' = d ->> 'item')
       - (select coalesce(sum((a ->> 'quantity')::bigint * (a ->> 'orderPrice')::bigint), 0)::bigint
          from company.bills cross join jsonb_array_elements(accepted) a) as received,
       (select last_value - $1 from company.counters where name = 'invoice') as invoice_numbers`,
    [FIRST_INVOICE],
  );
  const totals = rows[0];
  const bank = await bankTotals(db);
  const balances: Partial<Record<AccountKey, Cents>> = totals.balances;
  return [
    { label: "Debits equal credits across the ledger", passed: sum(Object.values(balances)) === 0 },
    {
      label: "Open invoices equal the receivables account",
      passed: (balances.receivable ?? 0) === totals.receivable,
    },
    {
      label: "Payments not yet matched equal the unapplied cash account",
      passed: -(balances.unapplied ?? 0) === totals.unapplied,
    },
    {
      label: "The bank equals the cash account, apart from lines that wait for an entry",
      passed: bank.bank === bank.cash + bank.unexplained,
    },
    {
      label: "Card payments on their way equal the payment clearing account",
      passed: bank.clearing === bank.inTransit + bank.missing,
    },
    {
      label: "Approved bills equal the accounts payable account",
      passed: -(balances.payable ?? 0) === totals.payable,
    },
    {
      label: "Deliveries without a bill equal their account",
      passed: -(balances.received ?? 0) === totals.received,
    },
    ...(await checkContracts(db)),
    { label: "Entry numbers have no gaps", passed: totals.entries === totals.numbers },
    { label: "Invoice numbers have no gaps", passed: totals.invoices === totals.invoice_numbers },
  ];
}

let recent: { at: number; checks: Promise<BookCheck[]> } | null = null;

/** Gives checks that are at most ten seconds old. Anyone can open the page that uses this. */
export function checkBooksRecently(): Promise<BookCheck[]> {
  if (!recent || Date.now() - recent.at > 10_000) {
    const checks = checkBooksNow();
    recent = { at: Date.now(), checks };
    checks.catch(() => {
      recent = null;
    });
  }
  return recent.checks;
}

/** Runs the checks on one fixed view of the data, so a change in progress cannot fail one. */
export async function checkBooksNow(): Promise<BookCheck[]> {
  const client = await getPool().connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    return await checkBooks(client);
  } finally {
    await client.query("rollback");
    client.release();
  }
}
