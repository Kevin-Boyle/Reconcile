import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { DraftReview } from "@/components/app/draft-review";
import { InvoiceLines } from "@/components/invoice-lines";
import { PageHeader } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { requireVisitor } from "@/server/auth";
import { getDraft, listUsageDays, suggestedOrder } from "@/server/billing";
import { getToday } from "@/server/cash";
import { findPurchaseOrder, listPurchaseOrders } from "@/server/contracts";
import { getPool } from "@/server/db";

export const metadata: Metadata = { title: "Review an invoice" };

export default async function DraftPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requireVisitor();
  const { id } = await params;
  const pool = getPool();
  const saved = z.uuid().safeParse(id).success ? await getDraft(pool, id) : null;
  if (!saved) notFound();
  if (saved.invoiceNumber) redirect(`/app/invoices/${saved.invoiceNumber}`);
  const { contractId, draft } = saved;
  const usage = draft.charges.find((charge) => charge.kind === "usage")?.period;
  const [days, orders, today] = await Promise.all([
    usage ? listUsageDays(pool, contractId, usage.start) : [],
    listPurchaseOrders(pool, contractId),
    getToday(pool),
  ]);
  const needsOrder =
    saved.reason === "purchase order" && !findPurchaseOrder(orders, { ...draft, issued: today });
  return (
    <>
      <div>
        <Link href="/app">Back to the queue</Link>
        <div className="mt-1">
          <PageHeader title={`Review an invoice for ${draft.customer}`}>
            Prepared {formatDate(saved.billingDate, { year: true })}. It gets its number and its due
            date when it is issued.
          </PageHeader>
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <InvoiceLines invoice={draft} />
        <DraftReview
          draftId={saved.id}
          detail={saved.detail}
          unusualDays={days.filter((day) => day.isUnusual)}
          newOrder={needsOrder ? await suggestedOrder(pool, contractId, draft) : null}
          canDecide={actor.role === "account_owner"}
        />
      </div>
      <p>
        <Link href={`/app/contracts/${contractId}`}>Open the contract</Link>
      </p>
    </>
  );
}
