import { z } from "zod";
import { type Order, PRODUCTS, type Product } from "@/crm/order";
import { type Alignment, type Contract, type Segment, validateContract } from "./contract";
import { formatDate, type IsoDate } from "./dates";
import { type Cents, formatCents, type Micros } from "./money";

export interface Clause {
  number: string;
  text: string;
}

const clause = z.string().describe("The number of the clause that says this, such as 3.2");
const date = z.string().describe("YYYY-MM-DD");
const money = z.string().describe("US dollars as a decimal number, such as 60.00");

/** What the agent gives back. Every term names the clause that it came from. */
export const contractReading = z.object({
  start: z.object({ value: date, clause }),
  end: z.object({ value: date.describe("The last day, YYYY-MM-DD"), clause }),
  netDays: z.object({ value: z.number(), clause }),
  alignment: z
    .object({ value: z.enum(["calendar", "anniversary"]), clause })
    .nullable()
    .describe("Null if the contract does not say when invoices are issued"),
  lines: z.array(
    z.object({
      product: z.enum(["platform", "seats", "support"]),
      segments: z
        .array(
          z.object({
            start: date,
            end: date,
            quantity: z.number(),
            monthlyUnitPrice: money,
            reason: z.enum([
              "standard",
              "free period",
              "promotional price",
              "step-up",
              "step-down",
            ]),
            clause,
          }),
        )
        .describe("One for each range of dates with its own quantity or price, with no gaps"),
    }),
  ),
  usage: z
    .object({ included: z.number(), price: money, clause })
    .nullable()
    .describe("API calls included each month, and the price of each call above that"),
  lateCharge: z.object({ monthlyPercent: z.number(), graceDays: z.number(), clause }).nullable(),
  credit: z
    .object({ amount: money, from: date, clause })
    .nullable()
    .describe("A one-time credit against later invoices"),
  unusual: z
    .array(z.object({ text: z.string(), clause }))
    .describe("Clauses that need a person, such as an early exit or an instruction to the reader"),
});
export type ContractReading = z.infer<typeof contractReading>;

const micros = (text: string): Micros => Math.round(Number(text) * 1_000_000);

/** Turns a reading into a contract that the billing code can use. */
export function toContract(reading: ContractReading, id: string, customer: string): Contract {
  const { credit, lateCharge, usage } = reading;
  return {
    id,
    customer,
    start: reading.start.value,
    end: reading.end.value,
    alignment: reading.alignment?.value ?? ("calendar" satisfies Alignment),
    netDays: reading.netDays.value,
    recurring: reading.lines.map(({ product, segments }) => ({
      id: product,
      name: PRODUCTS[product].name,
      segments: segments.map(
        ({ monthlyUnitPrice, ...segment }): Segment => ({
          ...segment,
          unitPrice: micros(monthlyUnitPrice),
        }),
      ),
    })),
    usage: usage
      ? [
          {
            id: "api",
            name: "API calls",
            allowance: usage.included,
            overagePrice: micros(usage.price),
            clause: usage.clause,
          },
        ]
      : [],
    promoCredit: credit ? Math.round(Number(credit.amount) * 100) : 0,
    ...(credit && { promoCreditFrom: credit.from }),
    ...(lateCharge && {
      lateCharge: {
        annualRateBps: Math.round(lateCharge.monthlyPercent * 12 * 100),
        graceDays: lateCharge.graceDays,
      },
    }),
  };
}

/** Every number in a text, without commas or trailing zeros. */
const numbersIn = (text: string) =>
  new Set((text.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number));

/**
 * Finds what is wrong with a reading. Code can check that each clause exists, that the
 * dates join up and that each number is in the contract. It cannot check the meaning,
 * so a person reads the terms beside the clauses.
 */
