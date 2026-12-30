import type { Metadata } from "next";
import Link from "next/link";
import { BillTag } from "@/components/app/bill-status";
import { OrderTag, orderTask } from "@/components/app/order-status";
import { TaskList } from "@/components/app/tasks";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Tag, Td, Th } from "@/components/ui";
import { addMonths, formatDate, monthStart } from "@/core/dates";
import { formatCents } from "@/core/money";
import { orderTotal } from "@/crm/order";
import { listDisputes, listWaitingAdjustments } from "@/server/adjustments";
import { requireVisitor } from "@/server/auth";
import { listDifferences } from "@/server/bank";
import { listDrafts } from "@/server/billing";
import { getToday } from "@/server/cash";
import { getClose } from "@/server/close";
import { getPool } from "@/server/db";
import { isWaiting, listOrders } from "@/server/orders";
import { listBills, listPaymentRuns, listVendorOrders } from "@/server/purchasing";
import { getActivity, getQueue } from "@/server/queue";
import { listPipeline } from "@/server/renewals";
import { isRole, ROLES } from "@/server/roles";
import { FIRST_DAY } from "@/server/simulator";
import { isBillDone, isRenewalDone, isTransferDone } from "@/server/tasks";

export const metadata: Metadata = { title: "Queue" };

export default async function QueuePage() {
  // Each page checks the sign-in itself. Next.js can send a page without its layout.
  await requireVisitor();
  const pool = getPool();
  const [
    items,
    drafts,
    corrections,
    disputes,
    differences,
    activity,
    transferDone,
    all,
    next,
    openBills,
    runs,
    allBuying,
    billDone,
    renewalDone,
    today,
  ] = await Promise.all([
    getQueue(pool),
    listDrafts(pool),
    listWaitingAdjustments(pool),
    listDisputes(pool),
    listDifferences(pool, true),
    getActivity(pool),
    isTransferDone(pool),
    listOrders(pool),
    getClose(pool, addMonths(monthStart(FIRST_DAY), -1)),
    listBills(pool, { open: true }),
    listPaymentRuns(pool, true),
    listVendorOrders(pool),
    isBillDone(pool),
    isRenewalDone(pool),
    getToday(pool),
  ]);
  const renewals = (await listPipeline(pool, today)).filter((row) => row.status === "waiting");
  const isJulyLocked = next?.status === "locked";
  const orders = all.filter(isWaiting);
  const bills = openBills.filter((bill) => bill.status === "new" || bill.status === "held");
  const buying = allBuying.filter((order) => order.status === "waiting");
  const count =
    items.length +
    drafts.length +
    corrections.length +
    disputes.length +
    differences.length +
    bills.length +
    runs.length +
    buying.length +
    renewals.length +
    orders.length;
  return (
    <>
      <PageHeader title="Queue">
        {count === 0
          ? "Nothing is waiting for a decision."
          : `${count === 1 ? "One item needs" : `${count} items need`} a decision. The rules handled the rest.`}
      </PageHeader>
      <TaskList
        done={[
          ...(transferDone ? ["transfer" as const] : []),
          ...(billDone ? ["bill" as const] : []),
          ...(renewalDone ? ["renewal" as const] : []),
          ...(isJulyLocked ? ["close" as const] : []),
        ]}
      />
      {count === 0 ? (
        <Panel className="px-5 py-6 sm:px-6">
          <PanelTitle>All the work is done</PanelTitle>
          <p className="mt-1 text-muted">
            New work arrives when you move the clock in the{" "}
            <Link href="/app/simulator">simulator</Link>.
          </p>
        </Panel>
      ) : (
        <Panel className="overflow-hidden">
          <Table label="Work waiting for a decision">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Status</Th>
                <Th className="hidden sm:table-cell">Date</Th>
                <Th right>Amount</Th>
              </tr>
            </thead>
            <tbody>
              {drafts.map((draft) => (
                <tr key={draft.id}>
                  <RowHead>
                    <Link href={`/app/drafts/${draft.id}`} className="font-medium">
                      Review an invoice for {draft.draft.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">
                      {draft.reason === "usage" ? "Unusual usage" : "No purchase order"}
                    </Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(draft.billingDate)}</Td>
                  <Td right>{formatCents(draft.draft.total)}</Td>
                </tr>
              ))}
              {corrections.map((item) => (
                <tr key={item.id}>
                  <RowHead>
                    <Link href={`/app/corrections/${item.id}`} className="font-medium">
                      Approve a {item.kind} for {item.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">Waits for approval</Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(item.requested)}</Td>
                  <Td right>{formatCents(item.amount)}</Td>
                </tr>
              ))}
              {disputes.map((item) => (
                <tr key={item.id}>
                  <RowHead>
                    <Link href={`/app/invoices/${item.invoiceNumber}`} className="font-medium">
                      Answer a dispute from {item.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">Disputed</Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(item.opened)}</Td>
                  <Td right>{formatCents(item.amount)}</Td>
                </tr>
              ))}
              {orders.map((item) => (
                <tr key={item.id}>
                  <RowHead>
                    <Link href={`/app/orders/${item.id}`} className="font-medium">
                      {orderTask(item)}
                    </Link>
                  </RowHead>
                  <Td>
                    <OrderTag order={item} />
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(item.imported)}</Td>
                  <Td right>{item.order && formatCents(orderTotal(item.order))}</Td>
                </tr>
              ))}
              {bills.map((bill) => (
                <tr key={bill.id}>
                  <RowHead>
                    <Link href={`/app/purchasing/bills/${bill.id}`} className="font-medium">
                      {bill.status === "new" ? "Read" : "Decide on"} a bill from {bill.vendor}
                    </Link>
                  </RowHead>
                  <Td>
                    <BillTag status={bill.status} />
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(bill.arrived)}</Td>
                  <Td right>{bill.reading && formatCents(bill.reading.total)}</Td>
                </tr>
              ))}
              {runs.map((run) => (
                <tr key={run.number}>
                  <RowHead>
                    <Link href="/app/purchasing" className="font-medium">
                      Approve payment run {run.number}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">Waits for approval</Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(run.prepared)}</Td>
                  <Td right>{formatCents(run.total)}</Td>
                </tr>
              ))}
              {buying.map((order) => (
                <tr key={order.number}>
                  <RowHead>
                    <Link href={`/app/purchasing/orders/${order.number}`} className="font-medium">
                      Approve order {order.number} with {order.vendor}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">Waits for approval</Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(order.placed)}</Td>
                  <Td right>{formatCents(order.total)}</Td>
                </tr>
              ))}
              {renewals.map(({ arr, record }) => (
                <tr key={record.id}>
                  <RowHead>
                    <Link href={`/app/renewals/${record.id}`} className="font-medium">
                      Approve the renewal of {record.contract.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">Waits for approval</Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(record.contract.end)}</Td>
                  <Td right>{formatCents(arr)}</Td>
                </tr>
              ))}
              {differences.map((item) => (
                <tr key={item.id}>
                  <RowHead>
                    <Link href="/app/bank" className="font-medium">
                      Explain a difference at the bank
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone="warn">
                      {item.kind === "bank line" ? "Not in the ledger" : "Short payout"}
                    </Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(item.found)}</Td>
                  <Td right>{formatCents(Math.abs(item.amount))}</Td>
                </tr>
              ))}
              {items.map((item) => (
                <tr key={item.paymentId}>
                  <RowHead>
                    <Link href={`/app/payments/${item.paymentId}`} className="font-medium">
                      Match a payment from {item.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag
                      tone={
                        item.state === "needs a match" || item.state === "unknown sender"
                          ? "plain"
                          : "agent"
                      }
                    >
                      {item.state[0]?.toUpperCase() + item.state.slice(1)}
                    </Tag>
                  </Td>
                  <Td className="hidden sm:table-cell">{formatDate(item.received)}</Td>
                  <Td right>{formatCents(item.amount)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle>Recent activity</PanelTitle>
        {activity.length === 0 ? (
          <p className="mt-1 text-muted">Nobody has done anything since the last reset.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5">
            {activity.map((event) => (
              <li key={event.id}>
                {event.visitorNumber === null ? "The company" : `Visitor ${event.visitorNumber}`}
                {isRole(event.role) && `, as ${ROLES[event.role].toLowerCase()},`} {event.action} (
                {event.subject})
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
