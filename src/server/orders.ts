import {
  describeReading,
  READING_PROMPT_VERSION,
  type ReadingRun,
  runContractReading,
} from "@/agents/contract-reading";
import { DEFAULT_MODEL, NO_USAGE } from "@/agents/models";
import {
  approverFor,
  type Clause,
  type ContractReading,
  findExceptions,
  type PolicyException,
  toContract,
} from "@/core/contract-reading";
import type { IsoDate } from "@/core/dates";
import type { Order, SourceOrder, Vendor } from "@/crm/order";
import { findSale } from "@/crm/samples";
import type { Meter } from "@/demo/customers";
import { endInterruptedRuns, finishRun, runLive } from "./agent-runs";
import { catchUpContract } from "./billing";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import { type Client, type Db, getPool, transaction } from "./db";
import { nextNumber } from "./ledger";
import { contractPdf } from "./pdf";
import { type Role, roleName } from "./roles";

export interface SavedOrder {
  id: string;
  vendor: Vendor;
  sourceId: string;
  sourceCustomerId: string;
  mappingVersion: number;
  source: SourceOrder;
  order: Order | null;
  problems: string[];
  imported: IsoDate;
  status: "stopped" | "new" | "read" | "confirmed" | "rejected";
  looksLike: string | null;
  reading: ContractReading | null;
  contractId: string | null;
}

/** Lists the imported orders. Those that need a person come first. */
export async function listOrders(db: Db, id: string | null = null): Promise<SavedOrder[]> {
  const { rows } = await db.query(
    `select id, source_system as vendor, source_id as "sourceId",
       source_customer_id as "sourceCustomerId", mapping_version as "mappingVersion", source,
       document as order, problems, imported, status, looks_like as "looksLike", reading,
       contract_id as "contractId"
     from company.orders where $1::uuid is null or id = $1
     order by status in ('confirmed', 'rejected'), document ->> 'start', source_id limit 200`,
    [id],
  );
  return rows;
}

/** Tells if an order still needs a person. */
export const isWaiting = ({ status }: SavedOrder) =>
  status === "stopped" || status === "new" || status === "read";

/** Gives the signed contract of an order. Only the sample sales have one. */
export function getSignedContract(
  order: SavedOrder,
): { customer: string; clauses: Clause[] } | null {
  const sale = findSale(order.vendor, order.sourceId);
  return sale && { customer: sale.customer, clauses: sale.clauses };
}

/** The terms, how they differ from the standard, and who must confirm them. */
export function reviewReading(reading: ContractReading, id: string, customer: string) {
  const contract = toContract(reading, id, customer);
  const exceptions = findExceptions(contract, reading);
  return { contract, exceptions, approver: approverFor(exceptions) };
}

