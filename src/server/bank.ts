import { addDays, type IsoDate, minDate, monthEnd } from "@/core/dates";
import { credit, debit, type EntryLine } from "@/core/ledger";
import { type Cents, dollars, formatCents, sum } from "@/core/money";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import type { Client, Db } from "./db";
import { nextNumber, postEntry } from "./ledger";

/** The processor sends a card payment to the bank this many days later. */
const PAYOUT_DAYS = 2;
/** The controller decides an adjusting entry up to this amount, and the CFO above it. */
const ENTRY_LIMIT = dollars(25_000);

/** The fee on one card payment: 2.9% and 30 cents. An assumption for the demo. */
export const cardFee = (amount: Cents): Cents => Math.round((amount * 29) / 1000) + 30;

/**
 * Sends the waiting card payments to the bank as one payout, less the fee. The
 * ledger records the cash that arrived. If the payout is short, what is missing
 * stays in payment clearing. The result is false if no payment was waiting.
 */
export async function sendPayouts(
  client: Client,
  today: IsoDate,
  trouble: { short: Cents } | null = null,
): Promise<boolean> {
  const { rows } = await client.query(
    `select id, amount from company.payments
     where method = 'card' and payout_id is null and received <= $1 order by id`,
    [trouble ? today : addDays(today, -PAYOUT_DAYS)],
  );
  const gross = sum(rows.map((row) => row.amount as Cents));
  const fee = sum(rows.map((row) => cardFee(row.amount)));
  const missing = trouble?.short ?? 0;
  const arrived = gross - fee - missing;
  if (rows.length === 0 || arrived <= 0) return false;
  const id = `CP-${await nextNumber(client, "payout")}`;
  await client.query("insert into company.payouts values ($1, $2, $3, $4)", [
    id,
    today,
    gross,
    fee,
  ]);
  await client.query("update company.payments set payout_id = $1 where id = any ($2::text[])", [
    id,
    rows.map((row) => row.id),
  ]);
  await client.query(
    "insert into company.bank_lines (date, amount, description, payout_id) values ($1, $2, $3, $4)",
    [today, arrived, `CARD PAYOUT ${id}`, id],
  );
  await postEntry(
    client,
    {
      date: today,
      description: `Card payout ${id}`,
      lines: [
        debit("cash", arrived, id),
        debit("processingFees", fee, "Kept by the processor"),
        credit("clearing", arrived + fee, id),
      ],
    },
    { type: "payout", id },
  );
  return true;
}

/** Takes a charge from the bank account. The ledger does not know about it. */
export async function chargeBankFee(
  client: Client,
  day: IsoDate,
  fee: { amount: Cents; description: string },
): Promise<void> {
  await client.query(
    `insert into company.bank_lines (date, amount, description, is_bank_charge)
     values ($1, $2, $3, true)`,
    [day, -fee.amount, fee.description],
  );
}

/** Compares payouts with the bank, and the bank with the ledger. Each new difference is saved. */
export async function compareBank(client: Client, today: IsoDate): Promise<void> {
  await client.query(
    `insert into company.differences (kind, found, amount, payout_id)
     select 'short payout', $1, p.gross - p.fee - l.arrived, p.id
     from company.payouts p
     join (select payout_id, sum(amount)::bigint as arrived from company.bank_lines
           where payout_id is not null group by payout_id) l on l.payout_id = p.id
     where p.gross - p.fee <> l.arrived
     on conflict (payout_id) do nothing`,
    [today],
  );
  // Payments, payouts and refunds make their own entries. A charge by the bank has none.
  await client.query(
    `insert into company.differences (kind, found, amount, bank_line_id)
     select 'bank line', $1, amount, id from company.bank_lines
     where is_bank_charge on conflict (bank_line_id) do nothing`,
    [today],
  );
  // The processor sends the rest of a payout the day after someone asks for it.
  const asked = await client.query(
    "select * from company.differences where status = 'asked' and found < $1 order by id",
    [today],
  );
  for (const difference of asked.rows) {
    await client.query(
      `insert into company.bank_lines (date, amount, description, payout_id)
       values ($1, $2, $3, $4)`,
      [today, difference.amount, `CARD PAYOUT ${difference.payout_id} REST`, difference.payout_id],
    );
    await close(client, today, difference, [
      debit("cash", difference.amount, difference.payout_id),
      credit("clearing", difference.amount, difference.payout_id),
    ]);
  }
}

async function close(
  client: Client,
  today: IsoDate,
  difference: { id: string; kind: string },
  lines: EntryLine[],
): Promise<string> {
  const entry = await postEntry(
    client,
    { date: today, description: `Settle a ${difference.kind} difference`, lines },
    { type: "difference", id: difference.id },
  );
  await client.query(
    "update company.differences set status = 'closed', entry_id = $2 where id = $1",
    [difference.id, entry.id],
  );
  return entry.number;
}

