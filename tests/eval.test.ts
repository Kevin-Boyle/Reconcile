import { describe, expect, it } from "vitest";
import { addDays } from "@/core/dates";
import { matchPayment } from "@/core/matching";
import { alderFinch } from "@/demo/alder-finch";
import { generateCashCases, score, scoreRules } from "@/eval/cash-cases";

const cases = generateCashCases();

describe("the cash matching test cases", () => {
  it("are 120 and repeat exactly", () => {
    expect(cases).toHaveLength(120);
    expect(generateCashCases()).toEqual(cases);
    expect(generateCashCases(1)).not.toEqual(cases);
  });

  it("have answers that name only open invoices", () => {
    for (const { answer, open } of cases) {
      if (answer.action === "hold") continue;
      const numbers = open.map((invoice) => invoice.number);
      expect(numbers).toEqual(expect.arrayContaining(answer.invoices));
    }
  });

  it("show where the rules alone fail", () => {
    const wrong = scoreRules(cases).filter((s) => s.outcome === "wrong");
    expect(new Set(wrong.map((s) => s.case.kind))).toEqual(
      new Set(["Second payment for a paid invoice, with no memo"]),
    );
  });

  it("score a wrong answer and a missed answer differently", () => {
    const right = { action: "apply" as const, invoices: ["A", "B"] };
    expect(score({ action: "apply", invoices: ["B", "A"] }, right)).toBe("correct");
    expect(score({ action: "apply", invoices: ["A"] }, right)).toBe("wrong");
    expect(score({ action: "hold" }, right)).toBe("asked");
    expect(score(right, { action: "hold" })).toBe("wrong");
  });
});

describe("the evidence in the tour", () => {
  const { choices, history, openInvoices, payment, today } = alderFinch;

  it("is true: the customer never paid before a due date", () => {
    for (const payment of history) {
      for (const paid of payment.paid) expect(payment.received >= paid.due).toBe(true);
    }
  });

  it("offers exactly the sets that the rules found", () => {
    expect(matchPayment(payment, openInvoices)).toEqual({
      kind: "ambiguous",
      sets: choices.map((choice) => choice.invoices),
    });
  });

  it("is true: the three oldest invoices are due and the newest is not", () => {
    expect(openInvoices.map((invoice) => invoice.due <= today)).toEqual([true, true, true, false]);
    for (const { issued, due } of openInvoices) expect(due).toBe(addDays(issued, 30));
  });
});
