import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader, Panel, RowHead, Table, Td, Th } from "@/components/ui";
import { arrOn } from "@/core/arr";
import { formatDate } from "@/core/dates";
import { formatWhole, sum } from "@/core/money";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { listContracts } from "@/server/contracts";
import { getPool } from "@/server/db";

export const metadata: Metadata = { title: "Contracts" };

export default async function ContractsPage() {
  await requireVisitor();
  const pool = getPool();
  const [contracts, today] = await Promise.all([listContracts(pool), getToday(pool)]);
  const rows = contracts
    .map(({ contract }) => ({ contract, arr: arrOn(contract, today) }))
    .sort((a, b) => b.arr - a.arr);
  return (
    <>
      <PageHeader title="Contracts">
        {rows.length} contracts with {formatWhole(sum(rows.map((row) => row.arr)))} of annual
        recurring revenue (ARR). Usage charges are not in ARR.{" "}
        <Link href="/app/contracts/exceptions">See the terms that are not standard</Link>
      </PageHeader>
      <Panel className="overflow-hidden">
        <Table label="Contracts">
          <thead>
            <tr>
              <Th>Customer</Th>
              <Th className="hidden sm:table-cell">Billed</Th>
              <Th className="hidden sm:table-cell">Terms</Th>
              <Th className="hidden md:table-cell">Ends</Th>
              <Th right>ARR</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ contract, arr }) => (
              <tr key={contract.id}>
                <RowHead>
                  <Link href={`/app/contracts/${contract.id}`} className="font-medium">
                    {contract.customer}
                  </Link>
                </RowHead>
                <Td className="hidden sm:table-cell">
                  {contract.alignment === "calendar"
                    ? "By calendar month"
                    : `On day ${Number(contract.start.slice(8))}`}
                </Td>
                <Td className="hidden sm:table-cell">Net {contract.netDays}</Td>
                <Td className="hidden md:table-cell">{formatDate(contract.end, { year: true })}</Td>
                <Td right>{formatWhole(arr)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </>
  );
}
