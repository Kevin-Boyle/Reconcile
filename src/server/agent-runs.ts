import Anthropic from "@anthropic-ai/sdk";
import {
  type AgentRun,
  type AgentStep,
  type CashRecords,
  PROMPT_VERSION,
  runCashMatching,
} from "@/agents/cash-matching";
import { costMicros, DEFAULT_MODEL, NO_USAGE, type TokenUsage } from "@/agents/models";
import type { IsoDate } from "@/core/dates";
import { matchPayment, setsThatAddUp } from "@/core/matching";
import { alderFinch } from "@/demo/alder-finch";
import { exampleEvidence, exampleSummary } from "@/demo/alder-finch-example";
import {
  type Actor,
  digestRecords,
  getEarlierPayments,
  getOpenInvoices,
  getPayment,
  lockCompany,
  recordAudit,
} from "./cash";
import { numberSetting } from "./config";
import { type Client, getPool, transaction } from "./db";
import { getSecret, requireSecret } from "./secrets";

const RUNS_PER_VISITOR = numberSetting("AGENT_RUNS_PER_VISITOR", 10);
const DAILY_LIMIT_MICROS = numberSetting("AGENT_DAILY_LIMIT_USD", 5) * 1_000_000;

/**
 * The most that one run is expected to cost, in millionths of a dollar. The daily
 * limit counts this amount from the start. The real cost replaces it at the end. If
 * a run fails, its cost is not known, so this amount stays.
 */
const RUN_RESERVE_MICROS = 500_000;

export type RunResult = { ok: true; runId: string } | { ok: false; reason: string };

/** Tells if a live run is possible, and counts it against the visitor's limit. */
async function reserveLiveRun(userId: string): Promise<boolean> {
  if (!getSecret("ANTHROPIC_API_KEY")) return false;
  return transaction(async (client) => {
    // One lock for all visitors, so two requests cannot both take the last run.
    await client.query("select pg_advisory_xact_lock(hashtext('agent_usage'))");
    const { rows } = await client.query(
      `select coalesce(sum(cost_micros), 0)::bigint as cost,
         coalesce(sum(runs) filter (where user_id = $1), 0)::int as runs
       from public.agent_usage where day = current_date`,
      [userId],
    );
    const isOverLimit = rows[0].cost + RUN_RESERVE_MICROS > DAILY_LIMIT_MICROS;
    if (isOverLimit || rows[0].runs >= RUNS_PER_VISITOR) return false;
    await client.query(
      `insert into public.agent_usage (user_id, day, runs, cost_micros) values ($1, current_date, 1, $2)
       on conflict (user_id, day) do update set runs = public.agent_usage.runs + 1,
         cost_micros = public.agent_usage.cost_micros + $2`,
      [userId, RUN_RESERVE_MICROS],
    );
    return true;
  });
}

/**
 * Runs an agent if a key is set and the limits allow it. The result is null if not,
 * and then the caller can use a written example.
 */
export async function runLive<Run extends { usage: TokenUsage }>(
  runId: string,
  userId: string,
  promptVersion: string,
  work: (client: Anthropic) => Promise<Run>,
): Promise<Run | null> {
  if (!(await reserveLiveRun(userId))) return null;
  const pool = getPool();
  await pool.query(
    `update company.agent_runs set is_example = false, model = $2, prompt_version = $3
     where id = $1`,
    [runId, DEFAULT_MODEL, promptVersion],
  );
  const run = await work(
    new Anthropic({ apiKey: requireSecret("ANTHROPIC_API_KEY"), timeout: 90_000, maxRetries: 1 }),
  );
  await pool.query(
    `update public.agent_usage set cost_micros = cost_micros + $2
     where user_id = $1 and day = current_date`,
    [userId, costMicros(DEFAULT_MODEL, run.usage) - RUN_RESERVE_MICROS],
  );
  return run;
}

