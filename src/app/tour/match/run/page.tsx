import type { Metadata } from "next";
import Link from "next/link";
import { RunView } from "@/components/run-view";
import { PageHeader } from "@/components/ui";
import { matchPayment } from "@/core/matching";
import { formatCents, sum } from "@/core/money";
import { alderFinch } from "@/demo/alder-finch";

export const metadata: Metadata = { title: "How the agent matched this payment" };

const short = (numbers: string[]) => numbers.join(", ");

export default function RunPage() {
  const { bankLine, history, openInvoices, payment } = alderFinch;
  const match = matchPayment(payment, openInvoices);
  const sets = match.kind === "ambiguous" ? match.sets : [];
  return (
    <>
      <div>
        <Link href="/tour/match">Back to the proposal</Link>
        <div className="mt-1">
          <PageHeader title="How the agent matched this payment">
            An example written by hand. A recording of a real run will replace it.
          </PageHeader>
        </div>
      </div>
      <RunView
        steps={[
          {
            title: "Read the payment",
            result: `Bank line ${bankLine}: ${formatCents(payment.amount)}, memo ${payment.memo}`,
            by: "agent",
          },
          {
            title: "Looked up open invoices",
            result: `${openInvoices.length} invoices, ${formatCents(sum(openInvoices.map((i) => i.balance)))} in total`,
            by: "agent",
          },
          {
            title: "Asked for the sets that add up",
            result: `${sets.length} sets: ${sets.map(short).join("; or ")}`,
            by: "code",
          },
          {
            title: `Read the last ${history.length} transfers`,
            result: "Each paid the oldest open invoice. None paid before the due date.",
            by: "agent",
          },
          {
            title: "Wrote a proposal",
            result: "The three oldest invoices, with three pieces of evidence",
            by: "agent",
          },
          {
            title: "Checked the proposal",
            result: "Same customer, adds up, all open, and the month is open",
            by: "code",
          },
        ]}
        facts={[
          ["Outcome", "Waiting for a billing specialist"],
          ["Time and cost", "Shown once a real run is recorded"],
        ]}
      />
    </>
  );
}
