"use client";

import { type ReactNode, useState } from "react";
import type { IsoDate } from "@/core/dates";
import { applyPaymentEntry, type OpenInvoice } from "@/core/ledger";
import { bankFee, checkMatch } from "@/core/matching";
import { type Cents, formatCents, sum } from "@/core/money";
import { EntryTable } from "./entry-table";
import { Button, cx, Panel, PanelTitle, Tick } from "./ui";

export interface MatchChoice {
  title: string;
  note: string;
  invoices: string[];
}

export type Decision =
  { status: "waiting" } | { status: "posted"; entryNumber: string } | { status: "rejected" };

export interface MatchedPayment {
  reference: string;
  amount: Cents;
  memo?: string;
}

/** Shows the exact ledger entry for a set of invoices, and the checks on it. */
export function MatchPreview(props: {
  payment: MatchedPayment;
  today: IsoDate;
  open: OpenInvoice[];
  invoices: string[];
  /** The checks go away after the entry is posted. */
  withChecks: boolean;
}) {
  const { invoices, open, payment } = props;
  const chosen = open.filter((invoice) => invoices.includes(invoice.number));
  const entry = applyPaymentEntry(
    props.today,
    payment.reference,
    chosen.map((invoice) => ({ invoice: invoice.number, amount: invoice.balance })),
    bankFee({ amount: payment.amount, memo: payment.memo ?? "" }, chosen),
  );
  return (
    <>
      <div className="overflow-hidden rounded-lg border border-line bg-panel">
        <EntryTable entry={entry} label="Ledger entry" />
      </div>
      {props.withChecks && (
        <div>
          <h3 className="mb-1.5 text-[13.5px] font-semibold">Checked by code</h3>
          <ul className="text-[13.5px]">
            {runChecks(payment, invoices, open).map((check) => (
              <Tick key={check.label} {...check} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export const runChecks = (payment: MatchedPayment, proposed: string[], open: OpenInvoice[]) =>
  checkMatch({ amount: payment.amount, memo: payment.memo, proposed, open, periodOpen: true });

/**
 * Shows a proposed payment match with its exact ledger entry. The reader can
 * select a different set of invoices, then approve or reject it.
 */
export function MatchReview(props: {
  payment: MatchedPayment;
  today: IsoDate;
  open: OpenInvoice[];
  choices: MatchChoice[];
  decision: Decision;
  busy?: boolean;
  approver: string;
  onApprove: (invoices: string[]) => void;
  onReject: () => void;
  /** What to show after the decision, such as a link to the next step. */
  after?: ReactNode;
}) {
  const { payment, open, choices, decision } = props;
  const [selected, setSelected] = useState(0);
  const invoices = choices[selected]?.invoices ?? [];
  const chosen = open.filter((invoice) => invoices.includes(invoice.number));
  const checks = runChecks(payment, invoices, open);
  const waiting = decision.status === "waiting";
  const owed = sum(open.map((invoice) => invoice.balance)) - sum(chosen.map((i) => i.balance));

  const heading = { waiting: "Proposed change", posted: "Posted entry", rejected: "Rejected" };
  const status = {
    waiting: "Not posted yet",
    posted: decision.status === "posted" ? `Posted as ${decision.entryNumber}` : "",
    rejected: "Nothing was posted",
  };

  return (
    <Panel proposed={waiting} className="flex flex-col gap-4 p-5 transition-colors sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2" role="status">
        <PanelTitle>{heading[decision.status]}</PanelTitle>
        <span
          className={cx(
            "text-[13px] font-medium",
            waiting ? "text-agent-ink" : decision.status === "posted" ? "text-accent" : "text-warn",
          )}
        >
          {status[decision.status]}
        </span>
      </div>

      {waiting && (
        <fieldset className="grid gap-2.5 sm:grid-cols-2">
          <legend className="mb-2 text-[13px] text-soft">Apply the payment to</legend>
          {choices.map((choice, i) => (
            <label
              key={choice.title}
              className={cx(
                "flex cursor-pointer gap-2.5 rounded-md border bg-panel px-3.5 py-3",
                i === selected ? "border-agent" : "border-line",
              )}
            >
              <input
                type="radio"
                name="match"
                className="mt-1 size-4 shrink-0 accent-agent"
                checked={i === selected}
                onChange={() => setSelected(i)}
              />
              <span>
                <span className="block font-semibold">{choice.title}</span>
                <span className="block text-[13px] text-muted">{choice.note}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {decision.status !== "rejected" && (
        <MatchPreview
          payment={payment}
          today={props.today}
          open={open}
          invoices={invoices}
          withChecks={waiting}
        />
      )}

      {waiting && (
        <>
          <div className="flex flex-wrap gap-2.5">
            <Button
              look="primary"
              disabled={props.busy || checks.some((check) => !check.passed)}
              onClick={() => props.onApprove(invoices)}
            >
              Approve and post
            </Button>
            <Button disabled={props.busy} onClick={props.onReject}>
              Reject
            </Button>
          </div>
          <p className="text-[13px] text-soft">{props.approver}</p>
        </>
      )}

      {decision.status === "posted" && (
        <p>
          {chosen.length === 2 ? "Two" : "Three"} invoices are now paid. The customer still owes{" "}
          {formatCents(owed)}.
        </p>
      )}
      {decision.status === "rejected" && (
        <p>The money stays in unapplied cash, and the payment goes back to the queue.</p>
      )}
      {!waiting && props.after}
    </Panel>
  );
}
