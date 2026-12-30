import type { AccountKey } from "@/core/ledger";
import { type Cents, dollars } from "@/core/money";

export interface Supplier {
  name: string;
  /** Days between the date of a bill and its due date. */
  terms: number;
  /** The last four digits of the bank account on file. */
  bank: string;
  /** Starts each bill number. */
  prefix: string;
  /** Electronic bills need no reading. A PDF does. */
  format: "electronic" | "pdf";
  /** A standing order for a year. The yearly prices start with July 2025. */
  service?: {
    item: string;
    account: AccountKey;
    prices: [Cents, Cents];
    /** The fewest and the most units in a month, for each year. */
    units: [[number, number], [number, number]];
    /** Days from the end of the month to the bill. */
    billAfter: number;
  };
}

export const OFFICE_SUPPLIER = "Pennant Devices";

/** Invented companies that Harborline buys from. */
export const suppliers: Supplier[] = [
  {
    name: "Tamsin Cloud Hosting",
    terms: 30,
    bank: "4417",
    prefix: "TCH",
    format: "electronic",
    service: {
      item: "Hosting, one month",
      account: "hosting",
      prices: [dollars(14_200), dollars(18_400)],
      units: [
        [1, 1],
        [1, 1],
      ],
      billAfter: 3,
    },
  },
  {
    name: "Bramley Offices",
    terms: 30,
    bank: "2086",
    prefix: "BO",
    format: "electronic",
    service: {
      item: "Office rent, one month",
      account: "rent",
      prices: [dollars(9_200), dollars(9_500)],
      units: [
        [1, 1],
        [1, 1],
      ],
      billAfter: 2,
    },
  },
  {
    name: "Orrin Contract Engineering",
    terms: 14,
    bank: "7350",
    prefix: "OCE",
    format: "pdf",
    service: {
      item: "Engineering hours",
      account: "contractors",
      prices: [dollars(95), dollars(115)],
      units: [
        [170, 210],
        [260, 320],
      ],
      billAfter: 10,
    },
  },
  { name: OFFICE_SUPPLIER, terms: 15, bank: "9921", prefix: "PD", format: "pdf" },
];

/** What a visitor can order. */
export const catalog = {
  laptop: { item: "Laptop", unitPrice: dollars(1240) },
  dock: { item: "Docking station", unitPrice: dollars(180) },
  monitor: { item: "Monitor", unitPrice: dollars(310) },
} as const;
export type CatalogItem = keyof typeof catalog;
export const isCatalogItem = (value: unknown): value is CatalogItem =>
  typeof value === "string" && Object.hasOwn(catalog, value);
