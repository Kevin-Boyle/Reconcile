"use client";

import { useState } from "react";
import { alderFinch } from "@/demo/alder-finch";
import { type Decision, MatchReview } from "../match-review";
import { Button, ButtonLink } from "../ui";

/** The first tour step. It keeps the decision in the browser and saves nothing. */
export function MatchStep() {
  const [decision, setDecision] = useState<Decision>({ status: "waiting" });
  const [attempt, setAttempt] = useState(1);
  const restart = () => {
    setDecision({ status: "waiting" });
    setAttempt(attempt + 1);
  };
  return (
    <MatchReview
      // A new key clears the selected invoices when the reader starts again.
      key={attempt}
      payment={{ reference: alderFinch.bankLine, amount: alderFinch.payment.amount }}
      today={alderFinch.today}
      open={alderFinch.openInvoices}
      choices={alderFinch.choices}
      decision={decision}
      approver="In this tour you are the billing specialist. The agent prepared the match, so a person must approve it."
      onApprove={() => setDecision({ status: "posted", entryNumber: "JE-2291" })}
      onReject={() => setDecision({ status: "rejected" })}
      after={
        <div className="flex flex-wrap gap-2.5">
          <ButtonLink href="/tour/contract" look="primary">
            Next: read a contract
          </ButtonLink>
          <Button onClick={restart}>Try this step again</Button>
        </div>
      }
    />
  );
}
