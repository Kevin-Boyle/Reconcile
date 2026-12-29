"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { beginTask } from "@/app/app/actions";
import { isTask, TASKS, type TaskKind } from "@/server/task-list";
import { Button, Panel, PanelTitle } from "../ui";
import { Problem } from "./live-review";

/** Offers the short tasks on the first page. */
export function TaskList({ done }: { done: TaskKind[] }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <Panel className="px-5 pt-4 pb-1 sm:px-6">
      <PanelTitle note="Each one takes about a minute and gives you the role that it needs.">
        Start with a short task
      </PanelTitle>
      <Problem text={problem} />
      <ul className="mt-2 divide-y divide-line">
        {(Object.keys(TASKS) as TaskKind[]).map((kind) => (
          <li key={kind} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <span>
              {TASKS[kind].title}
              {done.includes(kind) && (
                <span className="block text-[13px] text-muted">
                  Another visitor did this today. You can still read it.
                </span>
              )}
            </span>
            <Button
              disabled={busy}
              aria-label={`Start: ${TASKS[kind].title}`}
              onClick={() =>
                start(async () => {
                  // If the task can start, the server sends the visitor to its page.
                  const result = await beginTask(kind);
                  setProblem(result.ok ? null : result.reason);
                })
              }
            >
              Start
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const ANSWERS = [
  {
    text: "The order is smaller than a year of fixed fees",
    reply:
      "Yes. The fixed fees alone come to $82,680 a year and the order is for $56,000. Usage makes it run out sooner.",
  },
  {
    text: "A meter error raised the usage",
    reply: "No. Usage grows a little each month, and no day stands out.",
  },
  {
    text: "An invoice was charged to it twice",
    reply: "No. The chart goes down once for each monthly invoice.",
  },
];

/** Shows what to do, above the page of a task. */
export function TaskBanner() {
  const kind = useSearchParams().get("task");
  const [answer, setAnswer] = useState<number | null>(null);
  if (!isTask(kind)) return null;
  const { title, todo, why } = TASKS[kind];
  return (
    <aside
      aria-label="Task"
      className="flex flex-col items-start gap-2 rounded-lg bg-accent-soft px-5 py-4 text-accent-deep sm:px-6"
    >
      <p className="font-semibold">{title}</p>
      <p>
        {why} {todo}
      </p>
      {kind === "order" && (
        <div className="flex flex-wrap gap-2.5">
          {ANSWERS.map(({ text }, i) => (
            <Button key={text} aria-pressed={answer === i} onClick={() => setAnswer(i)}>
              {text}
            </Button>
          ))}
        </div>
      )}
      <p role="status" className="empty:hidden">
        {answer !== null && ANSWERS[answer]?.reply}
      </p>
      <Link href="/app">Back to the tasks</Link>
    </aside>
  );
}
