import {
  CLOSE_PROMPT_VERSION,
  type CloseRun,
  describeFacts,
  runCloseAssistant,
} from "@/agents/close-assistant";
import { DEFAULT_MODEL, NO_USAGE } from "@/agents/models";
import {
  type Balances,
  type Driver,
  describeMovement,
  type Explanation,
  findMovements,
  type Movement,
  natural,
} from "@/core/close";
import { addDays, addMonths, formatDate, type IsoDate, monthEnd, monthStart } from "@/core/dates";
import { ACCOUNTS, type AccountKey, credit, debit } from "@/core/ledger";
import { type Cents, formatCents } from "@/core/money";
import { endInterruptedRuns, finishRun, runLive } from "./agent-runs";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import { type Client, type Db, getPool, transaction } from "./db";
import { postEntry } from "./ledger";

export type PeriodStatus = "open" | "closing" | "locked";

export const monthName = (month: IsoDate) => formatDate(month, { year: true }).replace(" 1,", "");

export async function listPeriods(db: Db): Promise<{ month: IsoDate; status: PeriodStatus }[]> {
  const { rows } = await db.query("select month, status from company.periods order by month desc");
  return rows;
}

/** Gives the oldest month that is not locked, or null if it has not ended yet. */
export async function monthToClose(db: Db): Promise<IsoDate | null> {
  const month = (await listPeriods(db))
    .filter((period) => period.status !== "locked")
    .at(-1)?.month;
  return month && monthEnd(month) < (await getToday(db)) ? month : null;
}

export interface MonthFigures {
  /** What each account did in the month, and where it stood at the end. */
  activity: Balances;
  balances: Balances;
}

/** Adds up the ledger for one month. A locked month always gives the same answer. */
export async function getFigures(db: Db, month: IsoDate): Promise<MonthFigures> {
  const { rows } = await db.query(
    `select l.account, sum(l.debit - l.credit)::bigint as balance,
       coalesce(sum(l.debit - l.credit) filter (where e.date >= $1), 0)::bigint as activity
     from company.entry_lines l join company.entries e on e.id = l.entry_id
     where e.date <= $2 group by l.account`,
    [month, monthEnd(month)],
  );
  const pick = (field: "balance" | "activity"): Balances =>
    Object.fromEntries(rows.map((row) => [row.account, row[field]]));
  return { activity: pick("activity"), balances: pick("balance") };
}

/** Finds the customer of each entry through its contract, invoice or payment. */
export const ENTRY_CUSTOMER = `
  coalesce(
    (select customer_id from company.contracts where id = e.contract_id),
    (select customer_id from company.invoices where e.source_type = 'invoice' and number = e.source_id),
    (select customer_id from company.payments where e.source_type = 'payment' and id = e.source_id),
    (select customer_id from company.adjustments
     where e.source_type = 'adjustment' and id::text = e.source_id),
    (select p.customer_id from company.applications a join company.payments p on p.id = a.payment_id
     where a.entry_id = e.id limit 1))`;

/** Finds the supplier of an entry through its delivery or its bill. */
export const ENTRY_VENDOR = `
  coalesce(
    (select o.vendor_id from company.deliveries d join company.vendor_orders o on o.number = d.order_number
     where e.source_type = 'delivery' and d.id::text = e.source_id),
    (select vendor_id from company.bills
     where e.source_type in ('bill', 'bill payment') and id::text = e.source_id))`;

const SOURCES: Record<string, string> = {
  payment: "Customer payments",
  payout: "Card payouts",
  invoice: "New invoices",
  revenue: "Revenue earned",
  allowance: "Expected losses",
  adjustment: "Corrections",
  difference: "Bank differences",
  delivery: "Deliveries from suppliers",
  bill: "Supplier bills",
  "bill payment": "Payments to suppliers",
};

