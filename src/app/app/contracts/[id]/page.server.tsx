import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BurnDown } from "@/components/app/burn-down";
import { ContractTimeline } from "@/components/contract-timeline";
import { PageHeader, Panel, PanelTitle, RecordId, RowHead, Table, Td, Th } from "@/components/ui";
import { billingPeriods, recurringCharges, totalContractValue } from "@/core/billing";
import { contractMonths } from "@/core/contract";
import { addDays, addMonths, formatDate, type IsoDate, minDate } from "@/core/dates";
import { formatCents, formatCount, sum } from "@/core/money";
import { forecastPurchaseOrder } from "@/core/purchase-orders";
import { requireVisitor } from "@/server/auth";
import { listUsageMonths } from "@/server/billing";
import { getToday } from "@/server/cash";
import { listContracts, listPurchaseOrders, type PurchaseOrder } from "@/server/contracts";
import { getPool } from "@/server/db";
import { listExceptions } from "@/server/orders";
import { PIPELINE_DAYS } from "@/server/renewals";
import { type IssuedInvoice, listInvoices } from "@/server/reports";
import { roleName } from "@/server/roles";

export const metadata: Metadata = { title: "Contract" };

function describeOrder(order: PurchaseOrder, invoices: IssuedInvoice[]) {
  const paid = invoices.filter((invoice) => invoice.purchaseOrder === order.number).reverse();
  let left = order.value;
  const points = [
    { date: order.starts, left },
    ...paid.map((invoice) => {
      left -= invoice.amount;
      return { date: invoice.issued, left };
    }),
  ];
  const last = paid.at(-1);
  if (!last) return { points, forecast: [], text: "No invoice has used this order yet." };
  const result = forecastPurchaseOrder({
    ...order,
    start: order.starts,
    end: order.ends,
    invoices: paid.map((i) => i.amount),
  });
  const forecast: { date: IsoDate; left: number }[] = [];
  let date = last.issued;
  while (left > 0 && date < order.ends) {
    date = minDate(addMonths(date, 1), order.ends);
    left -= result.averageMonthly;
    forecast.push({ date, left });
  }
  const month = (value: IsoDate) => formatDate(value, { year: true }).replace(/ \d+,/, "");
  const { runsOutAtAverage: average, runsOutAtGrowth: growth } = result;
  const text =
    average || growth
      ? `It runs out in ${month(average ?? (growth as IsoDate))} at the recent average` +
        `${growth && growth !== average ? `, or in ${month(growth)} if usage keeps growing` : ""}. It ends in ${month(order.ends)}.`
      : `It lasts until it ends in ${month(order.ends)}.`;
  return { points, forecast, text };
}

