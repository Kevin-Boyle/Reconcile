import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { BalanceSheet, IncomeStatement } from "@/components/statements";
import { PageHeader, Tag } from "@/components/ui";
import { addMonths, type IsoDate } from "@/core/dates";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { getFigures, lastEndedMonth, listPeriods, monthName } from "@/server/close";
import { getPool } from "@/server/db";
import { LockedMonth } from "../locked-month";

export const metadata: Metadata = { title: "Statements" };

export default async function StatementsPage({ params }: { params: Promise<{ month: string }> }) {
  const { actor } = await requireVisitor();
  const { month } = await params;
  const pool = getPool();
  const [periods, today] = await Promise.all([listPeriods(pool), getToday(pool)]);
  const period = z.iso.date().safeParse(month).success
    ? periods.find((item) => item.month === month)
    : undefined;
  if (!period || period.month > lastEndedMonth(today)) notFound();
  const months: IsoDate[] = [period.month, addMonths(period.month, -1)].filter((item) =>
    periods.some((other) => other.month === item),
  );
  const columns = await Promise.all(
    months.map(async (item) => ({ label: monthName(item), ...(await getFigures(pool, item)) })),
  );
  return (
    <>
      <div>
        <Link href="/app/close">Close</Link>
        <div className="mt-1">
          <PageHeader
            title={`Statements for ${monthName(period.month)}`}
            action={
              <Tag tone={period.status === "locked" ? "done" : "warn"}>
                {period.status === "locked" ? "Locked" : "Not locked, so it can change"}
              </Tag>
            }
          >
            From the ledger. The demo has no payroll and no taxes, so the income is higher than a
            real company would show.
          </PageHeader>
        </div>
      </div>
      <IncomeStatement periods={columns} />
      <BalanceSheet periods={columns} />
      {period.status === "locked" && <LockedMonth month={period.month} actor={actor} />}
      <p className="max-w-3xl text-muted">
        This treatment is a reading of the US standards, and no accountant has checked it.
      </p>
    </>
  );
}
