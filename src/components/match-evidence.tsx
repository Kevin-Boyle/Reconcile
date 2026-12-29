import Link from "next/link";
import type { ReactNode } from "react";
import { formatDate, type IsoDate } from "@/core/dates";
import type { OpenInvoice } from "@/core/ledger";
import { type Cents, formatCents } from "@/core/money";
import { Panel, PanelTitle, RecordId, RowHead, Table, Td, Th } from "./ui";

export interface EvidenceItem {
  text: string;
  source: string;
}

export interface PastPaymentRow {
  received: IsoDate;
  invoice: string;
  due: IsoDate;
  amount: Cents;
}

/** Shows why the agent chose its proposal, with the records that it used. */
export function MatchEvidence(props: {
  summary: ReactNode;
  evidence: EvidenceItem[];
  open: OpenInvoice[];
  history: PastPaymentRow[];
  today: IsoDate;
  /** The page that shows the agent run, if there was one. */
  runHref: string | null;
  note?: string | null;
}) {
  return (
    <Panel className="flex flex-col gap-4 overflow-hidden pt-5">
      <div className="px-5 sm:px-6">
        <PanelTitle>Evidence</PanelTitle>
        <p className="mt-1.5">{props.summary}</p>
        {props.evidence.length > 0 && (
          <ul className="mt-4 divide-y divide-line border-line border-y">
            {props.evidence.map((item) => (
              <li key={item.text} className="py-3">
                <div>{item.text}</div>
                <div className="text-[13px] text-muted">{item.source}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="px-5 pb-1.5 text-[13.5px] font-semibold sm:px-6">Open invoices</h3>
        <div className="border-line border-t">
          <Table label="Open invoices">
            <thead>
              <tr>
                <Th>Invoice</Th>
                <Th className="hidden sm:table-cell">Issued</Th>
                <Th>Due</Th>
                <Th right>Amount</Th>
              </tr>
            </thead>
            <tbody>
              {props.open.map((invoice) => (
                <tr key={invoice.number}>
                  <RowHead>
                    <RecordId>{invoice.number}</RecordId>
                  </RowHead>
                  <Td className="hidden sm:table-cell">{formatDate(invoice.issued)}</Td>
                  <Td>
                    {formatDate(invoice.due)}
                    {invoice.due < props.today && ", late"}
                  </Td>
                  <Td right>{formatCents(invoice.balance)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
        <details>
          <summary className="px-5 py-3 text-[13.5px] text-accent sm:px-6">
            Show the last {props.history.length} payments
          </summary>
          <div className="border-line border-t">
            <Table label="Earlier payments">
              <thead>
                <tr>
                  <Th>Received</Th>
                  <Th>Paid for</Th>
                  <Th>Due</Th>
                  <Th right>Amount</Th>
                </tr>
              </thead>
              <tbody>
                {props.history.map((row) => (
                  <tr key={row.invoice}>
                    <RowHead>{formatDate(row.received)}</RowHead>
                    <Td>
                      <RecordId>{row.invoice}</RecordId>
                    </Td>
                    <Td>{formatDate(row.due)}</Td>
                    <Td right>{formatCents(row.amount)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </details>
      </div>
      {props.runHref && (
        <div className="flex flex-wrap justify-between gap-2 border-line border-t px-5 py-3.5 text-[13.5px] sm:px-6">
          <span className="text-muted">{props.note ?? "Prepared by the cash matching agent"}</span>
          <Link href={props.runHref}>See every step it took</Link>
        </div>
      )}
    </Panel>
  );
}
