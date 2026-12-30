import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runContractReading } from "@/agents/contract-reading";
import { arrSteps } from "@/core/arr";
import {
  approverFor,
  type ContractReading,
  checkReading,
  compareWithOrder,
  findExceptions,
  toContract,
} from "@/core/contract-reading";
import { readHubspot } from "@/crm/hubspot";
import { applyMapping, checkMapping, DEFAULT_MAPPINGS, type Mapping } from "@/crm/mapping";
import type { SourceOrder, Vendor } from "@/crm/order";
import { readSalesforce } from "@/crm/salesforce";
import { findSale, sampleSender } from "@/crm/samples";
import { brightwaterSale, crmSales } from "@/demo/crm-orders";
import { contractPdf } from "@/server/pdf";

const read = (vendor: Vendor): Promise<SourceOrder[]> =>
  (vendor === "salesforce" ? readSalesforce : readHubspot)(
    sampleSender(vendor),
    DEFAULT_MAPPINGS[vendor].rows.map((row) => row.theirs),
  );
const withSupport = (vendor: Vendor): Mapping => ({
  ...DEFAULT_MAPPINGS[vendor],
  products: {
    ...DEFAULT_MAPPINGS[vendor].products,
    [vendor === "salesforce" ? "01t5g000003SUPPAA2" : "2100000403"]: "support",
  },
});
const change = (
  reading: ContractReading,
  edit: (copy: ContractReading) => void,
): ContractReading => {
  const copy = structuredClone(reading);
  edit(copy);
  return copy;
};

describe("importing orders", () => {
  it("gives the same orders from Salesforce and from HubSpot", async () => {
    const [a, b] = await Promise.all(
      (["salesforce", "hubspot"] as const).map(async (vendor) =>
        (await read(vendor)).map((source) => applyMapping(source, withSupport(vendor))),
      ),
    );
    expect(a).toHaveLength(crmSales.length);
    expect(a?.flatMap((result) => result.problems)).toEqual([]);
    expect(a).toEqual(b);
  });

  it("gives the example contract its three ARR steps, with the PDF's terms", async () => {
    for (const vendor of ["salesforce", "hubspot"] as const) {
      const source = (await read(vendor)).find(
        ({ id }) => findSale(vendor, id)?.key === "brightwater",
      );
      const { order } = applyMapping(source as SourceOrder, DEFAULT_MAPPINGS[vendor]);
      expect(order).toMatchObject({ customer: "Brightwater Clinics", purchaseOrder: "BW-2207" });
      const contract = toContract(brightwaterSale.example, "C-1", order?.customer ?? "");
      expect(arrSteps(contract)).toEqual([
        { from: "2026-01-14", arr: 4_800_000 },
        { from: "2026-04-14", arr: 8_400_000 },
        { from: "2026-07-14", arr: 10_560_000 },
      ]);
      if (order) {
        expect(compareWithOrder(order, contract)).toEqual([
          { term: "Payment terms", crm: "Net 30", contract: "Net 45" },
        ]);
      }
    }
  });

  it("stops an order that it cannot read with certainty", async () => {
    const mapping = DEFAULT_MAPPINGS.hubspot;
    const sources = await read("hubspot");
    const [good] = sources as [SourceOrder];
    const problems = (edit: Record<string, string | null>, m = mapping) =>
      applyMapping({ ...good, lines: good.lines.map((line) => ({ ...line, ...edit })) }, m)
        .problems;
    expect(problems({})).toEqual([]);
    expect(problems({ "line_item.hs_recurring_billing_start_date": null })).toContain(
      "Line start date has no value.",
    );
    expect(problems({ "line_item.price": "free" })).toEqual(['Unit price cannot be "free".']);
    expect(problems({ "line_item.quantity": "1.5" })).toEqual(['Quantity cannot be "1.5".']);
    expect(problems({ "line_item.recurringbillingfrequency": "annually" })).toHaveLength(1);
    expect(problems({ "line_item.hs_recurring_billing_start_date": "2026-13-01" })).not.toEqual([]);
    expect(problems({ "line_item.hs_product_id": "constructor" })[0]).toMatch(/not in the value/);
    expect(applyMapping({ ...good, lines: [] }, mapping).problems).toContain(
      "The order has no lines.",
    );
    const support = sources.find(({ id }) => findSale("hubspot", id)?.key === "thistledown");
    expect(applyMapping(support as SourceOrder, mapping)).toMatchObject({
      order: null,
      problems: ["The product 2100000403 is not in the value table."],
    });
  });

  it("uses the price period from the mapping", async () => {
    const [source] = (await read("salesforce")) as [SourceOrder];
    const price = (pricePeriod: Mapping["pricePeriod"]) =>
      applyMapping(source, { ...DEFAULT_MAPPINGS.salesforce, pricePeriod }).order?.lines[0]
        ?.unitPrice;
    expect(price("month")).toBe(1_800_000_000);
    expect(price("year")).toBe(150_000_000);
    expect(price("term")).toBe(150_000_000);
  });

  it("refuses a mapping that leaves out a field or fills one twice", () => {
    const { rows, ...rest } = DEFAULT_MAPPINGS.salesforce;
    expect(checkMapping({ ...rest, rows })).toEqual([]);
    expect(
      checkMapping({
        ...rest,
        rows: rows.map((r) => (r.ours === "customer" ? { ...r, ours: "quantity" } : r)),
      }),
    ).toEqual(["Customer is not filled.", "Quantity is filled twice."]);
  });

  it("asks Salesforce only for fields that the account has", async () => {
    const paths: string[] = [];
    const send = sampleSender("salesforce");
    await readSalesforce(
      (method, path) => {
        paths.push(`${method} ${decodeURIComponent(path)}`);
        return send(method, path);
      },
      ["Order.EndDate", "Order.Made_Up__c", "OrderItem.Quantity"],
    );
    const query = paths.find((path) => path.includes("SELECT"));
    expect(query).toContain("EndDate");
    expect(query).not.toContain("Made_Up__c");
    expect(paths.every((path) => path.startsWith("GET "))).toBe(true);
  });
});

