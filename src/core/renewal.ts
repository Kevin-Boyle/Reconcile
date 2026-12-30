import { arrOn } from "./arr";
import { type Contract, contractMonths, type RecurringLine, type Segment } from "./contract";
import { addDays, addMonths, formatDate, type IsoDate } from "./dates";
import { type Cents, formatCents, formatWhole } from "./money";

/** The terms of the next period. The other terms stay as they are. */
export interface RenewalTerms {
  months: number;
  /** The change of each fixed price, in whole percent. Example: 5 means 5% more. */
  priceChange: number;
  seats: number;
}

/** What the records say about a customer whose contract ends soon. Code calculates all of it. */
export interface RenewalFacts {
  arr: Cents;
  seats: number;
  months: number;
  ends: IsoDate;
  /** The last months of metered usage, oldest first. Empty if the contract has no meter. */
  usage: { month: IsoDate; quantity: number; allowance: number }[];
  /** The average of the last three months, in percent of the allowance. */
  usePercent: number | null;
  paidInvoices: number;
  paidLate: number;
  /** The average over the paid invoices. A negative number means before the due date. */
  averageDaysLate: number;
  overdue: Cents;
  openDisputes: number;
}

export const FACT_KEYS = ["value", "term", "usage", "payments", "overdue", "disputes"] as const;
export type FactKey = (typeof FACT_KEYS)[number];

export interface Reason {
  fact: FactKey;
  text: string;
}

export interface RenewalProposal {
  terms: RenewalTerms;
  reasons: Reason[];
}