/** Finds the accounts that moved a lot, with the causes. Code does all of the arithmetic. */
export async function getMovements(db: Db, month: IsoDate): Promise<Movement[]> {
  const before = addMonths(month, -1);
  const [current, previous] = await Promise.all([getFigures(db, month), getFigures(db, before)]);
  const { rows } = await db.query(
    `select l.account, e.source_type as source, coalesce(c.name, v.name) as customer,
       coalesce(sum(l.debit - l.credit) filter (where e.date >= $2), 0)::bigint as now,
       coalesce(sum(l.debit - l.credit) filter (where e.date < $2), 0)::bigint as earlier
     from company.entry_lines l
     join (select e.*, ${ENTRY_CUSTOMER} as customer_id, ${ENTRY_VENDOR} as vendor_id
           from company.entries e where e.date between $1 and $3) e on e.id = l.entry_id
     left join company.customers c on c.id = e.customer_id
     left join company.vendors v on v.id = e.vendor_id
     group by 1, 2, 3`,
    [before, month, monthEnd(month)],
  );
  const isFlow = (account: AccountKey) => ["income", "expense"].includes(ACCOUNTS[account].type);
  const drivers = new Map<AccountKey, Map<string, Cents>>();
  for (const row of rows as {
    account: AccountKey;
    source: string;
    customer: string | null;
    now: Cents;
    earlier: Cents;
  }[]) {
    // For income, a customer or a supplier is the useful cause. For a balance, it is the kind of entry.
    const source = SOURCES[row.source] ?? row.source;
    const label = isFlow(row.account) ? (row.customer ?? source) : source;
    const change = isFlow(row.account) ? row.now - row.earlier : row.now;
    const list = drivers.get(row.account) ?? new Map<string, Cents>();
    list.set(label, (list.get(label) ?? 0) + natural(row.account, change));
    drivers.set(row.account, list);
  }
  return findMovements(
    (Object.keys(ACCOUNTS) as AccountKey[]).map((account) => {
      const field = isFlow(account) ? "activity" : "balances";
      return {
        account,
        before: natural(account, previous[field][account] ?? 0),
        after: natural(account, current[field][account] ?? 0),
        drivers: [...(drivers.get(account) ?? [])].map(
          ([label, change]): Driver => ({ label, change }),
        ),
      };
    }),
  );
}

interface SavedClose {
  startedBy: number;
  movements: Movement[] | null;
  explanations: Explanation[] | null;
  runId: string | null;
  isExample: boolean;
  acceptedBy: number | null;
  signedBy: number | null;
  signed: IsoDate | null;
}

export interface CloseState {
  month: IsoDate;
  status: PeriodStatus;
  saved: SavedClose | null;
  usage: { amount: Cents; customers: number };
  revenue: { amount: Cents; contracts: number };
  /** What suppliers delivered and did not bill by the end of the month. */
  deliveries: { amount: Cents; suppliers: number };
  /** What the company expects to lose, at the end of the month. */
  allowance: Cents;
  bank: { bank: Cents; cash: Cents; open: Cents; openCount: number };
  /** The checks on the books on the last day of the month. */
  checks: { count: number; failed: string[] } | null;
  movements: Movement[];
  /** The explanations match the figures as they are now. */
  isExplained: boolean;
}

export async function getClose(db: Db, month: IsoDate): Promise<CloseState | null> {
  const end = monthEnd(month);
  const { rows } = await db.query(
    `select p.status,
       (select row_to_json(c) from (
          select started_by as "startedBy", movements, explanations, run_id as "runId",
            coalesce((select is_example from company.agent_runs r where r.id = run_id), true)
              as "isExample",
            accepted_by as "acceptedBy", signed_by as "signedBy", signed
          from company.closes where month = p.month) c) as saved,
       (select json_build_object('amount', coalesce(sum(amount), 0),
          'customers', count(distinct contract_id) filter (where amount > 0))
        from company.usage_months where month = p.month) as usage,
              (select json_build_object('amount', coalesce(sum(owed), 0), 'suppliers', count(*)) from (
          select sum(l.credit - l.debit) as owed
          from (select e.*, ${ENTRY_VENDOR} as vendor_id from company.entries e
                where e.date <= $2 and e.source_type in ('delivery', 'bill')) e
          join company.entry_lines l on l.entry_id = e.id and l.account = 'received'
          group by e.vendor_id having sum(l.credit - l.debit) <> 0) v) as deliveries,
       (select json_build_object('amount', coalesce(sum(l.credit), 0),
          'contracts', count(distinct e.contract_id))
        from company.entries e join company.entry_lines l on l.entry_id = e.id
        where e.source_type = 'revenue' and e.date = $2 and l.account = 'revenue') as revenue,
       (select coalesce(sum(l.credit - l.debit), 0)::bigint
        from company.entries e join company.entry_lines l on l.entry_id = e.id
        where e.date <= $2 and l.account = 'allowance') as allowance,
       (select json_build_object(
          'bank', (select coalesce(sum(amount), 0) from company.bank_lines where date <= $2),
          'cash', (select coalesce(sum(l.debit - l.credit), 0)
             from company.entries e join company.entry_lines l on l.entry_id = e.id
             where e.date <= $2 and l.account = 'cash'),
          'open', coalesce(sum(abs(amount)), 0), 'openCount', count(*))
        from company.differences where status = 'open' and found <= $2) as bank,
       (select json_build_object('count', checks, 'failed', failed)
        from company.day_checks where day = $2) as checks
     from company.periods p where p.month = $1`,
    [month, end],
  );
  const row = rows[0];
  if (!row) return null;
  const movements = await getMovements(db, month);
  return {
    ...row,
    month,
    movements,
    isExplained: Boolean(row.saved?.movements) && sameMovements(row.saved.movements, movements),
  };
}

