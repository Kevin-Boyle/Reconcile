"use client";

import { useState } from "react";
import type { InvoiceDraft } from "@/core/billing";
import { formatPeriod } from "@/core/dates";
import { formatCents } from "@/core/money";
import { cx, Panel, PanelTitle, RowHead, Table, Td, Th } from "./ui";

/** Shows the invoice lines. Each line opens to show how its amount was calculated. */
export function InvoiceLines({ invoice }: { invoice: Pick<InvoiceDraft, "charges" | "total"> }) {
  const [open, setOpen] = useState<readonly number[]>([1]);
  const toggle = (i: number) =>
    setOpen(open.includes(i) ? open.filter((n) => n !== i) : [...open, i]);
  return (
    <Panel className="overflow-hidden">
      <div className="px-5 py-3.5">
        <PanelTitle note="Select a line to see how its amount was calculated.">Lines</PanelTitle>
      </div>
      <Table label="Invoice lines">
        <thead className="border-line border-t">
          <tr>
            <Th>Line</Th>
            <Th className="hidden sm:table-cell">Period</Th>
            <Th right>Amount</Th>
          </tr>
        </thead>
        <tbody>
          {invoice.charges.map((charge, i) => {
            const isOpen = open.includes(i);
            const period = charge.period && formatPeriod(charge.period.start, charge.period.end);
            return (
              <tr key={`${charge.lineId} ${charge.period?.start}`}>
                <RowHead className="!py-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggle(i)}
                    className="flex w-full items-baseline gap-2 py-2.5 text-left font-medium"
                  >
                    <svg
                      aria-hidden="true"
                      width="10"
                      height="10"
                      viewBox="0 0 10 10"
                      className={cx("shrink-0 transition-transform", isOpen && "rotate-90")}
                    >
                      <path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    </svg>
                    <span>
                      {charge.description}
                      {period && (
                        <span className="block font-normal text-muted sm:hidden">{period}</span>
                      )}
                    </span>
                  </button>
                  {isOpen && (
                    <p className="pb-3 pl-[18px] text-soft">
                      {charge.working}
                      {charge.clause && ` Clause ${charge.clause}.`}
                    </p>
                  )}
                </RowHead>
                <Td className="hidden whitespace-nowrap sm:table-cell">{period}</Td>
                <Td right>{formatCents(charge.amount)}</Td>
              </tr>
            );
          })}
          <tr className="text-muted">
            <RowHead>Sales tax</RowHead>
            <Td className="hidden sm:table-cell" />
            <Td right>Not calculated</Td>
          </tr>
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <RowHead className="border-b-0 font-semibold">Total due</RowHead>
            <Td className="hidden border-b-0 sm:table-cell" />
            <Td right className="border-b-0">
              {formatCents(invoice.total)}
            </Td>
          </tr>
        </tfoot>
      </Table>
    </Panel>
  );
}
