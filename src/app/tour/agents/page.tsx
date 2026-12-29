import type { Metadata } from "next";
import { TryItLink } from "@/components/tour/try-it";
import {
  ButtonLink,
  PageHeader,
  Panel,
  PanelTitle,
  RecordId,
  RowHead,
  Table,
  Td,
  Th,
} from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { generateCashCases, type Outcome, scoreRules } from "@/eval/cash-cases";

export const metadata: Metadata = { title: "See the test results" };

const SETTINGS = [
  ["Match a payment to one invoice", "Applies by itself when the rules find one answer"],
  ["Match a payment to several invoices", "Applies by itself only if one set adds up"],
  ["Choose between sets that both add up", "Proposes only, and a person approves"],
];

export default function AgentsPage() {
  const results = scoreRules(generateCashCases());
  const count = (outcome: Outcome) => results.filter((r) => r.outcome === outcome).length;
  const wrong = results.filter((result) => result.outcome === "wrong");
  const example = wrong[0];
  const paid = example?.case.history.at(-1);
  return (
    <>
      <PageHeader title="Cash matching agent">
        How often it is right is measured on payments with known answers
      </PageHeader>
      <Panel className="overflow-hidden">
        <div className="border-line border-b px-5 py-3.5">
          <PanelTitle note="A wrong answer that nobody was warned about is counted separately, because a reviewer is more likely to miss it.">
            {results.length} test payments
          </PanelTitle>
        </div>
        <Table label="Test results by method">
          <thead>
            <tr>
              <Th>Method</Th>
              <Th right className="whitespace-normal">
                Correct
              </Th>
              <Th right className="whitespace-normal">
                Passed to a person
              </Th>
              <Th right className="whitespace-normal">
                Wrong, no warning
              </Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <RowHead className="font-medium">Rules alone</RowHead>
              <Td right>{count("correct")}</Td>
              <Td right>{count("asked")}</Td>
              <Td right>{count("wrong")}</Td>
            </tr>
            <tr className="text-muted">
              <RowHead className="border-b-0">Rules, then the agent</RowHead>
              <Td colSpan={3} className="border-b-0 text-right">
                Not run yet
              </Td>
            </tr>
          </tbody>
        </Table>
      </Panel>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {example && paid && (
          <Panel className="px-5 py-4 sm:px-6">
            <PanelTitle>What the rules get wrong</PanelTitle>
            <p className="mt-1.5">
              All {wrong.length} wrong answers are the same kind: a customer pays an invoice twice,
              and the rules use the second payment for the next invoice.
            </p>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
              <dt className="text-muted">Example</dt>
              <dd>
                {formatCents(example.case.payment.amount)}, received{" "}
                {formatDate(example.case.receivedOn)}, two days after the same amount paid{" "}
                <RecordId>{paid.number}</RecordId>
              </dd>
              <dt className="text-muted">Rules</dt>
              <dd>
                Applied it to{" "}
                <RecordId>
                  {example.result.action === "apply" && example.result.invoices.join(", ")}
                </RecordId>
              </dd>
              <dt className="text-muted">Correct</dt>
              <dd>Hold it and ask, because it is probably a duplicate</dd>
            </dl>
          </Panel>
        )}
        <Panel className="overflow-hidden">
          <div className="border-line border-b px-5 py-3.5">
            <PanelTitle>What happens without approval</PanelTitle>
          </div>
          <dl className="divide-y divide-line">
            {SETTINGS.map(([action, setting]) => (
              <div key={action} className="px-5 py-2.5">
                <dt className="font-medium">{action}</dt>
                <dd className="text-muted">{setting}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      </div>
      <Panel className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-6">
        <div>
          <PanelTitle>That is the end of the tour</PanelTitle>
          <p className="text-muted">
            The amounts you saw were calculated by the same code that the full version uses.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <ButtonLink href="/how-it-works">How it works</ButtonLink>
          <TryItLink />
        </div>
      </Panel>
    </>
  );
}
