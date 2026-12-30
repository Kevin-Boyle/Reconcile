import { alderFinch } from "@/demo/alder-finch";
import { brightwater } from "@/demo/brightwater";
import { harrowVale } from "@/demo/crm-orders";
import { OFFICE_SUPPLIER } from "@/demo/suppliers";
import { decideDispute, listDisputes, openDispute } from "./adjustments";
import { type Actor, type DecisionResult, lockCompany } from "./cash";
import { getConnection, getMapping, readOrders, saveOrders, usesRealAccount } from "./crm";
import type { Client, Db } from "./db";
import { listOrders } from "./orders";
import type { Role } from "./roles";
import type { TaskKind } from "./task-list";

const ROLE: Record<TaskKind, Role> = {
  transfer: "billing_specialist",
  credit: "controller",
  order: "account_owner",
  contract: "controller",
  bill: "controller",
  renewal: "account_owner",
  close: "controller",
};

/** Gives the page of a task and the role that it needs. It makes the work if nothing waits. */
export async function startTask(
  client: Client,
  kind: TaskKind,
  visitorNumber: number,
): Promise<{ role: Role; href: string } | null> {
  const role = ROLE[kind];
  if (kind === "transfer") return { role, href: `/app/payments/${alderFinch.bankLine}` };
  if (kind === "close") return { role, href: "/app/close" };
  if (kind === "renewal") return { role, href: `/app/renewals/${brightwater.id}` };
  if (kind === "bill") {
    const { rows } = await client.query(
      `select b.id from company.bills b join company.vendors v on v.id = b.vendor_id
       where v.name = $1 order by b.id limit 1`,
      [OFFICE_SUPPLIER],
    );
    return rows[0] ? { role, href: `/app/purchasing/bills/${rows[0].id}` } : null;
  }
  if (kind === "order") return { role, href: "/app/contracts/C-0308" };
  await lockCompany(client);
  if (kind === "contract") {
    const id = await findTaskOrder(client, visitorNumber);
    return id ? { role, href: `/app/orders/${id}` } : null;
  }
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

/** Tells if another visitor decided the shared bill already. */
export async function isBillDone(db: Db): Promise<boolean> {
  const { rows } = await db.query(
    `select b.status from company.bills b join company.vendors v on v.id = b.vendor_id
     where v.name = $1 order by b.id limit 1`,
    [OFFICE_SUPPLIER],
  );
  return rows[0] !== undefined && !["new", "held"].includes(rows[0].status);
}

/** Tells if another visitor renewed the shared contract already. */
export async function isRenewalDone(db: Db): Promise<boolean> {
  const { rows } = await db.query(
    "select 1 from company.contracts where document ->> 'renews' = $1",
    [brightwater.id],
  );
  return rows.length > 0;
}

/** Finds the sample order with unusual terms. It imports the sample orders if nobody did. */
async function findTaskOrder(client: Client, visitorNumber: number): Promise<string | null> {
  const find = async () => {
    const orders = await listOrders(client);
    const matches = orders.filter((order) => order.order?.customer === harrowVale.customer);
    return (matches.find((order) => ["new", "read"].includes(order.status)) ?? matches[0])?.id;
  };
  const id = await find();
  if (id || usesRealAccount()) return id ?? null;
  const { isOn, vendor } = await getConnection(client);
  if (!isOn) return null;
  const { mapping, version } = await getMapping(client, vendor);
  const actor: Actor = { visitorNumber, role: "billing_specialist" };
  const sources = await readOrders(vendor, mapping);
  await saveOrders(client, { vendor, version, sources, actor });
  return (await find()) ?? null;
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
