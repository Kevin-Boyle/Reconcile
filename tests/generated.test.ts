import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { totalContractValue } from "@/core/billing";
import { type Contract, contractMonths, type Segment, validateContract } from "@/core/contract";
import { addDays, addMonths, monthEnd } from "@/core/dates";
import { allocate, extend, sum, unitPrice } from "@/core/money";
import { earnedIn, earnedThrough, revenueSchedules } from "@/core/revenue";

/** Makes contracts whose prices change only on the contract's start day. */
const contracts = fc
  .record({
    startOffset: fc.integer({ min: 0, max: 1500 }),
    alignment: fc.constantFrom("calendar" as const, "anniversary" as const),
    steps: fc.array(
      fc.record({
        months: fc.integer({ min: 1, max: 9 }),
        quantity: fc.integer({ min: 1, max: 200 }),
        price: fc.integer({ min: 0, max: 50_000 }),
      }),
      { minLength: 1, maxLength: 5 },
    ),
  })
  .map(({ startOffset, alignment, steps }): { contract: Contract; expected: number } => {
    const start = addDays("2023-12-01", startOffset);
    let month = 0;
    let expected = 0;
    const segments = steps.map((step): Segment => {
      const from = addMonths(start, month);
      month += step.months;
      const price = unitPrice(step.price / 100);
      expected += extend(step.quantity, price) * step.months;
      return {
        start: from,
        end: addDays(addMonths(start, month), -1),
        quantity: step.quantity,
        unitPrice: price,
        reason: "standard",
      };
    });
    const end = addDays(addMonths(start, month), -1);
    return {
      contract: {
        id: "C-TEST",
        customer: "Test",
        start,
        end,
        alignment,
        netDays: 30,
        promoCredit: 0,
        recurring: [{ id: "line", name: "seats", segments }],
        usage: [],
      },
      expected,
    };
  });

const RUNS = { numRuns: 1000 };

describe("generated contracts", () => {
  it("bill exactly the contract value under both alignments", () => {
    fc.assert(
      fc.property(contracts, ({ contract, expected }) => {
        expect(validateContract(contract)).toEqual([]);
        expect(totalContractValue(contract)).toBe(expected);
      }),
      RUNS,
    );
  });

  it("earn exactly the contract value by the last day", () => {
    fc.assert(
      fc.property(contracts, ({ contract, expected }) => {
        expect(sum(revenueSchedules(contract).map((s) => s.total))).toBe(expected);
        expect(earnedThrough(contract, contract.end)).toBe(expected);
      }),
      RUNS,
    );
  });

  it("earn the same total when it is added up month by month", () => {
    fc.assert(
      fc.property(contracts, ({ contract, expected }) => {
        let total = 0;
        for (let from = `${contract.start.slice(0, 7)}-01`; from <= contract.end; ) {
          total += earnedIn(contract, from, monthEnd(from));
          from = addMonths(from, 1);
        }
        expect(total).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });

  it("have contract months with no gaps", () => {
    fc.assert(
      fc.property(contracts, ({ contract }) => {
        const months = contractMonths(contract);
        months.slice(1).forEach((month, i) => {
          expect(month.start).toBe(addDays(months[i]?.end ?? "", 1));
        });
        expect(months.at(-1)?.end).toBe(contract.end);
      }),
      RUNS,
    );
  });
});

describe("allocation", () => {
  it("never adds or loses a cent", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        fc.array(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 1, maxLength: 12 }),
        (amount, weights) => {
          expect(sum(allocate(amount, weights))).toBe(amount);
        },
      ),
    );
  });
});