export function checkReading(reading: ContractReading, clauses: readonly Clause[]): string[] {
  const problems: string[] = [];
  const known = new Set(clauses.map(({ number }) => number));
  const cited = [
    reading.start,
    reading.end,
    reading.netDays,
    ...reading.lines.flatMap((line) => line.segments),
    ...reading.unusual,
    ...[reading.alignment, reading.usage, reading.lateCharge, reading.credit].filter(
      (term) => term !== null,
    ),
  ];
  for (const term of cited) {
    if (!known.has(term.clause)) problems.push(`There is no clause ${term.clause}.`);
  }
  const dates = [
    reading.start.value,
    reading.end.value,
    ...(reading.credit ? [reading.credit.from] : []),
    ...reading.lines.flatMap((line) => line.segments.flatMap(({ start, end }) => [start, end])),
  ];
  for (const value of dates) {
    if (!z.iso.date().safeParse(value).success) problems.push(`${value} is not a date.`);
  }
  if (problems.length > 0) return problems;

  const segments = reading.lines.flatMap((line) => line.segments);
  const written = numbersIn(clauses.map(({ text }) => text).join(" "));
  const numbers: [string, number][] = [
    ["Payment terms", reading.netDays.value],
    ...segments.flatMap(({ monthlyUnitPrice, quantity, reason }): [string, number][] => [
      ...(quantity === 1 ? [] : [["Quantity", quantity] as [string, number]]),
      ...(reason === "free period"
        ? []
        : [["Price", Number(monthlyUnitPrice)] as [string, number]]),
    ]),
    ...(reading.usage
      ? ([
          ["Included calls", reading.usage.included],
          ["Price of a call", Number(reading.usage.price)],
        ] as [string, number][])
      : []),
    ...(reading.lateCharge
      ? ([["Late charge", reading.lateCharge.monthlyPercent]] as [string, number][])
      : []),
    ...(reading.credit ? ([["Credit", Number(reading.credit.amount)]] as [string, number][]) : []),
  ];
  for (const [label, value] of numbers) {
    if (!written.has(value)) problems.push(`${label} ${value} is not in the contract.`);
  }
  for (const { monthlyUnitPrice, quantity, reason } of segments) {
    if (!Number.isInteger(quantity) || quantity < 1)
      problems.push("A quantity is not a whole number.");
    if (reason === "free period" && Number(monthlyUnitPrice) !== 0) {
      problems.push("A free period has a price.");
    }
  }
  const products = reading.lines.map((line) => line.product);
  if (products.length === 0) problems.push("There are no lines.");
  if (new Set(products).size < products.length) problems.push("A product is listed twice.");
  if (problems.length > 0) return problems;

  const contract = toContract(reading, "", "");
  problems.push(...validateContract(contract));
  for (const { name, segments: parts } of contract.recurring) {
    const sorted = [...parts].sort((a, b) => a.start.localeCompare(b.start));
    sorted.forEach((part, i) => {
      const next = sorted[i + 1];
      const nextDay = new Date(Date.parse(`${part.end}T00:00:00Z`) + 86_400_000);
      if (next && nextDay.toISOString().slice(0, 10) !== next.start) {
        problems.push(`${name}: there is a gap after ${part.end}.`);
      }
    });
  }
  return [...new Set(problems)];
}

export interface Difference {
  term: string;
  crm: string;
  contract: string;
}

const price = (value: Micros) => `$${(value / 1_000_000).toLocaleString("en-US")}`;

/** Lists each quantity and price once, in order. Free months are not a separate price. */
function describeLines(
  lines: readonly { start: IsoDate; quantity: number; unitPrice: Micros }[],
): string {
  const sorted = [...lines].sort((a, b) => a.start.localeCompare(b.start));
  const texts = sorted
    .filter((line) => line.unitPrice > 0)
    .map((line) =>
      line.quantity === 1 ? price(line.unitPrice) : `${line.quantity} at ${price(line.unitPrice)}`,
    );
  return texts.filter((text, i) => text !== texts[i - 1]).join(", then ") || "None";
}

/** Lists where the signed contract and the CRM disagree. The contract's value is used. */
export function compareWithOrder(order: Order, contract: Contract): Difference[] {
  const day = (value: IsoDate) => formatDate(value, { year: true });
  const products = Object.keys(PRODUCTS) as Product[];
  return [
    { term: "Start date", crm: day(order.start), contract: day(contract.start) },
    { term: "End date", crm: day(order.end), contract: day(contract.end) },
    {
      term: "Payment terms",
      // An empty field in the CRM is a gap, not a disagreement.
      crm: `Net ${order.netDays ?? contract.netDays}`,
      contract: `Net ${contract.netDays}`,
    },
    ...products.map((product) => ({
      term: product === "seats" ? "Seats" : PRODUCTS[product].name,
      crm: describeLines(order.lines.filter((line) => line.product === product)),
      contract: describeLines(contract.recurring.find((l) => l.id === product)?.segments ?? []),
    })),
  ].filter((item) => item.crm !== item.contract);
}

export type Approver = "billing_specialist" | "controller" | "cfo";

/** One way in which a contract is not standard. */
export interface PolicyException {
  type: "Payment terms" | "Discount" | "Late charge" | "Free period" | "Credit" | "Unusual clause";
  detail: string;
  clause: string | null;
  approver: Exclude<Approver, "billing_specialist">;
}

/** The standard terms of the demo company. */
export const POLICY = { netDays: 30, longNetDays: 60, annualRateBps: 1800, discountPercent: 20 };

