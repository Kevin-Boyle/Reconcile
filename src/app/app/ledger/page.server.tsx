import type { Metadata } from "next";
import { EntryTable } from "@/components/entry-table";
import { PageHeader, Panel, PanelTitle, RecordId, Tick } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { requireVisitor } from "@/server/auth";
import { checkBooksNow } from "@/server/checks";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";

export const metadata: Metadata = { title: "Ledger" };

export default async function LedgerPage() {
  // Each page checks the sign-in itself. Next.js can send a page without its layout.
  await requireVisitor();
  const pool = getPool();
  const [entries, checks] = await Promise.all([listEntries(pool), checkBooksNow()]);
  return (
    <>
      <PageHeader title="Ledger">
        Every entry, newest first. A posted entry cannot be edited, only reversed.
      </PageHeader>
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle note="These run each time this page loads.">Checks on the books</PanelTitle>
        <ul className="mt-2 grid gap-x-6 sm:grid-cols-2">
          {checks.map((check) => (
            <Tick key={check.label} {...check} />
          ))}
        </ul>
      </Panel>
      {entries.map((entry) => (
        <Panel key={entry.id} className="overflow-hidden">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-line border-b px-5 py-3">
            <h2 className="font-semibold">{entry.description}</h2>
            <span className="text-muted">
              <RecordId>{entry.number}</RecordId>, {formatDate(entry.date)}
            </span>
          </div>
          <EntryTable entry={entry} label="Account" />
        </Panel>
      ))}
    </>
  );
}