/** The database gives the keys of a JSON object in its own order, so each value is compared. */
const sameMovements = (a: readonly Movement[], b: readonly Movement[]) => {
  const flat = (list: readonly Movement[]) =>
    JSON.stringify(
      list.map(({ account, after, before, drivers }) => [
        account,
        before,
        after,
        drivers.map(({ change, label }) => [label, change]),
      ]),
    );
  return flat(a) === flat(b);
};

/** Says why a month cannot be signed off yet, or null. */
export function findBlocker(close: CloseState): string | null {
  if (close.status !== "closing") return "The controller must start the close first.";
  if (close.bank.openCount > 0) return "A difference at the bank has no explanation.";
  if (close.bank.bank !== close.bank.cash) return "The bank and the cash account do not agree.";
  if (!close.checks || close.checks.failed.length > 0) {
    return "A check on the books failed on the last day of the month.";
  }
  if (!close.isExplained) return "The large movements have no explanation yet.";
  if (!close.saved?.acceptedBy) return "The controller must accept the explanations.";
  return null;
}

const NOTHING = "No month is ready to close. Move the clock past the end of the month.";
const OTHER_MONTH = "This is not the month to close now. Load the page again.";

/** Stops new entries in the oldest open month. */
export async function startClose(
  client: Client,
  input: { month: IsoDate; actor: Actor },
): Promise<DecisionResult> {
  const { actor, month } = input;
  if (actor.role !== "controller") {
    return { ok: false, reason: "Only the controller can start the close." };
  }
  await lockCompany(client);
  const next = await monthToClose(client);
  if (!next) return { ok: false, reason: NOTHING };
  if (next !== month) return { ok: false, reason: OTHER_MONTH };
  const { rowCount } = await client.query(
    "update company.periods set status = 'closing' where month = $1 and status = 'open'",
    [month],
  );
  if (rowCount === 0) return { ok: false, reason: "The close has started already." };
  await client.query(
    "insert into company.closes (month, started_by, started) values ($1, $2, $3)",
    [month, actor.visitorNumber, await getToday(client)],
  );
  await recordAudit(client, { actor, action: "started the close", subject: monthName(month) });
  return { ok: true };
}

