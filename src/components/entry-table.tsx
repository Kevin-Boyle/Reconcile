import { ACCOUNTS, type Entry, entryTotals } from "@/core/ledger";
import { type Cents, formatCents } from "@/core/money";
import { RowHead, Table, Td, Th } from "./ui";

const amount = (cents: Cents) => (cents === 0 ? "" : formatCents(cents));

/** Shows the lines of a ledger entry and their totals. */
export function EntryTable({ entry, label }: { entry: Pick<Entry, "lines">; label: string }) {
  const totals = entryTotals(entry);
  return (
    <Table label={label}>
      <thead>
        <tr>
          <Th className="w-1/2">{label}</Th>
          <Th right>Debit</Th>
          <Th right>Credit</Th>
        </tr>
      </thead>
      <tbody>
        {entry.lines.map((line) => (
          <tr key={`${line.account} ${line.note}`}>
            <RowHead>
              {ACCOUNTS[line.account].name}
              {line.note && <div className="text-[13px] text-muted">{line.note}</div>}
            </RowHead>
            <Td right>{amount(line.debit)}</Td>
            <Td right>{amount(line.credit)}</Td>
          </tr>
        ))}
      </tbody>
      <tfoot className="font-semibold">
        <tr>
          <RowHead className="border-b-0 font-semibold">Total</RowHead>
          <Td right className="border-b-0">
            {formatCents(totals.debit)}
          </Td>
          <Td right className="border-b-0">
            {formatCents(totals.credit)}
          </Td>
        </tr>
      </tfoot>
    </Table>
  );
}
