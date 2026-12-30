"use client";

import { useState, useTransition } from "react";
import { settle } from "@/app/app/actions";
import { Button } from "../ui";
import { Problem } from "./live-review";

/** Settles one difference between the bank, the processor and the ledger. */
export function Settle(props: {
  id: string;
  canAsk: boolean;
  isPayout: boolean;
  canPost: boolean;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const send = (how: "fee" | "ask") =>
    start(async () => {
      const result = await settle({ id: props.id, how });
      setProblem(result.ok ? null : result.reason);
    });
  return (
    <div className="flex flex-col items-start gap-2">
      <Problem text={problem} />
      <div className="flex flex-wrap gap-2.5">
        {props.isPayout && (
          <Button disabled={busy || !props.canAsk} onClick={() => send("ask")}>
            Ask the processor for the rest
          </Button>
        )}
        <Button disabled={busy || !props.canPost} onClick={() => send("fee")}>
          Record it as a fee
        </Button>
      </div>
      {!props.canPost && (
        <p className="text-[13px] text-soft">
          Only the controller can record a fee. Change your role in the bar at the top.
        </p>
      )}
    </div>
  );
}
