import type { PipelineRow } from "@/server/renewals";
import { Tag } from "../ui";

const STATUS: Record<
  PipelineRow["status"],
  { text: string; tone: "warn" | "done" | "plain" | "agent" }
> = {
  none: { text: "No proposal yet", tone: "plain" },
  drafted: { text: "Proposal drafted", tone: "agent" },
  waiting: { text: "Waits for approval", tone: "warn" },
  signed: { text: "Renewed", tone: "done" },
  rejected: { text: "No proposal yet", tone: "plain" },
  ended: { text: "Ended, not renewed", tone: "warn" },
};

export function RenewalTag({ status }: { status: PipelineRow["status"] }) {
  return <Tag tone={STATUS[status].tone}>{STATUS[status].text}</Tag>;
}
