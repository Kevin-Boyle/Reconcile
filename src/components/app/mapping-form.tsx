"use client";

import { useState } from "react";
import { approveMapping } from "@/app/app/actions";
import { formatCents } from "@/core/money";
import {
  applyMapping,
  checkMapping,
  type Mapping,
  OUR_FIELDS,
  type OurField,
  PRICE_PERIODS,
  type PricePeriod,
} from "@/crm/mapping";
import { orderTotal, PRODUCTS, type SourceOrder, VENDORS, type Vendor } from "@/crm/order";
import { Panel, PanelTitle, RecordId, RowHead, Table, Tag, Td, Th } from "../ui";
import { ActionButtons } from "./action-buttons";
import { Problem } from "./live-review";

const field = "min-h-9 w-full min-w-40 rounded-md border border-edge bg-panel px-2.5";

const exampleOf = (source: SourceOrder | undefined, name: string) =>
  source?.header[name] ?? source?.lines[0]?.[name] ?? null;

/** Lets the controller change how CRM fields become ours, and shows the effect first. */
export function MappingForm(props: {
  vendor: Vendor;
  version: number;
  saved: Mapping;
  /** Orders to try the mapping on. */
  sources: SourceOrder[];
  canApprove: boolean;
}) {
  const { saved, sources, vendor, version } = props;
  const [mapping, setMapping] = useState(saved);
  const [problem] = checkMapping(mapping);
  const productField = mapping.rows.find(({ ours }) => ours === "product")?.theirs;
  const ids = new Set(Object.keys(saved.products));
  for (const source of sources) {
    for (const line of source.lines) {
      const id = productField && line[productField];
      if (id) ids.add(String(id));
    }
  }
  const setField = (theirs: string, ours: string) =>
    setMapping({
      ...mapping,
      rows: mapping.rows.map((row) =>
        row.theirs === theirs ? { theirs, ours: (ours || null) as OurField | null } : row,
      ),
    });
  const setProduct = (id: string, product: string) => {
    const { [id]: _, ...others } = mapping.products;
    setMapping({ ...mapping, products: product ? { ...others, [id]: product } : others });
  };
  const isChanged = JSON.stringify(mapping) !== JSON.stringify(saved);
  return (
    <>
      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5">
          <PanelTitle>Fields</PanelTitle>
        </div>
        <Table label="Fields">
          <thead className="border-line border-t">
            <tr>
              <Th>{VENDORS[vendor]} field</Th>
              <Th className="hidden sm:table-cell">Example</Th>
              <Th>Our field</Th>
              <Th className="hidden md:table-cell">Conversion</Th>
            </tr>
          </thead>
          <tbody>
            {mapping.rows.map(({ ours, theirs }) => (
              <tr key={theirs}>
                <RowHead>
                  <RecordId>{theirs}</RecordId>
                </RowHead>
                <Td className="hidden sm:table-cell">
                  {sources.map((source) => exampleOf(source, theirs)).find((v) => v !== null) ??
                    "No value"}
                </Td>
                <Td>
                  <select
                    aria-label={`Our field for ${theirs}`}
                    className={field}
                    value={ours ?? ""}
                    onChange={(event) => setField(theirs, event.target.value)}
                  >
                    <option value="">Do not import</option>
                    {Object.entries(OUR_FIELDS).map(([key, { label }]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Td>
                <Td className="hidden md:table-cell">{ours && OUR_FIELDS[ours].how}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel className="overflow-hidden">
          <div className="px-5 py-3.5">
            <PanelTitle note="An order with a product that is not set here stops.">
              Products
            </PanelTitle>
          </div>
          <Table label="Products">
            <thead className="border-line border-t">
              <tr>
                <Th>{VENDORS[vendor]} product</Th>
                <Th>Our product</Th>
              </tr>
            </thead>
            <tbody>
              {[...ids].map((id) => (
                <tr key={id}>
                  <RowHead>
                    <RecordId>{id}</RecordId>
                  </RowHead>
                  <Td>
                    <select
                      aria-label={`Our product for ${id}`}
                      className={field}
                      value={mapping.products[id] ?? ""}
                      onChange={(event) => setProduct(id, event.target.value)}
                    >
                      <option value="">Not set</option>
                      {Object.entries(PRODUCTS).map(([key, { name }]) => (
                        <option key={key} value={key}>
                          {name[0]?.toUpperCase() + name.slice(1)}
                        </option>
                      ))}
                    </select>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
        <Panel className="p-5 sm:px-6">
          <label>
            <span className="block text-[15px]/[22px] font-semibold">A price covers</span>
            <span className="mb-2 block text-[13.5px] text-muted">
              {VENDORS[vendor]} does not say this, so a person must.
            </span>
            <select
              className={field}
              value={mapping.pricePeriod}
              onChange={(event) =>
                setMapping({ ...mapping, pricePeriod: event.target.value as PricePeriod })
              }
            >
              {Object.entries(PRICE_PERIODS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </Panel>
      </div>
      <Panel className="overflow-hidden">
        <div className="px-5 py-3.5">
          <PanelTitle note="What these settings make of each order. Nothing is saved yet.">
            Preview
          </PanelTitle>
        </div>
        <Table label="Preview">
          <thead className="border-line border-t">
            <tr>
              <Th>Customer</Th>
              <Th>Result</Th>
              <Th right>Fixed fees</Th>
            </tr>
          </thead>
          <tbody>
            {sources.map((source) => {
              const { order, problems } = applyMapping(source, mapping);
              return (
                <tr key={source.id}>
                  <RowHead>
                    {order?.customer ??
                      String(source.header["Account.Name"] ?? source.header["company.name"])}
                  </RowHead>
                  <Td>
                    {order ? (
                      <Tag tone="done">Ready</Tag>
                    ) : (
                      <>
                        <Tag tone="warn">Stops</Tag> <span>{problems[0]}</span>
                      </>
                    )}
                  </Td>
                  <Td right>{order && formatCents(orderTotal(order))}</Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Panel>
      <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
        <PanelTitle
          note={`This makes version ${version + 1}. Orders that are here already keep the version that they used.`}
        >
          Approve the changes
        </PanelTitle>
        <Problem text={problem ?? null} />
        <ActionButtons
          isMain
          isAllowed={props.canApprove && isChanged && !problem}
          who={props.canApprove ? undefined : "Only the controller can approve this."}
          actions={[
            { label: "Approve", run: () => approveMapping({ vendor, version, ...mapping }) },
          ]}
        />
      </Panel>
    </>
  );
}
