import { z } from "zod";
import type { AccountMapping, BooksVendor, Call, Reply, TheirAccount } from "./books";

/** Keeps what a sample package received. The first record with a key stays. */
export interface SampleStore {
  find(kind: string, key: string): Promise<string | null>;
  add(kind: string, key: string, document: object): Promise<string>;
}

const names: [keyof AccountMapping["accounts"], string][] = [
  ["cash", "Checking"],
  ["clearing", "Undeposited Funds"],
  ["receivable", "Accounts Receivable (A/R)"],
  ["unbilled", "Unbilled Receivables"],
  ["contractAsset", "Contract Assets"],
  ["allowance", "Allowance for Bad Debts"],
  ["unapplied", "Customer Deposits"],
  ["deferred", "Deferred Revenue"],
  ["revenue", "Sales of Subscriptions"],
  ["usageRevenue", "Sales of Usage"],
  ["serviceRevenue", "Services"],
  ["promoCredits", "Discounts Given"],
  ["lateCharges", "Late Fee Income"],
  ["processingFees", "Bank and Card Fees"],
  ["badDebt", "Bad Debts"],
  ["payable", "Accounts Payable (A/P)"],
  ["received", "Received Not Billed"],
  ["hosting", "Hosting Costs"],
  ["contractors", "Subcontractors"],
  ["rent", "Rent or Lease"],
  ["equipment", "Office Equipment"],
];
const FIRST_ID: Record<BooksVendor, number> = { quickbooks: 35, netsuite: 211 };

export const sampleAccounts = (vendor: BooksVendor): TheirAccount[] =>
  names.map(([, name], i) => ({ id: String(FIRST_ID[vendor] + i), name }));

export const defaultAccounts = (vendor: BooksVendor): AccountMapping => ({
  accounts: Object.fromEntries(names.map(([key], i) => [key, String(FIRST_ID[vendor] + i)])),
  subsidiary: vendor === "netsuite" ? "1" : null,
});

const ok = (body: unknown): Reply => ({ status: 200, location: null, body });

const qbLine = z.object({
  Amount: z.number().positive(),
  JournalEntryLineDetail: z.object({
    PostingType: z.enum(["Debit", "Credit"]),
    AccountRef: z.object({ value: z.string() }),
    Entity: z.object({ Type: z.string(), EntityRef: z.object({ value: z.string() }) }).optional(),
  }),
});

/** Replies as QuickBooks Online does, with its rules for a journal entry. */
export function sampleQuickbooks(store: SampleStore): Call {
  const refuse = (Detail: string): Reply => ({
    status: 400,
    location: null,
    body: {
      Fault: { type: "ValidationFault", Error: [{ Message: "Business Validation Error", Detail }] },
    },
  });
  const accounts = sampleAccounts("quickbooks");
  const { payable, receivable } = defaultAccounts("quickbooks").accounts;
  return async (_method, path, body) => {
    const url = new URL(path, "https://sample.invalid");
    const key = url.searchParams.get("requestid") ?? "";
    const query = url.searchParams.get("query");
    if (query?.includes("from Account")) {
      return ok({
        QueryResponse: { Account: accounts.map(({ id, name }) => ({ Id: id, Name: name })) },
      });
    }
    if (query) {
      const name = query.match(/DisplayName = '(.*)'$/)?.[1]?.replace(/\\(.)/g, "$1") ?? "";
      const type = query.includes("from Vendor") ? "Vendor" : "Customer";
      const id = await store.find(type.toLowerCase(), name);
      return ok({ QueryResponse: id ? { [type]: [{ Id: id }] } : {} });
    }
    for (const type of ["Customer", "Vendor"]) {
      const kind = type.toLowerCase();
      if (!url.pathname.endsWith(`/${kind}`)) continue;
      const { DisplayName } = z.object({ DisplayName: z.string() }).parse(body);
      return ok({ [type]: { Id: await store.add(kind, DisplayName, { DisplayName }) } });
    }
    const { Line } = z.object({ Line: z.array(qbLine) }).parse(body);
    let total = 0;
    for (const { Amount, JournalEntryLineDetail: detail } of Line) {
      if (!accounts.some((account) => account.id === detail.AccountRef.value)) {
        return refuse(
          `Invalid Reference Id: Accounts element id ${detail.AccountRef.value} not found`,
        );
      }
      if (detail.AccountRef.value === receivable && detail.Entity?.Type !== "Customer") {
        return refuse(
          "When you use Accounts Receivable, you must choose a customer in the Name field.",
        );
      }
      if (detail.AccountRef.value === payable && detail.Entity?.Type !== "Vendor") {
        return refuse("When you use Accounts Payable, you must choose a vendor in the Name field.");
      }
      total += Math.round(Amount * 100) * (detail.PostingType === "Debit" ? 1 : -1);
    }
    if (total !== 0) return refuse("The debits and credits must be equal.");
    // A request id that came before gives the first reply again.
    return ok({ JournalEntry: { Id: await store.add("entry", key, body ?? {}) } });
  };
}

const nsLine = z.object({
  account: z.object({ id: z.string() }),
  debit: z.number().optional(),
  credit: z.number().optional(),
});

/** Replies as the REST service of NetSuite does. */
export function sampleNetsuite(store: SampleStore): Call {
  const refuse = (detail: string): Reply => ({
    status: 400,
    location: null,
    body: { title: "Bad Request", status: 400, "o:errorDetails": [{ detail }] },
  });
  const accounts = sampleAccounts("netsuite");
  return async (method, path, body) => {
    if (path.includes("/suiteql")) {
      return ok({ items: accounts.map(({ id, name }) => ({ id, fullname: name })) });
    }
    const [type = "", eid] = path.replace("/services/rest/record/v1/", "").split("/eid:");
    const kind = type === "customer" || type === "vendor" ? type : "entry";
    if (method === "GET") {
      const id = await store.find(kind, eid ?? "");
      return id ? ok({ id }) : { status: 404, location: null, body: null };
    }
    const { externalId } = z.object({ externalId: z.string() }).parse(body);
    if (kind === "entry") {
      const { line } = z.object({ line: z.object({ items: z.array(nsLine) }) }).parse(body);
      let total = 0;
      for (const { account, credit = 0, debit = 0 } of line.items) {
        if (!accounts.some(({ id }) => id === account.id)) {
          return refuse(`Invalid account reference key ${account.id}.`);
        }
        total += Math.round(debit * 100) - Math.round(credit * 100);
      }
      if (total !== 0) return refuse("The amounts in a journal entry must balance.");
    }
    if (await store.find(kind, externalId)) {
      return refuse("This record already exists. Its external ID is not unique.");
    }
    const id = await store.add(kind, externalId, body ?? {});
    return { status: 204, location: `https://sample.invalid${path}/${id}`, body: null };
  };
}
