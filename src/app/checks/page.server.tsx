import type { Metadata } from "next";
import Link from "next/link";
import { PRODUCT } from "@/brand";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th, Tick } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { checkBooksRecently } from "@/server/checks";
import { getPool } from "@/server/db";
import { getDayChecks } from "@/server/queue";

export const metadata: Metadata = { title: "Checks on the books" };
export const dynamic = "force-dynamic";

/** Anyone can open this page without a sign-in. */
export default async function ChecksPage() {
  const pool = getPool();
  const [checks, days] = await Promise.all([checkBooksRecently(), getDayChecks(pool)]);
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/">{PRODUCT}</Link>
      <PageHeader title="Checks on the books">
        The platform compares its ledger with its records after every simulated day.
      </PageHeader>
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle note="These ran in the last ten seconds.">Now</PanelTitle>
        <ul className="mt-2">
          {checks.map((check) => (
            <Tick key={check.label} {...check} />
          ))}
        </ul>
      </Panel>
      <Panel className="overflow-hidden">
        <Table label="Checks by day">
          <thead>
            <tr>
              <Th>Simulated day</Th>
              <Th>Result</Th>
            </tr>
          </thead>
          <tbody>
            {days.map(({ day, checks: total, failed }) => (
              <tr key={day}>
                <RowHead>{formatDate(day, { year: true })}</RowHead>
                <Td>
                  {failed.length === 0 ? `All ${total} passed` : `Failed: ${failed.join("; ")}`}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </main>
  );
}
