import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runBillReading } from "@/agents/bill-reading";
import { dollars, formatCents } from "@/core/money";
import {
  acceptedLines,
  type BillDocument,
  billEntry,
  billText,
  checkBillReading,
  matchBill,
  type OpenLine,
} from "@/core/purchasing";
import { billPdf } from "@/server/pdf";

const bill: BillDocument = {
  vendor: "Pennant Devices",
  number: "PD-2041",
  order: "PO-5107",
  issued: "2026-08-11",
  due: "2026-08-26",
  lines: [
    { item: "Laptop", quantity: 10, unitPrice: dollars(1310), amount: dollars(13_100) },
    { item: "Docking station", quantity: 10, unitPrice: dollars(180), amount: dollars(1800) },
  ],
  total: dollars(14_900),
  bank: "9921",
};
const line = (item: string, price: number, received: number, billed = 0): OpenLine => ({
  item,
  account: "equipment",
  quantity: 10,
  unitPrice: dollars(price),
  received,
  billed,
});
const order = {
  number: "PO-5107",
  lines: [line("Laptop", 1240, 8), line("Docking station", 180, 10)],
};
const known = { bank: "9921", isRepeat: false };
const good: BillDocument = {
  ...bill,
  lines: [{ item: "laptop", quantity: 8, unitPrice: dollars(1240), amount: dollars(9920) }],
  total: dollars(9920),
};
const kinds = (...input: Parameters<typeof matchBill>) =>
  matchBill(...input).issues.map((issue) => issue.kind);

describe("the comparison of a bill, its order and the deliveries", () => {
  it("passes a bill that agrees", () => {
    const match = matchBill(good, order, known);
    expect(match).toMatchObject({ issues: [], matched: dollars(9920), extra: 0 });
    expect(match).toMatchObject({ canPayMatched: true, canPayBilled: true });
  });

  it("explains a price and a quantity that differ, and says what is owed", () => {
    const match = matchBill(bill, order, known);
    expect(match.issues.map((issue) => issue.text)).toEqual([
      "The bill charges for 10 of Laptop. Only 8 arrived that are not billed yet.",
      "Laptop costs $1,310 on the bill and $1,240 on the order. That is $70 more for each one.",
    ]);
    expect(match.matched).toBe(dollars(8 * 1240 + 1800));
    expect(match.matched + match.extra).toBe(bill.total);
    expect(match).toMatchObject({ canPayMatched: true, canPayBilled: false });
  });

  it("finds each other problem", () => {
    expect(kinds(good, order, { ...known, isRepeat: true })).toEqual(["repeat"]);
    expect(kinds(good, null, known)).toEqual(["order"]);
    expect(kinds({ ...good, bank: "6604" }, order, known)).toEqual(["bank"]);
    expect(kinds({ ...good, total: dollars(9921) }, order, known)).toEqual(["sum"]);
    const other = { ...good, lines: good.lines.map((item) => ({ ...item, item: "Tablet" })) };
    expect(kinds(other, order, known)).toEqual(["item"]);
    expect(matchBill(other, order, known).canPayMatched).toBe(false);
    expect(matchBill(good, order, { ...known, isRepeat: true })).toMatchObject({
      canPayMatched: false,
      canPayBilled: false,
    });
  });

  it("does not let two lines for one item take the same delivery twice", () => {
    const [first] = good.lines;
    if (!first) throw new Error("The bill has no line.");
    const twice = { ...good, lines: [first, first], total: dollars(9920 * 2) };
    const match = matchBill(twice, order, known);
    expect(match.issues.map((issue) => issue.kind)).toEqual(["quantity"]);
    expect(match.matched).toBe(dollars(9920));
  });

  it("does not pay again for what an earlier bill took", () => {
    const match = matchBill(good, { ...order, lines: [line("Laptop", 1240, 8, 8)] }, known);
    expect(match.issues[0]?.text).toContain("None arrived that are not billed yet");
    expect(match.canPayMatched).toBe(false);
  });

  it("posts a price above the order as cost, and one below it as a reduction", () => {
    const post = (unitPrice: number) => {
      const match = matchBill(
        { ...good, lines: [{ item: "Laptop", quantity: 8, unitPrice, amount: 8 * unitPrice }] },
        order,
        known,
      );
      return billEntry("2026-08-12", good, acceptedLines(match.lines, true), () => "equipment");
    };
    expect(post(dollars(1310)).lines).toMatchObject([
      { account: "received", debit: dollars(9920) },
      { account: "equipment", debit: dollars(560) },
      { account: "payable", credit: dollars(10_480) },
    ]);
    expect(post(dollars(1200)).lines).toMatchObject([
      { account: "received", debit: dollars(9920) },
      { account: "equipment", credit: dollars(320) },
      { account: "payable", credit: dollars(9600) },
    ]);
  });
});

describe("the reading of a bill", () => {
  it("must take each value from the bill", () => {
    const text = billText(bill);
    expect(checkBillReading(bill, text)).toEqual([]);
    expect(checkBillReading({ ...bill, total: dollars(14_90) }, text)).toEqual([
      "The total $1,490 is not on the bill.",
    ]);
    expect(checkBillReading({ ...bill, bank: "992" }, text)).toHaveLength(1);
    expect(checkBillReading({ ...bill, due: "2026-08-27" }, text)).toHaveLength(1);
    expect(checkBillReading({ ...bill, due: "soon" }, text)).toHaveLength(1);
    expect(checkBillReading({ ...bill, lines: [] }, text)).toHaveLength(1);
    expect(billPdf(bill).toString("latin1")).toContain("Total $14,900");
  });

  it("goes back to the agent with a wrong value, and accepts the correction", async () => {
    const input = (total: number) => ({
      vendor: bill.vendor,
      number: bill.number,
      order: bill.order,
      issued: bill.issued,
      due: bill.due,
      lines: bill.lines.map((item) => ({
        item: item.item,
        quantity: item.quantity,
        unit_price: item.unitPrice / 100,
        amount: item.amount / 100,
      })),
      total,
      bank: bill.bank,
      unusual: [],
    });
    const requests: Anthropic.MessageCreateParams[] = [];
    const create = async (request: Anthropic.MessageCreateParams) => {
      requests.push(structuredClone(request));
      return {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "t",
            name: "record_bill",
            input: input(requests.length === 1 ? 14_000 : 14_900),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 10 },
      };
    };
    const client = { messages: { create } } as unknown as Anthropic;
    const run = await runBillReading(client, "claude-opus-5-6", {
      pdf: billPdf(bill),
      text: billText(bill),
    });
    expect(run.reading).toEqual({ ...bill, unusual: [] });
    expect(run.steps[0]).toMatchObject({ title: "Refused the reading", by: "code" });
    expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain(
      formatCents(dollars(14_000)).slice(0, 7),
    );
  });
});