/** These limits are assumptions for the demo. */
export const RENEWAL_POLICY = {
  terms: [12, 24, 36],
  /** The price change that a renewal gets if nothing speaks against it. */
  standardIncrease: 5,
  /** The change for a customer that uses much more than the allowance. */
  highUseIncrease: 7,
  highUsePercent: 120,
  lowestChange: -20,
  highestChange: 10,
  /** A person can select one of these. */
  changes: [-10, -5, 0, 3, 5, 7, 10],
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** Writes each fact as a sentence. People and the agent read the same sentences. */
export function factLines(facts: RenewalFacts): { key: FactKey; text: string }[] {
  const { averageDaysLate: days, paidInvoices, paidLate } = facts;
  const timing =
    days > 0
      ? `${plural(days, "day")} after the due date`
      : days < 0
        ? `${plural(-days, "day")} before the due date`
        : "on the due date";
  return [
    {
      key: "value",
      text: `The contract is worth ${formatWhole(facts.arr)} a year now, with ${plural(facts.seats, "seat")}.`,
    },
    {
      key: "term",
      text: `The term is ${facts.months} months and ends on ${formatDate(facts.ends, { year: true })}.`,
    },
    {
      key: "usage",
      text:
        facts.usePercent === null
          ? "The contract has no metered usage."
          : `In the last three months, API calls were ${facts.usePercent}% of the allowance on average.`,
    },
    {
      key: "payments",
      text:
        paidInvoices === 0
          ? "No invoice is paid yet."
          : `${plural(paidInvoices, "invoice is", "invoices are")} paid, ${paidLate} of them late. On average the customer pays ${timing}.`,
    },
    {
      key: "overdue",
      text:
        facts.overdue > 0 ? `${formatCents(facts.overdue)} is overdue now.` : "Nothing is overdue.",
    },
    {
      key: "disputes",
      text:
        facts.openDisputes > 0
          ? `${plural(facts.openDisputes, "dispute is", "disputes are")} open.`
          : "No dispute is open.",
    },
  ];
}

/** The seats are the one fixed line that a renewal can resize. */
const isSeats = (line: RecurringLine) => line.id === "seats";

/** Gives the price that is in force when the contract ends. A temporary burst does not continue. */
function lastSegment(line: RecurringLine, end: IsoDate): Segment | undefined {
  const lasting = line.segments.filter((segment) => segment.reason !== "temporary burst");
  return lasting.find((s) => s.start <= end && end <= s.end) ?? lasting.at(-1);
}

export function seatsAtEnd(contract: Contract): number {
  const line = contract.recurring.find(isSeats);
  return (line && lastSegment(line, contract.end)?.quantity) ?? 0;
}

/** Gives the term length that is nearest to the length of the old contract. */
function nearestTerm(months: number): number {
  return RENEWAL_POLICY.terms.reduce((best, term) =>
    Math.abs(term - months) < Math.abs(best - months) ? term : best,
  );
}

/**
 * Drafts a proposal from fixed rules. The demo uses it if no model is available,
 * and the tests compare the agent with it.
 */
export function proposeByRules(facts: RenewalFacts): RenewalProposal {
  const policy = RENEWAL_POLICY;
  const reasons: Reason[] = [
    {
      fact: "term",
      text: "The new term has the same length as the old one, or the nearest that is offered.",
    },
  ];
  let priceChange = policy.standardIncrease;
  if (facts.openDisputes > 0) {
    priceChange = 0;
    reasons.push({
      fact: "disputes",
      text: "A dispute is open, so the proposal has no price increase. Settle the dispute first.",
    });
  } else if (facts.usePercent !== null && facts.usePercent >= policy.highUsePercent) {
    priceChange = policy.highUseIncrease;
    reasons.push({
      fact: "usage",
      text: `The customer uses ${facts.usePercent}% of the allowance, so the proposal has the increase for heavy use.`,
    });
  } else {
    reasons.push({ fact: "value", text: "Nothing speaks against the standard increase." });
  }
  if (facts.overdue > 0) {
    reasons.push({
      fact: "overdue",
      text: "Ask for the overdue amount before the customer signs.",
    });
  }
  return { terms: { months: nearestTerm(facts.months), priceChange, seats: facts.seats }, reasons };
}

/** Finds what is wrong with terms. The same check applies to the agent and to a person. */
export function checkTerms(terms: RenewalTerms, facts: Pick<RenewalFacts, "seats">): string[] {
  const policy = RENEWAL_POLICY;
  const problems: string[] = [];
  if (!policy.terms.includes(terms.months)) {
    problems.push(`The term must be ${policy.terms.join(", ")} months.`);
  }
  const { priceChange: change, seats } = terms;
  if (!Number.isInteger(change) || change < policy.lowestChange || change > policy.highestChange) {
    problems.push(
      `The price change must be a whole percent from ${policy.lowestChange} to ${policy.highestChange}.`,
    );
  }
  const most = facts.seats * 2;
  if (facts.seats === 0 ? seats !== 0 : !Number.isInteger(seats) || seats < 1 || seats > most) {
    problems.push(
      facts.seats === 0 ? "This contract has no seats." : `The seats must be from 1 to ${most}.`,
    );
  }
  return problems;
}

const numbersIn = (text: string) =>
  (text.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Finds what is wrong with a proposal. Each number in a reason must come from the facts or the terms. */
export function checkProposal(proposal: RenewalProposal, facts: RenewalFacts): string[] {
  const problems = checkTerms(proposal.terms, facts);
  const { reasons, terms } = proposal;
  if (reasons.length === 0 || reasons.length > 6) problems.push("Give 1 to 6 reasons.");
  const known = new Set([
    ...factLines(facts).flatMap(({ text }) => numbersIn(text)),
    ...Object.values(RENEWAL_POLICY).flat(),
    terms.months,
    Math.abs(terms.priceChange),
    terms.seats,
    Math.abs(terms.seats - facts.seats),
  ]);
  for (const reason of reasons) {
    if (reason.text.trim().length === 0 || reason.text.length > 300) {
      problems.push("A reason must have 1 to 300 letters.");
    }
    for (const value of numbersIn(reason.text)) {
      if (!known.has(value)) problems.push(`${value} is not in the facts or the terms.`);
    }
  }
  return problems;
}

/** A lower price is a discount, so the CFO decides. The controller approves the others. */
export const renewalApprover = (terms: RenewalTerms): "controller" | "cfo" =>
  terms.priceChange < 0 ? "cfo" : "controller";

const toWholeCents = (micros: number) => Math.round(micros / 10_000) * 10_000;

/**
 * Makes the contract of the next term. It starts on the day after the old one ends.
 * Each fixed line continues at its last price with the change applied, and the usage
 * terms stay. The old contract does not change.
 */
export function renewContract(old: Contract, terms: RenewalTerms, id: string): Contract {
  const start = addDays(old.end, 1);
  const end = addDays(addMonths(start, terms.months), -1);
  const recurring = old.recurring.flatMap((line): RecurringLine[] => {
    const last = lastSegment(line, old.end);
    if (!last) return [];
    const segment: Segment = {
      start,
      end,
      quantity: isSeats(line) ? terms.seats : last.quantity,
      unitPrice: toWholeCents((last.unitPrice * (100 + terms.priceChange)) / 100),
      reason: "standard",
    };
    return [{ id: line.id, name: line.name, segments: [segment] }];
  });
  return {
    id,
    customer: old.customer,
    start,
    end,
    alignment: old.alignment,
    netDays: old.netDays,
    recurring,
    usage: old.usage.map(({ clause: _, ...line }) => line),
    promoCredit: 0,
    ...(old.lateCharge && { lateCharge: old.lateCharge }),
    renews: old.id,
  };
}

/** What the renewal adds to ARR, or takes from it. */
export function arrChange(old: Contract, next: Contract): Cents {
  return arrOn(next, next.start) - arrOn(old, old.end);
}

export const termMonths = (contract: Pick<Contract, "start" | "end">) =>
  contractMonths(contract).length;
