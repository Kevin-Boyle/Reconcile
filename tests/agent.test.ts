import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { type CashRecords, findProblem, runCashMatching } from "@/agents/cash-matching";
import { costMicros } from "@/agents/models";
import { alderFinch } from "@/demo/alder-finch";

const records: CashRecords = {
  payment: { id: "BL-5517", received: alderFinch.today, ...alderFinch.payment },
  open: alderFinch.openInvoices,
  history: [],
};

const proposal = {
  invoices: ["INV-1042", "INV-1051", "INV-1058"],
  label: "The three oldest",
  summary: "The history points to these.",
  evidence: [{ text: "Pays the oldest first", source: "Payment history" }],
};

type Turn = { stop?: string; calls: [name: string, input: unknown][] };

/** Stands in for the Claude API. It plays fixed turns and saves each request. */
function fakeClient(turns: Turn[]) {
  const requests: Anthropic.MessageCreateParams[] = [];
  const create = async (request: Anthropic.MessageCreateParams) => {
    requests.push(structuredClone(request));
    const turn = turns[requests.length - 1];
    if (!turn) throw new Error("The agent asked for too many turns.");
    return {
      stop_reason: turn.stop ?? "tool_use",
      content: turn.calls.map(([name, input], i) => ({
        type: "tool_use",
        id: `t${i}`,
        name,
        input,
      })),
      usage: { input_tokens: 1000, output_tokens: 100 },
    };
  };
  return { client: { messages: { create } } as unknown as Anthropic, requests };
}

const run = (turns: Turn[]) => {
  const { client, requests } = fakeClient(turns);
  return runCashMatching(client, "claude-opus-5-6", records).then((r) => ({ ...r, requests }));
};

describe("the cash matching agent", () => {
  it("reads records, then gives a checked proposal", async () => {
    const { result, steps, usage, requests } = await run([
      {
        calls: [
          ["read_payment", {}],
          ["list_open_invoices", {}],
          ["find_sets", {}],
        ],
      },
      { calls: [["propose_match", proposal]] },
    ]);
    expect(result).toEqual({ kind: "proposal", proposal });
    expect(steps.map((step) => step.title)).toEqual([
      "Read the payment",
      "Looked up open invoices",
      "Asked for the sets that add up",
      "Wrote a proposal",
      "Checked the proposal",
    ]);
    // All results of one turn go back in one message.
    expect(requests[1]?.messages.at(-1)?.content).toHaveLength(3);
    expect(costMicros("claude-opus-5-6", usage)).toBe(2000 * 4 + 200 * 20);
  });

  it("refuses a proposal that does not add up, and lets the agent correct it", async () => {
    const { result, steps } = await run([
      { calls: [["propose_match", { ...proposal, invoices: ["INV-1042"] }]] },
      { calls: [["ask_a_person", { reason: "Nothing settles it." }]] },
    ]);
    expect(steps[0]?.title).toBe("Refused a proposal");
    expect(result).toEqual({ kind: "ask", reason: "Nothing settles it." });
  });

  it("runs no tool after an early stop", async () => {
    for (const stop of ["max_tokens", "refusal", "end_turn"]) {
      const { result } = await run([{ stop, calls: [["propose_match", proposal]] }]);
      expect(result.kind).toBe("failed");
    }
  });

  it("stops after a fixed number of turns", async () => {
    const { result } = await run(Array(8).fill({ calls: [["read_payment", {}]] }));
    expect(result.kind).toBe("failed");
  });

  it("answers an unknown tool with an error", async () => {
    const { requests } = await run([
      { calls: [["post_entry", { amount: 1 }]] },
      { calls: [["ask_a_person", { reason: "Stop" }]] },
    ]);
    expect(requests[1]?.messages.at(-1)?.content).toMatchObject([{ is_error: true }]);
  });

  it("has no tool that changes anything", async () => {
    const { requests } = await run([{ calls: [["ask_a_person", { reason: "Stop" }]] }]);
    expect(requests[0]?.tools?.map((tool) => ("name" in tool ? tool.name : ""))).toEqual([
      "read_payment",
      "list_open_invoices",
      "find_sets",
      "list_earlier_payments",
      "propose_match",
      "ask_a_person",
    ]);
  });
});

describe("the check on a proposal", () => {
  const short = (memo: string, amount: number) =>
    findProblem(
      { ...proposal, invoices: ["INV-1051"] },
      { ...records, payment: { ...records.payment, memo, amount } },
    );

  it("accepts a small shortfall only if the memo names the invoice", () => {
    expect(short("WIRE INV-1051", 614_000 - 2500)).toBeNull();
    expect(short("WIRE INV-1051", 614_000 - 2501)).not.toBeNull();
    expect(short("WIRE", 614_000 - 2500)).not.toBeNull();
    expect(short("WIRE INV-1051", 614_001)).not.toBeNull();
  });
});
