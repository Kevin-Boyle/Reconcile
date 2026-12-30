import type { Metadata } from "next";
import Link from "next/link";
import { cx, PageHeader, Panel, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { listExceptions } from "@/server/orders";
import { ROLES } from "@/server/roles";

export const metadata: Metadata = { title: "Terms that are not standard" };

export default async function ExceptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[] }>;
}) {
  await requireVisitor();
  const { type } = await searchParams;
  const all = await listExceptions(getPool());
  const types = [...new Set(all.map((item) => item.type))].sort();
  const current = types.find((item) => item === type);
  const shown = all.filter((item) => !current || item.type === current);
  const link = (label: string, value?: string) => (
    <Link
      href={`/app/contracts/exceptions${value ? `?type=${encodeURIComponent(value)}` : ""}`}
      aria-current={value === current ? "true" : undefined}
      className={cx(
        "inline-flex min-h-9 items-center rounded-md px-3 no-underline",
        value === current ? "bg-pick font-semibold text-ink" : "text-soft hover:bg-pick",
      )}
    >
      {label}
    </Link>
  );
  return (
    <>
      <div>
        <Link href="/app/contracts">Contracts</Link>
        <div className="mt-1">
          <PageHeader title="Terms that are not standard">
            Each one was accepted by a person when the contract was confirmed.
          </PageHeader>
        </div>
      </div>
      <nav aria-label="Kind of term" className="flex flex-wrap gap-1">
        {link(`All, ${all.length}`)}
        {types.map((item) => (
          <span key={item}>
            {link(`${item}, ${all.filter((x) => x.type === item).length}`, item)}
          </span>
        ))}
      </nav>
      <Panel className="overflow-hidden">
        <Table label="Terms that are not standard">
          <thead>
            <tr>
              <Th>Customer</Th>
              <Th>Term</Th>
              <Th className="hidden md:table-cell">Accepted by</Th>
              <Th className="hidden sm:table-cell">Date</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <tr key={item.id}>
                <RowHead>
                  <Link href={`/app/contracts/${item.contractId}`} className="font-medium">
                    {item.customer}
                  </Link>
                </RowHead>
                <Td>
                  {item.detail}
                  {item.clause && <span className="text-muted">, clause {item.clause}</span>}
                </Td>
                <Td className="hidden md:table-cell">
                  {ROLES[item.approvedRole]}
                  {item.approvedBy !== null && `, Visitor ${item.approvedBy}`}
                </Td>
                <Td className="hidden sm:table-cell">
                  {formatDate(item.approved, { year: true })}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </>
  );
}
