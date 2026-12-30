import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BooksVendor } from "@/accounting/books";
import { balanceOf } from "@/core/close";
import { addDays, type IsoDate } from "@/core/dates";
import { dollars } from "@/core/money";
import { listDifferences, settleDifference } from "@/server/bank";
import {
  changeBooks,
  copyMonth,
  getAccountMapping,
  getCopyState,
  listTheirAccounts,
  saveAccountMapping,
} from "@/server/books";
import type { Actor } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import {
  acceptExplanations,
  findBlocker,
  getClose,
  getFigures,
  lockMonth,
  monthToClose,
  requestExplanations,
  startClose,
  tryLateEntry,
} from "@/server/close";
import { getPool, transaction } from "@/server/db";
import { listEntries } from "@/server/ledger";
import type { Role } from "@/server/roles";
import { runDay } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const JULY = "2026-07-01";
const AUGUST = "2026-08-01";
const as = (role: Role): Actor => ({ visitorNumber: 12, role });
const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
const count = async (sql: string) => (await getPool().query(sql)).rows[0].n as number;
const start = (role: Role = "controller", month = JULY) =>
  transaction((client) => startClose(client, { month, actor: as(role) }));
const explain = (month = JULY) =>
  requestExplanations(month, { id: "user", actor: as("controller") });
const accept = (role: Role = "controller", month = JULY) =>
  transaction((client) => acceptExplanations(client, { month, actor: as(role) }));
const lock = (role: Role = "cfo", month = JULY) =>
  transaction((client) => lockMonth(client, { month, actor: as(role) }));
const send = (role: Role = "controller", month = JULY) => copyMonth({ month, actor: as(role) });
async function settleFee() {
  const [fee] = await listDifferences(getPool(), true);
  return transaction((client) =>
    settleDifference(client, { id: fee?.id ?? "", how: "fee", actor: as("controller") }),
  );
}
async function closeJuly() {
  for (const step of [start, settleFee, explain, accept, lock])
    expect(await step()).toMatchObject({ ok: true });
}
const runTo = (day: IsoDate) =>
  transaction(async (client) => {
    let today = (await client.query("select today from company.clock")).rows[0].today as IsoDate;
    while (today < day) {
      today = addDays(today, 1);
      await runDay(client, today);
    }
  });
const use = (vendor: BooksVendor, isOn = true) =>
  transaction((client) => changeBooks(client, { vendor, isOn, actor: as("controller") }));

