"use client";

import { useState, useTransition } from "react";
import { decideDraft } from "@/app/app/actions";
import { formatDate, type IsoDate } from "@/core/dates";
import { type Cents, formatCents, formatCount } from "@/core/money";
import { Button, Panel, PanelTitle } from "../ui";
import { Problem } from "./live-review";

/** Lets the account owner fix and issue an invoice that waits for a review. */
export function DraftReview(props: {
  draftId: string;
  detail: string;
  unusualDays: { day: IsoDate; quantity: number }[];
  /** The value of a new order, if this invoice needs one. */
  newOrder: Cents | null;
  canDecide: boolean;
}) {
  const { draftId } = props;
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const send = (decision: object) =>
    start(async () => {
      const result = await decideDraft({ ...decision, draftId });
      setProblem(result.ok ? null : result.reason);
    });
  const disabled = busy || !props.canDecide;
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle>Why it stopped</PanelTitle>
      <p>{props.detail}</p>
      {props.unusualDays.map(({ day, quantity }) => (
        <div key={day} className="flex w-full flex-wrap items-center justify-between gap-3">
          <p>
            {formatDate(day)} shows {formatCount(quantity)} API calls, over three times a usual day.
          </p>
          <Button disabled={disabled} onClick={() => send({ do: "exclude", day })}>
            Leave out the meter error
          </Button>
        </div>
      ))}
      {props.newOrder !== null && (
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <p>The customer can send a new order for {formatCents(props.newOrder)} over 12 months.</p>
          <Button disabled={disabled} onClick={() => send({ do: "add purchase order" })}>
            Record the new order
          </Button>
        </div>
      )}
      <Problem text={problem} />
      <Button
        look="primary"
        disabled={disabled || props.newOrder !== null}
        onClick={() => send({ do: "approve" })}
      >
        Approve and issue
      </Button>
      {!props.canDecide && (
        <p className="text-[13px] text-soft">
          Only an account owner can decide this. Change your role in the bar at the top.
        </p>
      )}
    </Panel>
  );
}
