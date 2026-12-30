import type { Metadata } from "next";
import Link from "next/link";
import { RenewalTag } from "@/components/app/renewal-status";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatWhole, sum } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { getRenewalFacts, listPipeline } from "@/server/renewals";

export const metadata: Metadata = { title: "Renewals" };

export default async function RenewalsPage() {
  await requireVisitor();
  const pool = getPool();
  const today = await getToday(pool);
  const pipeline = await listPipeline(pool, today);
  const rows = await Promise.all(
    pipeline.map(async (row) => ({
      ...row,
      facts: await getRenewalFacts(pool, row.record, today),
    })),
  );
  const open = rows.filter((row) => row.status !== "signed");
  return (
    <>
      <PageHeader title="Renewals">
        Contracts that end in the next nine months. A renewal is a new contract that starts on the
        day after the old one ends.
      </PageHeader>
      {rows.length === 0 ? (
        <Panel className="px-5 py-6 sm:px-6">
          <PanelTitle>No contract ends soon</PanelTitle>
          <p className="mt-1 text-muted">
            Move the clock in the <Link href="/app/simulator">simulator</Link> to bring one closer.
          </p>
        </Panel>
      ) : (
        <Panel className="overflow-hidden">
          <Table label="Contracts that end soon">
            <thead>
              <tr>
                <Th>Customer</Th>
                <Th>Status</Th>
                <Th className="hidden sm:table-cell">Ends</Th>
                <Th right className="hidden md:table-cell">
                  Use of allowance
                </Th>
                <Th right className="hidden md:table-cell">
                  Paid late
                </Th>
                <Th right className="hidden md:table-cell">
                  Overdue
                </Th>
                <Th right className="hidden lg:table-cell">
                  Open disputes
                </Th>
                <Th right>ARR</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ arr, facts, record, status }) => (
                <tr key={record.id}>
                  <RowHead>
                    <Link href={`/app/renewals/${record.id}`} className="font-medium">
                      {record.contract.customer}
                    </Link>
                  </RowHead>
                  <Td>
                    <RenewalTag status={status} />
                  </Td>
                  <Td className="hidden whitespace-nowrap sm:table-cell">
                    {formatDate(record.contract.end, { year: true })}
                  </Td>
                  <Td right className="hidden md:table-cell">
                    {facts.usePercent === null ? "No meter" : `${facts.usePercent}%`}
                  </Td>
                  <Td right className="hidden md:table-cell">
                    {facts.paidLate} of {facts.paidInvoices}
                  </Td>
                  <Td right className="hidden md:table-cell">
                    {facts.overdue > 0 ? formatWhole(facts.overdue) : "None"}
                  </Td>
                  <Td right className="hidden lg:table-cell">
                    {facts.openDisputes || "None"}
                  </Td>
                  <Td right>{formatWhole(arr)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      {open.length > 0 && (
        <p className="max-w-3xl text-muted">
          {formatWhole(sum(open.map((row) => row.arr)))} of ARR ends with these contracts unless
          they renew. The <Link href="/app/planning">forecast</Link> counts a renewal only after the
          customer signs.
        </p>
      )}
    </>
  );
}
