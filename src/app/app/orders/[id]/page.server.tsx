import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { confirmOrder, readContract, settleTwin } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { OrderTag, orderCustomer } from "@/components/app/order-status";
import { ContractTerms } from "@/components/contract-terms";
import { ContractTimeline } from "@/components/contract-timeline";
import { PageHeader, Panel, PanelTitle, RecordId, RowHead, Table, Td, Th } from "@/components/ui";
import { compareWithOrder, listTerms } from "@/core/contract-reading";
import { formatDate } from "@/core/dates";
import { type Order, PRODUCTS, type SourceOrder, VENDORS } from "@/crm/order";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import {
  getOrderRun,
  getSignedContract,
  isWaiting,
  listOrders,
  reviewReading,
} from "@/server/orders";
import { roleName } from "@/server/roles";

export const metadata: Metadata = { title: "Order" };

function OrderLines({ order }: { order: Order }) {
  return (
    <Table label="Order lines">
      <thead className="border-line border-t">
        <tr>
          <Th>Product</Th>
          <Th>Dates</Th>
          <Th right>Quantity</Th>
          <Th right>Price a month</Th>
        </tr>
      </thead>
      <tbody>
        {order.lines.map((line) => (
          <tr key={`${line.product} ${line.start}`}>
            <RowHead>
              {PRODUCTS[line.product].name[0]?.toUpperCase() + PRODUCTS[line.product].name.slice(1)}
            </RowHead>
            <Td>
              {formatDate(line.start, { year: true })} to {formatDate(line.end, { year: true })}
            </Td>
            <Td right>{line.quantity}</Td>
            <Td right>${(line.unitPrice / 1_000_000).toLocaleString("en-US")}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function SourceRecord({ source, vendor }: { source: SourceOrder; vendor: string }) {
  const fields = [
    ...Object.entries(source.header),
    ...source.lines.flatMap((line, i) =>
      Object.entries(line).map(([name, value]) => [`${name}, line ${i + 1}`, value] as const),
    ),
  ];
  return (
    <details className="rounded-lg border border-line bg-panel px-5 py-3.5 sm:px-6">
      <summary className="cursor-pointer font-medium">The record as {vendor} gave it</summary>
      <dl className="mt-3 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {fields.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="break-all text-muted">{name}</dt>
            <dd className="mb-1 break-all sm:mb-0">{value ?? "Empty"}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requireVisitor();
  const { id } = await params;
  const pool = getPool();
  const [saved] = z.uuid().safeParse(id).success ? await listOrders(pool, id) : [];
  if (!saved) notFound();
  const { contractId, looksLike, order, reading, source, status } = saved;
  const vendor = VENDORS[saved.vendor];
  const run = await getOrderRun(pool, id);
  const signed = getSignedContract(saved);
  const pdf = `/app/orders/${id}/contract`;
  const review = reading && order && reviewReading(reading, contractId ?? "", order.customer);
  const differences = review && order ? compareWithOrder(order, review.contract) : [];
  const isOpen = isWaiting(saved);
  const contractHref = looksLike?.match(/^contract (.+)$/)?.[1];
  return (
    <>
      <div>
        <Link href="/app/orders">Orders</Link>
        <div className="mt-1">
          <PageHeader title={orderCustomer(saved)} action={<OrderTag order={saved} />}>
            {vendor} order <RecordId>{saved.sourceId}</RecordId>, imported on{" "}
            {formatDate(saved.imported, { year: true })} with version {saved.mappingVersion} of the
            field mapping
            {order?.purchaseOrder && `. The purchase order is ${order.purchaseOrder}`}.
          </PageHeader>
        </div>
      </div>

      {contractId && (
        <Panel className="px-5 py-4 sm:px-6">
          <PanelTitle>This order is a contract now</PanelTitle>
          <p className="mt-1">
            <Link href={`/app/contracts/${contractId}`}>Open contract {contractId}</Link> to see its
            invoices.
          </p>
        </Panel>
      )}

      {status === "stopped" && (
        <Panel className="flex flex-col items-start gap-2 p-5 sm:px-6">
          <PanelTitle>The import of this order stopped</PanelTitle>
          <ul>
            {saved.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
          <p className="text-muted">
            Correct the{" "}
            <Link href={`/app/connections/mapping?crm=${saved.vendor}`}>field mapping</Link>, then
            import again.
          </p>
        </Panel>
      )}

      {looksLike && isOpen && (
        <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
          <PanelTitle>This looks like a repeat</PanelTitle>
          <p>
            It has the same customer and start date as{" "}
            {contractHref ? (
              <Link href={`/app/contracts/${contractHref}`}>{looksLike}</Link>
            ) : (
              looksLike.replace("salesforce", "Salesforce").replace("hubspot", "HubSpot")
            )}
            . If both became contracts, the customer would be billed twice.
          </p>
          <ActionButtons
            isMain
            isAllowed={actor.role === "billing_specialist"}
            who="Only a billing specialist can decide this."
            actions={[
              { label: "Leave it out", run: settleTwin.bind(null, { id, isSame: true }) },
              {
                label: "It is a different order",
                run: settleTwin.bind(null, { id, isSame: false }),
              },
            ]}
          />
        </Panel>
      )}

      {status === "new" && !looksLike && (
        <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
          <PanelTitle>The contract is not read yet</PanelTitle>
          {signed ? (
            <>
              <p>
                The agent can read the <a href={pdf}>signed contract</a> and list its terms, with
                the clause for each one. It cannot confirm them.
              </p>
              {run?.status === "failed" && <p className="text-muted">{run.outcome}</p>}
              <ActionButtons
                isMain
                isAllowed={actor.role !== "auditor"}
                who="An auditor can read everything and change nothing."
                actions={[
                  {
                    label: "Ask the agent to read it",
                    busyLabel: "The agent is reading",
                    run: readContract.bind(null, { id }),
                  },
                ]}
              />
            </>
          ) : (
            <p>
              This order has no signed contract here, and the app does not accept uploads. It cannot
              become a contract.
            </p>
          )}
        </Panel>
      )}

      {reading && review && signed && (
        <>
          <Panel proposed={status === "read"} className="flex flex-col gap-4 p-5 sm:px-6">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <PanelTitle
                note={
                  run?.isExample
                    ? "This reading is an example written by hand. No model was called."
                    : "The agent read these terms. Code checked that each number is in the contract."
                }
              >
                What the agent found
              </PanelTitle>
              {run && <Link href={`/app/runs/${run.id}`}>See how the agent worked</Link>}
            </div>
            <div>
              <h3 className="font-medium">
                {differences.length === 0
                  ? `The contract agrees with ${vendor}`
                  : `The contract and ${vendor} disagree`}
              </h3>
              {differences.length > 0 && (
                <ul className="mt-1 flex flex-col gap-1">
                  {differences.map((item) => (
                    <li key={item.term}>
                      {item.term}: the contract says {item.contract}, and {vendor} says {item.crm}.
                      The contract is used.
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="font-medium">
                {review.exceptions.length === 0
                  ? "All the terms are standard"
                  : "Terms that are not standard"}
              </h3>
              <ul className="mt-1 flex flex-col gap-1">
                {review.exceptions.map((item) => (
                  <li key={`${item.type} ${item.detail}`}>
                    {item.detail}
                    {item.clause && <span className="text-muted">, clause {item.clause}</span>}
                  </li>
                ))}
              </ul>
            </div>
            {status === "read" && !looksLike && (
              <>
                <p className="text-muted">
                  {review.exceptions.length === 0
                    ? "A billing specialist can confirm standard terms."
                    : `The ${roleName(review.approver)} must accept these terms.`}{" "}
                  Compare the terms with the clauses below first.
                </p>
                <ActionButtons
                  isMain
                  isAllowed={actor.role === review.approver}
                  who={`Only the ${roleName(review.approver)} can decide this.`}
                  actions={[
                    {
                      label: "Confirm the terms",
                      busyLabel: "Making the contract",
                      run: confirmOrder.bind(null, { id, approve: true }),
                    },
                    { label: "Reject", run: confirmOrder.bind(null, { id, approve: false }) },
                  ]}
                />
              </>
            )}
          </Panel>
          <ContractTerms
            pdf={pdf}
            clauses={signed.clauses}
            terms={listTerms(reading).map(({ label, number, text }) => ({
              label,
              value: text,
              clause: number,
            }))}
          />
          <ContractTimeline contract={review.contract} />
        </>
      )}

      {order && (
        <Panel className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle>What {vendor} says was sold</PanelTitle>
          </div>
          <OrderLines order={order} />
        </Panel>
      )}
      <SourceRecord source={source} vendor={vendor} />
    </>
  );
}
