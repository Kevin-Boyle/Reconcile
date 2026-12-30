import { DEFAULT_MODEL, NO_USAGE } from "@/agents/models";
import {
  describeProposal,
  RENEWAL_PROMPT_VERSION,
  type RenewalRun,
  runRenewalDraft,
} from "@/agents/renewal";
import { arrOn } from "@/core/arr";

import { findExceptions } from "@/core/contract-reading";
import { addDays, type IsoDate } from "@/core/dates";
import type { Cents } from "@/core/money";
import {
  checkTerms,
  proposeByRules,
  type RenewalFacts,
  type RenewalProposal,
  type RenewalTerms,
  renewalApprover,
  renewContract,
  seatsAtEnd,
  termMonths,
} from "@/core/renewal";
import { endInterruptedRuns, finishRun, runLive } from "./agent-runs";
import { catchUpContract, listUsageMonths } from "./billing";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import { type ContractRecord, listContracts } from "./contracts";
import { type Client, type Db, getPool, transaction } from "./db";
import { nextNumber } from "./ledger";
import { recordExceptions } from "./orders";
import { roleName } from "./roles";

/** A contract is in the pipeline from this many days before it ends. An assumption. */
export const PIPELINE_DAYS = 270;
/** A contract that ended can still renew for this many days. Then the customer needs a new order. */
export const LATE_DAYS = 30;

export type RenewalStatus = "drafted" | "waiting" | "signed" | "rejected";

export interface SavedRenewal {
  contractId: string;
  status: RenewalStatus;
  drafted: IsoDate;
  facts: RenewalFacts;
  proposal: RenewalProposal;
  terms: RenewalTerms;
  newContractId: string | null;
}

/** Gives the newest renewal of a contract. A rejected one stays on record. */
export async function getRenewal(db: Db, contractId: string): Promise<SavedRenewal | null> {
  const { rows } = await db.query(
    `select contract_id as "contractId", status, drafted, facts, proposal, terms,
       new_contract_id as "newContractId"
     from company.renewals where contract_id = $1 order by id desc limit 1`,
    [contractId],
  );
  return rows[0] ?? null;
}

/** Reads what the records say about the customer of a contract. */
export async function getRenewalFacts(
  db: Db,
  { contract, id }: ContractRecord,
  today: IsoDate,
): Promise<RenewalFacts> {
  const { rows } = await db.query(
    `with paid as (
       select i.due, (select max(p.received) from company.applications a
                      join company.payments p on p.id = a.payment_id
                      where a.invoice_number = i.number) as paid_on
       from company.invoice_balances i where i.contract_id = $1 and i.balance = 0)
     select
       (select count(*)::int from paid where paid_on is not null) as "paidInvoices",
       (select count(*)::int from paid where paid_on > due) as "paidLate",
       (select coalesce(round(avg(paid_on - due)), 0)::int from paid) as "averageDaysLate",
       (select coalesce(sum(balance), 0)::bigint from company.invoice_balances
        where contract_id = $1 and balance > 0 and due < $2) as overdue,
       (select count(*)::int from company.disputes d
        join company.invoices i on i.number = d.invoice_number
        where i.contract_id = $1 and d.status <> 'closed') as "openDisputes"`,
    [id, today],
  );
  const [line] = contract.usage;
  const months = line ? (await listUsageMonths(db, id)).slice(-6) : [];
  const usage = months.map(({ month, quantity }) => ({
    month,
    quantity,
    allowance: line?.allowance ?? 0,
  }));
  const recent = usage.slice(-3);
  const used = recent.reduce((total, { quantity }) => total + quantity, 0);
  const allowed = recent.reduce((total, { allowance }) => total + allowance, 0);
  return {
    arr: arrOn(contract, contract.end),
    seats: seatsAtEnd(contract),
    months: termMonths(contract),
    ends: contract.end,
    usage,
    usePercent: allowed > 0 ? Math.round((used / allowed) * 100) : null,
    ...rows[0],
  };
}

export interface PipelineRow {
  record: ContractRecord;
  arr: Cents;
  /** "none" has no proposal yet. "ended" also has none, and the contract is over. */
  status: RenewalStatus | "none" | "ended";
  /** The contract of the next term, if the customer signed one. */
  nextId: string | null;
}

/** Tells which contract continues each contract. */
const nextTerms = (records: readonly ContractRecord[]) =>
  new Map(records.flatMap(({ contract, id }) => (contract.renews ? [[contract.renews, id]] : [])));