export async function recordExceptions(
  client: Client,
  contractId: string,
  exceptions: readonly PolicyException[],
  by: { role: Role | null; visitorNumber: number | null; date: IsoDate },
): Promise<void> {
  for (const { approver, clause, detail, type } of exceptions) {
    await client.query(
      `insert into company.exceptions
         (contract_id, type, detail, clause, approved_role, approved_by, approved)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [contractId, type, detail, clause, by.role ?? approver, by.visitorNumber, by.date],
    );
  }
}

export interface LoggedException {
  id: number;
  contractId: string;
  customer: string;
  type: string;
  detail: string;
  clause: string | null;
  approvedRole: Role;
  approvedBy: number | null;
  approved: IsoDate;
}

export async function listExceptions(
  db: Db,
  contractId: string | null = null,
): Promise<LoggedException[]> {
  const { rows } = await db.query(
    `select x.id, x.contract_id as "contractId", c.document ->> 'customer' as customer, x.type,
       x.detail, x.clause, x.approved_role as "approvedRole", x.approved_by as "approvedBy",
       x.approved
     from company.exceptions x join company.contracts c on c.id = x.contract_id
     where $1::text is null or x.contract_id = $1
     order by x.approved desc, x.id`,
    [contractId],
  );
  return rows;
}

/** Gives the newest run of the agent for an order. */
export async function getOrderRun(
  db: Db,
  orderId: string,
): Promise<{ id: string; status: string; outcome: string | null; isExample: boolean } | null> {
  const { rows } = await db.query(
    `select id, status, outcome, is_example as "isExample" from company.agent_runs
     where order_id = $1 order by started_at desc limit 1`,
    [orderId],
  );
  return rows[0] ?? null;
}

const TAKEN = "Someone else decided this first. Load the page again to see the result.";

/** Asks the agent to read the signed contract of an order. */
export async function requestReading(
  orderId: string,
  user: { id: string; actor: Actor },
): Promise<DecisionResult> {
  const [order] = await listOrders(getPool(), orderId);
  if (order?.status !== "new") return { ok: false, reason: "This order does not need a reading." };
  const signed = getSignedContract(order);
  if (!signed) return { ok: false, reason: "This order has no signed contract here." };
  await endInterruptedRuns("order_id", orderId);
  const started = await getPool().query(
    `insert into company.agent_runs (agent, order_id, status, is_example)
     values ('contract reading', $1, 'running', true) on conflict do nothing returning id`,
    [orderId],
  );
  const runId: string | undefined = started.rows[0]?.id;
  if (!runId) return { ok: false, reason: "The agent is already reading this contract." };

  let run: ReadingRun | null = null;
  try {
    run = await runLive(runId, user.id, READING_PROMPT_VERSION, (client) =>
      runContractReading(client, DEFAULT_MODEL, {
        pdf: contractPdf(signed.customer, signed.clauses),
        clauses: signed.clauses,
      }),
    );
    const example = findSale(order.vendor, order.sourceId)?.example;
    if (!run && example) {
      const steps = describeReading(example, signed.clauses);
      run = { reading: example, reason: "", steps, usage: NO_USAGE };
    }
  } catch (error) {
    console.error("The contract reading agent failed.", error);
  }
  const finished = run ?? {
    reading: null,
    reason: "The agent is not available. Try again later.",
    steps: [],
    usage: NO_USAGE,
  };
  return transaction(async (client): Promise<DecisionResult> => {
    await lockCompany(client);
    const { reading, reason } = finished;
    const saved = await finishRun(
      client,
      runId,
      finished,
      reading ? "proposed" : "failed",
      reading ? "The terms wait for a person to confirm them." : reason,
    );
    if (!saved) return { ok: false, reason: "The demo company was reset. Import the order again." };
    if (!reading) return { ok: false, reason };
    // A person can reject the order while the agent works.
    const changed = await client.query(
      "update company.orders set status = 'read', reading = $2 where id = $1 and status = 'new'",
      [orderId, JSON.stringify(reading)],
    );
    if (changed.rowCount === 0) return { ok: false, reason: TAKEN };
    await recordAudit(client, {
      actor: user.actor,
      action: "asked the agent to read a contract",
      subject: signed.customer,
      detail: { run: runId },
    });
    return { ok: true };
  });
}

/** Says if an order that looks like another one is the same sale. */
export async function decideTwin(
  client: Client,
  input: { id: string; isSame: boolean; actor: Actor },
): Promise<DecisionResult> {
  const { actor, id, isSame } = input;
  if (actor.role !== "billing_specialist") {
    return { ok: false, reason: "Only a billing specialist can decide this." };
  }
  await lockCompany(client);
  const { rows } = await client.query(
    `update company.orders set looks_like = null,
       status = case when $2 then 'rejected' else status end
     where id = $1 and looks_like is not null and status in ('new', 'read')
     returning document ->> 'customer' as customer`,
    [id, isSame],
  );
  if (rows.length === 0) return { ok: false, reason: TAKEN };
  await recordAudit(client, {
    actor,
    action: isSame ? "left out a repeated order" : "kept an order that looked repeated",
    subject: rows[0].customer,
  });
  return { ok: true };
}

/** Finds the customer of an order, or makes one. The same CRM id is always the same customer. */
async function findCustomer(client: Client, saved: SavedOrder, name: string): Promise<number> {
  const { rows } = await client.query(
    `select id from company.customers
     where (source_system = $1 and source_id = $2) or lower(name) = lower($3)
     order by source_system = $1 desc limit 1`,
    [saved.vendor, saved.sourceCustomerId, name],
  );
  if (rows[0]) return rows[0].id;
  const created = await client.query(
    `insert into company.customers (name, source_system, source_id) values ($1, $2, $3)
     returning id`,
    [name, saved.vendor, saved.sourceCustomerId],
  );
  return created.rows[0].id;
}

/**
 * Confirms or rejects the terms of an order. Only a confirmed order becomes a contract
 * that can bill. If it began before today, its invoices so far are issued now.
 */
export async function decideOrder(
  client: Client,
  input: { id: string; approve: boolean; actor: Actor },
): Promise<DecisionResult & { contractId?: string }> {
  const { actor, approve, id } = input;
  await lockCompany(client);
  const [saved] = await listOrders(client, id);
  if (!saved?.order || !saved.reading || saved.status !== "read") {
    return { ok: false, reason: TAKEN };
  }
  if (saved.looksLike) {
    return { ok: false, reason: "Decide first if this is a repeated order." };
  }
  const { customer } = saved.order;
  const { approver } = reviewReading(saved.reading, "", customer);
  if (actor.role !== approver) {
    return { ok: false, reason: `Only the ${roleName(approver)} can decide this.` };
  }
  if (!approve) {
    await client.query("update company.orders set status = 'rejected' where id = $1", [id]);
    await recordAudit(client, { actor, action: "rejected an order", subject: customer });
    return { ok: true };
  }
  const contractId = `C-0${await nextNumber(client, "contract")}`;
  const { contract, exceptions } = reviewReading(saved.reading, contractId, customer);
  const today = await getToday(client);
  const customerId = await findCustomer(client, saved, customer);
  await client.query("insert into company.contracts values ($1, $2, $3)", [
    contractId,
    customerId,
    JSON.stringify(contract),
  ]);
  const [line] = contract.usage;
  const meter: Meter | null = line
    ? { lineId: line.id, first: Math.round(line.allowance * 1.15), growth: 0.01 }
    : null;
  await client.query(
    `insert into company.simulated_customers (customer_id, habit, meter) values ($1, $2, $3)
     on conflict do nothing`,
    [
      customerId,
      findSale(saved.vendor, saved.sourceId)?.habit ?? "on time",
      meter && JSON.stringify(meter),
    ],
  );
  await client.query(
    "update company.orders set status = 'confirmed', contract_id = $2 where id = $1",
    [id, contractId],
  );
  await recordExceptions(client, contractId, exceptions, {
    role: actor.role,
    visitorNumber: actor.visitorNumber,
    date: today,
  });
  await catchUpContract(client, {
    id: contractId,
    customerId,
    needsPurchaseOrder: false,
    contract,
  });
  await recordAudit(client, {
    actor,
    action: "confirmed a contract",
    subject: contractId,
    detail: { exceptions: exceptions.length },
  });
  return { ok: true, contractId };
}
