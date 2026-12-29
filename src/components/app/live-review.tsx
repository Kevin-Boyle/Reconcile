"use client";

import { useState, useTransition } from "react";
import { approve, askAgent, match, reject } from "@/app/app/actions";
import type { IsoDate } from "@/core/dates";
import type { OpenInvoice } from "@/core/ledger";
import { formatCents } from "@/core/money";
import {
  type MatchChoice,
  type MatchedPayment,
  MatchPreview,
  MatchReview,
  runChecks,
} from "../match-review";
import { Button, Panel, PanelTitle, RecordId } from "../ui";

export function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="rounded-md bg-warn-soft px-3 py-2 text-warn">
      {text}
    </p>
  );
}

/** Shows a waiting proposal and sends the decision to the server. */
export function LiveReview(props: {
  proposalId: string;
  payment: MatchedPayment;
  today: IsoDate;
  open: OpenInvoice[];
  choices: MatchChoice[];
  canDecide: boolean;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  // After a decision the page loads again and shows the result from the database.
  const decide = (send: () => ReturnType<typeof approve>) =>
    start(async () => {
      const result = await send();
      setProblem(result.ok ? null : result.reason);
    });
  const { proposalId } = props;
  return (
    <div className="flex flex-col gap-3">
      <Problem text={problem} />
      <MatchReview
        payment={props.payment}
        today={props.today}
        open={props.open}
        choices={props.choices}
        decision={{ status: "waiting" }}
        busy={busy || !props.canDecide}
        approver={
          props.canDecide
            ? "A billing specialist can approve this. The agent prepared it, so a person must check it."
            : "Only a billing specialist can decide this. Change your role in the bar at the top."
        }
        onApprove={(invoices) => decide(() => approve({ proposalId, invoices }))}
        onReject={() => decide(() => reject({ proposalId }))}
      />
    </div>
  );
}

/** Asks the agent for a proposal. */
export function AskAgent({
  paymentId,
  why,
  last,
}: {
  paymentId: string;
  /** Why the rules did not match the payment. */
  why: string;
  last: string | null;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle>No proposal yet</PanelTitle>
      <p>
        {why} The agent can read this customer’s earlier payments and propose a match. It cannot
        post anything.
      </p>
      {last && <p className="text-muted">{last}</p>}
      <Problem text={problem} />
      <Button
        look="primary"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = await askAgent({ paymentId });
            setProblem(result.ok ? null : result.reason);
          })
        }
      >
        {busy ? "The agent is working" : "Ask the agent"}
      </Button>
    </Panel>
  );
}

/** Lets a person choose the invoices without the agent. */
export function HandMatch(props: {
  payment: MatchedPayment;
  today: IsoDate;
  open: OpenInvoice[];
  canDecide: boolean;
}) {
  const { open, payment } = props;
  const [invoices, setInvoices] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const passes = runChecks(payment, invoices, open).every((check) => check.passed);
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle note="Select the invoices that this payment covers.">
        Match it yourself
      </PanelTitle>
      <fieldset className="w-full divide-y divide-line border-line border-y">
        <legend className="sr-only">Open invoices</legend>
        {open.map(({ number, balance }) => (
          <label key={number} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={invoices.includes(number)}
              onChange={(event) =>
                setInvoices(
                  event.target.checked
                    ? [...invoices, number]
                    : invoices.filter((other) => other !== number),
                )
              }
            />
            <RecordId>{number}</RecordId>
            <span className="ml-auto tabular-nums">{formatCents(balance)}</span>
          </label>
        ))}
      </fieldset>
      {invoices.length > 0 && (
        <div className="flex w-full flex-col gap-4">
          <MatchPreview {...{ payment, open, invoices }} today={props.today} withChecks />
        </div>
      )}
      <Problem text={problem} />
      <Button
        disabled={busy || !passes || !props.canDecide}
        onClick={() =>
          start(async () => {
            const result = await match({ paymentId: payment.reference, invoices });
            setProblem(result.ok ? null : result.reason);
          })
        }
      >
        Post this match
      </Button>
      {!props.canDecide && (
        <p className="text-[13px] text-soft">
          Only a billing specialist can do this. Change your role in the bar at the top.
        </p>
      )}
    </Panel>
  );
}
