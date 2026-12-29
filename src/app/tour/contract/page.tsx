import type { Metadata } from "next";
import { ContractTerms } from "@/components/contract-terms";
import { ContractTimeline } from "@/components/contract-timeline";
import { ButtonLink, PageHeader, Panel, PanelTitle, RecordId } from "@/components/ui";
import { totalContractValue } from "@/core/billing";
import { contractMonths } from "@/core/contract";
import { formatCents } from "@/core/money";
import { brightwater } from "@/demo/brightwater";
import { clauses, terms } from "@/demo/brightwater-terms";

export const metadata: Metadata = { title: "Read a contract" };

export default function ContractPage() {
  return (
    <>
      <PageHeader
        title={brightwater.customer}
        action={
          <ButtonLink href="/tour/invoice" look="primary">
            Next: its July invoice
          </ButtonLink>
        }
      >
        Contract <RecordId>{brightwater.id}</RecordId>, {contractMonths(brightwater).length} months,
        total value {formatCents(totalContractValue(brightwater))}
      </PageHeader>
      <ContractTimeline contract={brightwater} />
      <ContractTerms terms={terms} clauses={clauses} />
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle>One difference from the CRM</PanelTitle>
        <p className="mt-1 max-w-3xl">
          The CRM order said net 30 and the signed contract says net 45. The contract’s value was
          used. A controller approved the longer terms on Jan 12, and they are in the exceptions
          log.
        </p>
      </Panel>
    </>
  );
}
