import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CardPayment } from "@/components/app/card-payment";
import { CorrectionForm, Decision } from "@/components/app/corrections";
import { EntryTable } from "@/components/entry-table";
import { InvoiceLines } from "@/components/invoice-lines";
import { PageHeader, Panel, PanelTitle, RecordId, RowHead, Table, Td, Th } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import {
  accruedInterest,
  listDisputes,
  listInvoiceAdjustments,
  planAdjustment,
  REASONS,
  type Target,
} from "@/server/adjustments";
import { requireVisitor } from "@/server/auth";
import { cardMode } from "@/server/card";
import { getToday } from "@/server/cash";
import { getPool } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { listInvoices } from "@/server/reports";

export const metadata: Metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ number: string }> }) {
  const { actor } = await requireVisitor();
  const { number } = await params;
  const pool = getPool();
  const [invoice] = await listInvoices(pool, { number });
  if (!invoice) notFound();
  const [entry] = await listEntries(pool, { source: { type: "invoice", id: number } });
  const { amount, balance, purchaseOrder } = invoice;
  const today = await getToday(pool);
  const [interest, corrections, disputes] = await Promise.all([
    accruedInterest(pool, number, today),
    listInvoiceAdjustments(pool, number),
    listDisputes(pool, number),
  ]);
  const dispute = disputes.find((item) => item.status === "open");
  const waiting = corrections.find((item) => item.status === "waiting");
  const mode = cardMode();
  const isSpecialist = actor.role === "billing_specialist";
  const targets: { label: string; target: Target }[] = [
    ...invoice.charges.map((charge, i) => ({
      label:
        charge.kind === "late charge"
          ? `Waive ${charge.description.toLowerCase()}`
          : `Credit on ${charge.description}`,
      target: {
        kind: charge.kind === "late charge" ? ("waiver" as const) : ("credit memo" as const),
        lineNumber: i + 1,
      },
    })),
    { label: "Waive interest not billed yet", target: { kind: "waiver" } },
    { label: "Refund", target: { kind: "refund" } },
    { label: "Write off the balance", target: { kind: "write-off" } },
  ];
  const plans = await Promise.all(
    targets.map(({ target }) => planAdjustment(pool, { ...target, invoiceNumber: number })),
  );
  // The list offers only the corrections that are possible now.
  const options = targets.flatMap(({ label, target }, i) => {
    const plan = plans[i];
    const { kind, lineNumber = null } = target;
    return plan?.ok ? [{ label, kind, lineNumber, most: plan.most, reasons: REASONS[kind] }] : [];
  });
  return (
    <>
      <div>
        {invoice.contractId && (
          <Link href={`/app/contracts/${invoice.contractId}`}>{invoice.customer}</Link>
        )}
        <div className="mt-1">
          <PageHeader title={`Invoice ${number}`}>
            Issued {formatDate(invoice.issued)}, due {formatDate(invoice.due, { year: true })}.{" "}
            {balance === 0
              ? "Nothing is owed."
              : balance < 0
                ? `The customer paid ${formatCents(-balance)} too much.`
                : balance === amount
                  ? "Not paid yet."
                  : `${formatCents(balance)} still owed.`}
            {interest > 0 && ` Interest to date is ${formatCents(interest)}.`}
            {purchaseOrder && ` Purchase order ${purchaseOrder}.`}
          </PageHeader>
        </div>
      </div>
      <InvoiceLines invoice={{ charges: invoice.charges, total: amount }} />
      {dispute && (
        <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
          <PanelTitle note={`Opened ${formatDate(dispute.opened, { year: true })}`}>
            The customer disputes {formatCents(dispute.amount)}
          </PanelTitle>
          <p>
            {dispute.reason}. This amount earns no interest while the dispute is open. If you accept
            it, a credit memo goes to the controller.
          </p>
          <Decision
            id={dispute.id}
            what="dispute"
            yes="Accept the dispute"
            no="Refuse it"
            canDecide={isSpecialist}
            who="Only a billing specialist can decide this."
          />
        </Panel>
      )}
      {corrections.length > 0 && (
        <Panel className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle>Corrections</PanelTitle>
          </div>
          <Table label="Corrections">
            <thead className="border-line border-t">
              <tr>
                <Th>Correction</Th>
                <Th>Reason</Th>
                <Th>Status</Th>
                <Th right>Amount</Th>
              </tr>
            </thead>
            <tbody>
              {corrections.map((item) => (
                <tr key={item.id}>
                  <RowHead>
                    <Link href={`/app/corrections/${item.id}`}>
                      {item.kind[0]?.toUpperCase() + item.kind.slice(1)}
                    </Link>
                  </RowHead>
                  <Td>{item.reason}</Td>
                  <Td>{item.status[0]?.toUpperCase() + item.status.slice(1)}</Td>
                  <Td right>{formatCents(item.amount)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      {balance > 0 && mode !== "off" && actor.role !== "auditor" && (
        <CardPayment
          invoiceNumber={number}
          amount={formatCents(balance)}
          atStripe={mode === "stripe"}
        />
      )}
      {!dispute && !waiting && options.length > 0 && (
        <CorrectionForm
          title="Correct this invoice"
          invoiceNumber={number}
          options={options}
          canPrepare={isSpecialist}
        />
      )}
      {entry && (
        <Panel className="overflow-hidden">
          <div className="border-line border-b px-5 py-3.5">
            <PanelTitle>
              Ledger entry <RecordId>{entry.number}</RecordId>
            </PanelTitle>
          </div>
          <EntryTable entry={entry} label="Account" />
        </Panel>
      )}
    </>
  );
}
