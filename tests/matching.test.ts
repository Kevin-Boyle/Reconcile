import { describe, expect, it } from "vitest";
import { addDays, addMonths, formatPeriod } from "@/core/dates";
import { applyPaymentEntry, assertPostable, credit, debit } from "@/core/ledger";
import { checkMatch, matchPayment } from "@/core/matching";
import { dollars } from "@/core/money";
import { alderFinch } from "@/demo/alder-finch";

const { openInvoices: open, payment } = alderFinch;

describe("payment matching", () => {
  it("does not choose when two sets add up", () => {
    expect(matchPayment(payment, open)).toEqual({
      kind: "ambiguous",
      sets: [
        ["INV-1042", "INV-1051", "INV-1058"],
        ["INV-1042", "INV-1063"],
      ],
    });
  });

  it("uses an invoice number in the memo first", () => {
    const result = matchPayment({ amount: dollars(6140), memo: "ref inv-1051" }, open);
    expect(result).toEqual({ kind: "applied", rule: "memo", invoices: ["INV-1051"] });
  });

  it("holds a payment that names an invoice that is not open", () => {
    expect(matchPayment({ amount: dollars(6140), memo: "INV-0999" }, open).kind).toBe("none");
  });

  it("holds a payment when the amount differs from the named invoice", () => {
    expect(matchPayment({ amount: dollars(6125), memo: "INV-1051" }, open).kind).toBe("none");
  });

  it("applies the oldest invoice when several have the exact amount", () => {
    const twins = open.map((invoice) => ({ ...invoice, balance: dollars(100) }));
    expect(matchPayment({ amount: dollars(100), memo: "" }, twins)).toMatchObject({
      rule: "exact",
      invoices: ["INV-1042"],
    });
  });

  it("applies a set only when it is the only one", () => {
    expect(matchPayment({ amount: dollars(14_340), memo: "" }, open)).toEqual({
      kind: "applied",
      rule: "set",
      invoices: ["INV-1042", "INV-1051"],
    });
  });
});

describe("checks on a proposed match", () => {
  const check = (proposed: string[], periodOpen = true) =>
    checkMatch({ amount: payment.amount, proposed, open, periodOpen }).map((c) => c.passed);

  it("accepts the proposal in the tour", () => {
    expect(check(["INV-1042", "INV-1051", "INV-1058"])).toEqual([true, true, true]);
  });

  it("refuses unknown invoices, repeated invoices, wrong totals and closed months", () => {
    expect(check(["INV-1042", "INV-9999"])[0]).toBe(false);
    expect(check(["INV-1042", "INV-1042"])[0]).toBe(false);
    expect(check([])[0]).toBe(false);
    expect(check(["INV-1042"])[1]).toBe(false);
    expect(check(["INV-1042", "INV-1063"], false)[2]).toBe(false);
  });
});

describe("ledger entries", () => {
  it("refuses an entry that does not balance", () => {
    const lines = [debit("unapplied", 100), credit("receivable", 99)];
    expect(() => assertPostable({ date: "2026-08-12", description: "", lines })).toThrow(
      "not equal",
    );
  });

  it("refuses negative, fractional and empty lines", () => {
    for (const amount of [-1, 0.5, 0]) {
      const lines = [debit("unapplied", amount), credit("receivable", amount)];
      expect(() => assertPostable({ date: "2026-08-12", description: "", lines })).toThrow();
    }
  });

  it("applies a payment to each invoice", () => {
    const entry = applyPaymentEntry("2026-08-12", "BL-1", [
      { invoice: "A", amount: 60 },
      { invoice: "B", amount: 40 },
    ]);
    expect(entry.lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ["unapplied", 100, 0],
      ["receivable", 0, 60],
      ["receivable", 0, 40],
    ]);
  });
});

describe("dates", () => {
  it("keeps the contract day after a short month", () => {
    expect([1, 2, 13].map((n) => addMonths("2023-01-31", n))).toEqual([
      "2023-02-28",
      "2023-03-31",
      "2024-02-29",
    ]);
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("refuses dates that do not exist", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow();
    expect(() => addDays("tomorrow", 1)).toThrow();
  });

  it("formats periods", () => {
    expect(formatPeriod("2026-07-01", "2026-07-13")).toBe("Jul 1 to 13");
    expect(formatPeriod("2026-06-30", "2026-07-02")).toBe("Jun 30 to Jul 2");
  });
});