/** Lists the contracts that end soon, soonest first, with the state of each renewal. */
export async function listPipeline(db: Db, today: IsoDate): Promise<PipelineRow[]> {
  const records = await listContracts(db);
  const next = nextTerms(records);
  const { rows } = await db.query(
    `select distinct on (contract_id) contract_id as id, status from company.renewals
     order by contract_id, id desc`,
  );
  const saved = new Map(rows.map((row) => [row.id as string, row.status as RenewalStatus]));
  return records
    .filter(({ contract }) => contract.end <= addDays(today, PIPELINE_DAYS))
    .filter(({ contract, id }) => next.has(id) || contract.end >= addDays(today, -LATE_DAYS))
    .map((record): PipelineRow => {
      const nextId = next.get(record.id) ?? null;
      const status = saved.get(record.id);
      return {
        record,
        arr: arrOn(record.contract, record.contract.end),
        nextId,
        status: nextId
          ? "signed"
          : status && status !== "rejected"
            ? status
            : record.contract.end < today
              ? "ended"
              : "none",
      };
    })
    .sort((a, b) => a.record.contract.end.localeCompare(b.record.contract.end));
}

/** Gives one contract with its place in the pipeline, or the reason that it has none. */
async function findInPipeline(
  db: Db,
  contractId: string,
): Promise<{ row: PipelineRow; today: IsoDate } | { reason: string }> {
  const today = await getToday(db);
  const row = (await listPipeline(db, today)).find(({ record }) => record.id === contractId);
  if (!row) return { reason: "This contract does not end soon, or it ended too long ago." };
  return { row, today };
}

const TAKEN = "Someone else decided this first. Load the page again to see the result.";

/** Asks the agent to draft the terms of the next period. A person can change them and sends them. */
export async function requestRenewalDraft(
  contractId: string,
  user: { id: string; actor: Actor },
): Promise<DecisionResult> {
  const pool = getPool();
  const found = await findInPipeline(pool, contractId);
  if ("reason" in found) return { ok: false, reason: found.reason };
  const { row, today } = found;
  if (row.status === "signed" || row.status === "waiting") {
    return { ok: false, reason: "This renewal has a proposal that is sent or signed." };
  }
  const facts = await getRenewalFacts(pool, row.record, today);
  await endInterruptedRuns("contract_id", contractId);
  const started = await pool.query(
    `insert into company.agent_runs (agent, contract_id, status, is_example)
     values ('renewal', $1, 'running', true) on conflict do nothing returning id`,
    [contractId],
  );
  const runId: string | undefined = started.rows[0]?.id;
  if (!runId) return { ok: false, reason: "The agent is already working on this renewal." };

  let run: RenewalRun | null = null;
  try {
    run = await runLive(runId, user.id, RENEWAL_PROMPT_VERSION, (client) =>
      runRenewalDraft(client, DEFAULT_MODEL, { customer: row.record.contract.customer, facts }),
    );
    if (!run) {
      // Without a model, the fixed rules give the proposal, and the page says so.
      const proposal = proposeByRules(facts);
      run = { proposal, reason: "", steps: describeProposal(proposal, "code"), usage: NO_USAGE };
    }
  } catch (error) {
    console.error("The renewal agent failed.", error);
  }
  const finished: RenewalRun = run ?? {
    proposal: null,
    reason: "The agent is not available. Try again later.",
    steps: [],
    usage: NO_USAGE,
  };
  return transaction(async (client): Promise<DecisionResult> => {
    await lockCompany(client);
    const { proposal, reason } = finished;
    const saved = await finishRun(
      client,
      runId,
      finished,
      proposal ? "proposed" : "failed",
      proposal ? "The proposal waits for an account owner." : reason,
    );
    if (!saved) return { ok: false, reason: "The demo company was reset. Ask again." };
    if (!proposal) return { ok: false, reason };
    // A person can send or sign a proposal while the agent works.
    const current = await getRenewal(client, contractId);
    if (current?.status === "waiting" || current?.status === "signed") {
      return { ok: false, reason: TAKEN };
    }
    const values = [contractId, today, JSON.stringify(facts), JSON.stringify(proposal)];
    const changed = await client.query(
      `update company.renewals set drafted = $2, facts = $3, proposal = $4, terms = $4::jsonb -> 'terms'
       where contract_id = $1 and status = 'drafted'`,
      values,
    );
    if (changed.rowCount === 0) {
      await client.query(
        `insert into company.renewals (contract_id, status, drafted, facts, proposal, terms)
         values ($1, 'drafted', $2, $3, $4, $4::jsonb -> 'terms')`,
        values,
      );
    }
    await recordAudit(client, {
      actor: user.actor,
      action: "asked the agent for a renewal proposal",
      subject: row.record.contract.customer,
      detail: { run: runId },
    });
    return { ok: true };
  });
}

