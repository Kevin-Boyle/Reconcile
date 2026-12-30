import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Decision } from "@/components/app/corrections";
import { EntryTable } from "@/components/entry-table";
import { PageHeader, Panel, PanelTitle, RecordId, Tag } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { APPROVAL_LIMIT, approversFor, getAdjustment } from "@/server/adjustments";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { ROLES } from "@/server/roles";

export const metadata: Metadata = { title: "Correction" };

const EFFECT = {
  "credit memo": "This reduces the invoice. No cash moves.",
  waiver: "This cancels interest. No cash moves.",
  refund: "This sends money back to the customer.",
  "write-off": "This removes a balance that the company does not expect to collect.",
};

export default async function CorrectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requireVisitor();
  const { id } = await params;
  const pool = getPool();
  const correction = z.uuid().safeParse(id).success ? await getAdjustment(pool, id) : null;
  if (!correction) notFound();
  const { decisions, invoiceNumber, kind, paymentId, status } = correction;
  const [approvers, entries] = await Promise.all([
    status === "waiting" ? approversFor(pool, correction) : [],
    listEntries(pool, { source: { type: "adjustment", id } }),
  ]);
  const next = approvers[decisions.length];
  const [entry] = entries;
  return (
    <>
      <div>
        <Link href="/app">Back to the queue</Link>
        <div className="mt-1">
          <PageHeader
            title={`${kind[0]?.toUpperCase()}${kind.slice(1)} of ${formatCents(correction.amount)}`}
          >
            For {correction.customer},{" "}
            {invoiceNumber ? (
              <Link href={`/app/invoices/${invoiceNumber}`}>{invoiceNumber}</Link>
            ) : (
              <Link href={`/app/payments/${paymentId}`}>payment {paymentId}</Link>
            )}
            , asked for on {formatDate(correction.requested, { year: true })}
          </PageHeader>
        </div>
      </div>
      <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <PanelTitle>{correction.reason}</PanelTitle>
          <Tag tone={status === "approved" ? "done" : status === "waiting" ? "warn" : "plain"}>
            {status === "waiting"
              ? "Waits for approval"
              : status === "approved"
                ? "Approved"
                : "Rejected"}
          </Tag>
        </div>
        <p>{EFFECT[kind]}</p>
        {decisions.length > 0 && (
          <ul>
            {decisions.map((decision, i) => (
              <li key={decision.role}>
                {status === "rejected" && i === decisions.length - 1 ? "Rejected" : "Approved"} by
                Visitor {decision.visitorNumber}, as {ROLES[decision.role]}, on{" "}
                {formatDate(decision.date)}
              </li>
            ))}
          </ul>
        )}
        {next && (
          <>
            <p className="text-muted">
              {approvers.length === 2
                ? `Credits and refunds above ${formatCents(APPROVAL_LIMIT)} need the controller and then the CFO. Credits to one customer add up over a quarter.`
                : next === "cfo"
                  ? `The CFO decides this above ${formatCents(APPROVAL_LIMIT)}.`
                  : `The controller decides this up to ${formatCents(APPROVAL_LIMIT)}.`}
            </p>
            <Decision
              id={id}
              what="correction"
              yes="Approve"
              no="Reject"
              canDecide={actor.role === next}
              who={
                next === "cfo" ? "The CFO must decide this." : "The controller must decide this."
              }
            />
          </>
        )}
      </Panel>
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
      {status === "approved" && !entry && (
        <p className="text-muted">This interest was not billed, so there is no ledger entry.</p>
      )}
    </>
  );
}
