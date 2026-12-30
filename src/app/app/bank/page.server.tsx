import type { Metadata } from "next";
import { Settle } from "@/components/app/settle";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th, Tick } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { bankTotals, listBankLines, listDifferences } from "@/server/bank";
import { getPool } from "@/server/db";

export const metadata: Metadata = { title: "Bank" };

export default async function BankPage() {
  const { actor } = await requireVisitor();
  const pool = getPool();
  const [totals, differences, lines] = await Promise.all([
    bankTotals(pool),
    listDifferences(pool),
    listBankLines(pool),
  ]);
  const open = differences.filter((item) => item.status === "open");
  const others = differences.filter((item) => item.status !== "open");
  return (
    <>
      <PageHeader title="Bank">
        Each day the platform compares the card processor with the bank, and the bank with the
        ledger.
      </PageHeader>
      <Panel className="overflow-hidden">
        <Table label="Balances">
          <thead>
            <tr>
              <Th>Compared</Th>
              <Th right>Outside record</Th>
              <Th right>Ledger</Th>
              <Th right>Difference</Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <RowHead>Bank account and cash</RowHead>
              <Td right>{formatCents(totals.bank)}</Td>
              <Td right>{formatCents(totals.cash)}</Td>
              <Td right>{formatCents(totals.bank - totals.cash)}</Td>
            </tr>
            <tr>
              <RowHead>Card payments on their way and payment clearing</RowHead>
              <Td right>{formatCents(totals.inTransit)}</Td>
              <Td right>{formatCents(totals.clearing)}</Td>
              <Td right>{formatCents(totals.inTransit - totals.clearing)}</Td>
            </tr>
          </tbody>
        </Table>
      </Panel>
      {open.length === 0 ? (
        <Panel className="px-5 py-4 sm:px-6">
          <ul>
            <Tick passed label="Every bank line and payout is explained" />
          </ul>
        </Panel>
      ) : (
        open.map((item) => (
          <Panel key={item.id} className="flex flex-col items-start gap-3 p-5 sm:px-6">
            <PanelTitle note={`Found ${formatDate(item.found, { year: true })}`}>
              {item.kind === "bank line"
                ? `The bank took ${formatCents(-item.amount)} and the ledger has no entry`
                : `${item.description} is ${formatCents(item.amount)} short`}
            </PanelTitle>
            <p>
              {item.kind === "bank line"
                ? `The bank calls it ${item.description}.`
                : "The bank received less than the processor’s report says. What is missing stays in payment clearing."}
            </p>
            <Settle
              id={item.id}
              isPayout={item.kind === "short payout"}
              canAsk={actor.role === "billing_specialist" || actor.role === "controller"}
              canPost={actor.role === "controller"}
            />
          </Panel>
        ))
      )}
      {others.length > 0 && (
        <Panel className="px-5 py-4 sm:px-6">
          <PanelTitle>Settled or on their way</PanelTitle>
          <ul className="mt-2">
            {others.map((item) => (
              <li key={item.id}>
                {item.description}, {formatCents(Math.abs(item.amount))}:{" "}
                {item.entry ? `posted as ${item.entry}` : "the processor sends the rest tomorrow"}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5">
          <PanelTitle>Latest bank lines</PanelTitle>
        </div>
        <Table label="Latest bank lines">
          <thead className="border-line border-t">
            <tr>
              <Th>Date</Th>
              <Th>Description</Th>
              <Th right>Amount</Th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <RowHead className="whitespace-nowrap">{formatDate(line.date)}</RowHead>
                <Td>{line.description}</Td>
                <Td right>{formatCents(line.amount)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </>
  );
}
