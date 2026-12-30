"use client";

import { useState, useTransition } from "react";
import type { DecisionResult } from "@/server/cash";
import { Button } from "../ui";
import { Problem } from "./live-review";

/** Buttons that each call the server and show the reason if it refuses. */
export function ActionButtons(props: {
  actions: { label: string; busyLabel?: string; run: () => Promise<DecisionResult> }[];
  /** The first button is the main one of its panel. */
  isMain?: boolean;
  isAllowed?: boolean;
  /** Who can do this, for a person with another role. */
  who?: string;
}) {
  const { actions, isAllowed = true, isMain, who } = props;
  const [problem, setProblem] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-3">
      <Problem text={problem} />
      <div className="flex flex-wrap gap-2.5">
        {actions.map(({ busyLabel, label, run }, i) => (
          <Button
            key={label}
            look={isMain && i === 0 ? "primary" : "plain"}
            disabled={busy || !isAllowed}
            onClick={() => {
              setCurrent(label);
              start(async () => {
                const result = await run();
                setProblem(result.ok ? null : result.reason);
              });
            }}
          >
            {busy && busyLabel && current === label ? busyLabel : label}
          </Button>
        ))}
      </div>
      {!isAllowed && who && (
        <p className="text-[13px] text-soft">{who} Change your role in the bar at the top.</p>
      )}
    </div>
  );
}
