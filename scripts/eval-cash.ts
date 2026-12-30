// Scores the cash matching agent on the 120 test payments.
//   pnpm eval:cash --model claude-opus-5-6 --cases 5    a small paid sample
//   pnpm eval:cash --model claude-opus-5-6 --cases all  every case
// Each case calls the Claude API and costs money. The result goes to src/eval/results.
import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { PROMPT_VERSION, runCashMatching } from "../src/agents/cash-matching";
import { addTotals, costMicros, MODELS, type ModelId, NO_USAGE } from "../src/agents/models";
import { matchPayment } from "../src/core/matching";
import { type Answer, generateCashCases, type Outcome, score } from "../src/eval/cash-cases";
import { requireSecret } from "../src/server/secrets";

const { values } = parseArgs({
  options: { model: { type: "string" }, cases: { type: "string", default: "5" } },
});
const model = values.model as ModelId;
if (!Object.hasOwn(MODELS, model ?? "")) {
  console.error(`Give --model with one of: ${Object.keys(MODELS).join(", ")}`);
  process.exit(1);
}

const all = generateCashCases();
const count = values.cases === "all" ? all.length : Number(values.cases);
if (!Number.isInteger(count) || count < 1) throw new Error("--cases must be a number or all.");
// A small sample takes cases evenly from the full list, so it has different kinds.
const cases = all.filter(
  (_, i) => Math.floor((i * count) / all.length) !== Math.floor(((i - 1) * count) / all.length),
);

const client = new Anthropic({ apiKey: requireSecret("ANTHROPIC_API_KEY") });
const results: { id: number; outcome: Outcome; by: "rules" | "agent"; result: Answer }[] = [];
let usage = NO_USAGE;
let failed = 0;

const queue = [...cases];
async function work() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { payment, open, history, receivedOn, answer, id } = next;
    const match = matchPayment(payment, open);
    if (match.kind === "applied") {
      const result: Answer = { action: "apply", invoices: match.invoices };
      results.push({ id, outcome: score(result, answer), by: "rules", result });
      continue;
    }
    const run = await runCashMatching(client, model, {
      payment: { id: `BL-${id}`, received: receivedOn, ...payment },
      open,
      history: history.map((past) => ({
        received: past.paidOn,
        invoice: past.number,
        due: past.due,
        amount: past.amount,
      })),
    });
    usage = addTotals(usage, run.usage);
    if (run.result.kind === "failed") failed++;
    const result: Answer =
      run.result.kind === "proposal"
        ? { action: "apply", invoices: run.result.proposal.invoices }
        : { action: "hold" };
    results.push({ id, outcome: score(result, answer), by: "agent", result });
    console.log(`Case ${id}, ${next.kind}: ${results.at(-1)?.outcome}`);
  }
}
await Promise.all(Array.from({ length: 4 }, work));

results.sort((a, b) => a.id - b.id);
const total = (outcome: Outcome) => results.filter((r) => r.outcome === outcome).length;
const summary = {
  model,
  promptVersion: PROMPT_VERSION,
  cases: results.length,
  correct: total("correct"),
  asked: total("asked"),
  wrong: total("wrong"),
  failedRuns: failed,
  agentCases: results.filter((r) => r.by === "agent").length,
  costMicros: costMicros(model, usage),
};
console.log(summary);
await mkdir("src/eval/results", { recursive: true });
const name = `src/eval/results/cash-${model}-${results.length}.json`;
await writeFile(name, `${JSON.stringify({ ...summary, results }, null, 2)}\n`);
console.log(`Saved ${name}`);