/** Asks the agent to explain the large movements. Without a model, code states the facts. */
export async function requestExplanations(
  month: IsoDate,
  user: { id: string; actor: Actor },
): Promise<DecisionResult> {
  const pool = getPool();
  const close = await getClose(pool, month);
  if (close?.status !== "closing") {
    return { ok: false, reason: "The controller must start the close first." };
  }
  if (close.isExplained) return { ok: false, reason: "The explanations are here already." };
  if (close.bank.openCount > 0) {
    return { ok: false, reason: "Settle the bank differences first. They change the figures." };
  }
  await endInterruptedRuns("month", month);
  const started = await pool.query(
    `insert into company.agent_runs (agent, month, status, is_example)
     values ('close assistant', $1, 'running', true) on conflict do nothing returning id`,
    [month],
  );
  const runId: string | undefined = started.rows[0]?.id;
  if (!runId) return { ok: false, reason: "The agent is already working on this month." };
  const { movements } = close;
  let run: CloseRun | null = null;
  try {
    if (movements.length > 0) {
      run = await runLive(runId, user.id, CLOSE_PROMPT_VERSION, (client) =>
        runCloseAssistant(client, DEFAULT_MODEL, movements),
      );
    }
    run ??= {
      explanations: movements.map((item) => ({
        account: item.account,
        text: describeMovement(item),
      })),
      reason: "",
      steps: [
        { title: "Got the movements", result: describeFacts(movements), by: "code" },
        { title: "Stated the facts", result: "No model was called", by: "code" },
      ],
      usage: NO_USAGE,
    };
  } catch (error) {
    console.error("The close assistant failed.", error);
  }
  const finished = run ?? {
    explanations: null,
    reason: "The agent is not available. Try again later.",
    steps: [],
    usage: NO_USAGE,
  };
  return transaction(async (client): Promise<DecisionResult> => {
    await lockCompany(client);
    const { explanations, reason } = finished;
    const saved = await finishRun(
      client,
      runId,
      finished,
      explanations ? "proposed" : "failed",
      explanations ? "The explanations wait for the controller." : reason,
    );
    if (!saved) return { ok: false, reason: "The demo company was reset. Start the close again." };
    if (!explanations) return { ok: false, reason };
    await client.query(
      `update company.closes set movements = $2, explanations = $3, run_id = $4, accepted_by = null
       where month = $1 and signed_by is null`,
      [month, JSON.stringify(movements), JSON.stringify(explanations), runId],
    );
    await recordAudit(client, {
      actor: user.actor,
      action: "asked the agent to explain the movements",
      subject: monthName(month),
      detail: { run: runId },
    });
    return { ok: true };
  });
}

export async function acceptExplanations(
  client: Client,
  input: { month: IsoDate; actor: Actor },
): Promise<DecisionResult> {
  const { actor, month } = input;
  if (actor.role !== "controller") {
    return { ok: false, reason: "Only the controller can accept the explanations." };
  }
  await lockCompany(client);
  const close = await getClose(client, month);
  if (close?.status !== "closing" || !close.isExplained) {
    return { ok: false, reason: "The figures changed. Ask for new explanations." };
  }
  await client.query("update company.closes set accepted_by = $2 where month = $1", [
    month,
    actor.visitorNumber,
  ]);
  await recordAudit(client, {
    actor,
    action: "accepted the explanations",
    subject: monthName(month),
  });
  return { ok: true };
}

/** Signs a month off. From then on the database refuses every entry in it. */
export async function lockMonth(
  client: Client,
  input: { month: IsoDate; actor: Actor },
): Promise<DecisionResult> {
  const { actor, month } = input;
  if (actor.role !== "cfo") return { ok: false, reason: "Only the CFO can sign off a month." };
  await lockCompany(client);
  const close = await getClose(client, month);
  if (!close || close.status === "locked") return { ok: false, reason: OTHER_MONTH };
  const blocker = findBlocker(close);
  if (blocker) return { ok: false, reason: blocker };
  await client.query("update company.closes set signed_by = $2, signed = $3 where month = $1", [
    month,
    actor.visitorNumber,
    await getToday(client),
  ]);
  await client.query("update company.periods set status = 'locked' where month = $1", [month]);
  await recordAudit(client, { actor, action: "signed off a month", subject: monthName(month) });
  return { ok: true };
}

/** Tries to post into a locked month, to show the refusal. Nothing is saved in any case. */
export async function tryLateEntry(
  month: IsoDate,
): Promise<{ wasRefused: boolean; message: string }> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await postEntry(
      client,
      {
        date: monthEnd(month),
        description: "A late entry",
        lines: [debit("processingFees", 100), credit("cash", 100)],
      },
      { type: "late entry", id: month },
    );
    return { wasRefused: false, message: `${formatCents(100)} was accepted.` };
  } catch (error) {
    // Only the refusal of the database rule goes to the visitor. It holds a date and no data.
    const isRule = (error as { code?: string }).code === "P0001";
    if (!isRule) throw error;
    return { wasRefused: true, message: (error as Error).message };
  } finally {
    await client.query("rollback");
    client.release();
  }
}

/** Gives the last month that has ended, for the statements. */
export const lastEndedMonth = (today: IsoDate): IsoDate =>
  monthStart(addDays(monthStart(addDays(today, 1)), -1));
