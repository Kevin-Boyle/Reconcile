import type { ReactNode } from "react";
import { cx, Panel } from "./ui";

export interface RunStep {
  title: string;
  result: string;
  by: "code" | "agent";
  milliseconds?: number;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Shows each step of one agent run, and which steps were done by code. */
export function RunView(props: { steps: RunStep[]; facts: [string, ReactNode][] }) {
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
      <Panel>
        <ol className="divide-y divide-line">
          {props.steps.map((step, i) => (
            <li key={step.title} className="flex gap-3.5 px-5 py-3.5 sm:px-6">
              <span
                className={cx(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                  step.by === "agent" ? "bg-agent-soft text-agent-ink" : "bg-pick text-soft",
                )}
              >
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{step.title}</div>
                <div className="text-muted">{step.result}</div>
              </div>
              <span className="shrink-0 text-right text-[13px] text-muted">
                {step.by === "agent" ? "Agent" : "Code"}
                {step.milliseconds !== undefined && <div>{seconds(step.milliseconds)}</div>}
              </span>
            </li>
          ))}
        </ol>
      </Panel>
      <Panel className="px-5 py-4 sm:px-6">
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
          {props.facts.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-muted">{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <h2 className="mt-5 text-[15px] font-semibold">What it cannot do</h2>
        <p className="mt-1">
          This agent can look up payments and invoices and write a proposal. It has no way to post
          an entry, send an email or move money.
        </p>
      </Panel>
    </div>
  );
}
