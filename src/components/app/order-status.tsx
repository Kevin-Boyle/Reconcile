import type { SavedOrder } from "@/server/orders";
import { Tag } from "../ui";

/** Says what an order waits for. */
export function OrderTag({ order }: { order: SavedOrder }) {
  const { looksLike, status } = order;
  if (status === "confirmed") return <Tag tone="done">Contract made</Tag>;
  if (status === "rejected") return <Tag tone="plain">Left out</Tag>;
  if (status === "stopped") return <Tag tone="warn">Import stopped</Tag>;
  if (looksLike) return <Tag tone="warn">Possible repeat</Tag>;
  if (status === "read") return <Tag tone="agent">Terms to confirm</Tag>;
  return <Tag tone="plain">Contract not read</Tag>;
}

/** The customer's name, also when the import stopped. */
export function orderCustomer({ order, source }: SavedOrder): string {
  const { header } = source;
  return (
    order?.customer ?? String(header["Account.Name"] ?? header["company.name"] ?? "a customer")
  );
}

export function orderTask(order: SavedOrder): string {
  const customer = orderCustomer(order);
  if (order.status === "stopped") return `Fix the import of an order from ${customer}`;
  if (order.looksLike) return `Check a possible repeat from ${customer}`;
  if (order.status === "read") return `Confirm the contract with ${customer}`;
  return `Read the contract with ${customer}`;
}
