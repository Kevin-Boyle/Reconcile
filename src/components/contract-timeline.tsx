import { arrSteps } from "@/core/arr";
import type { Contract, Segment } from "@/core/contract";
import { addDays, daysInclusive, formatDate } from "@/core/dates";
import { extend, formatWhole } from "@/core/money";
import { cx, Panel, PanelTitle } from "./ui";

interface Block {
  start: string;
  days: number;
  text: string;
  className: string;
}

function describe(segment: Segment, name: string): string {
  const monthly = extend(segment.quantity, segment.unitPrice);
  const price = monthly === 0 ? "free" : `${formatWhole(monthly)} a month`;
  return segment.quantity === 1 ? price : `${segment.quantity} ${name}, ${price}`;
}

function Row({ label, blocks }: { label: string; blocks: Block[] }) {
  return (
    <div className="gap-4 sm:grid sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center">
      <div className="font-medium sm:font-normal">{label}</div>
      <div className="mt-1 flex flex-col gap-0.5 sm:mt-0 sm:flex-row">
        {blocks.map((block) => (
          <div
            key={block.start}
            // The width of each block follows its number of days. Narrow screens stack them.
            style={{ flexGrow: block.days }}
            className={cx(
              "flex min-w-0 justify-between gap-3 rounded px-2.5 py-1.5 text-[13px]/[18px] sm:basis-0",
              block.className,
            )}
          >
            <span>{block.text}</span>
            <span className="shrink-0 sm:hidden">from {formatDate(block.start)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Draws what the customer pays over the contract, and the ARR in each part. */
export function ContractTimeline({ contract }: { contract: Contract }) {
  const steps = arrSteps(contract);
  const stepDays = steps.map((step, i) => {
    const next = steps[i + 1];
    return daysInclusive(step.from, next ? addDays(next.from, -1) : contract.end);
  });
  const tones = ["bg-accent-soft", "bg-accent-mid"];
  return (
    <Panel className="flex flex-col gap-3 px-5 py-5 text-[13.5px] sm:gap-2.5 sm:px-6">
      <PanelTitle>What the customer pays, and when</PanelTitle>
      <div className="hidden gap-4 text-[12.5px] text-muted sm:grid sm:grid-cols-[7rem_minmax(0,1fr)]">
        <span />
        <div className="flex gap-0.5">
          {steps.map((step, i) => (
            <span key={step.from} style={{ flexGrow: stepDays[i] }} className="basis-0 px-2.5">
              {formatDate(step.from)}
            </span>
          ))}
        </div>
      </div>
      {contract.recurring.map((line) => {
        let paid = line.segments.length === 1 ? 1 : 0;
        return (
          <Row
            key={line.id}
            label={line.name[0]?.toUpperCase() + line.name.slice(1)}
            blocks={line.segments.map((segment) => ({
              start: segment.start,
              days: daysInclusive(segment.start, segment.end),
              text: describe(segment, line.name),
              className: segment.unitPrice === 0 ? "bg-pick" : (tones[paid++ % 2] ?? ""),
            }))}
          />
        );
      })}
      <div className="border-line border-t pt-2.5 font-medium">
        <Row
          label="ARR"
          blocks={steps.map((step, i) => ({
            start: step.from,
            days: stepDays[i] ?? 1,
            text: formatWhole(step.arr),
            className: "",
          }))}
        />
      </div>
    </Panel>
  );
}
