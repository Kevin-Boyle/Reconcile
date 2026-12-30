import type { IsoDate } from "@/core/dates";
import { assertPostable, type Entry, type EntryLine } from "@/core/ledger";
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
  source: { type: string; id: string; contractId?: string },
): Promise<{ id: number; number: string }> {
  assertPostable(entry);
  const { rows } = await client.query(
    `with next as (
       update company.counters set last_value = last_value + 1 where name = 'entry'
       returning last_value
     ), entry as (
       insert into company.entries (number, date, description, source_type, source_id, contract_id)
       select 'JE-' || last_value, $1, $2, $3, $4, $6 from next returning id, number
     ), lines as (
       insert into company.entry_lines (entry_id, line_number, account, debit, credit, note)
       select entry.id, position, line ->> 'account', (line ->> 'debit')::bigint,
         (line ->> 'credit')::bigint, line ->> 'note'
       from entry, jsonb_array_elements($5::jsonb) with ordinality as l (line, position)
     )
     select id, number from entry`,
    [
      entry.date,
      entry.description,
      source.type,
      source.id,
      JSON.stringify(entry.lines),
      source.contractId ?? null,
    ],
  );
  return rows[0];
}

/** Lists the newest entries first, with their lines. It can show only one payment’s match or one source. */
export async function listEntries(
  db: Db,
  {
    applies = null,
    source = null,
    limit = 50,
  }: {
    applies?: string | null;
    source?: { type: string; id: string } | null;
    limit?: number;
  } = {},
): Promise<PostedEntry[]> {
  const { rows } = await db.query(
    `select e.*, json_agg(json_build_object(
        'account', l.account, 'debit', l.debit, 'credit', l.credit, 'note', l.note
      ) order by l.line_number) as lines
     from company.entries e join company.entry_lines l on l.entry_id = e.id
     where ($2::text is null
         or e.id in (select entry_id from company.applications where payment_id = $2))
       and ($3::text is null or (e.source_type = $3 and e.source_id = $4))
     group by e.id order by e.id desc limit $1`,
    [limit, applies, source?.type ?? null, source?.id ?? null],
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