/** Saves how a run ended. The result is false if the daily reset removed the run. */
export async function finishRun(
  client: Client,
  runId: string,
  run: { steps: AgentStep[]; usage: TokenUsage },
  status: string,
  outcome: string,
): Promise<boolean> {
  const saved = await client.query(
    `update company.agent_runs set status = $2, steps = $3, outcome = $4, input_tokens = $5,
       output_tokens = $6, cost_micros = $7, finished_at = now() where id = $1`,
    [
      runId,
      status,
      JSON.stringify(run.steps),
      outcome,
      run.usage.input + run.usage.cacheRead + run.usage.cacheWrite,
      run.usage.output,
      costMicros(DEFAULT_MODEL, run.usage),
    ],
  );
  return saved.rowCount !== 0;
}

/** If the server stopped during a run, that run must not block the record. */
export async function endInterruptedRuns(
  column: "payment_id" | "order_id" | "month" | "bill_id" | "contract_id",
  id: string | number,
): Promise<void> {
  await getPool().query(
    `update company.agent_runs
     set status = 'failed', outcome = 'The run was interrupted.', finished_at = now()
     where ${column} = $1 and status = 'running' and started_at < now() - interval '10 minutes'`,
    [id],
  );
}

/** The example for the tour payment. It is written by hand and labelled as an example. */
function exampleRun(records: CashRecords): AgentRun | null {
  const [proposed] = alderFinch.choices;
  if (records.payment.id !== alderFinch.bankLine || !proposed) return null;
  const sets = setsThatAddUp(records.open, records.payment.amount);
  if (!sets.some((set) => set.join() === proposed.invoices.join())) return null;
  const steps: AgentStep[] = [
    { title: "Read the payment", result: `Memo: ${records.payment.memo}`, by: "agent" },
    { title: "Looked up open invoices", result: `${records.open.length} invoices`, by: "agent" },
    {
      title: "Asked for the sets that add up",
      result: sets.map((set) => set.join(", ")).join("; or "),
      by: "code",
    },
    {
      title: "Read the earlier payments",
      result: "Each paid the oldest open invoice. None paid before the due date.",
      by: "agent",
    },
    { title: "Wrote a proposal", result: proposed.invoices.join(", "), by: "agent" },
    { title: "Checked the proposal", result: "It passed every check", by: "code" },
  ];
  return {
    result: {
      kind: "proposal",
      proposal: {
        invoices: proposed.invoices,
        label: proposed.title,
        summary: exampleSummary,
        evidence: exampleEvidence,
      },
    },
    steps,
    usage: NO_USAGE,
  };
}

/** Gives the new run, or null if the payment has a run, a proposal or a match already. */
async function startRun(paymentId: string): Promise<string | null> {
  return transaction(async (client) => {
    // The end of a run takes the same lock. Without it, a second run can start while
    // the first one saves its proposal, because it does not see that proposal yet.
    await lockCompany(client);
    const payment = await getPayment(client, paymentId);
    if (!payment || payment.unapplied === 0) return null;
    const { rows } = await client.query(
      `insert into company.agent_runs (agent, payment_id, status, is_example)
       select 'cash matching', $1, 'running', true
       where not exists (
         select 1 from company.proposals where payment_id = $1 and status = 'waiting'
       )
       on conflict do nothing returning id`,
      [paymentId],
    );
    return rows[0]?.id ?? null;
  });
}

