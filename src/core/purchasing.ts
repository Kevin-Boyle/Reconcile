import { formatDate, type IsoDate } from "./dates";
import { type AccountKey, assertPostable, credit, debit, type Entry } from "./ledger";
import { type Cents, dollars, formatWhole, sum } from "./money";

/** One item on a purchase order. The account takes its cost. */
export interface OrderLine {
  item: string;
  account: AccountKey;
  quantity: number;
  unitPrice: Cents;
}

/** An order line with what has happened to it so far. */
export interface OpenLine extends OrderLine {
  received: number;
  /** What the approved bills took. A bill can take only what arrived. */
  billed: number;
}

export interface BillLine {
  item: string;
  quantity: number;
  unitPrice: Cents;
  amount: Cents;
}

/** What a bill says. The same form holds the bill itself and what the agent read from it. */
export interface Bill {
  vendor: string;
  number: string;
  order: string | null;
  issued: IsoDate;
  due: IsoDate;
  lines: BillLine[];
  total: Cents;
  /** The last four digits of the bank account that the bill asks to be paid. */
  bank: string;
}

export interface BillDocument extends Bill {
  note?: string;
}

/** Writes a bill as text. The PDF and the checks on the reading both use it. */
export function billText(bill: BillDocument): string[] {
  return [
    `Bill ${bill.number} from ${bill.vendor}`,
    `Date ${formatDate(bill.issued, { year: true })}. Due ${formatDate(bill.due, { year: true })}.`,
    bill.order ? `Your purchase order ${bill.order}` : "No purchase order",
    ...bill.lines.map(
      (line) =>
        `${line.item}: ${line.quantity.toLocaleString("en-US")} at ${formatWhole(line.unitPrice)} each, ${formatWhole(line.amount)}`,
    ),
    `Total ${formatWhole(bill.total)}`,
    `Pay to the bank account that ends in ${bill.bank}`,
    ...(bill.note ? [bill.note] : []),
  ];
}

/** Finds values in a reading that are not on the bill. The agent must correct them. */
export function checkBillReading(reading: Bill, text: readonly string[]): string[] {
  const all = text.join("\n");
  const has = (value: string) =>
    new RegExp(`(?<![\\w,.])${value.replace(/[$.*+?^{}()|[\]\\]/g, "\\$&")}(?![\\w]|[,.]\\d)`).test(
      all,
    );
  const date = (value: IsoDate) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
      ? formatDate(value, { year: true })
      : value;
  const facts: [string, string][] = [
    ["The supplier", reading.vendor],
    ["The bill number", reading.number],
    ["The date", date(reading.issued)],
    ["The due date", date(reading.due)],
    ["The total", formatWhole(reading.total)],
    ["The bank account", reading.bank],
    ...(reading.order ? ([["The purchase order", reading.order]] as [string, string][]) : []),
    ...reading.lines.flatMap((line): [string, string][] => [
      ["The item", line.item],
      [`The quantity of ${line.item}`, line.quantity.toLocaleString("en-US")],
      [`The price of ${line.item}`, formatWhole(line.unitPrice)],
      [`The amount of ${line.item}`, formatWhole(line.amount)],
    ]),
  ];
  const problems = facts
    .filter(([, value]) => value === "" || !has(value))
    .map(([name, value]) => `${name} ${value} is not on the bill.`);
  if (reading.lines.length === 0) problems.push("The bill has at least one line.");
  return problems;
}

export type IssueKind = "repeat" | "order" | "item" | "quantity" | "price" | "sum" | "bank";

export interface Issue {
  kind: IssueKind;
  text: string;
}

export interface MatchedLine {
  item: string;
  /** What the bill, the order and the deliveries say. Null if the order has no such item. */
  billed: number;
  billPrice: Cents;
  ordered: number | null;
  orderPrice: Cents | null;
  /** What arrived and is on no approved bill. */
  arrived: number;
}

