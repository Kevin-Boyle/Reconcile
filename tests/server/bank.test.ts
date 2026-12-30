import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@/core/dates";
import { bankTotals, cardFee, listDifferences, settleDifference } from "@/server/bank";
import type { Actor } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { getPool, transaction } from "@/server/db";
import type { Role } from "@/server/roles";
import { FIRST_DAY, makeTrouble, runDay } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const as = (role: Role): Actor => ({ visitorNumber: 12, role });
const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
const trouble = (kind: "payout" | "fee") =>
  transaction((client) => makeTrouble(client, { kind, actor: as("billing_specialist") }));
const settle = (id: string | undefined, how: "fee" | "ask", role: Role) =>
  transaction((client) => settleDifference(client, { id: id ?? "", how, actor: as(role) }));

describe.skipIf(!process.env.TEST_DATABASE_URL)("the bank", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("starts with card payouts in the history and one bank fee to explain", async () => {
    const { rows } = await getPool().query("select count(*)::int as count from company.payouts");
    expect(rows[0].count).toBeGreaterThan(20);
    expect(await listDifferences(getPool())).toMatchObject([
      { kind: "bank line", amount: -4215, found: "2026-07-30", status: "open" },
    ]);
    expect(await failed()).toEqual([]);
    expect(cardFee(100_000)).toBe(2930);
  });

  it("finds a bank fee, and the controller posts it once", async () => {
    expect(await trouble("fee")).toMatchObject({ ok: true });
    const [fee] = await listDifferences(getPool(), true);
    expect(fee).toMatchObject({ kind: "bank line", amount: -3500 });
    expect(await failed()).toEqual([]);
    expect(await settle(fee?.id, "fee", "billing_specialist")).toMatchObject({ ok: false });
    expect(await settle(fee?.id, "ask", "controller")).toMatchObject({ ok: false });
    expect(await settle(fee?.id, "fee", "controller")).toMatchObject({ ok: true });
    expect(await settle(fee?.id, "fee", "controller")).toMatchObject({ ok: false });
    const totals = await bankTotals(getPool());
    // The fee from July still waits.
    expect(totals.bank).toBe(totals.cash + totals.unexplained);
    expect(totals.unexplained).toBe(-4215);
    expect(await failed()).toEqual([]);
  });

  it("finds a short payout, and records the rest when the processor sends it", async () => {
    expect(await trouble("payout")).toMatchObject({ ok: true });
    const [short] = await listDifferences(getPool(), true);
    expect(short).toMatchObject({ kind: "short payout", amount: 4000 });
    expect(await failed()).toEqual([]);
    expect(await settle(short?.id, "ask", "billing_specialist")).toMatchObject({ ok: true });
    await transaction((client) => runDay(client, addDays(FIRST_DAY, 1)));
    const after = (await listDifferences(getPool())).find((item) => item.id === short?.id);
    expect(after).toMatchObject({ status: "closed", amount: 4000 });
    expect((await bankTotals(getPool())).missing).toBe(0);
    expect(await failed()).toEqual([]);
  });
});
