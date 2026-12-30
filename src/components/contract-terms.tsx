"use client";

import { useState } from "react";
import type { Clause } from "@/core/contract-reading";
import { cx, Panel, PanelTitle } from "./ui";

export interface Term {
  label: string;
  value: string;
  clause: string;
}

/** Shows each term beside the contract and highlights the clause it came from. */
export function ContractTerms({
  terms,
  clauses,
  pdf,
}: {
  terms: Term[];
  clauses: Clause[];
  /** The address of the signed contract as a PDF. */
  pdf?: string;
}) {
  const [selected, setSelected] = useState(2);
  const current = terms[selected]?.clause;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Panel className="overflow-hidden">
        <div className="border-line border-b px-5 py-3.5">
          <PanelTitle note="Select a term to see the sentence it came from.">Terms</PanelTitle>
        </div>
        <ul className="divide-y divide-line">
          {terms.map((term, i) => (
            <li key={term.label}>
              <button
                type="button"
                aria-pressed={i === selected}
                onClick={() => setSelected(i)}
                className={cx(
                  "w-full px-5 py-3 text-left",
                  i === selected ? "bg-pick" : "hover:bg-head",
                )}
              >
                <span className="flex flex-wrap justify-between gap-x-4">
                  <span className="basis-44 text-muted">{term.label}</span>
                  <span className="flex-1 basis-52 font-medium">{term.value}</span>
                  <span className="text-[13px] text-muted">Clause {term.clause}</span>
                </span>
                {i === selected && (
                  // On a narrow screen the contract is far below, so the clause shows here.
                  <span className="mt-2 block text-soft lg:hidden">
                    <mark className="bg-mark px-0.5 text-ink">
                      {clauses.find((clause) => clause.number === term.clause)?.text}
                    </mark>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel className="px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <PanelTitle>Signed contract</PanelTitle>
          {pdf && <a href={pdf}>Open the PDF</a>}
        </div>
        <div className="mt-2 flex flex-col gap-2.5 text-[15px]/6">
          {clauses.map((clause) => (
            <p key={clause.number} className="flex gap-3">
              <span className="w-7 shrink-0 text-muted">{clause.number}</span>
              <span>
                {clause.number === current ? (
                  <mark className="bg-mark px-0.5 text-ink">{clause.text}</mark>
                ) : (
                  clause.text
                )}
              </span>
            </p>
          ))}
        </div>
      </Panel>
    </div>
  );
}
