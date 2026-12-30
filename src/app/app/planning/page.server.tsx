import type { Metadata } from "next";
import Link from "next/link";
import { ArrChart } from "@/components/app/arr-chart";
import { cx, PageHeader, Panel, PanelTitle, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate, type IsoDate } from "@/core/dates";
import type { Assumptions } from "@/core/forecast";
import { ACCOUNTS } from "@/core/ledger";
import { type Cents, dollars, formatWhole } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { type BudgetLine, getBudgetReport, getForecast } from "@/server/planning";

export const metadata: Metadata = { title: "Planning" };

const RATES = [
  { value: 0, label: "None renew" },
  { value: 50, label: "Half renew" },
  { value: 80, label: "80% renew" },
  { value: 100, label: "All renew" },
];
const SALES = [
  { value: 0, label: "None" },
  { value: 5000, label: "$5,000 of ARR" },
  { value: 10_000, label: "$10,000 of ARR" },
];

const month = (date: IsoDate) => formatDate(date, { year: true }).replace(/ \d+,/, "");
const whole = (amount: Cents) => formatWhole(Math.round(amount / 100) * 100);

/** Reads one assumption from the address. Any other value gives the first choice. */
function pick(choices: { value: number }[], given: string | string[] | undefined): number {
  return choices.find(({ value }) => String(value) === given)?.value ?? 0;
}

function Choices(props: {
  title: string;
  choices: { value: number; label: string }[];
  current: number;
  href: (value: number) => string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="w-full text-muted sm:w-48">{props.title}</span>
      {props.choices.map(({ label, value }) => (
        <Link
          key={value}
          href={props.href(value)}
          scroll={false}
          aria-current={value === props.current ? "true" : undefined}
          className={cx(
            "flex min-h-9 items-center rounded-md border px-3 no-underline",
            value === props.current
              ? "border-accent bg-accent-soft font-semibold text-accent-deep"
              : "border-edge text-ink hover:bg-pick",
          )}
        >
          {label}
        </Link>
      ))}
    </div>
  );
}

/** Says how far the ledger is from the budget, and marks the side that is worse than planned. */
function Difference({ line, part }: { line: BudgetLine; part: "month" | "year" }) {
  const difference = line[part].actual - line[part].budget;
  const isWorse = line.isIncome ? difference < 0 : difference > 0;
  return (
    <Td right className={isWorse ? "font-semibold text-warn" : ""}>
      {difference === 0
        ? "On budget"
        : `${whole(Math.abs(difference))} ${difference > 0 ? "over" : "under"}`}
    </Td>
  );
}

export default async function PlanningPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireVisitor();
  const params = await props.searchParams;
  const renewalRate = pick(RATES, params.renew);
  const sales = pick(SALES, params.new);
  const assumptions: Assumptions = { renewalRate, newArr: dollars(sales) };
  const hasAssumptions = renewalRate > 0 || sales > 0;

  const pool = getPool();
  const today = await getToday(pool);
  const [{ assumed, signed }, budget] = await Promise.all([
    getForecast(pool, today, assumptions),
    getBudgetReport(pool, today),
  ]);
  const hasHeld = assumed.some((row) => row.held > 0);
  const href = (renew: number, added: number) =>
    `/app/planning${renew || added ? `?renew=${renew}&new=${added}` : ""}`;
  return (
    <>
      <PageHeader title="Planning">
        A forecast of the next 12 months, and the budget against the ledger. The forecast starts
        from the contracts that customers signed. Everything in it is an estimate.
      </PageHeader>
      <Panel className="flex flex-col gap-3 px-5 py-4 sm:px-6">
        <PanelTitle note="The forecast counts a contract only to its end date, unless you assume that some renew.">
          Assumptions
        </PanelTitle>
        <Choices
          title="Contracts that end"
          choices={RATES}
          current={renewalRate}
          href={(value) => href(value, sales)}
        />
        <Choices
          title="New sales each month"
          choices={SALES}
          current={sales}
          href={(value) => href(renewalRate, value)}
        />
      </Panel>
      <Panel className="flex flex-col gap-3 overflow-hidden pt-4">
        <div className="px-5 sm:px-6">
          <PanelTitle note="Usage charges are not in ARR.">ARR at the end of each month</PanelTitle>
        </div>
        <ArrChart
          months={signed.map((row) => row.month)}
          signed={signed.map((row) => row.arr)}
          assumed={hasAssumptions ? assumed.map((row) => row.arr) : null}
        />
        <Table label="Forecast by month">
          <thead className="border-line border-t">
            <tr>
              <Th>Month</Th>
              <Th right>ARR, signed</Th>
              {hasAssumptions && <Th right>ARR, assumed</Th>}
              <Th right>Invoices</Th>
              {hasHeld && <Th right>Held invoices</Th>}
              <Th right>Cash in</Th>
              <Th right>Cash out</Th>
              <Th right>Cash at the end</Th>
            </tr>
          </thead>
          <tbody>
            {assumed.map((row, i) => (
              <tr key={row.month}>
                <RowHead className="whitespace-nowrap">
                  {month(row.month)}
                  {i === 0 && <span className="font-normal text-muted">, from today</span>}
                </RowHead>
                <Td right>{whole(signed[i]?.arr ?? 0)}</Td>
                {hasAssumptions && <Td right>{whole(row.arr)}</Td>}
                <Td right>{whole(row.billings)}</Td>
                {hasHeld && <Td right>{row.held > 0 ? whole(row.held) : "None"}</Td>}
                <Td right>{whole(row.collections)}</Td>
                <Td right>{whole(row.spending)}</Td>
                <Td right>{whole(row.cash)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <p className="max-w-3xl px-5 pb-4 text-muted sm:px-6">
          {hasAssumptions
            ? "The invoices and the cash use the assumptions. An assumed renewal keeps the old price for 12 months. "
            : "The invoices and the cash count only signed contracts. "}
          {hasHeld &&
            "A held invoice waits for a purchase order from the customer, so it is not in the invoices or in the cash. "}
          Usage stays at the average of the last three months. Each customer pays as late as it did
          before. Spending stays at the average of the last three full months. The demo company has
          no payroll and no taxes, so its cash grows faster than a real company's would.
        </p>
      </Panel>
      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5 sm:px-6">
          <PanelTitle note="The budget is invented. The actual amounts come from the ledger.">
            Budget against actual, {month(budget.month)}
          </PanelTitle>
        </div>
        <Table label="Budget against actual">
          <thead className="border-line border-t">
            <tr>
              <Th>Account</Th>
              <Th right>Budget</Th>
              <Th right>Actual</Th>
              <Th right>Difference</Th>
              <Th right>Budget, year so far</Th>
              <Th right>Actual, year so far</Th>
              <Th right>Difference</Th>
            </tr>
          </thead>
          <tbody>
            {budget.lines.map((line) => (
              <tr key={line.account}>
                <RowHead>{ACCOUNTS[line.account].name}</RowHead>
                <Td right>{whole(line.month.budget)}</Td>
                <Td right>{whole(line.month.actual)}</Td>
                <Difference line={line} part="month" />
                <Td right>{whole(line.year.budget)}</Td>
                <Td right>{whole(line.year.actual)}</Td>
                <Difference line={line} part="year" />
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </>
  );
}
