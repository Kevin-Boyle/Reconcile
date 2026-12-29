import type { Metadata } from "next";
import Link from "next/link";
import { EntryTable } from "@/components/entry-table";
import { InvoiceLines } from "@/components/invoice-lines";
import { ButtonLink, PageHeader, Panel, PanelTitle, RecordId } from "@/components/ui";
import { draftInvoice } from "@/core/billing";
import { formatDate } from "@/core/dates";
import { invoiceEntry } from "@/core/ledger";
import { sum } from "@/core/money";
import { contractPosition } from "@/core/revenue";
import { brightwater, earlierUsage, juneUsage } from "@/demo/brightwater";

export const metadata: Metadata = { title: "Check an invoice" };

const ISSUED = "2026-07-01";

export default function InvoicePage() {
  const invoice = draftInvoice(brightwater, ISSUED, [juneUsage], brightwater.promoCredit);
  const entry = invoiceEntry(invoice, contractPosition(brightwater, ISSUED));
  const average = sum(earlierUsage) / earlierUsage.length;
  const increase = Math.round((juneUsage.quantity / average - 1) * 100);
  const issued = formatDate(ISSUED);
  const history = [
    ["Prepared", "By the billing run, from the contract"],
    [
      "Sent for review",
      `June usage was ${increase}% above its three-month average. Above 20%, the account owner must approve.`,
    ],
    ["Approved", "By the account owner"],
    ["Issued", "Placed in the demo outbox. The demo cannot send email."],
  ];
  return (
    <>
      <div>
        <Link href="/tour/contract">{brightwater.customer}</Link>
        <div className="mt-1">
          <PageHeader
            title="Invoice INV-1049"
            action={
              <ButtonLink href="/tour/agents" look="primary">
                Next: the test results
              </ButtonLink>
            }
          >
            Issued {issued}, due {formatDate(invoice.due, { year: true })}
          </PageHeader>
        </div>
      </div>
      <InvoiceLines invoice={invoice} />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
        <Panel className="overflow-hidden">
          <div className="border-line border-b px-5 py-3.5">
            <PanelTitle note="Part of the fixed fee was earned before it was billed, because the seats were free for three months.">
              Ledger entry <RecordId>JE-2214</RecordId>
            </PanelTitle>
          </div>
          <EntryTable entry={entry} label="Account" />
        </Panel>
        <Panel className="px-5 py-4">
          <PanelTitle>History on {issued}</PanelTitle>
          <dl className="mt-2 flex flex-col gap-2.5">
            {history.map(([step, detail]) => (
              <div key={step}>
                <dt className="font-medium">{step}</dt>
                <dd className="text-muted">{detail}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      </div>
    </>
  );
}
