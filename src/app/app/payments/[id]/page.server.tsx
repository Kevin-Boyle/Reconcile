import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CorrectionForm, SenderForm, WaitingCorrection } from "@/components/app/corrections";
import { AskAgent, HandMatch, LiveReview } from "@/components/app/live-review";
import { EntryTable } from "@/components/entry-table";
import { MatchEvidence } from "@/components/match-evidence";
import { ButtonLink, PageHeader, Panel, PanelTitle } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { type MatchResult, matchPayment } from "@/core/matching";
import { formatCents } from "@/core/money";
import { listPaymentAdjustments, listPossibleSenders, REASONS } from "@/server/adjustments";
import { requireVisitor } from "@/server/auth";
import { getEarlierPayments, getOpenInvoices, getPayment, getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { getLastProposal, getLastRun } from "@/server/queue";

export const metadata: Metadata = { title: "Match a payment" };

function whyItStopped(result: MatchResult): string {
  if (result.kind === "ambiguous") {
    return "More than one set of invoices adds up to this payment, so the rules stopped.";
  }
  return result.kind === "none"
    ? `The rules could not match this payment. ${result.reason}`
    : "An invoice changed after this payment arrived, and the rules can match it now.";
}

export default async function PaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor } = await requireVisitor();
  const pool = getPool();
  const payment = await getPayment(pool, id);
  if (!payment) notFound();
  const [today, open, history, last, run, returns, senders] = await Promise.all([
    getToday(pool),
    getOpenInvoices(pool, payment.customerId),
    getEarlierPayments(pool, payment.customerId),
    getLastProposal(pool, id),
    getLastRun(pool, id),
    listPaymentAdjustments(pool, id),
    payment.customerId === null ? listPossibleSenders(pool, payment.amount) : [],
  ]);
  const proposal = last?.status === "rejected" ? null : last;
  const returned = returns.find((item) => item.status === "approved");
  const waiting = returns.find((item) => item.status === "waiting");
  const isMatched = payment.unapplied === 0 && !returned;
  const entries = isMatched ? await listEntries(pool, { applies: id }) : [];
  const [entry] = entries;
  const rules = matchPayment({ amount: payment.unapplied, memo: payment.memo }, open);
  const canDecide = actor.role === "billing_specialist";

  return (
    <>
      <div>
        <Link href="/app">Back to the queue</Link>
        <div className="mt-1">
          <PageHeader title={`Match a payment from ${payment.customer}`}>
            {formatCents(payment.amount)} by {payment.method === "card" ? "card" : "bank transfer"},
            received {formatDate(payment.received)}
          </PageHeader>
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {payment.customerId === null ? (
          <Panel className="p-5 sm:px-6">
            <PanelTitle>What the bank says</PanelTitle>
            <p className="mt-1.5">
              The memo says {payment.memo}. The bank gives no customer number, so the money stays in
              unapplied cash.
            </p>
          </Panel>
        ) : (
          <MatchEvidence
            summary={proposal?.summary ?? `The memo says ${payment.memo}.`}
            evidence={proposal?.evidence ?? []}
            open={open}
            history={history}
            today={today}
            runHref={run && `/app/runs/${run.id}`}
            note={proposal?.isExample ? "An example written by hand" : null}
          />
        )}
        {proposal?.status === "waiting" && (
          <LiveReview
            proposalId={proposal.id}
            payment={{ reference: payment.id, amount: payment.unapplied, memo: payment.memo }}
            today={today}
            open={open}
            choices={proposal.choices}
            canDecide={canDecide}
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
        {returned && (
          <Panel className="p-5 sm:px-6">
            <PanelTitle>This payment was sent back</PanelTitle>
            <p className="mt-1.5">
              <Link href={`/app/corrections/${returned.id}`}>See the refund</Link>
            </p>
          </Panel>
        )}
        {!isMatched && !returned && !proposal && (
          <div className="flex flex-col gap-5">
            {waiting && <WaitingCorrection {...waiting} />}
            {payment.customerId === null && !waiting && (
              <SenderForm paymentId={id} senders={senders} canDecide={canDecide} />
            )}
            {payment.customerId !== null && (
              <AskAgent
                paymentId={id}
                why={whyItStopped(rules)}
                last={
                  last?.status === "rejected"
                    ? "The last proposal was rejected."
                    : run && `The last run ended without a proposal. ${run.outcome ?? ""}`
                }
              />
            )}
            {open.length > 0 && (
              <HandMatch
                payment={{ reference: payment.id, amount: payment.unapplied, memo: payment.memo }}
                today={today}
                open={open}
                canDecide={canDecide}
              />
            )}
            {!waiting && (
              <CorrectionForm
                title="Send it back"
                paymentId={id}
                options={[
                  {
                    label: "Refund",
                    kind: "refund",
                    lineNumber: null,
                    most: payment.unapplied,
                    reasons: REASONS.refund,
                  },
                ]}
                canPrepare={canDecide}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}
