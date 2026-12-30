"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { breakIt, moveClock } from "@/app/app/actions";
import { formatDate } from "@/core/dates";
import { Button, Panel, PanelTitle } from "../ui";
import { Problem } from "./live-review";

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

/** Moves the demo clock and says what happened in between. */
export function ClockPanel({ movedText, disabled }: { movedText: string; disabled: boolean }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof moveClock>> | null>(null);
  const [busy, start] = useTransition();
  const move = (by: "day" | "month") => start(async () => setResult(await moveClock(by)));
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle note={movedText}>Move the clock</PanelTitle>
      <p>
        Each day, the platform issues the invoices that are due and the customers send payments. The
        rules match what they can, and the rest goes to the queue. Suppliers deliver and send bills.
      </p>
      <div className="flex flex-wrap gap-2.5">
        <Button look="primary" disabled={busy || disabled} onClick={() => move("day")}>
          Next day
        </Button>
        <Button disabled={busy || disabled} onClick={() => move("month")}>
          To the end of the month
        </Button>
      </div>
      <div role="status" className="empty:hidden">
        {busy && "The days are running."}
        {!busy && result?.ok && (
          <p>
            It is now {formatDate(result.today, { year: true })}.{" "}
            {count(result.summary.invoices, "invoice")} issued, {result.summary.inReview} held for
            review and {count(result.summary.payments, "payment")} received. The rules matched{" "}
            {result.summary.matched}, and{" "}
            <Link href="/app">
              {result.summary.payments - result.summary.matched} went to the queue
            </Link>
            . Suppliers sent {count(result.summary.bills, "bill")}, and{" "}
            <Link href="/app/purchasing">{result.summary.billsToDecide} wait for a person</Link>.
          </p>
        )}
      </div>
      <Problem text={result && !result.ok ? result.reason : null} />
    </Panel>
  );
}

/** Sends a payment with a planned problem. */
export function BreakIt(props: {
  troubles: { kind: string; title: string; text: string }[];
  disabled: boolean;
}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof breakIt>> | null>(null);
  const [busy, start] = useTransition();
  return (
    <Panel className="flex flex-col gap-4 p-5 sm:px-6">
      <PanelTitle note="Cause a problem and see what the platform does with it.">
        Break it
      </PanelTitle>
      <ul className="divide-y divide-line border-line border-y">
        {props.troubles.map(({ kind, title, text }) => (
          <li key={kind} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <div className="font-semibold">{title}</div>
              <div className="text-[13.5px] text-muted">{text}</div>
            </div>
            <Button
              disabled={busy || props.disabled}
              aria-label={`Send: ${title}`}
              onClick={() => start(async () => setResult(await breakIt(kind)))}
            >
              Send
            </Button>
          </li>
        ))}
      </ul>
      <div role="status" className="empty:hidden">
        {!busy && result?.ok && (
          <p>
            {result.text} <Link href={result.link.href}>{result.link.label}</Link>
          </p>
        )}
      </div>
      <Problem text={result && !result.ok ? result.reason : null} />
    </Panel>
  );
}
