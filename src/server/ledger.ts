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
  const number = `JE-${await nextNumber(client, "entry")}`;
  const { rows } = await client.query(
    `insert into company.entries (number, date, description, source_type, source_id)
     values ($1, $2, $3, $4, $5) returning id`,
    [number, entry.date, entry.description, source.type, source.id],
  );
  const id = rows[0].id as number;
  for (const [index, line] of entry.lines.entries()) {
    await client.query(
      `insert into company.entry_lines (entry_id, line_number, account, debit, credit, note)
       values ($1, $2, $3, $4, $5, $6)`,
      [id, index + 1, line.account, line.debit, line.credit, line.note ?? null],
    );
  }
  return { id, number };
}

/** Lists the newest entries first, with their lines. An id limits the list to that entry. */
export async function listEntries(
  db: Db,
  { id = null, limit = 50 }: { id?: number | null; limit?: number } = {},
): Promise<PostedEntry[]> {
  const { rows } = await db.query(
    `select e.*, json_agg(json_build_object(
        'account', l.account, 'debit', l.debit, 'credit', l.credit, 'note', l.note
      ) order by l.line_number) as lines
     from company.entries e join company.entry_lines l on l.entry_id = e.id
     where $2::bigint is null or e.id = $2
     group by e.id order by e.id desc limit $1`,
    [limit, id],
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

/** Gives debits less credits for each account. */
export async function accountBalances(db: Db): Promise<Map<AccountKey, Cents>> {
  const { rows } = await db.query(
    `select account, sum(debit - credit)::bigint as balance
     from company.entry_lines group by account`,
  );
  return new Map(rows.map((row) => [row.account as AccountKey, row.balance as Cents]));
}

export interface BookCheck {
  label: string;
  passed: boolean;
}

/** Compares the ledger with the records behind it. */
export async function checkBooks(db: Db): Promise<BookCheck[]> {
  const balances = await accountBalances(db);
  const { rows } = await db.query(
    `select
       (select coalesce(sum(balance), 0)::bigint from company.invoice_balances) as receivable,
       (select coalesce(sum(unapplied), 0)::bigint from company.payment_balances) as unapplied,
       (select count(*)::int from company.entries) as entries,
       (select last_value - first_value from (
          select last_value,
            (select min(substring(number from 4)::bigint) from company.entries) - 1 as first_value
          from company.counters where name = 'entry') c) as numbers`,
  );
  const totals = rows[0];
  const trialBalance = [...balances.values()].reduce((sum, balance) => sum + balance, 0);
  return [
    { label: "Debits equal credits across the ledger", passed: trialBalance === 0 },
    {
      label: "Open invoices equal the receivables account",
      passed: (balances.get("receivable") ?? 0) === totals.receivable,
    },
    {
      label: "Payments not yet matched equal the unapplied cash account",
      passed: -(balances.get("unapplied") ?? 0) === totals.unapplied,
    },
    { label: "Entry numbers have no gaps", passed: totals.entries === totals.numbers },
  ];
}
