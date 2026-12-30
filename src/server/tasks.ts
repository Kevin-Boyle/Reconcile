import { alderFinch } from "@/demo/alder-finch";
import { decideDispute, listDisputes, openDispute } from "./adjustments";
import { type Actor, type DecisionResult, lockCompany } from "./cash";
import type { Client, Db } from "./db";
import type { Role } from "./roles";
import type { TaskKind } from "./task-list";

const ROLE: Record<TaskKind, Role> = {
  transfer: "billing_specialist",
  credit: "controller",
  order: "account_owner",
};

/** Gives the page of a task and the role that it needs. It makes the work if nothing waits. */
export async function startTask(
  client: Client,
  kind: TaskKind,
  visitorNumber: number,
): Promise<{ role: Role; href: string } | null> {
  const role = ROLE[kind];
  if (kind === "transfer") return { role, href: `/app/payments/${alderFinch.bankLine}` };
  if (kind === "order") return { role, href: "/app/contracts/C-0308" };
  await lockCompany(client);
  const id = (await waitingCredit(client)) ?? (await prepareCredit(client, visitorNumber));
  return id ? { role, href: `/app/corrections/${id}` } : null;
}

/** Tells if another visitor did the shared transfer already. */
export async function isTransferDone(db: Db): Promise<boolean> {
  const { rows } = await db.query("select unapplied from company.payment_balances where id = $1", [
    alderFinch.bankLine,
  ]);
  return rows[0]?.unapplied === 0;
}

async function waitingCredit(client: Client): Promise<string | null> {
  const { rows } = await client.query(
    `select id from company.adjustments
     where kind = 'credit memo' and status = 'waiting' and decisions = '[]' and amount < 200000
     order by requested, id limit 1`,
  );
  return rows[0]?.id ?? null;
}

/** Makes the credit that a billing specialist would prepare after a metering error. */
async function prepareCredit(client: Client, visitorNumber: number): Promise<string | null> {
  const { rows } = await client.query(
    `select i.number, l.line_number as line, l.amount from company.invoice_balances i
     join company.invoice_lines l on l.invoice_number = i.number and l.kind = 'usage'
     where i.balance > l.amount and l.amount between 2 and 300000
       and not exists (select 1 from company.disputes d where d.invoice_number = i.number)
       and not exists (select 1 from company.adjustments a where a.invoice_number = i.number)
     order by i.issued desc, i.number limit 1`,
  );
  const invoice = rows[0];
  if (!invoice) return null;
  await openDispute(client, {
    invoiceNumber: invoice.number,
    lineNumber: invoice.line,
    amount: Math.floor(invoice.amount / 3),
    reason: "Meter error",
  });
  const dispute = (await listDisputes(client, invoice.number)).find((d) => d.status === "open");
  const actor: Actor = { visitorNumber, role: "billing_specialist" };
  const result: DecisionResult & { id?: string } = await decideDispute(client, {
    id: dispute?.id ?? "",
    accept: true,
    actor,
  });
  return (result.ok && result.id) || null;
}
