import type { IsoDate } from "@/core/dates";
import { type AccountKey, assertPostable, type Entry, type EntryLine } from "@/core/ledger";
import type { Cents } from "@/core/money";
import type { Client, Db } from "./db";

/** Gives the next number in a series. The row lock keeps the series free of gaps. */
export async function nextNumber(client: Client, name: string): Promise<number> {
  const { rows } = await client.query(
    "update company.counters set last_value = last_value + 1 where name = $1 returning last_value",
    [name],
  );
  if (!rows[0]) throw new Error(`Unknown counter: ${name}`);
  return rows[0].last_value;
}

export interface PostedEntry extends Entry {
  id: number;
  number: string;
  sourceType: string;
  sourceId: string;
}

/** Saves an entry. The database checks again that it balances and that its month is open. */
export async function postEntry(
  client: Client,
  entry: Entry,
  source: { type: string; id: string },
): Promise<{ id: number; number: string }> {
  assertPostable(entry);
  const { rows } = await client.query(
    `with next as (
       update company.counters set last_value = last_value + 1 where name = 'entry'
       returning last_value
     ), entry as (
       insert into company.entries (number, date, description, source_type, source_id)
       select 'JE-' || last_value, $1, $2, $3, $4 from next returning id, number
     ), lines as (
       insert into company.entry_lines (entry_id, line_number, account, debit, credit, note)
       select entry.id, position, line ->> 'account', (line ->> 'debit')::bigint,
         (line ->> 'credit')::bigint, line ->> 'note'
       from entry, jsonb_array_elements($5::jsonb) with ordinality as l (line, position)
     )
     select id, number from entry`,
    [entry.date, entry.description, source.type, source.id, JSON.stringify(entry.lines)],
  );
  return rows[0];
}

/** Lists the newest entries first, with their lines. It can show only the match of one payment. */
export async function listEntries(
  db: Db,
  { applies = null, limit = 50 }: { applies?: string | null; limit?: number } = {},
): Promise<PostedEntry[]> {
  const { rows } = await db.query(
    `select e.*, json_agg(json_build_object(
        'account', l.account, 'debit', l.debit, 'credit', l.credit, 'note', l.note
      ) order by l.line_number) as lines
     from company.entries e join company.entry_lines l on l.entry_id = e.id
     where $2::text is null
       or e.id in (select entry_id from company.applications where payment_id = $2)
     group by e.id order by e.id desc limit $1`,
    [limit, applies],
  );
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    date: row.date as IsoDate,
    description: row.description,
    sourceType: row.source_type,
    sourceId: row.source_id,
    lines: (row.lines as (EntryLine & { note: string | null })[]).map((line) => ({
      ...line,
      note: line.note ?? undefined,
    })),
  }));
}

/** The billing run numbers its invoices from the next one. */
export const FIRST_INVOICE = 2000;

export interface BookCheck {
  label: string;
  passed: boolean;
}

/** Compares the ledger with the records behind it. */
export async function checkBooks(db: Db): Promise<BookCheck[]> {
  // One query reads everything, so a change in progress cannot make a check fail.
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
       (select last_value - $1 from company.counters where name = 'invoice') as invoice_numbers`,
    [FIRST_INVOICE],
  );
  const totals = rows[0];
  const balances: Partial<Record<AccountKey, Cents>> = totals.balances;
  const trialBalance = Object.values(balances).reduce((sum, balance) => sum + balance, 0);
  return [
    { label: "Debits equal credits across the ledger", passed: trialBalance === 0 },
    {
      label: "Open invoices equal the receivables account",
      passed: (balances.receivable ?? 0) === totals.receivable,
    },
    {
      label: "Payments not yet matched equal the unapplied cash account",
      passed: -(balances.unapplied ?? 0) === totals.unapplied,
    },
    { label: "Entry numbers have no gaps", passed: totals.entries === totals.numbers },
    { label: "Invoice numbers have no gaps", passed: totals.invoices === totals.invoice_numbers },
  ];
}
