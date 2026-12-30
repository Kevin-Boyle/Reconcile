import {
  type Balances,
  balanceOf,
  netIncome,
  type StatementLine,
  statementLines,
  totalOf,
} from "@/core/close";
import { ACCOUNTS } from "@/core/ledger";
import { type Cents, formatCents } from "@/core/money";
import { Panel, PanelTitle, RowHead, Table, Td, Th } from "./ui";

export interface StatementPeriod {
  label: string;
  activity: Balances;
  balances: Balances;
}

function Lines({
  lines,
  total,
  amounts,
}: {
  lines: StatementLine[];
  total: string;
  amounts: Cents[];
}) {
  return (
    <>
      {lines.map((line) => (
        <tr key={line.account}>
          <RowHead>{ACCOUNTS[line.account].name}</RowHead>
          {line.amounts.map((amount, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: each column is one period in a fixed order
            <Td key={i} right>
              {formatCents(amount)}
            </Td>
          ))}
        </tr>
      ))}
      <Total label={total} amounts={amounts} />
    </>
  );
}

function Total({ label, amounts }: { label: string; amounts: Cents[] }) {
  return (
    <tr className="font-semibold">
      <RowHead className="bg-head font-semibold">{label}</RowHead>
      {amounts.map((amount, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: each column is one period in a fixed order
        <Td key={i} right className="bg-head">
          {formatCents(amount)}
        </Td>
      ))}
    </tr>
  );
}

function Head({ periods }: { periods: StatementPeriod[] }) {
  return (
    <thead className="border-line border-t">
      <tr>
        <Th>Account</Th>
        {periods.map(({ label }) => (
          <Th key={label} right>
            {label}
          </Th>
        ))}
      </tr>
    </thead>
  );
}

/** Shows what the company earned and spent in each period. */
export function IncomeStatement({ periods }: { periods: StatementPeriod[] }) {
  const activity = periods.map((period) => period.activity);
  const income = statementLines("income", activity);
  const expenses = statementLines("expense", activity);
  return (
    <Panel className="overflow-hidden">
      <div className="px-5 py-3.5">
        <PanelTitle>Income statement</PanelTitle>
      </div>
      <Table label="Income statement">
        <Head periods={periods} />
        <tbody>
          <Lines
            lines={income}
            total="Total income"
            amounts={periods.map((_, i) => totalOf(income, i))}
          />
          <Lines
            lines={expenses}
            total="Total expenses"
            amounts={periods.map((_, i) => totalOf(expenses, i))}
          />
          <Total label="Net income" amounts={activity.map(netIncome)} />
        </tbody>
      </Table>
    </Panel>
  );
}

/** Shows what the company has and owes at the end of each period. */
export function BalanceSheet({ periods }: { periods: StatementPeriod[] }) {
  const balances = periods.map((period) => period.balances);
  const sheets = balances.map(balanceOf);
  return (
    <Panel className="overflow-hidden">
      <div className="px-5 py-3.5">
        <PanelTitle>Balance sheet</PanelTitle>
      </div>
      <Table label="Balance sheet">
        <Head periods={periods} />
        <tbody>
          <Lines
            lines={statementLines("asset", balances)}
            total="Total assets"
            amounts={sheets.map((sheet) => sheet.assets)}
          />
          <Lines
            lines={statementLines("liability", balances)}
            total="Total liabilities"
            amounts={sheets.map((sheet) => sheet.liabilities)}
          />
          <Total label="Earnings to date" amounts={sheets.map((sheet) => sheet.earnings)} />
          <Total
            label="Liabilities and earnings"
            amounts={sheets.map((sheet) => sheet.liabilities + sheet.earnings)}
          />
        </tbody>
      </Table>
    </Panel>
  );
}
