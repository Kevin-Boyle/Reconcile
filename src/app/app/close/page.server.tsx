import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { acceptMovements, beginClose, explainMovements, signOff } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { PageHeader, Panel, PanelTitle, RowHead, Table, Tag, Td, Th } from "@/components/ui";
import { addMonths, formatDate, monthEnd } from "@/core/dates";
import { ACCOUNTS } from "@/core/ledger";
import { formatCents } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { type Actor, getToday } from "@/server/cash";
import {
  type CloseState,
  findBlocker,
  getClose,
  lastEndedMonth,
  listPeriods,
  monthName,
  monthToClose,
} from "@/server/close";
import { getPool } from "@/server/db";
import { LockedMonth } from "./locked-month";

export const metadata: Metadata = { title: "Close" };

interface Step {
  name: string;
  detail: ReactNode;
  owner: string;
  isDone: boolean;
  /** A person can do this step now. */
  isNext?: boolean;
}

function listSteps(close: CloseState): Step[] {
  const { allowance, bank, checks, isExplained, month, movements, revenue, saved, status } = close;
  const isStarted = status !== "open";
  const isAccepted = isExplained && Boolean(saved?.acceptedBy);
  const isBankRight = bank.openCount === 0 && bank.bank === bank.cash;
  return [
    {
      name: "Accrue the usage",
      detail: `${formatCents(close.usage.amount)} for ${close.usage.customers} customers, billed next month`,
      owner: "System",
      isDone: true,
    },
    {
      name: "Accrue what suppliers delivered",
      detail: `${formatCents(close.deliveries.amount)} from ${close.deliveries.suppliers} suppliers, not billed by the end of the month`,
      owner: "System",
      isDone: true,
    },
    {
      name: "Post the revenue",
      detail: `${formatCents(revenue.amount)} from ${revenue.contracts} contracts`,
      owner: "System",
      isDone: true,
    },
    {
      name: "Estimate the losses on late invoices",
      detail: `${formatCents(allowance)} is set aside`,
      owner: "System",
      isDone: true,
    },
    {
      name: "Check the books",
      detail: checks
        ? checks.failed.length === 0
          ? `${checks.count} checks passed on ${formatDate(monthEnd(month))}`
          : `Failed: ${checks.failed.join(", ")}`
        : "No result was saved for the last day",
      owner: "System",
      isDone: checks !== null && checks.failed.length === 0,
    },
    {
      name: "Stop new entries",
      detail: {
        open: `${monthName(month)} still accepts entries`,
        closing: "Only an entry for a bank difference can still be posted",
        locked: "No entry can be posted",
      }[status],
      owner: "Controller",
      isDone: isStarted,
      isNext: !isStarted,
    },
    {
      name: "Agree the bank with the ledger",
      detail: isBankRight ? (
        `Both say ${formatCents(bank.bank)}`
      ) : (
        <>
          {formatCents(bank.open)} has no explanation.{" "}
          <Link href="/app/bank">Open the bank page</Link>
        </>
      ),
      owner: "Controller",
      isDone: isBankRight,
      isNext: !isBankRight,
    },
    {
      name: "Explain the large movements",
      detail: `${movements.length} accounts moved by at least 10% and $1,000`,
      owner: "Controller",
      isDone: isAccepted,
      isNext: isStarted && isBankRight && !isAccepted,
    },
    {
      name: "Sign off and lock the month",
      detail:
        saved?.signed && saved.signedBy !== null
          ? `Visitor ${saved.signedBy} signed it off on ${formatDate(saved.signed)}`
          : "The month then accepts no entries",
      owner: "CFO",
      isDone: status === "locked",
      isNext: findBlocker(close) === null,
    },
  ];
}

