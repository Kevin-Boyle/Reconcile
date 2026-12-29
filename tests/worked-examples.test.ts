import { describe, expect, it } from "vitest";
import { acv, arrOn, arrSteps, contractedArr } from "@/core/arr";
import { billingPeriods, draftInvoice, recurringCharges, totalContractValue } from "@/core/billing";
import { lateCharge } from "@/core/late-charges";
import { entryTotals, invoiceEntry } from "@/core/ledger";
import { allocate, dollars, sum } from "@/core/money";
import { forecastPurchaseOrder } from "@/core/purchase-orders";
import { contractPosition, earnedIn, earnedThrough, revenueSchedules } from "@/core/revenue";
import { brightwater, juneUsage } from "@/demo/brightwater";

describe("the contract in the plan", () => {
  it("charges partial first and last months for the platform fee", () => {
    const platform = { ...brightwater, recurring: brightwater.recurring.slice(0, 1) };
    const amounts = billingPeriods(platform).map((p) =>
      sum(recurringCharges(platform, p).map((c) => c.amount)),
    );
    expect(amounts).toHaveLength(13);
    expect(amounts[0]).toBe(dollars(2322.58));
    expect(amounts[12]).toBe(dollars(1677.42));
  });

  it("gives an invoice of $10,467.10 for July", () => {
    const invoice = draftInvoice(brightwater, "2026-07-01", [juneUsage], dollars(500));
    expect(invoice.charges.map((c) => c.amount)).toEqual(
      [4000, 1300, 2787.1, 2880, -500].map(dollars),
    );
    expect(invoice.total).toBe(dollars(10467.1));
    expect(invoice.due).toBe("2026-08-15");
  });

  it("gives the same contract value under both alignments", () => {
    expect(totalContractValue(brightwater)).toBe(dollars(85_800));
    expect(totalContractValue({ ...brightwater, alignment: "anniversary" })).toBe(dollars(85_800));
    expect(acv(brightwater)).toBe(dollars(85_800));
  });

  it("changes ARR on the correct dates", () => {
    expect(arrSteps(brightwater)).toEqual([
      { from: "2026-01-14", arr: dollars(48_000) },
      { from: "2026-04-14", arr: dollars(84_000) },
      { from: "2026-07-14", arr: dollars(105_600) },
    ]);
    expect(arrOn(brightwater, "2026-07-13")).toBe(dollars(84_000));
    expect(contractedArr(brightwater, "2026-01-14")).toBe(dollars(105_600));
  });

  it("earns fixed fees evenly by day, with the free months included", () => {
    expect(revenueSchedules(brightwater).map((s) => [s.quantity, s.start, s.total])).toEqual([
      [1, "2026-01-14", dollars(48_000)],
      [50, "2026-01-14", dollars(27_000)],
      [30, "2026-07-14", dollars(10_800)],
    ]);
    expect(earnedIn(brightwater, "2026-01-01", "2026-01-31")).toBe(dollars(3698.63));
    expect(earnedIn(brightwater, "2026-02-01", "2026-02-28")).toBe(dollars(5753.42));
    expect(earnedThrough(brightwater, "2026-04-13")).toBe(dollars(18_493.15));
    expect(contractPosition({ ...brightwater, alignment: "anniversary" }, "2026-04-14")).toBe(
      dollars(6493.15),
    );
    expect(earnedThrough(brightwater, brightwater.end)).toBe(dollars(85_800));
  });

  it("posts the July invoice as a balanced entry", () => {
    const invoice = draftInvoice(brightwater, "2026-07-01", [juneUsage], dollars(500));
    const entry = invoiceEntry(invoice, contractPosition(brightwater, "2026-07-01"));
    expect(entryTotals(entry)).toEqual({ debit: dollars(10_967.1), credit: dollars(10_967.1) });
  });
});

describe("other examples in the plan", () => {
  it("spreads a $6,000 discount in proportion to list price", () => {
    expect(allocate(dollars(6000), [48_000, 36_000, 12_000])).toEqual(
      [3000, 2250, 750].map(dollars),
    );
  });

  it("charges $268.27 for a late invoice that was paid in two parts", () => {
    const result = lateCharge(
      { amount: dollars(12_400), due: "2026-03-01" },
      [
        { date: "2026-03-21", amount: dollars(5000) },
        { date: "2026-04-30", amount: dollars(7400) },
      ],
      "2026-04-30",
      { annualRateBps: 1800, graceDays: 5 },
    );
    expect(result.parts.map((p) => [p.days, p.amount])).toEqual([
      [20, dollars(122.3)],
      [40, dollars(145.97)],
    ]);
    expect(result.total).toBe(dollars(268.27));
  });

  it("charges nothing for payment within the grace period or without a late charge clause", () => {
    const invoice = { amount: dollars(100_000), due: "2026-03-01" };
    const terms = { annualRateBps: 1800, graceDays: 5 };
    const paid = [{ date: "2026-03-06", amount: invoice.amount }];
    expect(lateCharge(invoice, paid, "2026-04-01", terms).total).toBe(0);
    expect(lateCharge(invoice, [], "2026-03-06", terms).total).toBe(0);
    expect(lateCharge(invoice, [], "2026-03-07", terms).parts[0]?.days).toBe(6);
    expect(lateCharge(invoice, [], "2026-06-01", null).total).toBe(0);
  });

  it("forecasts that the purchase order runs out in December or October", () => {
    const forecast = forecastPurchaseOrder({
      value: dollars(60_000),
      start: "2026-01-01",
      end: "2026-12-31",
      invoices: [3800, 4100, 4600, 5200, 5900].map(dollars),
    });
    expect(forecast.remaining).toBe(dollars(36_400));
    expect(forecast.monthlyGrowth).toBeCloseTo(0.116, 3);
    expect(forecast.runsOutAtAverage).toBe("2026-12-01");
    expect(forecast.runsOutAtGrowth).toBe("2026-10-01");
  });
});