describe("reading contracts", () => {
  it.each(crmSales)("accepts the written example for $customer", (sale) => {
    expect(checkReading(sale.example, sale.clauses)).toEqual([]);
  });

  it("refuses a clause, number or range of dates that is not in the contract", () => {
    const { clauses, example } = brightwaterSale;
    const problems = (edit: (copy: ContractReading) => void) =>
      checkReading(change(example, edit), clauses);
    expect(problems((r) => (r.netDays.clause = "9.9"))).toEqual(["There is no clause 9.9."]);
    expect(problems((r) => (r.netDays.value = 30))).toEqual([
      "Payment terms 30 is not in the contract.",
    ]);
    expect(problems((r) => (r.start.value = "2026-02-30"))).toEqual(["2026-02-30 is not a date."]);
    const seats = (r: ContractReading, i: number) => r.lines[1]?.segments[i] as { end: string };
    expect(problems((r) => (seats(r, 0).end = "2026-04-10"))[0]).toMatch(/gap after 2026-04-10/);
    expect(problems((r) => (seats(r, 0).end = "2026-04-20"))[0]).toMatch(/overlap/);
    expect(problems((r) => (r.end.value = "2026-12-31"))[0]).toMatch(/outside the contract/);
  });

  it.each([
    ["larchwood", "billing_specialist", []],
    ["harrow-vale", "controller", ["Payment terms", "Free period"]],
    ["copperfin", "cfo", ["Payment terms", "Discount", "Late charge", "Unusual clause"]],
  ])("sends %s to the %s", (key, approver, types) => {
    const sale = crmSales.find((item) => item.key === key) as (typeof crmSales)[number];
    const exceptions = findExceptions(toContract(sale.example, "C-1", ""), sale.example);
    expect(exceptions.map(({ type }) => type)).toEqual(types);
    expect(approverFor(exceptions)).toBe(approver);
  });

  it("lets the agent correct terms that code refused", async () => {
    const { clauses, customer, example } = brightwaterSale;
    const requests: Anthropic.MessageCreateParams[] = [];
    const inputs = [change(example, (r) => (r.netDays.value = 30)), example];
    const client = {
      messages: {
        create: async (request: Anthropic.MessageCreateParams) => {
          requests.push(structuredClone(request));
          return {
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "t",
                name: "record_terms",
                input: inputs[requests.length - 1],
              },
            ],
            usage: { input_tokens: 1000, output_tokens: 100 },
          };
        },
      },
    } as unknown as Anthropic;
    const pdf = contractPdf(customer, clauses);
    const run = await runContractReading(client, "claude-opus-5-6", { pdf, clauses });
    expect(run.reading).toEqual(example);
    expect(run.steps[0]).toMatchObject({ title: "Refused the terms", by: "code" });
    expect(requests).toHaveLength(2);
    const { tools } = requests[0] as { tools: Anthropic.Tool[] };
    expect(tools.map((tool) => tool.name)).toEqual(["record_terms"]);
    expect(tools[0]?.input_schema).toMatchObject({ type: "object", additionalProperties: false });
  });

  it("uses no terms after an early stop", async () => {
    for (const stop_reason of ["max_tokens", "refusal", "end_turn", "schema_enforcement_failed"]) {
      const client = {
        messages: {
          create: async () => ({
            stop_reason,
            content: [
              { type: "tool_use", id: "t", name: "record_terms", input: brightwaterSale.example },
            ],
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        },
      } as unknown as Anthropic;
      const run = await runContractReading(client, "claude-opus-5-6", {
        pdf: Buffer.from(""),
        clauses: brightwaterSale.clauses,
      });
      expect(run.reading).toBeNull();
    }
  });

  it("makes a PDF with the text of each clause", () => {
    const file = contractPdf("Brightwater Clinics", brightwaterSale.clauses).toString("latin1");
    expect(file.startsWith("%PDF-1.4")).toBe(true);
    expect(file).toContain("\\(45\\) days of the invoice");
    // The table at the end must point at the start of each object.
    const offsets = [...file.matchAll(/^(\d{10}) 00000 n/gm)].map((match) => Number(match[1]));
    offsets.forEach((offset, i) => {
      expect(file.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });
  });
});