/** Gives the newest run of the agent for a renewal. */
export async function getRenewalRun(
  db: Db,
  contractId: string,
): Promise<{ id: string; status: string; outcome: string | null; isExample: boolean } | null> {
  const { rows } = await db.query(
    `select id, status, outcome, is_example as "isExample" from company.agent_runs
     where contract_id = $1 order by started_at desc limit 1`,
    [contractId],
  );
  return rows[0] ?? null;
}

/** Sends the terms for approval. The account owner can change what the agent drafted. */
export async function sendRenewal(
  client: Client,
  input: { contractId: string; terms: RenewalTerms; actor: Actor },
): Promise<DecisionResult> {
  const { actor, contractId, terms } = input;
  if (actor.role !== "account_owner") {
    return { ok: false, reason: "Only an account owner can send a renewal for approval." };
  }
  await lockCompany(client);
  const renewal = await getRenewal(client, contractId);
  if (renewal?.status !== "drafted") return { ok: false, reason: TAKEN };
  const [problem] = checkTerms(terms, renewal.facts);
  if (problem) return { ok: false, reason: problem };
  await client.query(
    `update company.renewals set status = 'waiting', terms = $2, prepared_by = $3
     where contract_id = $1 and status = 'drafted'`,
    [contractId, JSON.stringify(terms), actor.visitorNumber],
  );
  await recordAudit(client, {
    actor,
    action: "sent a renewal for approval",
    subject: contractId,
    detail: { terms },
  });
  return { ok: true };
}

/**
 * Approves or rejects a renewal. In this demo the customer signs when the approver
 * approves, so an approval makes the contract of the next term. The old contract stays
 * as it is. If the old term is over already, the invoices so far are issued now.
 */
export async function decideRenewal(
  client: Client,
  input: { contractId: string; approve: boolean; actor: Actor },
): Promise<DecisionResult & { contractId?: string }> {
  const { actor, approve, contractId } = input;
  await lockCompany(client);
  const renewal = await getRenewal(client, contractId);
  if (renewal?.status !== "waiting") return { ok: false, reason: TAKEN };
  const approver = renewalApprover(renewal.terms);
  if (actor.role !== approver) {
    return { ok: false, reason: `Only the ${roleName(approver)} can decide this.` };
  }
  const today = await getToday(client);
  if (!approve) {
    await client.query(
      `update company.renewals set status = 'rejected', decided = $2, decided_by = $3
       where contract_id = $1 and status = 'waiting'`,
      [contractId, today, actor.visitorNumber],
    );
    await recordAudit(client, { actor, action: "rejected a renewal", subject: contractId });
    return { ok: true };
  }
  const found = await findInPipeline(client, contractId);
  if ("reason" in found) return { ok: false, reason: found.reason };
  const old = found.row.record;
  const id = `C-0${await nextNumber(client, "contract")}`;
  const contract = renewContract(old.contract, renewal.terms, id);
  await client.query("insert into company.contracts values ($1, $2, $3, $4)", [
    id,
    old.customerId,
    JSON.stringify(contract),
    old.needsPurchaseOrder,
  ]);
  await client.query(
    `update company.renewals set status = 'signed', decided = $2, decided_by = $3,
       new_contract_id = $4 where contract_id = $1 and status = 'waiting'`,
    [contractId, today, actor.visitorNumber, id],
  );
  // Terms that are not standard continue, so the log names who accepted them again.
  await recordExceptions(client, id, findExceptions(contract), {
    role: actor.role,
    visitorNumber: actor.visitorNumber,
    date: today,
  });
  await catchUpContract(client, { ...old, id, contract });
  await recordAudit(client, {
    actor,
    action: "approved a renewal",
    subject: id,
    detail: { renews: contractId, terms: renewal.terms },
  });
  return { ok: true, contractId: id };
}