export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  await requireVisitor();
  const { id } = await params;
  const pool = getPool();
  const all = await listContracts(pool);
  const record = all.find((item) => item.id === id);
  if (!record) notFound();
  const nextTerm = all.find((item) => item.contract.renews === id)?.id;
  const { contract } = record;
  const [today, invoices, usage, orders, exceptions] = await Promise.all([
    getToday(pool),
    listInvoices(pool, { contractId: id }),
    listUsageMonths(pool, id),
    listPurchaseOrders(pool, id),
    listExceptions(pool, id),
  ]);
  const order = orders.filter((o) => o.starts <= today).at(-1);
  const recent = usage.slice(-3).map((month) => month.amount);
  const next = billingPeriods(contract)
    .filter((period) => period.start > today)
    .slice(0, 6);
  return (
    <>
      <div>
        <Link href="/app/contracts">Contracts</Link>
        <div className="mt-1">
          <PageHeader title={contract.customer}>
            Contract <RecordId>{id}</RecordId>, {contractMonths(contract).length} months from{" "}
            {formatDate(contract.start, { year: true })}, net {contract.netDays}. Fixed fees total{" "}
            {formatCents(totalContractValue(contract))}.
          </PageHeader>
        </div>
      </div>
      {(contract.renews || nextTerm || contract.end <= addDays(today, PIPELINE_DAYS)) && (
        <p>
          {contract.renews && (
            <>
              This contract continues{" "}
              <Link href={`/app/contracts/${contract.renews}`}>{contract.renews}</Link>.{" "}
            </>
          )}
          {nextTerm ? (
            <>
              The customer signed the next term,{" "}
              <Link href={`/app/contracts/${nextTerm}`}>{nextTerm}</Link>.
            </>
          ) : (
            contract.end <= addDays(today, PIPELINE_DAYS) && (
              <>
                It {contract.end < today ? "ended" : "ends"} on{" "}
                {formatDate(contract.end, { year: true })}.{" "}
                <Link href={`/app/renewals/${id}`}>Open the renewal</Link>
              </>
            )
          )}
        </p>
      )}
      <ContractTimeline contract={contract} />
      {exceptions.length > 0 && (
        <Panel className="px-5 py-4 sm:px-6">
          <PanelTitle>Terms that are not standard</PanelTitle>
          <ul className="mt-1.5 flex flex-col gap-1">
            {exceptions.map((item) => (
              <li key={item.id}>
                {item.detail}
                <span className="text-muted">
                  {item.clause && `, clause ${item.clause}`}. Accepted by the{" "}
                  {roleName(item.approvedRole)}.
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {order && <BurnDown {...order} {...describeOrder(order, invoices)} />}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle>Issued invoices</PanelTitle>
          </div>
          <Table label="Issued invoices">
            <thead className="border-line border-t">
              <tr>
                <Th>Invoice</Th>
                <Th>Issued</Th>
                <Th>Status</Th>
                <Th right>Amount</Th>
              </tr>
            </thead>
            <tbody>
              {invoices.slice(0, 6).map((invoice) => (
                <tr key={invoice.number}>
                  <RowHead>
                    <Link href={`/app/invoices/${invoice.number}`}>
                      <RecordId>{invoice.number}</RecordId>
                    </Link>
                  </RowHead>
                  <Td>{formatDate(invoice.issued)}</Td>
                  <Td>{invoice.balance === 0 ? "Paid" : invoice.due < today ? "Late" : "Open"}</Td>
                  <Td right>{formatCents(invoice.amount)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
        <Panel className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle>Next invoices</PanelTitle>
          </div>
          <Table label="Next invoices">
            <thead className="border-line border-t">
              <tr>
                <Th>Date</Th>
                <Th right>Fixed fees</Th>
                {contract.usage.length > 0 && <Th right>Usage, estimate</Th>}
              </tr>
            </thead>
            <tbody>
              {next.map((period) => (
                <tr key={period.start}>
                  <RowHead>{formatDate(period.start, { year: true })}</RowHead>
                  <Td right>
                    {formatCents(sum(recurringCharges(contract, period).map((c) => c.amount)))}
                  </Td>
                  {contract.usage.length > 0 && (
                    <Td right>
                      {recent.length > 0
                        ? `${formatCents(Math.min(...recent))} to ${formatCents(Math.max(...recent))}`
                        : "No history"}
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
          {contract.usage.length > 0 && (
            <p className="px-5 py-3 text-[13px] text-muted">
              The estimate is the lowest and highest of the last three months.
            </p>
          )}
        </Panel>
      </div>
      {usage.length > 0 && (
        <Panel className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle>API calls by month</PanelTitle>
          </div>
          <Table label="API calls by month">
            <thead className="border-line border-t">
              <tr>
                <Th>Month</Th>
                <Th right>API calls</Th>
                <Th right>Charge</Th>
              </tr>
            </thead>
            <tbody>
              {usage
                .slice(-6)
                .reverse()
                .map((month) => (
                  <tr key={month.month}>
                    <RowHead>{formatDate(month.month, { year: true }).replace(" 1,", "")}</RowHead>
                    <Td right>{formatCount(month.quantity)}</Td>
                    <Td right>{formatCents(month.amount)}</Td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </Panel>
      )}
    </>
  );
}
