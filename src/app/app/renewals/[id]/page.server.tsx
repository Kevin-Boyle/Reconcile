import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { answerRenewal, draftRenewal } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { RenewalForm } from "@/components/app/renewal-form";
import { RenewalTag } from "@/components/app/renewal-status";
import { RenewalTerms } from "@/components/app/renewal-terms";
import { PageHeader, Panel, PanelTitle, RecordId, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCount } from "@/core/money";
import { factLines, renewalApprover, renewContract } from "@/core/renewal";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { getRenewal, getRenewalFacts, getRenewalRun, listPipeline } from "@/server/renewals";
import { roleName } from "@/server/roles";

export const metadata: Metadata = { title: "Renewal" };

export default async function RenewalPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requireVisitor();
  const { id } = await params;
  const pool = getPool();
  const today = await getToday(pool);
  const row = (await listPipeline(pool, today)).find(({ record }) => record.id === id);
  if (!row) notFound();
  const { nextId, record, status } = row;
  const { contract } = record;
  const [saved, run, live] = await Promise.all([
    getRenewal(pool, id),
    getRenewalRun(pool, id),
    getRenewalFacts(pool, record, today),
  ]);
  const renewal = saved && saved.status !== "rejected" ? saved : null;
  // A proposal keeps the facts that it was drafted from.
  const facts = renewal?.facts ?? live;
  const canDraft = status === "none" || status === "ended" || status === "drafted";
  const approver = renewal && renewalApprover(renewal.terms);
  return (
    <>
      <div>
        <Link href="/app/renewals">Renewals</Link>
        <div className="mt-1">
          <PageHeader
            title={`Renewal of ${contract.customer}`}
            action={<RenewalTag status={status} />}
          >
            Contract{" "}
            <Link href={`/app/contracts/${id}`}>
              <RecordId>{id}</RecordId>
            </Link>{" "}
            {contract.end < today ? "ended" : "ends"} on {formatDate(contract.end, { year: true })}
          </PageHeader>
        </div>
      </div>

      {status === "signed" && nextId && (
        <Panel className="px-5 py-4 sm:px-6">
          <PanelTitle note="The old contract stays as it is. The new one bills from its first day.">
            The customer signed the next term
          </PanelTitle>
          <p className="mt-2">
            <Link href={`/app/contracts/${nextId}`}>Open contract {nextId}</Link>, or see how the{" "}
            <Link href="/app/planning">forecast</Link> moved.
          </p>
        </Panel>
      )}

      {renewal?.status === "drafted" && (
        <Panel proposed className="overflow-hidden">
          <div className="flex flex-col gap-2 px-5 py-4 sm:px-6">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <PanelTitle
                note={
                  run?.isExample
                    ? "Fixed rules drafted these terms. No model was called."
                    : "The agent drafted these terms. Code checked them against the policy."
                }
              >
                Proposal for the next term
              </PanelTitle>
              {run && <Link href={`/app/runs/${run.id}`}>See how the agent worked</Link>}
            </div>
            <ul className="flex flex-col gap-1">
              {renewal.proposal.reasons.map((reason) => (
                <li key={reason.text}>{reason.text}</li>
              ))}
            </ul>
          </div>
          <RenewalForm
            old={contract}
            drafted={renewal.terms}
            seatsNow={renewal.facts.seats}
            isAllowed={actor.role === "account_owner"}
          />
        </Panel>
      )}

      {renewal && renewal.status !== "drafted" && (
        <Panel className="overflow-hidden">
          <div className="px-5 py-4 sm:px-6">
            <PanelTitle
              note={
                renewal.status === "waiting"
                  ? "An account owner sent these terms. In this demo the customer signs when the approver approves."
                  : undefined
              }
            >
              {renewal.status === "waiting" ? "Terms that wait for approval" : "The signed terms"}
            </PanelTitle>
          </div>
          <RenewalTerms old={contract} next={renewContract(contract, renewal.terms, "")} />
          {renewal.status === "waiting" && approver && (
            <div className="border-line border-t px-5 py-4 sm:px-6">
              <ActionButtons
                isMain
                isAllowed={actor.role === approver}
                who={`Only the ${roleName(approver)} can decide this.`}
                actions={[
                  {
                    label: "Approve the renewal",
                    run: answerRenewal.bind(null, { contractId: id, approve: true }),
                  },
                  {
                    label: "Reject it",
                    run: answerRenewal.bind(null, { contractId: id, approve: false }),
                  },
                ]}
              />
            </div>
          )}
        </Panel>
      )}

      {canDraft && (
        <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
          <PanelTitle>
            {status === "drafted" ? "Draft the proposal again" : "No proposal yet"}
          </PanelTitle>
          <p>
            The agent reads the facts below and drafts the next term. Code checks the terms against
            the policy, an account owner can change them, and another role approves them.
          </p>
          {saved?.status === "rejected" && (
            <p className="text-muted">The approver rejected the last proposal.</p>
          )}
          {run?.status === "failed" && <p className="text-muted">{run.outcome}</p>}
          <ActionButtons
            isMain={status !== "drafted"}
            isAllowed={actor.role !== "auditor"}
            who="An auditor can read everything and change nothing."
            actions={[
              {
                label: "Ask the agent for a proposal",
                busyLabel: "The agent is working",
                run: draftRenewal.bind(null, { contractId: id }),
              },
            ]}
          />
        </Panel>
      )}

      <Panel className="overflow-hidden">
        <div className="flex flex-col gap-2 px-5 py-4 sm:px-6">
          <PanelTitle note="Code read these from the contract, the invoices and the payments.">
            What the records say
          </PanelTitle>
          <ul className="flex flex-col gap-1">
            {factLines(facts).map((fact) => (
              <li key={fact.key}>{fact.text}</li>
            ))}
          </ul>
        </div>
        {facts.usage.length > 0 && (
          <Table label="API calls against the allowance">
            <thead className="border-line border-t">
              <tr>
                <Th>Month</Th>
                <Th right>API calls</Th>
                <Th right>Allowance</Th>
                <Th right>Share used</Th>
              </tr>
            </thead>
            <tbody>
              {[...facts.usage].reverse().map((month) => (
                <tr key={month.month}>
                  <RowHead>{formatDate(month.month, { year: true }).replace(" 1,", "")}</RowHead>
                  <Td right>{formatCount(month.quantity)}</Td>
                  <Td right>{formatCount(month.allowance)}</Td>
                  <Td right>{Math.round((month.quantity / month.allowance) * 100)}%</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </>
  );
}
