import type { IsoDate } from "@/core/dates";
import type { AccountKey } from "@/core/ledger";
import type { Cents } from "@/core/money";

export const BOOKS = { quickbooks: "QuickBooks", netsuite: "NetSuite" } as const;
export type BooksVendor = keyof typeof BOOKS;

export const isBooksVendor = (value: unknown): value is BooksVendor =>
  typeof value === "string" && Object.hasOwn(BOOKS, value);

/** Which of their accounts takes each of ours. */
export interface AccountMapping {
  accounts: Partial<Record<AccountKey, string>>;
  /** The company inside NetSuite. QuickBooks has none. */
  subsidiary: string | null;
}

export interface TheirAccount {
  id: string;
  name: string;
}

/** One posted entry, ready to copy. */
export interface CopyEntry {
  /** The same entry always has the same key, so a repeated send makes no duplicate. */
  key: string;
  number: string;
  date: IsoDate;
  description: string;
  /** The customer or the supplier that the entry is about. */
  party: { kind: "customer" | "vendor"; key: string; name: string } | null;
  lines: { account: AccountKey; debit: Cents; credit: Cents; note: string | null }[];
}

/** An accounting package that takes copies of entries. */
export interface Books {
  listAccounts(): Promise<TheirAccount[]>;
  /** Sends one entry and gives its id there. It is safe to repeat. */
  send(entry: CopyEntry, mapping: AccountMapping): Promise<string>;
}

export interface Reply {
  status: number;
  /** The address of a new record, if the reply names one. */
  location: string | null;
  body: unknown;
}

/** Sends one request and gives the reply, also when it is a refusal. */
export type Call = (method: "GET" | "POST", path: string, body?: object) => Promise<Reply>;

/** The package refused one entry. Other entries can still pass. */
export class RefusedEntry extends Error {}

/** Finds their account, or refuses the entry. A guess would put money in a wrong account. */
export function accountFor(mapping: AccountMapping, account: AccountKey, name: string): string {
  const id = mapping.accounts[account];
  if (!id) throw new RefusedEntry(`${name} has no account in the mapping.`);
  return id;
}

/** Cents as a decimal number, which both packages expect. */
export const toDollars = (cents: Cents) => Number((cents / 100).toFixed(2));

/** Their words can be long. The first part says what is wrong. */
export const shorten = (text: string) => (text.length > 240 ? `${text.slice(0, 240)}…` : text);
