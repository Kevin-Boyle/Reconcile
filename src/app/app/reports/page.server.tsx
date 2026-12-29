import type { Metadata } from "next";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents, formatWhole } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { monthlyReport, receivablesAging } from "@/server/reports";

export const metadata: Metadata = { title: "Reports" };

export default async function ReportsPage() {
  await requireVisitor();
  const pool = getPool();
  const today = await getToday(pool);
  const [months, aging] = await Promise.all([
    monthlyReport(pool, today),
    receivablesAging(pool, today),
  ]);
  return (
    <>
      <PageHeader title="Reports">
        The last 12 full months. Revenue comes from the ledger, and ARR comes from the contracts in
        force at the end of each month.
      </PageHeader>
      <Panel className="overflow-hidden">
        <Table label="Revenue by month">
          <thead>
            <tr>
              <Th>Month</Th>
              <Th right>ARR</Th>
              <Th right>Subscription</Th>
              <Th right>Usage</Th>
              <Th right>Services</Th>
              <Th right>Deferred revenue</Th>
            </tr>
          </thead>
          <tbody>
            {months.map((row) => (
              <tr key={row.month}>
                <RowHead className="whitespace-nowrap">
                  {formatDate(row.month, { year: true }).replace(" 1,", "")}
                </RowHead>
                <Td right>{formatWhole(row.arr)}</Td>
                <Td right>{formatCents(row.subscription)}</Td>
                <Td right>{formatCents(row.usage)}</Td>
                <Td right>{formatCents(row.service)}</Td>
                <Td right>{formatCents(row.deferred)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5">
          <PanelTitle>What customers owe on {formatDate(today, { year: true })}</PanelTitle>
        </div>
        <Table label="Receivables by age">
          <thead className="border-line border-t">
            <tr>
              <Th>Age</Th>
              <Th right>Invoices</Th>
              <Th right>Amount</Th>
            </tr>
          </thead>
          <tbody>
            {aging.map((row) => (
              <tr key={row.label}>
                <RowHead>{row.label}</RowHead>
                <Td right>{row.invoices}</Td>
                <Td right>{formatCents(row.amount)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <p className="max-w-3xl text-muted">
        Deferred revenue is money billed for service that the customer has not received yet. This
        treatment is a reading of the US standards, and no accountant has checked it.
      </p>
    </>
  );
}
