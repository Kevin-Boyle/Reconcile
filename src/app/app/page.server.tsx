import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Tag, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { getPool } from "@/server/db";
import { getActivity, getQueue } from "@/server/queue";
import { isRole, ROLES } from "@/server/roles";

export const metadata: Metadata = { title: "Queue" };

export default async function QueuePage() {
  const pool = getPool();
  const [items, activity] = await Promise.all([getQueue(pool), getActivity(pool)]);
  return (
    <>
      <PageHeader title="Queue">
        {items.length === 0
          ? "Nothing is waiting for a decision."
          : `${items.length === 1 ? "One payment needs" : `${items.length} payments need`} a decision. The rules matched the rest.`}
      </PageHeader>
      {items.length === 0 ? (
        <Panel className="px-5 py-6 sm:px-6">
          <PanelTitle>All payments are matched</PanelTitle>
          <p className="mt-1 text-muted">
            New work appears here after the demo company is reset. You can read the entries in the{" "}
            <Link href="/app/ledger">ledger</Link>.
          </p>
        </Panel>
      ) : (
        <Panel className="overflow-hidden">
          <Table label="Payments waiting for a decision">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Status</Th>
                <Th className="hidden sm:table-cell">Received</Th>
                <Th right>Amount</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.paymentId}>
                  <RowHead>
                    <Link href={`/app/payments/${item.paymentId}`} className="font-medium">
                      Match a payment from {item.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <Tag tone={item.state === "needs a match" ? "plain" : "agent"}>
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
                Visitor {event.visitorNumber}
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
