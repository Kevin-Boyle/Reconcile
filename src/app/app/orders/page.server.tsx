import type { Metadata } from "next";
import Link from "next/link";
import { ImportOrders } from "@/components/app/import-orders";
import { OrderTag, orderCustomer } from "@/components/app/order-status";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { orderTotal, VENDORS } from "@/crm/order";
import { requireVisitor } from "@/server/auth";
import { getConnection } from "@/server/crm";
import { getPool } from "@/server/db";
import { listOrders } from "@/server/orders";

export const metadata: Metadata = { title: "Orders" };

export default async function OrdersPage() {
  await requireVisitor();
  const pool = getPool();
  const [orders, { isOn, vendor }] = await Promise.all([listOrders(pool), getConnection(pool)]);
  return (
    <>
      <PageHeader title="Orders" action={isOn && <ImportOrders vendor={VENDORS[vendor]} />}>
        Sold orders from the CRM. An order becomes a contract after a person confirms its terms.
      </PageHeader>
      {orders.length === 0 ? (
        <Panel className="px-5 py-6 sm:px-6">
          <PanelTitle>No orders yet</PanelTitle>
          <p className="mt-1 text-muted">
            {isOn ? (
              `Import them from ${VENDORS[vendor]}. This changes nothing there.`
            ) : (
              <>
                The CRM is off. Switch one on in <Link href="/app/connections">Connections</Link>.
              </>
            )}
          </p>
        </Panel>
      ) : (
        <Panel className="overflow-hidden">
          <Table label="Orders">
            <thead>
              <tr>
                <Th>Customer</Th>
                <Th>Status</Th>
                <Th className="hidden sm:table-cell">From</Th>
                <Th className="hidden md:table-cell">Starts</Th>
                <Th right>Fixed fees</Th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <RowHead>
                    <Link href={`/app/orders/${order.id}`} className="font-medium">
                      {orderCustomer(order)}
                    </Link>
                  </RowHead>
                  <Td>
                    <OrderTag order={order} />
                  </Td>
                  <Td className="hidden sm:table-cell">{VENDORS[order.vendor]}</Td>
                  <Td className="hidden md:table-cell">
                    {order.order && formatDate(order.order.start, { year: true })}
                  </Td>
                  <Td right>{order.order && formatCents(orderTotal(order.order))}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
    </>
  );
}