export interface BillMatch {
  issues: Issue[];
  lines: MatchedLine[];
  /** What is owed at the prices on the order, for what arrived. */
  matched: Cents;
  /** How much more the bill asks for than that. */
  extra: Cents;
  /** A person can pay only for what arrived, or accept the prices on the bill. */
  canPayMatched: boolean;
  canPayBilled: boolean;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const count = (value: number) => value.toLocaleString("en-US");

/** Compares a bill with its order and with what arrived. It explains each difference. */
export function matchBill(
  bill: Bill,
  order: { number: string; lines: readonly OpenLine[] } | null,
  known: { bank: string; isRepeat: boolean },
): BillMatch {
  const issues: Issue[] = [];
  const add = (kind: IssueKind, text: string) => issues.push({ kind, text });
  if (known.isRepeat) {
    add("repeat", `${bill.vendor} already sent bill ${bill.number}. Paying it again pays twice.`);
  }
  if (!order) {
    add(
      "order",
      bill.order
        ? `${bill.order} is not an approved order with ${bill.vendor}.`
        : "The bill names no purchase order.",
    );
  }
  const left = new Map(order?.lines.map((line) => [line, line.received - line.billed]));
  const lines = bill.lines.map((line): MatchedLine => {
    const ordered = order?.lines.find((item) => same(item.item, line.item));
    const arrived = Math.max(ordered ? (left.get(ordered) ?? 0) : 0, 0);
    if (ordered) left.set(ordered, arrived - Math.min(arrived, line.quantity));
    if (order && !ordered) add("item", `${line.item} is not on order ${order.number}.`);
    if (ordered && line.quantity > arrived) {
      add(
        "quantity",
        `The bill charges for ${count(line.quantity)} of ${line.item}. ${arrived === 0 ? "None" : `Only ${count(arrived)}`} arrived that ${arrived === 1 ? "is" : "are"} not billed yet.`,
      );
    }
    if (ordered && line.unitPrice !== ordered.unitPrice) {
      const difference = line.unitPrice - ordered.unitPrice;
      add(
        "price",
        `${line.item} costs ${formatWhole(line.unitPrice)} on the bill and ${formatWhole(ordered.unitPrice)} on the order. That is ${formatWhole(Math.abs(difference))} ${difference > 0 ? "more" : "less"} for each one.`,
      );
    }
    return {
      item: line.item,
      billed: line.quantity,
      billPrice: line.unitPrice,
      ordered: ordered?.quantity ?? null,
      orderPrice: ordered?.unitPrice ?? null,
      arrived,
    };
  });
  const isAdded =
    bill.lines.every((line) => line.quantity * line.unitPrice === line.amount) &&
    sum(bill.lines.map((line) => line.amount)) === bill.total;
  if (!isAdded) add("sum", "The lines on the bill do not add up to its total.");
  if (bill.bank !== known.bank) {
    add(
      "bank",
      `The bill asks for payment to an account that ends in ${bill.bank}. The account on file ends in ${known.bank}. A payment always goes to the account on file.`,
    );
  }
  const matched = sum(acceptedLines(lines, false).map((line) => line.quantity * line.price));
  const isKnown = !known.isRepeat && order !== null;
  return {
    issues,
    lines,
    matched,
    extra: bill.total - matched,
    canPayMatched: isKnown && matched > 0,
    canPayBilled: isKnown && issues.every(({ kind }) => kind === "price" || kind === "bank"),
  };
}

export interface AcceptedLine {
  item: string;
  quantity: number;
  /** The price that is paid, and the price on the order. The delivery used the second. */
  price: Cents;
  orderPrice: Cents;
}

/** Gives what an approval pays for. Without the bill prices, the lower price counts. */
export function acceptedLines(
  lines: readonly MatchedLine[],
  useBillPrices: boolean,
): AcceptedLine[] {
  return lines.flatMap(({ arrived, billed, billPrice, item, orderPrice }) => {
    const quantity = Math.min(billed, arrived);
    if (orderPrice === null || quantity === 0) return [];
    const price = useBillPrices ? billPrice : Math.min(billPrice, orderPrice);
    return [{ item, quantity, price, orderPrice }];
  });
}

/** Records a delivery at the prices on the order. The cost counts before the bill comes. */
export function deliveryEntry(
  date: IsoDate,
  order: string,
  lines: readonly { line: OrderLine; quantity: number }[],
): Entry {
  return assertPostable({
    date,
    description: `Delivery on ${order}`,
    lines: [
      ...lines.map(({ line, quantity }) =>
        debit(line.account, quantity * line.unitPrice, line.item),
      ),
      credit("received", sum(lines.map(({ line, quantity }) => quantity * line.unitPrice)), order),
    ],
  });
}

/** Records an approved bill. A price that differs from the order changes the cost. */
export function billEntry(
  date: IsoDate,
  bill: { number: string; vendor: string },
  accepted: readonly AcceptedLine[],
  accountOf: (item: string) => AccountKey,
): Entry {
  return assertPostable({
    date,
    description: `Bill ${bill.number} from ${bill.vendor}`,
    lines: [
      debit("received", sum(accepted.map((line) => line.quantity * line.orderPrice)), bill.number),
      ...accepted.flatMap((line) => {
        const difference = line.quantity * (line.price - line.orderPrice);
        if (difference === 0) return [];
        const post = difference > 0 ? debit : credit;
        return [post(accountOf(line.item), Math.abs(difference), "Price not as ordered")];
      }),
      credit("payable", sum(accepted.map((line) => line.quantity * line.price)), bill.number),
    ],
  });
}

/** Approval limits for buying. These are assumptions for the demo. */
export const ORDER_LIMIT = dollars(25_000);
export const RUN_LIMIT = dollars(25_000);
export const PRICE_LIMIT = dollars(5_000);
export const approverAbove = (limit: Cents, amount: Cents) =>
  amount > limit ? ("cfo" as const) : ("controller" as const);
