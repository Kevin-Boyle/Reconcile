import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AskAgent, LiveReview } from "@/components/app/live-review";
import { EntryTable } from "@/components/entry-table";
import { MatchEvidence } from "@/components/match-evidence";
import { ButtonLink, PageHeader, Panel, PanelTitle } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getEarlierPayments, getOpenInvoices, getPayment, getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { getLastProposal, getLastRun } from "@/server/queue";

export const metadata: Metadata = { title: "Match a payment" };

export default async function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requireVisitor();
  const pool = getPool();
  const payment = await getPayment(pool, id);
  if (!payment) notFound();
  const [today, open, history, last, run] = await Promise.all([
    getToday(pool),
    getOpenInvoices(pool, payment.customerId),
    getEarlierPayments(pool, payment.customerId),
    getLastProposal(pool, id),
    getLastRun(pool, id),
  ]);
  const proposal = last?.status === "rejected" ? null : last;
  const isMatched = payment.unapplied === 0;
  const [entry] = proposal?.entryId ? await listEntries(pool, { id: proposal.entryId }) : [];

  return (
    <>
      <div>
        <Link href="/app">Back to the queue</Link>
        <div className="mt-1">
          <PageHeader title={`Match a payment from ${payment.customer}`}>
            {formatCents(payment.amount)} by bank transfer, received {formatDate(payment.received)}
          </PageHeader>
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <MatchEvidence
          summary={proposal?.summary ?? `The memo says ${payment.memo}.`}
          evidence={proposal?.evidence ?? []}
          open={open}
          history={history}
          today={today}
          runHref={run && `/app/runs/${run.id}`}
          note={proposal?.isExample ? "An example written by hand" : null}
        />
        {proposal?.status === "waiting" && (
          <LiveReview
            proposalId={proposal.id}
            payment={{ reference: payment.id, amount: payment.unapplied }}
            today={today}
            open={open}
            choices={proposal.choices}
            canDecide={actor.role === "billing_specialist"}
          />
        )}
        {isMatched && (
          <Panel className="flex flex-col gap-4 p-5 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2" role="status">
              <PanelTitle>This payment is matched</PanelTitle>
              {entry && (
                <span className="text-[13px] font-medium text-accent">
                  Posted as {entry.number}
                </span>
              )}
            </div>
            {entry && (
              <div className="overflow-hidden rounded-lg border border-line">
                <EntryTable entry={entry} label="Ledger entry" />
              </div>
            )}
            <div className="flex flex-wrap gap-2.5">
              <ButtonLink href="/app" look="primary">
                Back to the queue
              </ButtonLink>
              <ButtonLink href="/app/ledger">See the ledger</ButtonLink>
            </div>
          </Panel>
        )}
        {!isMatched && !proposal && (
          <AskAgent
            paymentId={id}
            last={
              last?.status === "rejected"
                ? "The last proposal was rejected."
                : run && `The last run ended without a proposal. ${run.outcome ?? ""}`
            }
          />
        )}
      </div>
    </>
  );
}
