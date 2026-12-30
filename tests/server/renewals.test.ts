import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, type IsoDate } from "@/core/dates";
import { SIGNED_ONLY } from "@/core/forecast";
import { dollars } from "@/core/money";
import type { RenewalTerms } from "@/core/renewal";
import { getRun } from "@/server/agent-runs";
import { listDrafts } from "@/server/billing";
import type { Actor } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { listContracts } from "@/server/contracts";
import { getPool, transaction } from "@/server/db";
import { getBudgetReport, getForecast } from "@/server/planning";
import {
  decideRenewal,
  getRenewal,
  getRenewalRun,
  listPipeline,
  requestRenewalDraft,
  sendRenewal,
} from "@/server/renewals";
import { listInvoices } from "@/server/reports";
import type { Role } from "@/server/roles";
import { runDay } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const OLD = "C-0317";
const as = (role: Role): Actor => ({ visitorNumber: 12, role });
const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
const today = async () =>
  (await getPool().query("select today from company.clock")).rows[0].today as IsoDate;
const runTo = (day: IsoDate) =>
  transaction(async (client) => {
    for (let next = addDays(await today(), 1); next <= day; next = addDays(next, 1)) {
      await runDay(client, next);
    }
  });
const draft = (id = OLD, role: Role = "account_owner") =>
  requestRenewalDraft(id, { id: "user", actor: as(role) });
const send = (terms: RenewalTerms, role: Role = "account_owner", contractId = OLD) =>
  transaction((client) => sendRenewal(client, { contractId, terms, actor: as(role) }));
const decide = (approve: boolean, role: Role, contractId = OLD) =>
  transaction((client) => decideRenewal(client, { contractId, approve, actor: as(role) }));
const pipeline = async () =>
  (await listPipeline(getPool(), await today())).map(
    ({ record, status }) => [record.id, status] as const,
  );
/** ARR from signed contracts at the end of a month, in dollars. */
const signedArr = async (month: IsoDate) => {
  const { signed } = await getForecast(getPool(), await today(), SIGNED_ONLY);
  return (signed.find((row) => row.month === month)?.arr ?? Number.NaN) / 100;
};
const terms: RenewalTerms = { months: 12, priceChange: 7, seats: 80 };

