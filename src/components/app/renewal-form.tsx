"use client";

import { useState, useTransition } from "react";
import { sendRenewalTerms } from "@/app/app/actions";
import type { Contract } from "@/core/contract";
import {
  checkTerms,
  RENEWAL_POLICY,
  renewalApprover,
  renewContract,
  type RenewalTerms as Terms,
} from "@/core/renewal";
import { Button } from "../ui";
import { Problem } from "./live-review";
import { RenewalTerms } from "./renewal-terms";

const field = "min-h-10 rounded-md border border-edge bg-panel px-3 text-sm text-ink";
const label = "flex flex-col gap-1 text-[13px] text-muted";

const changeText = (change: number) =>
  change === 0 ? "No change" : `${Math.abs(change)}% ${change > 0 ? "more" : "less"}`;

/** Lets the account owner change the drafted terms, shows the result, and sends them. */
export function RenewalForm(props: {
  old: Contract;
  drafted: Terms;
  seatsNow: number;
  isAllowed: boolean;
}) {
  const { drafted, isAllowed, old, seatsNow } = props;
  const [terms, setTerms] = useState(drafted);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [wrong] = checkTerms(terms, { seats: seatsNow });
  const changes = [...new Set([...RENEWAL_POLICY.changes, drafted.priceChange])].sort(
    (a, b) => a - b,
  );
  const isChanged = JSON.stringify(terms) !== JSON.stringify(drafted);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await sendRenewalTerms({ contractId: old.id, terms });
          setProblem(result.ok ? null : result.reason);
        });
      }}
    >
      {!wrong && <RenewalTerms old={old} next={renewContract(old, terms, "")} />}
      <div className="flex flex-col items-start gap-3 px-5 pb-4 sm:px-6">
        <div className="flex flex-wrap items-end gap-3">
          <label className={label}>
            Length
            <select
              value={terms.months}
              onChange={(event) => setTerms({ ...terms, months: Number(event.target.value) })}
              className={field}
            >
              {RENEWAL_POLICY.terms.map((months) => (
                <option key={months} value={months}>
                  {months} months
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            Price change
            <select
              value={terms.priceChange}
              onChange={(event) => setTerms({ ...terms, priceChange: Number(event.target.value) })}
              className={field}
            >
              {changes.map((change) => (
                <option key={change} value={change}>
                  {changeText(change)}
                </option>
              ))}
            </select>
          </label>
          {seatsNow > 0 && (
            <label className={label}>
              Seats
              <input
                type="number"
                min={1}
                max={seatsNow * 2}
                required
                value={Number.isNaN(terms.seats) ? "" : terms.seats}
                onChange={(event) => setTerms({ ...terms, seats: event.target.valueAsNumber })}
                className={`${field} w-24`}
              />
            </label>
          )}
          <Button type="submit" look="primary" disabled={busy || !isAllowed || Boolean(wrong)}>
            Send for approval
          </Button>
        </div>
        <Problem text={problem ?? (Number.isNaN(terms.seats) ? null : (wrong ?? null))} />
        <p className="text-[13px] text-soft">
          {isChanged ? "You changed the terms that the agent drafted. " : ""}
          {wrong
            ? ""
            : renewalApprover(terms) === "cfo"
              ? "A lower price is a discount, so the CFO approves it. "
              : "The controller approves these terms. "}
          {!isAllowed &&
            "Only an account owner can send a renewal. Change your role in the bar at the top."}
        </p>
      </div>
    </form>
  );
}
