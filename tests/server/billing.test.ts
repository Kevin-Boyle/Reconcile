import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { totalContractValue } from "@/core/billing";
import { addDays } from "@/core/dates";
import { brightwater } from "@/demo/brightwater";
import {
  addPurchaseOrder,
  approveInvoice,
  excludeUsage,
  listUsageDays,
  listUsageMonths,
} from "@/server/billing";
import type { Actor } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { listContracts, listPurchaseOrders } from "@/server/contracts";
import { getPool, transaction } from "@/server/db";
import { listEntries } from "@/server/ledger";
import { advanceClock, FIRST_DAY, makeTrouble, runDay } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const owner: Actor = { visitorNumber: 12, role: "account_owner" };
const specialist: Actor = { visitorNumber: 13, role: "billing_specialist" };

const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
const move = (by: "day" | "month") =>
  transaction((client) => advanceClock(client, { by, actor: owner }));
const drafts = async () =>
  (
    await getPool().query(
      `select id, contract_id, reason, detail, (document ->> 'total')::int as total
       from company.invoice_drafts where invoice_number is null order by billing_date, contract_id`,
    )
  ).rows;
const approve = (draftId: string, actor = owner) =>
  transaction((client) => approveInvoice(client, { draftId, actor }));

describe.skipIf(!process.env.TEST_DATABASE_URL)("live billing", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("issues the July invoice from the plan for $10,467.10", async () => {
    const { rows } = await getPool().query(
      `select i.number, i.amount, i.due, array_agg(l.amount::int order by l.line_number) as lines
       from company.invoices i join company.invoice_lines l on l.invoice_number = i.number
       where i.contract_id = 'C-0317' and i.issued = '2026-07-01' group by i.number`,
    );
    expect(rows).toMatchObject([
      {
        amount: 1_046_710,
        due: "2026-08-15",
        lines: [400_000, 130_000, 278_710, 288_000, -50_000],
      },
    ]);
  });

  it("earns the exact contract value for every contract that runs to its end", async () => {
    // Brightwater ends on January 13. The clock runs past its final usage invoice.
    await transaction(async (client) => {
      for (let i = 1; i <= 180; i++) await runDay(client, addDays(FIRST_DAY, i));
    });
    expect(await failed()).toEqual([]);
    const { rows } = await getPool().query(
      `select sum(l.credit - l.debit)::int as earned from company.entries e
       join company.entry_lines l on l.entry_id = e.id
       where e.contract_id = 'C-0317' and l.account = 'revenue'`,
    );
    expect(rows[0].earned).toBe(totalContractValue(brightwater));
  }, 30_000);

  it("holds an invoice after a usage spike, and corrects it", async () => {
    const spike = await transaction((c) => makeTrouble(c, { kind: "usage", actor: owner }));
    expect(spike).toMatchObject({ ok: true });
    await move("month");
    await move("day");
    const draft = (await drafts()).find((d) => d.reason === "usage");
    expect(draft.detail).toMatch(/above its three-month average/);
    expect(await failed()).toEqual([]);

    const contractId = draft.contract_id as string;
    const unusual = (await listUsageDays(getPool(), contractId, "2026-08-01")).filter(
      (day) => day.isUnusual,
    );
    expect(unusual.map((day) => day.day)).toEqual([FIRST_DAY]);
    const exclude = (day: string, actor = owner) =>
      transaction((client) => excludeUsage(client, { draftId: draft.id, day, actor }));
    expect(await exclude(FIRST_DAY, specialist)).toMatchObject({ ok: false });
    expect(await exclude("2026-08-13")).toMatchObject({ ok: false });
    expect(await exclude(FIRST_DAY)).toEqual({ ok: true });
    expect(await exclude(FIRST_DAY)).toMatchObject({ ok: false });
    expect(await failed()).toEqual([]);

    const [corrected] = (await drafts()).filter((d) => d.id === draft.id);
    expect(corrected.total).toBeLessThan(draft.total);
    const months = await listUsageMonths(getPool(), contractId);
    expect(months.at(-1)?.quantity).toBeLessThan(2_000_000);

    expect(await approve(draft.id, specialist)).toMatchObject({ ok: false });
    const results = await Promise.all([approve(draft.id), approve(draft.id)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect((await listEntries(getPool(), { limit: 1 }))[0]?.date).toBe("2026-09-01");
    expect(await failed()).toEqual([]);
  });

  it("holds an invoice when the purchase order runs out, until a new one arrives", async () => {
    for (let i = 0; i < 4; i++) await move("month");
    const [first, second] = (await drafts()).filter((d) => d.reason === "purchase order");
    expect(first.contract_id).toBe("C-0308");
    expect(await approve(first.id)).toMatchObject({ ok: false });
    const add = () =>
      transaction((client) => addPurchaseOrder(client, { draftId: first.id, actor: owner }));
    expect(await add()).toEqual({ ok: true });
    expect(await add()).toMatchObject({ ok: false });
    // The later invoice is approved first. Each one keeps its own month of usage.
    expect(await approve(second.id)).toMatchObject({ ok: true });
    expect(await approve(first.id)).toMatchObject({ ok: true });
    expect((await listPurchaseOrders(getPool(), "C-0308")).at(-1)?.used).toBe(
      first.total + second.total,
    );
    expect(await failed()).toEqual([]);
    await move("month");
    expect(await failed()).toEqual([]);
  });

  it("gives every contract a valid document", async () => {
    const { validateContract } = await import("@/core/contract");
    for (const { contract } of await listContracts(getPool())) {
      expect(validateContract(contract)).toEqual([]);
    }
  });
});
