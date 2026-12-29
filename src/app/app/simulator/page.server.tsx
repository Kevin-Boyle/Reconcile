import type { Metadata } from "next";
import Link from "next/link";
import { BreakIt, ClockPanel } from "@/components/app/simulator";
import { PageHeader, Panel } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { requireVisitor } from "@/server/auth";
import { findPayable } from "@/server/card";
import { getPool } from "@/server/db";
import { getClock } from "@/server/queue";
import { TROUBLES } from "@/server/simulator";

export const metadata: Metadata = { title: "Simulator" };

export default async function SimulatorPage() {
  const { actor } = await requireVisitor();
  const pool = getPool();
  const [clock, payable] = await Promise.all([getClock(pool), findPayable(pool)]);
  const readsOnly = actor.role === "auditor";
  return (
    <>
      <PageHeader title="Simulator">
        It plays the customers and the bank. All of this money is invented.{" "}
        <Link href="/checks">See the checks on the books</Link>
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <ClockPanel
          disabled={readsOnly}
          movedText={
            clock.movedBy === null
              ? `It is ${formatDate(clock.today, { year: true })}. Nobody has moved it since the last reset.`
              : `It is ${formatDate(clock.today, { year: true })}. Visitor ${clock.movedBy} moved it last.`
          }
        />
        <BreakIt
          disabled={readsOnly}
          troubles={Object.entries(TROUBLES).map(([kind, trouble]) => ({ kind, ...trouble }))}
        />
      </div>
      {payable && !readsOnly && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6">
          <span>You can also be the customer and pay an invoice by card.</span>
          <Link href={`/app/invoices/${payable}`}>Open invoice {payable}</Link>
        </Panel>
      )}
      {readsOnly && <p className="text-muted">An auditor can read this page and change nothing.</p>}
    </>
  );
}
