import type { Metadata } from "next";
import { MatchEvidence } from "@/components/match-evidence";
import { MatchStep } from "@/components/tour/match-step";
import { PageHeader } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { alderFinch } from "@/demo/alder-finch";
import { exampleEvidence, exampleSummary } from "@/demo/alder-finch-example";

export const metadata: Metadata = { title: "Approve a payment match" };

export default function MatchPage() {
  const { customer, history, openInvoices, payment, today } = alderFinch;
  return (
    <>
      <PageHeader title={`Match a payment from ${customer}`}>
        {formatCents(payment.amount)} by bank transfer, received {formatDate(today)}
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <MatchEvidence
          summary={exampleSummary}
          evidence={exampleEvidence}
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
