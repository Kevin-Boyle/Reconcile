import { z } from "zod";
import { ACCOUNTS } from "@/core/ledger";
import {
  accountFor,
  type Books,
  type Call,
  RefusedEntry,
  type Reply,
  shorten,
  toDollars,
} from "./books";

const VERSION = "minorversion=75";
const id = z.object({ Id: z.string() });
const fault = z.object({
  Fault: z.object({
    Error: z.array(z.object({ Message: z.string(), Detail: z.string().optional() })),
  }),
});

/** Gives the body of a good reply. A refusal of the content is about one entry only. */
function read<T>(reply: Reply, schema: z.ZodType<T>): T {
  if (reply.status === 400) {
    const parsed = fault.safeParse(reply.body);
    const [first] = parsed.success ? parsed.data.Fault.Error : [];
    throw new RefusedEntry(shorten(first?.Detail ?? first?.Message ?? "QuickBooks refused it."));
  }
  if (reply.status !== 200) throw new Error(`QuickBooks replied with status ${reply.status}.`);
  return schema.parse(reply.body);
}

/** Copies entries to QuickBooks Online. It reads only the lists of accounts and customers. */
export function quickbooks(call: Call, realm: string): Books {
  const base = `/v3/company/${realm}`;
  const query = async (text: string) =>
    call("GET", `${base}/query?query=${encodeURIComponent(text)}&${VERSION}`);
  const customers = new Map<string, Promise<string>>();

  const findCustomer = async (key: string, name: string): Promise<string> => {
    // The name goes into a query, so a quote or a backslash in it must stay text.
    const safe = name.replace(/[\\']/g, "\\$&");
    const found = read(
      await query(`select * from Customer where DisplayName = '${safe}'`),
      z.object({ QueryResponse: z.object({ Customer: z.array(id).optional() }) }),
    ).QueryResponse.Customer?.[0];
    if (found) return found.Id;
    const made = await call("POST", `${base}/customer?${VERSION}&requestid=${key}`, {
      DisplayName: name,
    });
    return read(made, z.object({ Customer: id })).Customer.Id;
  };

  return {
    async listAccounts() {
      const reply = read(
        await query("select * from Account maxresults 1000"),
        z.object({
          QueryResponse: z.object({
            Account: z.array(id.extend({ Name: z.string() })).default([]),
          }),
        }),
      );
      return reply.QueryResponse.Account.map((item) => ({ id: item.Id, name: item.Name }));
    },

    async send(entry, mapping) {
      const { customer } = entry;
      let customerId: string | null = null;
      if (customer) {
        const known = customers.get(customer.key) ?? findCustomer(customer.key, customer.name);
        customers.set(customer.key, known);
        customerId = await known;
      }
      const reply = await call("POST", `${base}/journalentry?${VERSION}&requestid=${entry.key}`, {
        DocNumber: entry.number,
        TxnDate: entry.date,
        PrivateNote: entry.description,
        Line: entry.lines.map((line) => ({
          DetailType: "JournalEntryLineDetail",
          Amount: toDollars(line.debit || line.credit),
          Description: line.note ?? entry.description,
          JournalEntryLineDetail: {
            PostingType: line.debit > 0 ? "Debit" : "Credit",
            AccountRef: {
              value: accountFor(mapping, line.account, ACCOUNTS[line.account].name),
            },
            // QuickBooks refuses a receivable line without a customer.
            ...(customerId && {
              Entity: { Type: "Customer", EntityRef: { value: customerId } },
            }),
          },
        })),
      });
      return read(reply, z.object({ JournalEntry: id })).JournalEntry.Id;
    },
  };
}