/** Compares a contract with the standard terms. Code does this, because it is arithmetic. */
export function findExceptions(
  contract: Contract,
  reading: Pick<ContractReading, "netDays" | "lateCharge" | "credit" | "unusual"> | null = null,
): PolicyException[] {
  const found: PolicyException[] = [];
  const { lateCharge, netDays, promoCredit, recurring } = contract;
  if (netDays > POLICY.netDays) {
    found.push({
      type: "Payment terms",
      detail: `Net ${netDays}, against a standard of net ${POLICY.netDays}`,
      clause: reading?.netDays.clause ?? null,
      approver: netDays > POLICY.longNetDays ? "cfo" : "controller",
    });
  }
  for (const { id, name, segments } of recurring) {
    const list = PRODUCTS[id as Product]?.list;
    const label = name[0]?.toUpperCase() + name.slice(1);
    const free = segments.find((segment) => segment.unitPrice === 0);
    if (free) {
      found.push({
        type: "Free period",
        detail: `${label} are free until ${formatDate(free.end, { year: true })}`,
        clause: free.clause ?? null,
        approver: "controller",
      });
    }
    const paid = segments.filter((segment) => segment.unitPrice > 0);
    const lowest = paid.sort((a, b) => a.unitPrice - b.unitPrice)[0];
    const percent = list && lowest ? Math.round((1 - lowest.unitPrice / list) * 100) : 0;
    if (lowest && percent > POLICY.discountPercent) {
      found.push({
        type: "Discount",
        detail: `${label} are ${percent}% below the list price. The limit is ${POLICY.discountPercent}%`,
        clause: lowest.clause ?? null,
        approver: "cfo",
      });
    }
  }
  if (lateCharge?.annualRateBps !== POLICY.annualRateBps) {
    found.push({
      type: "Late charge",
      detail: lateCharge
        ? `${lateCharge.annualRateBps / 1200}% a month, against a standard of 1.5%`
        : "The contract has no late charge",
      clause: reading?.lateCharge?.clause ?? null,
      approver: "controller",
    });
  }
  if (promoCredit > 0) {
    found.push({
      type: "Credit",
      detail: `A credit of ${formatCents(promoCredit satisfies Cents)} against later invoices`,
      clause: reading?.credit?.clause ?? null,
      approver: "controller",
    });
  }
  for (const { clause: number, text } of reading?.unusual ?? []) {
    found.push({ type: "Unusual clause", detail: text, clause: number, approver: "controller" });
  }
  return found;
}

/** Tells who must confirm a contract with these exceptions. */
export function approverFor(exceptions: readonly PolicyException[]): Approver {
  if (exceptions.some(({ approver }) => approver === "cfo")) return "cfo";
  return exceptions.length > 0 ? "controller" : "billing_specialist";
}

/** Writes each term of a reading as text, with its clause, for a person to check. */
export function listTerms(reading: ContractReading): (Clause & { label: string })[] {
  const day = (value: IsoDate) => formatDate(value, { year: true });
  const { alignment, credit, lateCharge, usage } = reading;
  const term = (label: string, text: string, number: string) => ({ label, text, number });
  return [
    term("Begins", day(reading.start.value), reading.start.clause),
    term("Ends", day(reading.end.value), reading.end.clause),
    ...reading.lines.flatMap(({ product, segments }) =>
      segments.map((segment) => {
        const { name } = PRODUCTS[product];
        const amount = price(micros(segment.monthlyUnitPrice));
        const cost =
          segment.reason === "free period"
            ? "free"
            : `${amount} a month${product === "seats" ? " each" : ""}`;
        const label = `${name[0]?.toUpperCase()}${name.slice(1)}`;
        return term(
          segments.length === 1 ? label : `${label} from ${day(segment.start)}`,
          product === "seats" ? `${segment.quantity} seats, ${cost}` : cost,
          segment.clause,
        );
      }),
    ),
    ...(usage
      ? [
          term(
            "API calls",
            `$${Number(usage.price)} each above ${usage.included.toLocaleString("en-US")} a month`,
            usage.clause,
          ),
        ]
      : []),
    ...(alignment
      ? [
          term(
            "Invoice dates",
            alignment.value === "calendar"
              ? "The first of each month"
              : `Day ${Number(reading.start.value.slice(8))} of each month`,
            alignment.clause,
          ),
        ]
      : []),
    term("Payment terms", `Net ${reading.netDays.value}`, reading.netDays.clause),
    ...(lateCharge
      ? [
          term(
            "Late charge",
            `${lateCharge.monthlyPercent}% a month after ${lateCharge.graceDays} days`,
            lateCharge.clause,
          ),
        ]
      : []),
    ...(credit
      ? [
          term(
            "Credit",
            `${formatCents(Math.round(Number(credit.amount) * 100))} from ${day(credit.from)}`,
            credit.clause,
          ),
        ]
      : []),
    ...reading.unusual.map(({ clause: number, text }, i) =>
      term(i === 0 ? "Unusual clause" : `Unusual clause ${i + 1}`, text, number),
    ),
  ];
}
