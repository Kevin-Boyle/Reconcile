import { addMonths, type IsoDate } from "@/core/dates";
import { type Cents, extend, type Micros, sum } from "@/core/money";

export const VENDORS = { salesforce: "Salesforce", hubspot: "HubSpot" } as const;
export type Vendor = keyof typeof VENDORS;

export const isVendor = (value: unknown): value is Vendor =>
  typeof value === "string" && Object.hasOwn(VENDORS, value);

/** What the company sells, with its list price for one month. */
export const PRODUCTS = {
  platform: { name: "Platform fee", list: null },
  seats: { name: "seats", list: 40_000_000 },
  support: { name: "Priority support", list: 600_000_000 },
} as const;
export type Product = keyof typeof PRODUCTS;

export const isProduct = (value: unknown): value is Product =>
  typeof value === "string" && Object.hasOwn(PRODUCTS, value);

export interface OrderLine {
  product: Product;
  quantity: number;
  /** The price of one unit for one month. */
  unitPrice: Micros;
  start: IsoDate;
  end: IsoDate;
}

/** A sold order in the platform's own form. Every CRM gives the same form. */
export interface Order {
  customer: string;
  start: IsoDate;
  end: IsoDate;
  purchaseOrder: string | null;
  /** Null if the CRM does not say. The contract decides. */
  netDays: number | null;
  lines: OrderLine[];
}

/** The fixed fees of the order over its whole term, for lists. The contract sets what is billed. */
export function orderTotal(order: Order): Cents {
  return sum(
    order.lines.flatMap(({ end, quantity, start, unitPrice }) => {
      const months: Cents[] = [];
      for (let n = 0; addMonths(start, n) <= end; n++) months.push(extend(quantity, unitPrice));
      return months;
    }),
  );
}

type Value = string | number | null;

/** One order as the CRM gave it, with each field under its full name. */
export interface SourceOrder {
  id: string;
  /** The customer's id in the CRM. */
  customerId: string;
  header: Record<string, Value>;
  lines: Record<string, Value>[];
}

/** Keeps the plain values of a record and adds the name of the record to each field. */
export function withPrefix(prefix: string, record: Record<string, unknown>): Record<string, Value> {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => value === null || ["string", "number"].includes(typeof value))
      .map(([key, value]) => [`${prefix}.${key}`, value as Value]),
  );
}

/** Sends one request to a CRM and gives the parsed reply. */
export type Send = (
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;
