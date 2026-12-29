"use client";

import { useState, useTransition } from "react";
import { approve, askAgent, reject } from "@/app/app/actions";
import type { IsoDate } from "@/core/dates";
import type { OpenInvoice } from "@/core/ledger";
import type { Cents } from "@/core/money";
import { type MatchChoice, MatchReview } from "../match-review";
import { Button, Panel, PanelTitle } from "../ui";

function Problem({ text }: { text: string | null }) {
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
  payment: { reference: string; amount: Cents };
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
export function AskAgent({ paymentId, last }: { paymentId: string; last: string | null }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle>No proposal yet</PanelTitle>
      <p>
        More than one answer is possible, so the rules stopped. The agent can read this customer’s
        earlier payments and propose a match. It cannot post anything.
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
