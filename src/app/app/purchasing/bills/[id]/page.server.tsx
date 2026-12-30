import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { answerBill, readBill } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { BillTag } from "@/components/app/bill-status";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { ACCOUNTS } from "@/core/ledger";
import { formatCents } from "@/core/money";
import { type BillMatch, billText } from "@/core/purchasing";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";
import {
  getBillRun,
  listBills,
  priceApprover,
  reviewBill,
  type SavedBill,
} from "@/server/purchasing";
import { type Role, roleName } from "@/server/roles";

export const metadata: Metadata = { title: "Bill" };

const count = (value: number | null) => value?.toLocaleString("en-US") ?? "Not ordered";

/** Puts the bill beside the order and the deliveries. */
function Comparison({ match }: { match: BillMatch }) {
  return (
    <Table label="Bill, order and delivery">
      <thead className="border-line border-t">
        <tr>
          <Th>Item</Th>
          <Th right>Billed</Th>
          <Th right>Ordered</Th>
          <Th right>Arrived, not billed yet</Th>
          <Th right>Price on the bill</Th>
          <Th right>Price on the order</Th>
        </tr>
      </thead>
      <tbody>
        {match.lines.map((line) => (
          <tr key={line.item}>
            <RowHead>{line.item}</RowHead>
            <Td right>{count(line.billed)}</Td>
            <Td right>{count(line.ordered)}</Td>
            <Td right className={line.billed > line.arrived ? "font-semibold text-warn" : ""}>
              {count(line.arrived)}
            </Td>
            <Td
              right
              className={line.billPrice !== line.orderPrice ? "font-semibold text-warn" : ""}
            >
              {formatCents(line.billPrice)}
            </Td>
            <Td right>{line.orderPrice === null ? "None" : formatCents(line.orderPrice)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function Decision({ bill, match, role }: { bill: SavedBill; match: BillMatch; role: Role }) {
  const { id } = bill;
  const approver = priceApprover(match);
  const agrees = match.issues.length === 0;
  return (
    <div className="flex flex-col items-start gap-3">
      {match.canPayMatched && !agrees && (
        <p>
          For what arrived, at the lower price, the company owes {formatCents(match.matched)}. The
          bill asks for {formatCents(match.matched + match.extra)}.
        </p>
      )}
      {!match.canPayMatched && <p>Nothing on this bill is owed, so it can only be rejected.</p>}
      <ActionButtons
        isMain
        isAllowed={role === "controller"}
        who="Only the controller can decide this."
        actions={[
          ...(match.canPayMatched && !agrees
            ? [
                {
                  label: `Approve ${formatCents(match.matched)}`,
                  run: answerBill.bind(null, { id, how: "matched" as const }),
                },
              ]
            : []),
          { label: "Reject the bill", run: answerBill.bind(null, { id, how: "reject" as const }) },
        ]}
      />
      {match.canPayBilled && (
        <ActionButtons
          isAllowed={role === approver}
          who={`Only the ${roleName(approver)} can accept the bill as it is.`}
          actions={[
            {
              label: `Accept the bill for ${formatCents(match.matched + match.extra)}`,
              run: answerBill.bind(null, { id, how: "billed" as const }),
            },
          ]}
        />
      )}
    </div>
  );
}

export default async function BillPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requireVisitor();
  const { id } = await params;
  const pool = getPool();
  const [bill] = /^\d{1,9}$/.test(id) ? await listBills(pool, { id: Number(id) }) : [];
  if (!bill) notFound();
  const { amount, document, reading, status } = bill;
  const [run, review, posted, paid] = await Promise.all([
    getBillRun(pool, bill.id),
    status === "held" ? reviewBill(pool, bill) : null,
    listEntries(pool, { source: { type: "bill", id: String(bill.id) } }),
    listEntries(pool, { source: { type: "bill payment", id: String(bill.id) } }),
  ]);
  const pdf = `/app/purchasing/bills/${bill.id}/pdf`;
  const entries = [...posted, ...paid];
  return (
    <>
      <div>
        <Link href="/app/purchasing">Purchasing</Link>
        <div className="mt-1">
          <PageHeader
            title={reading ? `Bill ${reading.number}` : `Bill from ${bill.vendor}`}
            action={<BillTag status={status} />}
          >
            {bill.vendor}, arrived {formatDate(bill.arrived, { year: true })}
            {bill.format === "pdf" ? " as a PDF" : " as an electronic bill"}
          </PageHeader>
        </div>
      </div>

      {status === "new" && (
        <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
          <PanelTitle>The bill is not read yet</PanelTitle>
          <p>
            The agent can read the PDF and record what it says. Code then compares it with the order
            and the deliveries.
          </p>
          {run?.status === "failed" && <p className="text-muted">{run.outcome}</p>}
          <ActionButtons
            isMain
            isAllowed={actor.role !== "auditor"}
            who="An auditor can read everything and change nothing."
            actions={[
              {
                label: "Ask the agent to read it",
                busyLabel: "The agent is reading",
                run: readBill.bind(null, { id: bill.id }),
              },
            ]}
          />
        </Panel>
      )}

      {review && (
        <Panel className="overflow-hidden">
          <div className="flex flex-col gap-3 px-5 py-4 sm:px-6">
            <PanelTitle note="Code compared the bill with the order and the deliveries.">
              {review.match.issues.length === 0
                ? "The bill agrees with its order"
                : "Why this bill was held"}
            </PanelTitle>
            <ul className="flex flex-col gap-1">
              {review.match.issues.map((issue) => (
                <li key={issue.text}>{issue.text}</li>
              ))}
              {reading?.unusual.map((text) => (
                <li key={text}>The bill also says: “{text}” Nobody has to follow that.</li>
              ))}
            </ul>
          </div>
          {review.order && <Comparison match={review.match} />}
          <div className="px-5 py-4 sm:px-6">
            <Decision bill={bill} match={review.match} role={actor.role} />
          </div>
        </Panel>
      )}

      {amount !== null && (
        <Panel className="px-5 py-4 sm:px-6">
          <PanelTitle
            note={
              status === "paid"
                ? `Paid with run ${bill.runNumber}, to the account that ends in ${bill.bankOnFile}`
                : `Due ${formatDate(reading?.due ?? document.due, { year: true })}`
            }
          >
            Approved for {formatCents(amount)}
          </PanelTitle>
          {reading && reading.total !== amount && (
            <p className="mt-1">The bill asked for {formatCents(reading.total)}.</p>
          )}
        </Panel>
      )}

      {entries.map((entry) => (
        <Panel key={entry.id} className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle note={formatDate(entry.date, { year: true })}>
              Ledger entry {entry.number}
            </PanelTitle>
          </div>
          <Table label={`Entry ${entry.number}`}>
            <thead className="border-line border-t">
              <tr>
                <Th>Account</Th>
                <Th right>Debit</Th>
                <Th right>Credit</Th>
              </tr>
            </thead>
            <tbody>
              {entry.lines.map((line) => (
                <tr key={`${line.account} ${line.debit} ${line.credit}`}>
                  <RowHead>{ACCOUNTS[line.account].name}</RowHead>
                  <Td right>{line.debit > 0 && formatCents(line.debit)}</Td>
                  <Td right>{line.credit > 0 && formatCents(line.credit)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ))}

      <Panel className="px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <PanelTitle
            note={
              run?.isExample && reading
                ? "Code took the values from the source of this sample. No model was called."
                : undefined
            }
          >
            What the bill says
          </PanelTitle>
          <span className="flex gap-4">
            {run && <Link href={`/app/runs/${run.id}`}>See how the agent worked</Link>}
            <a href={pdf}>Open the PDF</a>
          </span>
        </div>
        <ul className="mt-2 flex flex-col gap-1">
          {billText(document).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Panel>
      {reading?.order && (
        <p>
          <Link href={`/app/purchasing/orders/${reading.order}`}>Open order {reading.order}</Link>
        </p>
      )}
    </>
  );
}
