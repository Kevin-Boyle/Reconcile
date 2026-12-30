import { z } from "zod";
import { type Send, type SourceOrder, withPrefix } from "./order";

const API = "/services/data/v68.0";
/** A page holds up to 2,000 records, so this is far more than the demo needs. */
const MOST_PAGES = 10;

const record = z.record(z.string(), z.unknown());
const page = z.object({
  done: z.boolean(),
  nextRecordsUrl: z.string().startsWith(`${API}/query/`).optional(),
  records: z.array(record.and(z.object({ Id: z.string(), AccountId: z.string() }))),
});
const description = z.object({ fields: z.array(z.object({ name: z.string() })) });

/** Asks the account for its fields, so the query names only fields that exist. */
async function fieldsOf(send: Send, object: string, wanted: string[]): Promise<string[]> {
  const { fields } = description.parse(await send("GET", `${API}/sobjects/${object}/describe`));
  const names = new Set(fields.map((field) => field.name));
  return [...new Set(wanted)].filter((name) => names.has(name));
}

/** Reads every activated order with its products. It changes nothing in Salesforce. */
export async function readSalesforce(send: Send, mapped: string[]): Promise<SourceOrder[]> {
  const pick = (object: string) =>
    mapped.flatMap((name) =>
      name.startsWith(`${object}.`) ? [name.slice(object.length + 1)] : [],
    );
  const [order, item] = await Promise.all([
    fieldsOf(send, "Order", ["OrderNumber", ...pick("Order")]),
    fieldsOf(send, "OrderItem", ["Description", ...pick("OrderItem")]),
  ]);
  const query =
    `SELECT Id, AccountId, Account.Name, ${order.join(", ")}, ` +
    `(SELECT Id, ${item.join(", ")} FROM OrderItems) ` +
    `FROM Order WHERE StatusCode = 'Activated' ORDER BY SystemModstamp`;
  const orders: SourceOrder[] = [];
  let next: string | undefined = `${API}/query?q=${encodeURIComponent(query)}`;
  for (let count = 0; next && count < MOST_PAGES; count++) {
    const { done, nextRecordsUrl, records } = page.parse(await send("GET", next));
    for (const { Account, OrderItems, ...fields } of records) {
      const items = z
        .object({ records: z.array(record) })
        .nullish()
        .parse(OrderItems);
      orders.push({
        id: fields.Id,
        customerId: fields.AccountId,
        header: {
          ...withPrefix("Order", fields),
          ...withPrefix("Account", record.parse(Account ?? {})),
        },
        lines: (items?.records ?? []).map((line) => withPrefix("OrderItem", line)),
      });
    }
    next = done ? undefined : nextRecordsUrl;
  }
  return orders;
}