function Movements({ close, actor }: { close: CloseState; actor: Actor }) {
  const { isExplained, month, movements, saved, status } = close;
  const explanations = isExplained ? (saved?.explanations ?? []) : [];
  const isAccepted = isExplained && Boolean(saved?.acceptedBy);
  const canAsk = status === "closing" && close.bank.openCount === 0 && !isExplained;
  return (
    <Panel proposed={isExplained && !isAccepted} className="flex flex-col gap-4 p-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <PanelTitle
          note={
            !isExplained
              ? "Code found these. They change if an entry is posted."
              : saved?.isExample
                ? "Code wrote these from the ledger. No model was called."
                : "The agent wrote these. Code checked that each number is in the ledger."
          }
        >
          Large movements in {monthName(month)}
        </PanelTitle>
        {isExplained && saved?.runId && (
          <Link href={`/app/runs/${saved.runId}`}>See how this was written</Link>
        )}
      </div>
      {movements.length === 0 && <p>No account moved enough to need an explanation.</p>}
      <dl className="flex flex-col gap-3">
        {movements.map((item) => (
          <div key={item.account}>
            <dt className="font-medium">
              {ACCOUNTS[item.account].name}, {formatCents(item.before)} to {formatCents(item.after)}
            </dt>
            <dd>{explanations.find((text) => text.account === item.account)?.text}</dd>
          </div>
        ))}
      </dl>
      {canAsk && (
        <ActionButtons
          isMain
          isAllowed={actor.role !== "auditor"}
          who="An auditor can read everything and change nothing."
          actions={[
            {
              label: "Ask the agent to explain them",
              busyLabel: "The agent is writing",
              run: explainMovements.bind(null, { month }),
            },
          ]}
        />
      )}
      {isExplained && !isAccepted && (
        <ActionButtons
          isMain
          isAllowed={actor.role === "controller"}
          who="Only the controller can accept these."
          actions={[
            { label: "Accept the explanations", run: acceptMovements.bind(null, { month }) },
          ]}
        />
      )}
    </Panel>
  );
}

export default async function ClosePage() {
  const { actor } = await requireVisitor();
  const pool = getPool();
  const [next, periods, today] = await Promise.all([
    monthToClose(pool),
    listPeriods(pool),
    getToday(pool),
  ]);
  const month = next ?? lastEndedMonth(today);
  const close = await getClose(pool, month);
  const isLocked = close?.status === "locked";
  const steps = close ? listSteps(close) : [];
  // When the next month has ended too, the page moves on to it as soon as a month is locked.
  const lastSigned = isLocked ? undefined : periods.find((period) => period.status === "locked");
  const done = steps.filter((step) => step.isDone).length;
  return (
    <>
      <PageHeader title={`Close ${monthName(month)}`}>
        {isLocked
          ? `This month is locked. The next one can close after ${formatDate(monthEnd(addMonths(month, 1)), { year: true })}.`
          : `${done} of ${steps.length} steps are done.`}
        {lastSigned && (
          <>
            {" "}
            {monthName(lastSigned.month)} is locked.{" "}
            <Link href={`/app/close/${lastSigned.month}`}>Open it to send its copy</Link>.
          </>
        )}
      </PageHeader>
      <Panel className="overflow-hidden">
        <Table label="Steps">
          <thead>
            <tr>
              <Th>Step</Th>
              <Th className="hidden sm:table-cell">Who</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {steps.map((step) => (
              <tr key={step.name}>
                <RowHead>
                  <span className="font-medium">{step.name}</span>
                  <span className="block text-muted">{step.detail}</span>
                </RowHead>
                <Td className="hidden sm:table-cell">{step.owner}</Td>
                <Td>
                  <Tag tone={step.isDone ? "done" : step.isNext ? "warn" : "plain"}>
                    {step.isDone ? "Done" : step.isNext ? "Needs a person" : "Waits"}
                  </Tag>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>

      {close?.status === "open" && next && (
        <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
          <PanelTitle note="Work that belongs to a later month continues as before.">
            Start the close
          </PanelTitle>
          <ActionButtons
            isMain
            isAllowed={actor.role === "controller"}
            who="Only the controller can start the close."
            actions={[{ label: "Stop new entries", run: beginClose.bind(null, { month }) }]}
          />
        </Panel>
      )}

      {close && close.status !== "open" && <Movements close={close} actor={actor} />}

      {close?.status === "closing" && findBlocker(close) === null && (
        <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
          <PanelTitle note="A locked month cannot open again. A later correction goes in the open month.">
            Sign off
          </PanelTitle>
          <p>
            Read the <Link href={`/app/close/${month}`}>statements for {monthName(month)}</Link>{" "}
            first.
          </p>
          <ActionButtons
            isMain
            isAllowed={actor.role === "cfo"}
            who="Only the CFO can sign off a month."
            actions={[{ label: "Sign off and lock", run: signOff.bind(null, { month }) }]}
          />
        </Panel>
      )}

      {isLocked && <LockedMonth month={month} actor={actor} />}

      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle>Statements</PanelTitle>
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
          {periods
            .filter((period) => period.month <= lastEndedMonth(today))
            .slice(0, 12)
            .map((period) => (
              <li key={period.month}>
                <Link href={`/app/close/${period.month}`}>{monthName(period.month)}</Link>
                {period.status !== "locked" && <span className="text-muted">, not locked</span>}
              </li>
            ))}
        </ul>
      </Panel>
    </>
  );
}
