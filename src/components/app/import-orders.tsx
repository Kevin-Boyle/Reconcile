"use client";

import { useState, useTransition } from "react";
import { importOrders } from "@/app/app/actions";
import { Button } from "../ui";
import { Problem } from "./live-review";

const count = (n: number, text: string) => `${n} ${n === 1 ? "order" : "orders"} ${text}`;

/** Imports from the CRM that is on, and says what happened to each order. */
export function ImportOrders({ vendor }: { vendor: string }) {
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <Button
        look="primary"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = await importOrders();
            setProblem(result.ok ? null : result.reason);
            setText(
              result.ok
                ? [
                    count(result.added, "added"),
                    result.stopped > 0 && count(result.stopped, "stopped"),
                    result.known > 0 && count(result.known, "here already"),
                  ]
                    .filter(Boolean)
                    .join(", ")
                : null,
            );
          })
        }
      >
        {busy ? "Importing" : `Import from ${vendor}`}
      </Button>
      <Problem text={problem} />
      <p role="status" className="text-[13px] text-soft empty:hidden">
        {text}
      </p>
    </div>
  );
}
