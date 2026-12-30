"use client";

import { useState, useTransition } from "react";
import { postLate, sendCopy } from "@/app/app/actions";
import type { IsoDate } from "@/core/dates";
import { Button } from "../ui";
import { Problem } from "./live-review";

/** Tries to post into a locked month and shows what the database said. */
export function LateEntry({ month }: { month: IsoDate }) {
  const [text, setText] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = await postLate({ month });
            setText(
              result.ok
                ? `The database refused it: ${result.message}`
                : `Problem: ${result.reason}`,
            );
          })
        }
      >
        Try to post a late entry
      </Button>
      <p role="status" className="empty:hidden">
        {text}
      </p>
    </div>
  );
}

/** Sends a locked month to the accounting package. */
export function SendCopy(props: {
  month: IsoDate;
  vendor: string;
  isRepeat: boolean;
  canSend: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-2">
      <Problem text={problem} />
      <Button
        disabled={busy || !props.canSend}
        onClick={() =>
          start(async () => {
            const result = await sendCopy({ month: props.month });
            setProblem(result.ok ? null : result.reason);
            setText(
              result.ok
                ? `${result.added} new, ${result.known} there already, ${result.refused} refused`
                : null,
            );
          })
        }
      >
        {busy
          ? "Sending"
          : `${props.isRepeat ? "Send it again" : "Send the month"} to ${props.vendor}`}
      </Button>
      <p role="status" className="empty:hidden">
        {text}
      </p>
      {!props.canSend && (
        <p className="text-[13px] text-soft">
          The controller or the CFO can send it. Change your role in the bar at the top.
        </p>
      )}
    </div>
  );
}