async function saveRun(
  client: Client,
  input: { runId: string; run: AgentRun; records: CashRecords; digest: string; actor: Actor },
): Promise<boolean> {
  const { actor, digest, records, run, runId } = input;
  let { result } = run;
  await lockCompany(client);
  const payment = await getPayment(client, records.payment.id);
  // A person can match the payment while the agent works.
  if (result.kind === "proposal" && payment?.unapplied === 0) {
    result = { kind: "failed", reason: "A person matched this payment while the agent worked." };
  }
  const status = { proposal: "proposed", ask: "passed to a person", failed: "failed" }[result.kind];
  const outcome = result.kind === "proposal" ? result.proposal.summary : result.reason;
  if (!(await finishRun(client, runId, run, status, outcome))) return false;
  if (result.kind === "proposal") {
    const { proposal } = result;
    const key = [...proposal.invoices].sort().join();
    const others = setsThatAddUp(records.open, records.payment.amount).filter(
      (set) => [...set].sort().join() !== key,
    );
    const choices = [
      { title: proposal.label, note: "Proposed by the agent", invoices: proposal.invoices },
      ...others.map((invoices) => ({
        title: invoices.join(", "),
        note: "Your choice instead",
        invoices,
      })),
    ];
    await client.query(
      `insert into company.proposals
         (run_id, payment_id, choices, summary, evidence, records_digest)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        runId,
        records.payment.id,
        JSON.stringify(choices),
        proposal.summary,
        JSON.stringify(proposal.evidence),
        digest,
      ],
    );
  }
  await recordAudit(client, {
    actor,
    action: "asked the cash matching agent",
    subject: records.payment.id,
    detail: { run: runId, outcome: status },
  });
  return true;
}

/**
 * Asks the agent for a match. If no live run is possible, the tour payment
 * gets the written example instead.
 */
export async function requestMatch(
  paymentId: string,
  user: { id: string; actor: Actor },
): Promise<RunResult> {
  const pool = getPool();
  const payment = await getPayment(pool, paymentId);
  if (!payment || payment.unapplied === 0) {
    return { ok: false, reason: "This payment does not need a match." };
  }
  if (payment.customerId === null) {
    return { ok: false, reason: "Find out who sent this payment first." };
  }
  const open = await getOpenInvoices(pool, payment.customerId);
  const records: CashRecords = {
    payment: {
      id: payment.id,
      amount: payment.unapplied,
      memo: payment.memo,
      received: payment.received,
    },
    open,
    history: await getEarlierPayments(pool, payment.customerId),
  };
  if (matchPayment(records.payment, open).kind === "applied") {
    return { ok: false, reason: "The rules can match this payment without the agent." };
  }

  await endInterruptedRuns("payment_id", paymentId);
  // Start the run before the limit check, so a second click cannot use a run.
  const runId = await startRun(paymentId);
  if (!runId) {
    return { ok: false, reason: "The agent is already working on this, or it is already done." };
  }

  let run: AgentRun | null = null;
  try {
    run =
      (await runLive(runId, user.id, PROMPT_VERSION, (client) =>
        runCashMatching(client, DEFAULT_MODEL, records),
      )) ?? exampleRun(records);
  } catch (error) {
    console.error("The cash matching agent failed.", error);
  }
  run ??= {
    result: { kind: "failed", reason: "The agent is not available. Match this payment later." },
    steps: [],
    usage: NO_USAGE,
  };

  const finished = run;
  const saved = await transaction((client) =>
    saveRun(client, {
      runId,
      run: finished,
      records,
      digest: digestRecords(payment, open),
      actor: user.actor,
    }),
  );
  return saved
    ? { ok: true, runId }
    : { ok: false, reason: "The demo company was reset while the agent worked. Ask again." };
}

export interface SavedRun {
  id: string;
  paymentId: string | null;
  orderId: string | null;
  month: IsoDate | null;
  billId: number | null;
  contractId: string | null;
  status: string;
  isExample: boolean;
  model: string | null;
  promptVersion: string | null;
  steps: AgentStep[];
  outcome: string | null;
  costMicros: number;
  seconds: number | null;
}

export async function getRun(id: string): Promise<SavedRun | null> {
  const { rows } = await getPool().query(
    `select *, extract(epoch from finished_at - started_at)::float as seconds
     from company.agent_runs where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    paymentId: row.payment_id,
    orderId: row.order_id,
    month: row.month,
    billId: row.bill_id,
    contractId: row.contract_id,
    status: row.status,
    isExample: row.is_example,
    model: row.model,
    promptVersion: row.prompt_version,
    steps: row.steps,
    outcome: row.outcome,
    costMicros: row.cost_micros,
    seconds: row.seconds,
  };
}
