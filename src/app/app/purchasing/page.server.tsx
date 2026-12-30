import type { Metadata } from "next";
import Link from "next/link";
import { answerRun } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { BillTag } from "@/components/app/bill-status";
import { OrderForm, RunForm } from "@/components/app/buy";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Tag, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { OFFICE_SUPPLIER } from "@/demo/suppliers";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import {
  listBills,
  listPaymentRuns,
  listVendorOrders,
  MAX_ITEMS,
  runApprover,
  type VendorOrder,
} from "@/server/purchasing";
import { roleName } from "@/server/roles";

export const metadata: Metadata = { title: "Purchasing" };

function progress(order: VendorOrder): string {
  if (order.status !== "approved") {
    return order.status === "waiting" ? "Waits for approval" : "Rejected";
  }
  const ordered = order.lines.reduce((total, line) => total + line.quantity, 0);
  const received = order.lines.reduce((total, line) => total + line.received, 0);
  const share = `${received.toLocaleString("en-US")} of ${ordered.toLocaleString("en-US")}`;
  return `${share} arrived`;
}

export default async function PurchasingPage() {
  const { actor } = await requireVisitor();
  const pool = getPool();
  const [bills, orders, runs] = await Promise.all([
    listBills(pool),
    listVendorOrders(pool),
    listPaymentRuns(pool),
  ]);
  const waiting = runs.find((run) => run.status === "waiting");
  const payable = bills.flatMap(({ amount, id, reading, runNumber, status, vendor }) =>
    status === "approved" && !runNumber && reading && amount
      ? [{ id, vendor, number: reading.number, due: reading.due, amount }]
      : [],
  );
  const shown = bills.slice(0, 15);
  return (
    <>
      <PageHeader title="Purchasing">
        Each bill is compared with its order and with what arrived. A bill that agrees is approved
        without a person.
      </PageHeader>
      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5">
          <PanelTitle>Bills</PanelTitle>
        </div>
        <Table label="Bills">
          <thead className="border-line border-t">
            <tr>
              <Th>Supplier</Th>
              <Th>Status</Th>
              <Th className="hidden sm:table-cell">Arrived</Th>
              <Th className="hidden md:table-cell">Order</Th>
              <Th right>Total</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((bill) => (
              <tr key={bill.id}>
                <RowHead>
                  <Link href={`/app/purchasing/bills/${bill.id}`} className="font-medium">
                    {bill.vendor}
                    {bill.reading ? `, ${bill.reading.number}` : ""}
                  </Link>
                </RowHead>
                <Td>
                  <BillTag status={bill.status} />
                </Td>
                <Td className="hidden sm:table-cell">{formatDate(bill.arrived)}</Td>
                <Td className="hidden md:table-cell">{bill.reading?.order}</Td>
                <Td right>
                  {(bill.amount ?? bill.reading) &&
                    formatCents(bill.amount ?? bill.reading?.total ?? 0)}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
        <PanelTitle note="One role prepares a payment and another approves it. The bank here is simulated.">
          Pay suppliers
        </PanelTitle>
        {waiting ? (
          <>
            <p>
              Run {waiting.number} pays {formatCents(waiting.total)} for{" "}
              {waiting.bills.length === 1 ? "one bill" : `${waiting.bills.length} bills`}:
            </p>
            <ul>
              {waiting.bills.map((bill) => (
                <li key={bill.id}>
                  {bill.vendor}, {bill.number}, {formatCents(bill.amount)}, due{" "}
                  {formatDate(bill.due)}
                </li>
              ))}
            </ul>
            <ActionButtons
              isMain
              isAllowed={actor.role === runApprover(waiting.total)}
              who={`Only the ${roleName(runApprover(waiting.total))} can decide this.`}
              actions={[
                {
                  label: "Approve and pay",
                  run: answerRun.bind(null, { number: waiting.number, approve: true }),
                },
                {
                  label: "Reject the run",
                  run: answerRun.bind(null, { number: waiting.number, approve: false }),
                },
              ]}
            />
          </>
        ) : payable.length > 0 ? (
          <RunForm
            // A decided bill must not stay in the list of a form that is open.
            key={payable.map((bill) => bill.id).join()}
            bills={payable}
            isAllowed={actor.role === "billing_specialist"}
          />
        ) : (
          <p>No approved bill waits for payment.</p>
        )}
      </Panel>

      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5">
          <PanelTitle>Purchase orders</PanelTitle>
        </div>
        <Table label="Purchase orders">
          <thead className="border-line border-t">
            <tr>
              <Th>Order</Th>
              <Th>Progress</Th>
              <Th className="hidden sm:table-cell">Placed</Th>
              <Th right>Total</Th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.number}>
                <RowHead>
                  <Link href={`/app/purchasing/orders/${order.number}`} className="font-medium">
                    {order.number}, {order.vendor}
                  </Link>
                </RowHead>
                <Td>
                  {order.status === "waiting" ? (
                    <Tag tone="warn">{progress(order)}</Tag>
                  ) : (
                    progress(order)
                  )}
                </Td>
                <Td className="hidden sm:table-cell">{formatDate(order.placed, { year: true })}</Td>
                <Td right>{formatCents(order.total)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      <Panel className="flex flex-col gap-3 p-5 sm:px-6">
        <PanelTitle note={`From ${OFFICE_SUPPLIER}. It delivers five days after the approval.`}>
          Ask for office equipment
        </PanelTitle>
        <OrderForm
          max={MAX_ITEMS}
          isAllowed={actor.role === "billing_specialist" || actor.role === "account_owner"}
        />
      </Panel>
    </>
  );
}
