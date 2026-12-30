import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { MODELS, type ModelId } from "@/agents/models";
import { RunView } from "@/components/run-view";
import { PageHeader } from "@/components/ui";
import { getRun, type SavedRun } from "@/server/agent-runs";
import { requireVisitor } from "@/server/auth";

export const metadata: Metadata = { title: "How the agent worked" };

/** Where a run belongs, and what the page calls its subject. */
function subjectOf(run: SavedRun): { href: string; back: string; subject: string } {
  if (run.orderId) {
    return { href: `/app/orders/${run.orderId}`, back: "order", subject: "contract" };
  }
  if (run.billId) {
    return { href: `/app/purchasing/bills/${run.billId}`, back: "bill", subject: "bill" };
  }
  if (run.contractId) {
    return { href: `/app/renewals/${run.contractId}`, back: "renewal", subject: "renewal" };
  }
  if (run.month) return { href: "/app/close", back: "close", subject: "close" };
  return { href: `/app/payments/${run.paymentId}`, back: "payment", subject: "payment" };
}

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  await requireVisitor();
  const { id } = await params;
  const run = z.uuid().safeParse(id).success ? await getRun(id) : null;
  if (!run) notFound();
  const { back, href, subject } = subjectOf(run);
  const outcome = run.status[0]?.toUpperCase() + run.status.slice(1);
  return (
    <>
      <div>
        <Link href={href}>Back to the {back}</Link>
        <div className="mt-1">
          <PageHeader title={`How the agent worked on this ${subject}`}>
            {run.isExample
              ? "An example written by hand. No model was called."
              : "Each step of one run, as it happened"}
          </PageHeader>
        </div>
      </div>
      <RunView
        steps={run.steps}
        facts={[
          ["Outcome", outcome],
          ...(run.isExample || !run.model
            ? []
            : ([
                ["Total time", `${run.seconds?.toFixed(1) ?? "?"} seconds`],
                ["Cost", `$${(run.costMicros / 1_000_000).toFixed(3)}`],
                ["Model", MODELS[run.model as ModelId]?.name ?? run.model],
                ["Prompt version", run.promptVersion],
              ] as [string, string][])),
        ]}
      />
    </>
  );
}
