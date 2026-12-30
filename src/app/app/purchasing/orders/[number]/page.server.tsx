import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { answerVendorOrder } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Tag, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { listVendorOrders, orderApprover } from "@/server/purchasing";
import { roleName } from "@/server/roles";

export const metadata: Metadata = { title: "Purchase order" };

export default async function VendorOrderPage({ params }: { params: Promise<{ number: string }> }) {
  const { actor } = await requireVisitor();
  const { number } = await params;
  const [order] = await listVendorOrders(getPool(), { number: number.slice(0, 20) });
  if (!order) notFound();
  const approver = orderApprover(order.total);
  const status = { waiting: "Waits for approval", approved: "Approved", rejected: "Rejected" }[
    order.status
  ];
  return (
    <>
      <div>
        <Link href="/app/purchasing">Purchasing</Link>
        <div className="mt-1">
          <PageHeader
            title={`Order ${order.number}`}
            action={
              <Tag
                tone={
                  { waiting: "warn", approved: "done", rejected: "plain" }[order.status] as "warn"
                }
              >
                {status}
              </Tag>
            }
          >
            {order.vendor}, placed {formatDate(order.placed, { year: true })}
          </PageHeader>
        </div>
      </div>
      <Panel className="overflow-hidden">
        <Table label="Order lines">
          <thead>
            <tr>
              <Th>Item</Th>
              <Th right>Ordered</Th>
              <Th right>Arrived</Th>
              <Th right>Billed</Th>
              <Th right>Price</Th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((line) => (
              <tr key={line.item}>
                <RowHead>{line.item}</RowHead>
                <Td right>{line.quantity.toLocaleString("en-US")}</Td>
                <Td right>{line.received.toLocaleString("en-US")}</Td>
                <Td right>{line.billed.toLocaleString("en-US")}</Td>
                <Td right>{formatCents(line.unitPrice)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      {order.status === "waiting" && (
        <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
          <PanelTitle>Approve {formatCents(order.total)}</PanelTitle>
          <ActionButtons
            isMain
            isAllowed={actor.role === approver}
            who={`Only the ${roleName(approver)} can decide this.`}
            actions={[
              {
                label: "Approve",
                run: answerVendorOrder.bind(null, { number: order.number, approve: true }),
              },
              {
                label: "Reject",
                run: answerVendorOrder.bind(null, { number: order.number, approve: false }),
              },
            ]}
          />
        </Panel>
      )}
      {order.status === "approved" && (
        <Panel className="px-5 py-4 sm:px-6">
          <PanelTitle>Deliveries</PanelTitle>
          {order.deliveries.length === 0 && <p className="mt-1 text-muted">Nothing arrived yet.</p>}
          <ul className="mt-2">
            {order.deliveries.map((delivery) => (
              <li key={delivery.date}>
                {formatDate(delivery.date, { year: true })}:{" "}
                {delivery.lines
                  .map((line) => `${line.item}, ${line.quantity.toLocaleString("en-US")}`)
                  .join("; ")}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
