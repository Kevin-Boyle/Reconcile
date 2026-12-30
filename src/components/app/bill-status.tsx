import type { BillStatus } from "@/server/purchasing";
import { Tag } from "../ui";

const STATUS: Record<BillStatus, { text: string; tone: "warn" | "done" | "plain" }> = {
  new: { text: "Not read yet", tone: "plain" },
  held: { text: "Needs a decision", tone: "warn" },
  approved: { text: "Ready to pay", tone: "done" },
  paid: { text: "Paid", tone: "done" },
  rejected: { text: "Rejected", tone: "plain" },
};

export function BillTag({ status }: { status: BillStatus }) {
  return <Tag tone={STATUS[status].tone}>{STATUS[status].text}</Tag>;
}
