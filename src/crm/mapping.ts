import { addDays, addMonths, type IsoDate } from "@/core/dates";
import { isProduct, type Order, type OrderLine, type SourceOrder, type Vendor } from "./order";

/** The fields that a CRM can fill, and how each value is converted. */
export const OUR_FIELDS = {
  customer: { label: "Customer", how: "Find or create", required: true },
  start: { label: "Start date", how: "Date", required: false },
  end: { label: "End date", how: "Date", required: false },
  purchaseOrder: { label: "Purchase order number", how: "Copy", required: false },
  netDays: { label: "Payment terms", how: "Number of days", required: false },
  frequency: { label: "Billing frequency", how: "Value table", required: false },
  product: { label: "Product", how: "Value table", required: true },
  quantity: { label: "Quantity", how: "Number", required: true },
  unitPrice: { label: "Unit price", how: "Amount", required: true },
  lineStart: { label: "Line start date", how: "Date", required: true },
  lineEnd: { label: "Line end date", how: "Date", required: false },
  term: { label: "Term", how: "Length in months", required: false },
} as const;
export type OurField = keyof typeof OUR_FIELDS;

export const PRICE_PERIODS = { month: "One month", year: "One year", term: "The whole term" };
export type PricePeriod = keyof typeof PRICE_PERIODS;

export interface Mapping {
  rows: { theirs: string; ours: OurField | null }[];
  /** The CRM does not say what period a price covers, so a person sets it. */
  pricePeriod: PricePeriod;
  /** Their product id, and our product. */
  products: Record<string, string>;
}

const row = (theirs: string, ours: OurField) => ({ theirs, ours });

export const DEFAULT_MAPPINGS: Record<Vendor, Mapping> = {
  salesforce: {
    rows: [
      row("Account.Name", "customer"),
      row("Order.EffectiveDate", "start"),
      row("Order.EndDate", "end"),
      row("Order.PoNumber", "purchaseOrder"),
      row("Order.Payment_Terms__c", "netDays"),
      row("Order.Billing_Cycle__c", "frequency"),
      row("OrderItem.Product2Id", "product"),
      row("OrderItem.Quantity", "quantity"),
      row("OrderItem.UnitPrice", "unitPrice"),
      row("OrderItem.ServiceDate", "lineStart"),
      row("OrderItem.EndDate", "lineEnd"),
    ],
    pricePeriod: "month",
    products: { "01t5g000003PLATAA2": "platform", "01t5g000003SEATAA2": "seats" },
  },
  hubspot: {
    rows: [
      row("company.name", "customer"),
      row("deal.po_number", "purchaseOrder"),
      row("deal.payment_terms", "netDays"),
      row("line_item.recurringbillingfrequency", "frequency"),
      row("line_item.hs_product_id", "product"),
      row("line_item.quantity", "quantity"),
      row("line_item.price", "unitPrice"),
      row("line_item.hs_recurring_billing_start_date", "lineStart"),
      row("line_item.hs_recurring_billing_period", "term"),
    ],
    pricePeriod: "month",
    products: { "2100000401": "platform", "2100000402": "seats" },
  },
};

const isDate = (text: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));

/** Finds what is wrong with a mapping before any order uses it. */
export function checkMapping(mapping: Mapping): string[] {
  const count = (field: OurField) => mapping.rows.filter(({ ours }) => ours === field).length;
  const problems: string[] = [];
  for (const [field, { label, required }] of Object.entries(OUR_FIELDS)) {
    if (count(field as OurField) > 1) problems.push(`${label} is filled twice.`);
    if (required && count(field as OurField) === 0) problems.push(`${label} is not filled.`);
  }
  if (count("end") + count("lineEnd") + count("term") === 0) {
    problems.push("An end date or a term is not filled.");
  }
  return problems;
}

/**
 * Turns one CRM order into the platform's own form. A value that does not fit stops
 * the import of that order, because a guess here becomes a wrong invoice later.
 */