describe.skipIf(!process.env.TEST_DATABASE_URL)("renewals and planning", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("starts with four contracts that end soon and no proposal", async () => {
    expect(await pipeline()).toEqual([
      [OLD, "none"],
      ["C-0301", "none"],
      ["C-0303", "none"],
      ["C-0307", "none"],
    ]);
    expect(await send(terms)).toMatchObject({ ok: false });
    expect(await draft("C-0302")).toMatchObject({ ok: false });
  });

  it("drafts from the records, and a person sends the terms", async () => {
    expect(await draft()).toEqual({ ok: true });
    const renewal = await getRenewal(getPool(), OLD);
    expect(renewal).toMatchObject({ status: "drafted", terms });
    expect(renewal?.facts).toMatchObject({ arr: dollars(105_600), seats: 80, usePercent: 164 });
    expect(renewal?.facts.usage).toHaveLength(6);
    const run = await getRenewalRun(getPool(), OLD);
    expect(await getRun(run?.id ?? "")).toMatchObject({ contractId: OLD, isExample: true });

    expect(await send(terms, "controller")).toMatchObject({ ok: false });
    expect(await send({ ...terms, months: 18 })).toMatchObject({ ok: false });
    expect(await send({ ...terms, priceChange: 15 })).toMatchObject({ ok: false });
    expect(await send({ ...terms, seats: 0 })).toMatchObject({ ok: false });
    expect(await decide(true, "controller")).toMatchObject({ ok: false });
    // The account owner can change what was drafted. A new draft replaces the old one.
    expect(await draft()).toEqual({ ok: true });
    expect(await send({ months: 24, priceChange: 5, seats: 90 })).toEqual({ ok: true });
    expect(await getRenewal(getPool(), OLD)).toMatchObject({
      status: "waiting",
      terms: { months: 24, seats: 90 },
      proposal: { terms },
    });
    expect(await draft()).toMatchObject({ ok: false });
    expect(await send(terms)).toMatchObject({ ok: false });
    expect(await pipeline()).toContainEqual([OLD, "waiting"]);
  });

  it("becomes a new contract term once, and moves the forecast", async () => {
    const before = await signedArr("2027-02-01");
    expect(await signedArr("2026-12-01")).toBe(before + 105_600);
    await draft();
    await send(terms);
    expect(await signedArr("2027-02-01")).toBe(before);
    expect(await decide(true, "account_owner")).toMatchObject({ ok: false });
    expect(await decide(true, "cfo")).toMatchObject({ ok: false });
    const results = await Promise.all([decide(true, "controller"), decide(true, "controller")]);
    expect(results.filter((result) => result.ok)).toEqual([{ ok: true, contractId: "C-0401" }]);

    const [old] = await listContracts(getPool(), OLD);
    const [next] = await listContracts(getPool(), "C-0401");
    expect(old?.contract.end).toBe("2027-01-13");
    expect(next?.contract).toMatchObject({ start: "2027-01-14", end: "2028-01-13", renews: OLD });
    expect(next?.customerId).toBe(old?.customerId);
    expect(await signedArr("2027-02-01")).toBe(before + 112_992);
    expect(await signedArr("2026-12-01")).toBe(before + 105_600);
    expect(await pipeline()).toContainEqual([OLD, "signed"]);
    expect(await getRenewal(getPool(), OLD)).toMatchObject({ newContractId: "C-0401" });
    expect(await draft()).toMatchObject({ ok: false });
    // Net 45 and no late charge are not standard, so the log names who accepted them again.
    const log = await getPool().query(
      "select type, approved_role from company.exceptions where contract_id = 'C-0401' order by id",
    );
    expect(log.rows).toEqual([
      { type: "Payment terms", approved_role: "controller" },
      { type: "Late charge", approved_role: "controller" },
    ]);
    await expect(
      getPool().query(
        `insert into company.contracts select 'C-0999', customer_id, document
         from company.contracts where id = 'C-0401'`,
      ),
    ).rejects.toThrow(/one_next_term/);
    expect(await failed()).toEqual([]);
  });

  it("bills the new term from its first day, and the usage of both terms counts as one", async () => {
    await draft();
    await send(terms);
    await decide(true, "controller");
    await runTo("2027-03-02");
    const invoices = await listInvoices(getPool(), { contractId: "C-0401" });
    expect(invoices.map((invoice) => invoice.issued).reverse()).toEqual([
      "2027-01-14",
      "2027-02-01",
      "2027-03-01",
    ]);
    // 18 of 31 days of January at the new prices.
    expect(invoices.at(-1)?.amount).toBe(Math.round((941_600 * 18) / 31));
    expect(invoices[0]?.charges.map((charge) => charge.kind)).toEqual([
      "recurring",
      "recurring",
      "usage",
    ]);
    const last = await listInvoices(getPool(), { contractId: OLD });
    expect(last[0]).toMatchObject({ issued: "2027-02-01" });
    expect(last[0]?.charges.map((charge) => charge.kind)).toEqual(["usage"]);
    // January is split between the two terms. Neither invoice waits for a usage review.
    const waiting = (await listDrafts(getPool())).filter((item) =>
      [OLD, "C-0401"].includes(item.contractId),
    );
    expect(waiting).toEqual([]);
    expect(await failed()).toEqual([]);
  }, 60_000);

  it("needs the CFO for a lower price, and a rejected renewal can start again", async () => {
    await draft("C-0301");
    expect(
      await send({ months: 36, priceChange: -10, seats: 30 }, "account_owner", "C-0301"),
    ).toEqual({
      ok: true,
    });
    expect(await decide(true, "controller", "C-0301")).toMatchObject({ ok: false });
    expect(await decide(false, "cfo", "C-0301")).toEqual({ ok: true });
    expect(await pipeline()).toContainEqual(["C-0301", "none"]);
    expect(await decide(true, "cfo", "C-0301")).toMatchObject({ ok: false });
    await draft("C-0301");
    await send({ months: 36, priceChange: -10, seats: 30 }, "account_owner", "C-0301");
    expect(await decide(true, "cfo", "C-0301")).toMatchObject({ ok: true });
    const [next] = await listContracts(getPool(), "C-0401");
    expect(next?.contract).toMatchObject({ start: "2027-03-01", end: "2030-02-28" });
    expect(next?.contract.recurring[1]?.segments[0]?.unitPrice).toBe(36_000_000);
    expect(await failed()).toEqual([]);
  });

  it("can renew a contract that ended, and then leaves the list", async () => {
    await runTo("2027-01-20");
    expect(await pipeline()).toContainEqual([OLD, "ended"]);
    await draft();
    await send({ ...terms, priceChange: 5 });
    expect(await decide(true, "controller")).toMatchObject({ ok: true });
    const invoices = await listInvoices(getPool(), { contractId: "C-0401" });
    expect(invoices).toMatchObject([{ issued: "2027-01-20" }]);
    await runTo("2027-04-05");
    const ids = (await pipeline()).map(([id]) => id);
    // The two contracts that ended in February without a renewal are gone after 30 days.
    expect(ids).not.toContain("C-0301");
    expect(ids).not.toContain("C-0303");
    expect(ids).toContain(OLD);
    expect(await failed()).toEqual([]);
  }, 90_000);

  it("forecasts the invoices that will wait for a purchase order", async () => {
    const { signed } = await getForecast(getPool(), await today(), SIGNED_ONLY);
    const firstHeld = signed.find((row) => row.held > 0);
    expect(firstHeld?.month).toBe("2026-10-01");
    await runTo("2026-11-15");
    // The simulator held the same invoices that the forecast named.
    const waiting = (await listDrafts(getPool())).filter(
      (draft) => draft.reason === "purchase order",
    );
    expect(waiting.map((draft) => draft.contractId)).toEqual(["C-0308", "C-0308"]);
    const { rows } = await getPool().query(
      `select count(*)::int as issued from company.invoices
       where contract_id = 'C-0308' and issued >= '2026-10-01'`,
    );
    expect(rows[0].issued).toBe(0);
  }, 60_000);

  it("compares the budget with the ledger", async () => {
    const { lines, month } = await getBudgetReport(getPool(), await today());
    expect(month).toBe("2026-07-01");
    const rent = lines.find((line) => line.account === "rent");
    expect(rent).toEqual({
      account: "rent",
      isIncome: false,
      month: { budget: dollars(9500), actual: dollars(9500) },
      year: { budget: dollars(64_700), actual: dollars(64_700) },
    });
    const hosting = lines.find((line) => line.account === "hosting");
    expect(hosting?.month).toEqual({ budget: dollars(17_000), actual: dollars(18_400) });
    const { rows } = await getPool().query(
      `select sum(l.credit - l.debit)::bigint as amount from company.entry_lines l
       join company.entries e on e.id = l.entry_id
       where l.account = 'revenue' and e.date between '2026-01-01' and '2026-07-31'`,
    );
    expect(lines[0]?.year.actual).toBe(rows[0].amount);
  });
});