export interface Difference {
  id: string;
  kind: "short payout" | "bank line";
  found: IsoDate;
  amount: Cents;
  payoutId: string | null;
  description: string;
  status: "open" | "asked" | "closed";
  entry: string | null;
}

export async function listDifferences(db: Db, onlyOpen = false): Promise<Difference[]> {
  const { rows } = await db.query(
    `select d.id, d.kind, d.found, d.amount, d.payout_id as "payoutId", d.status,
       coalesce(l.description, 'Payout ' || d.payout_id) as description, e.number as entry
     from company.differences d left join company.bank_lines l on l.id = d.bank_line_id
     left join company.entries e on e.id = d.entry_id
     where d.status = 'open' or not $1 order by d.status = 'closed', d.found desc, d.id limit 30`,
    [onlyOpen],
  );
  return rows;
}

/** Records a difference as a fee, or asks the processor for the rest of a payout. */
export async function settleDifference(
  client: Client,
  input: { id: string; how: "fee" | "ask"; actor: Actor },
): Promise<DecisionResult> {
  const { actor, how, id } = input;
  await lockCompany(client);
  const { rows } = await client.query(
    "select * from company.differences where id = $1 and status = 'open'",
    [id],
  );
  const difference = rows[0];
  if (!difference) {
    return { ok: false, reason: "Someone else decided this first. Load the page again." };
  }
  const amount = Math.abs(difference.amount);
  const today = await getToday(client);
  // A difference belongs to the month in which it was found, while that month can take it.
  const { rows: months } = await client.query(
    `select 1 from company.periods
     where month = date_trunc('month', $1::date) and status <> 'locked'`,
    [difference.found],
  );
  const day = months.length > 0 ? minDate(monthEnd(difference.found), today) : today;
  const audit = (action: string) =>
    recordAudit(client, {
      actor,
      action,
      subject: difference.payout_id ?? "Bank",
      detail: { difference: id, amount },
    });
  if (how === "ask") {
    if (difference.kind !== "short payout") {
      return { ok: false, reason: "Only a short payout can be asked for." };
    }
    if (actor.role !== "billing_specialist" && actor.role !== "controller") {
      return { ok: false, reason: "A billing specialist or the controller can ask for this." };
    }
    await client.query(
      "update company.differences set status = 'asked', found = $2 where id = $1",
      [id, today],
    );
    await audit("asked the processor for the rest of a payout");
    return { ok: true };
  }
  const approver = amount > ENTRY_LIMIT ? "cfo" : "controller";
  if (actor.role !== approver) {
    const who = approver === "cfo" ? "CFO" : "controller";
    return { ok: false, reason: `The ${who} must approve this entry of ${formatCents(amount)}.` };
  }
  const entryNumber = await close(client, day, difference, [
    debit("processingFees", amount, difference.kind),
    credit(difference.kind === "bank line" ? "cash" : "clearing", amount),
  ]);
  await audit("recorded a difference as a fee");
  return { ok: true, entryNumber };
}

export interface BankTotals {
  /** What the bank lines add up to, and what the ledger says. */
  bank: Cents;
  cash: Cents;
  /** Bank lines that wait for an entry. */
  unexplained: Cents;
  /** Card payments that the processor still has, and the clearing account. */
  inTransit: Cents;
  clearing: Cents;
  /** The missing parts of payouts that are not settled. */
  missing: Cents;
}

export async function bankTotals(db: Db): Promise<BankTotals> {
  const { rows } = await db.query(
    `select (select coalesce(sum(amount), 0)::bigint from company.bank_lines) as bank,
       coalesce(sum(debit - credit) filter (where account = 'cash'), 0)::bigint as cash,
       coalesce(sum(debit - credit) filter (where account = 'clearing'), 0)::bigint as clearing,
       (select coalesce(sum(amount), 0)::bigint from company.differences
        where kind = 'bank line' and status <> 'closed') as unexplained,
       (select coalesce(sum(amount), 0)::bigint from company.differences
        where kind = 'short payout' and status <> 'closed') as missing,
       (select coalesce(sum(amount), 0)::bigint from company.payments
        where method = 'card' and payout_id is null) as "inTransit"
     from company.entry_lines`,
  );
  return rows[0];
}

export async function listBankLines(
  db: Db,
  limit = 20,
): Promise<{ id: number; date: IsoDate; amount: Cents; description: string }[]> {
  const { rows } = await db.query(
    "select id, date, amount, description from company.bank_lines order by id desc limit $1",
    [limit],
  );
  return rows;
}
