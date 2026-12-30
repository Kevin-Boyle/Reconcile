import { arrOn } from "@/core/arr";
import type { Contract, RecurringLine } from "@/core/contract";
import { formatDate } from "@/core/dates";
import { formatCents, formatWhole } from "@/core/money";
import { arrChange, termMonths } from "@/core/renewal";
import { RowHead, Table, Td, Th } from "../ui";

function describe(line: RecurringLine | undefined, contract: Contract, on: "start" | "end") {
  const date = contract[on];
  const lasting = line?.segments.filter((segment) => segment.reason !== "temporary burst") ?? [];
  const segment = lasting.find((s) => s.start <= date && date <= s.end) ?? lasting.at(-1);
  if (!segment) return "None";
  const price = `${formatCents(segment.unitPrice / 10_000)} a month`;
  return segment.quantity === 1 ? price : `${segment.quantity} at ${price} each`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Puts the term that ends beside the next one. Code calculates both columns. */
export function RenewalTerms({ old, next }: { old: Contract; next: Contract }) {
  const change = arrChange(old, next);
  return (
    <Table label="The term that ends and the next term">
      <thead className="border-line border-t">
        <tr>
          <Th>Term</Th>
          <Th>Now</Th>
          <Th>Next</Th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <RowHead>Length</RowHead>
          <Td>
            {termMonths(old)} months, to {formatDate(old.end, { year: true })}
          </Td>
          <Td>
            {termMonths(next)} months, to {formatDate(next.end, { year: true })}
          </Td>
        </tr>
        {old.recurring.map((line) => (
          <tr key={line.id}>
            <RowHead>{capital(line.name)}</RowHead>
            <Td>{describe(line, old, "end")}</Td>
            <Td>
              {describe(
                next.recurring.find((item) => item.id === line.id),
                next,
                "start",
              )}
            </Td>
          </tr>
        ))}
        <tr>
          <RowHead>ARR</RowHead>
          <Td>{formatWhole(arrOn(old, old.end))}</Td>
          <Td>
            {formatWhole(arrOn(next, next.start))}
            {change !== 0 && `, ${formatWhole(Math.abs(change))} ${change > 0 ? "more" : "less"}`}
          </Td>
        </tr>
      </tbody>
    </Table>
  );
}