export function applyMapping(
  source: SourceOrder,
  mapping: Mapping,
): { order: Order | null; problems: string[] } {
  const problems = new Set(checkMapping(mapping));
  const read = (field: OurField, line?: SourceOrder["lines"][number]): string | null => {
    const theirs = mapping.rows.find(({ ours }) => ours === field)?.theirs;
    const value = theirs === undefined ? null : (line?.[theirs] ?? source.header[theirs] ?? null);
    const text = value === null ? "" : String(value).trim();
    return text === "" ? null : text;
  };
  const wrong = (field: OurField, value: string | null) => {
    const { label } = OUR_FIELDS[field];
    problems.add(value === null ? `${label} has no value.` : `${label} cannot be "${value}".`);
  };
  const date = (field: OurField, line?: SourceOrder["lines"][number]): IsoDate | null => {
    // Some CRM fields carry a time as well. Only the date counts.
    const text = read(field, line)?.replace(/T.*$/, "") ?? null;
    if (text === null || isDate(text)) return text;
    wrong(field, text);
    return null;
  };

  const customer = read("customer");
  if (!customer) wrong("customer", null);
  const terms = read("netDays");
  const days = terms?.match(/^(?:net\s*)?(\d{1,3})(?:\s*days)?$/i)?.[1];
  if (terms && !days) wrong("netDays", terms);

  if (source.lines.length === 0) problems.add("The order has no lines.");
  const lines = source.lines.flatMap((line): OrderLine[] => {
    const frequency = read("frequency", line);
    if (frequency && frequency.toLowerCase() !== "monthly") wrong("frequency", frequency);

    const productId = read("product", line);
    const product = productId === null ? null : mapping.products[productId];
    if (!isProduct(product)) {
      problems.add(
        productId === null
          ? "Product has no value."
          : `The product ${productId} is not in the value table.`,
      );
    }
    const quantity = Number(read("quantity", line) ?? Number.NaN);
    if (!Number.isInteger(quantity) || quantity <= 0) wrong("quantity", read("quantity", line));

    // The close date of a sale is not a safe start date, so nothing replaces this one.
    const start = date("lineStart", line);
    if (!start) wrong("lineStart", read("lineStart", line));
    const term = read("term", line);
    const length = term?.match(/^P(?:(\d+)Y)?(?:(\d+)M)?$/);
    const months = length ? Number(length[1] ?? 0) * 12 + Number(length[2] ?? 0) : 0;
    if (term && months === 0) wrong("term", term);
    const end =
      date("lineEnd", line) ??
      (start && months > 0 ? addDays(addMonths(start, months), -1) : date("end"));
    if (!end) problems.add("A line has no end date and no term.");

    const text = read("unitPrice", line);
    const price = Number(text ?? Number.NaN);
    if (!Number.isFinite(price) || price < 0) wrong("unitPrice", text);
    if (!isProduct(product) || !start || !end || !(quantity > 0) || !(price >= 0)) return [];
    const covered =
      mapping.pricePeriod === "month"
        ? 1
        : mapping.pricePeriod === "year"
          ? 12
          : monthsIn(start, end);
    return [
      { product, quantity, unitPrice: Math.round((price * 1_000_000) / covered), start, end },
    ];
  });
  lines.sort((a, b) => `${a.product}${a.start}`.localeCompare(`${b.product}${b.start}`));

  const start = date("start") ?? lines.map((line) => line.start).sort()[0];
  const end =
    date("end") ??
    lines
      .map((line) => line.end)
      .sort()
      .at(-1);
  if (start && end && end < start) problems.add("The order ends before it starts.");
  if (problems.size > 0 || !customer || !start || !end) {
    return { order: null, problems: [...problems] };
  }
  return {
    order: {
      customer,
      start,
      end,
      purchaseOrder: read("purchaseOrder"),
      netDays: days ? Number(days) : null,
      lines,
    },
    problems: [],
  };
}

/** Counts whole months, and at least one. */
function monthsIn(start: IsoDate, end: IsoDate): number {
  let months = 1;
  while (addMonths(start, months) <= end) months++;
  return months;
}