describe.skipIf(!process.env.TEST_DATABASE_URL)("the month-end close", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("closes July from start to sign-off, in order and by the right people", async () => {
    expect(await monthToClose(getPool())).toBe(JULY);
    expect(await lock()).toMatchObject({ ok: false });
    expect(await start("cfo")).toMatchObject({ ok: false });
    expect(await start("controller", AUGUST)).toMatchObject({ ok: false });
    expect(await start()).toEqual({ ok: true });
    expect(await start()).toMatchObject({ ok: false });
    expect(await lock()).toMatchObject({ ok: false, reason: expect.stringMatching(/bank/) });
    expect(await explain()).toMatchObject({ ok: false });

    expect(await settleFee()).toMatchObject({ ok: true });
    const [entry] = await listEntries(getPool(), { limit: 1 });
    expect(entry?.date).toBe("2026-07-31");
    expect(await lock()).toMatchObject({ ok: false });
    expect(await explain()).toEqual({ ok: true });
    expect(await explain()).toMatchObject({ ok: false });
    expect(await lock()).toMatchObject({ ok: false });
    expect(await accept("cfo")).toMatchObject({ ok: false });
    expect(await accept()).toEqual({ ok: true });
    expect(await lock("controller")).toMatchObject({ ok: false });
    expect(await lock()).toEqual({ ok: true });
    expect(await lock()).toMatchObject({ ok: false });
    expect(await getClose(getPool(), JULY)).toMatchObject({
      status: "locked",
      saved: { signedBy: 12, signed: "2026-08-12", isExample: true },
    });
    expect(await monthToClose(getPool())).toBeNull();
    expect(await failed()).toEqual([]);
  });

  it("refuses a late entry, and a locked month keeps its figures", async () => {
    await closeJuly();
    const figures = await getFigures(getPool(), JULY);
    expect(await tryLateEntry(JULY)).toEqual({
      wasRefused: true,
      message: "The month of 2026-07-31 is not open for posting.",
    });
    expect(await tryLateEntry(AUGUST)).toMatchObject({ wasRefused: false });
    await runTo("2026-09-02");
    expect(await getFigures(getPool(), JULY)).toEqual(figures);
    expect(await failed()).toEqual([]);
  });

  it("never opens a month again or locks one out of order", async () => {
    const set = (status: string, month: string) =>
      getPool().query("update company.periods set status = $1 where month = $2", [status, month]);
    await expect(set("open", "2026-06-01")).rejects.toThrow(/cannot go from locked/);
    await expect(set("locked", JULY)).rejects.toThrow(/cannot go from open to locked/);
    await expect(set("closing", AUGUST)).rejects.toThrow(/earlier month/);
  });

  it("asks for new explanations if the figures change", async () => {
    await start();
    await settleFee();
    await explain();
    await getPool().query(
      `update company.closes set movements = jsonb_set(movements, '{0,after}', '1') where month = $1`,
      [JULY],
    );
    expect(await accept()).toMatchObject({ ok: false });
    const close = await getClose(getPool(), JULY);
    expect(close && findBlocker(close)).toMatch(/no explanation/);
    expect(await explain()).toEqual({ ok: true });
    expect(await accept()).toEqual({ ok: true });
  });

  it("gives statements that balance, and each movement adds up", async () => {
    for (const month of ["2026-03-01", "2026-06-01", JULY]) {
      const { balances } = await getFigures(getPool(), month);
      const { assets, earnings, liabilities } = balanceOf(balances);
      expect(assets).toBe(liabilities + earnings);
      expect(assets).toBeGreaterThan(dollars(1000));
    }
    const close = await getClose(getPool(), JULY);
    expect(close?.movements.length).toBeGreaterThan(0);
    for (const { after, before, drivers } of close?.movements ?? []) {
      if (drivers.length < 3) {
        expect(drivers.reduce((total, driver) => total + driver.change, 0)).toBe(after - before);
      }
    }
  });

  it("closes the next month after the clock moves", async () => {
    await closeJuly();
    expect(await start("controller", AUGUST)).toMatchObject({ ok: false });
    await runTo("2026-08-31");
    // The checks of each day are saved when a visitor moves the clock. This test moves it itself.
    await getPool().query("insert into company.day_checks values ('2026-08-31', 11, '{}')");
    await runTo("2026-09-01");
    for (const step of [start, explain, accept, lock]) {
      const result =
        step === explain ? await explain(AUGUST) : await (step as typeof start)(undefined, AUGUST);
      expect(result).toEqual({ ok: true });
    }
    expect(await failed()).toEqual([]);
  });

  it.each(["quickbooks", "netsuite"] as const)(
    "copies the month to %s, and a repeat makes no duplicate",
    async (vendor) => {
      await use(vendor);
      expect(await send()).toMatchObject({ ok: false, reason: "Sign off the month first." });
      await closeJuly();
      expect(await send("billing_specialist")).toMatchObject({ ok: false });
      const { entries } = await getCopyState(getPool(), JULY);
      expect(await send()).toEqual({ ok: true, added: entries, known: 0, refused: 0 });
      expect(await send()).toEqual({ ok: true, added: 0, known: entries, refused: 0 });
      // The replies are lost, so the platform does not know what arrived.
      await getPool().query("delete from company.ledger_copies");
      expect(await send()).toEqual({ ok: true, added: entries, known: 0, refused: 0 });
      expect(await getCopyState(getPool(), JULY)).toMatchObject({
        copied: entries,
        atVendor: entries,
        refused: [],
      });
      await use(vendor, false);
      expect(await send()).toMatchObject({ ok: false });
    },
    30_000,
  );

  it("shows an entry that has no account there, and sends it after a correction", async () => {
    await closeJuly();
    const known = await listTheirAccounts("quickbooks");
    const { mapping } = await getAccountMapping(getPool(), "quickbooks");
    const save = (version: number, accounts: object, role: Role = "controller") =>
      transaction((client) =>
        saveAccountMapping(client, {
          vendor: "quickbooks",
          version,
          accounts,
          known,
          actor: as(role),
        }),
      );
    const { badDebt: _, ...others } = mapping.accounts;
    expect(await save(1, others, "cfo")).toMatchObject({ ok: false });
    expect(await save(1, { ...others, badDebt: "999" })).toMatchObject({ ok: false });
    expect(await save(1, others)).toEqual({ ok: true });
    expect(await send()).toMatchObject({ ok: true, refused: 1 });
    const { refused } = await getCopyState(getPool(), JULY);
    expect(refused[0]?.problem).toBe("Bad debt expense has no account in the mapping.");
    expect(await save(2, mapping.accounts)).toEqual({ ok: true });
    expect(await send()).toMatchObject({ ok: true, added: 1, refused: 0 });
    expect(
      await count("select count(*)::int as n from company.ledger_copies where problem is not null"),
    ).toBe(0);
  });
});
