import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EntryTable } from "@/components/entry-table";
import { InvoiceLines } from "@/components/invoice-lines";
import { PageHeader, Panel, PanelTitle, RecordId } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { listInvoices } from "@/server/reports";

export const metadata: Metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ number: string }> }) {
  await requireVisitor();
  const { number } = await params;
  const pool = getPool();
  const [invoice] = await listInvoices(pool, { number });
  if (!invoice) notFound();
  const [entry] = await listEntries(pool, { source: { type: "invoice", id: number } });
  const { amount, balance, purchaseOrder } = invoice;
  return (
    <>
      <div>
        {invoice.contractId && (
          <Link href={`/app/contracts/${invoice.contractId}`}>{invoice.customer}</Link>
        )}
        <div className="mt-1">
          <PageHeader title={`Invoice ${number}`}>
            Issued {formatDate(invoice.issued)}, due {formatDate(invoice.due, { year: true })}.{" "}
            {balance === 0
              ? "Paid."
              : balance === amount
                ? "Not paid yet."
                : `${formatCents(balance)} still owed.`}
            {purchaseOrder && ` Purchase order ${purchaseOrder}.`}
          </PageHeader>
        </div>
      </div>
      <InvoiceLines invoice={{ charges: invoice.charges, total: amount }} />
      {entry && (
        <Panel className="overflow-hidden">
          <div className="border-line border-b px-5 py-3.5">
            <PanelTitle>
              Ledger entry <RecordId>{entry.number}</RecordId>
            </PanelTitle>
          </div>
          <EntryTable entry={entry} label="Account" />
        </Panel>
      )}
    </>
  );
}
