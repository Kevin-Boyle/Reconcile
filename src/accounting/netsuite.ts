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

const RECORDS = "/services/rest/record/v1";
const record = z.object({ id: z.string() });
const problem = z.object({ "o:errorDetails": z.array(z.object({ detail: z.string() })) });

function refuse(reply: Reply): never {
  if (reply.status !== 400) throw new Error(`NetSuite replied with status ${reply.status}.`);
  const parsed = problem.safeParse(reply.body);
  const detail = parsed.success ? parsed.data["o:errorDetails"][0]?.detail : undefined;
  throw new RefusedEntry(shorten(detail ?? "NetSuite refused it."));
}

/** Copies entries to NetSuite. */
export function netsuite(call: Call): Books {
  const customers = new Map<string, Promise<string>>();

  /** Looks the record up by our key before it makes one, so a repeat finds the first. */
  const findOrMake = async (type: string, key: string, body: object): Promise<string> => {
    const found = await call("GET", `${RECORDS}/${type}/eid:${key}`);
    if (found.status === 200) return record.parse(found.body).id;
    if (found.status !== 404) refuse(found);
    const made = await call("POST", `${RECORDS}/${type}`, { externalId: key, ...body });
    const id = made.location?.match(/\/(\d+)$/)?.[1];
    if (made.status !== 204 || !id) refuse(made);
    return id;
  };

  return {
    async listAccounts() {
      const reply = await call("POST", "/services/rest/query/v1/suiteql?limit=1000", {
        q: "SELECT id, fullname FROM account WHERE isinactive = 'F' ORDER BY id",
      });
      if (reply.status !== 200) refuse(reply);
      return z
        .object({ items: z.array(z.object({ id: z.coerce.string(), fullname: z.string() })) })
        .parse(reply.body)
        .items.map((item) => ({ id: item.id, name: item.fullname }));
    },

    async send(entry, mapping) {
      if (!mapping.subsidiary) throw new RefusedEntry("The mapping names no company in NetSuite.");
      const subsidiary = { id: mapping.subsidiary };
      // The accounts are checked first, so a refused entry makes no customer.
      const lines = entry.lines.map((line) => ({
        account: { id: accountFor(mapping, line.account, ACCOUNTS[line.account].name) },
        ...(line.debit > 0 ? { debit: toDollars(line.debit) } : { credit: toDollars(line.credit) }),
        memo: line.note ?? entry.description,
      }));
      const { customer } = entry;
      let entity: { id: string } | null = null;
      if (customer) {
        const known =
          customers.get(customer.key) ??
          findOrMake("customer", customer.key, { companyName: customer.name, subsidiary });
        customers.set(customer.key, known);
        entity = { id: await known };
      }
      return findOrMake("journalentry", entry.key, {
        subsidiary,
        tranDate: entry.date,
        memo: `${entry.number} ${entry.description}`,
        line: { items: lines.map((line) => ({ ...line, ...(entity && { entity }) })) },
      });
    },
  };
}
