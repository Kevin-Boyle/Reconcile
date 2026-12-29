import type { Metadata } from "next";
import { MatchEvidence } from "@/components/match-evidence";
import { MatchStep } from "@/components/tour/match-step";
import { PageHeader } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { alderFinch } from "@/demo/alder-finch";

export const metadata: Metadata = { title: "Approve a payment match" };

export default function MatchPage() {
  const { bankLine, customer, history, openInvoices, payment, today } = alderFinch;
  return (
    <>
      <PageHeader title={`Match a payment from ${customer}`}>
        {formatCents(payment.amount)} by bank transfer, received {formatDate(today)}
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <MatchEvidence
          summary="Two sets of open invoices add up to this payment, so the rules could not choose. The payment history points to the three oldest."
          evidence={[
            {
              text: "Paid one invoice at a time, oldest first, on its last six transfers",
              source: "Payment history, Feb to Jul",
            },
            {
              text: "Has never paid an invoice before its due date. INV-1063 is not due until Aug 31.",
              source: "Payment history, INV-1063",
            },
            {
              text: "The memo says AUG but names no invoice, so it does not settle the question",
              source: `Bank line ${bankLine}: ${payment.memo}`,
            },
          ]}
          open={openInvoices}
          history={history.flatMap((past) =>
            past.paid.map((paid) => ({ ...paid, received: past.received, amount: past.amount })),
          )}
          today={today}
          runHref="/tour/match/run"
        />
        <MatchStep />
      </div>
    </>
  );
}
