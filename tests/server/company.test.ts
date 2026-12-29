import type { PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { credit, debit } from "@/core/ledger";
import { alderFinch } from "@/demo/alder-finch";
import { requestMatch } from "@/server/agent-runs";
import { type Actor, approveMatch, issueServiceInvoice, rejectMatch } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import { getPool, transaction } from "@/server/db";
import { listEntries, postEntry } from "@/server/ledger";
import { getActivity, getLastProposal, getQueue } from "@/server/queue";
import { resetCompany } from "@/server/seed";
import { restoreStart, saveStart } from "./start";

const specialist: Actor = { visitorNumber: 12, role: "billing_specialist" };
const user = { id: "nobody", actor: specialist };
const PAYMENT = alderFinch.bankLine;
const OLDEST = ["INV-1042", "INV-1051", "INV-1058"];

/** Asks for a proposal and gives its id. */
async function propose(): Promise<string> {
  expect(await requestMatch(PAYMENT, user)).toMatchObject({ ok: true });
  const proposal = await getLastProposal(getPool(), PAYMENT);
  return proposal?.id ?? "";
}

const approve = (proposalId: string, invoices = OLDEST, actor = specialist) =>
  transaction((client) => approveMatch(client, { proposalId, invoices, actor }));

const booksPass = async () => (await checkBooksNow()).every((check) => check.passed);

describe.skipIf(!process.env.TEST_DATABASE_URL)("the demo company", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("starts with balanced books and three payments to match", async () => {
    expect(await booksPass()).toBe(true);
    expect(await getQueue(getPool())).toMatchObject([
      { paymentId: PAYMENT, state: "needs a match", amount: alderFinch.payment.amount },
      { state: "needs a match" },
      { state: "needs a match" },
    ]);
  });

  it("is the same after each reset", async () => {
    const first = await listEntries(getPool(), { limit: 500 });
    await transaction((client) => resetCompany(client));
    expect(await listEntries(getPool(), { limit: 500 })).toEqual(first);
  });

  it("posts the approved match, and the books still agree", async () => {
    const result = await approve(await propose());
    expect(result).toEqual({ ok: true, entryNumber: expect.stringMatching(/^JE-\d+$/) });
    const [entry] = await listEntries(getPool());
    expect(entry?.lines.map((l) => [l.account, l.debit, l.credit, l.note])).toEqual([
      ["unapplied", 1_842_000, 0, PAYMENT],
      ["receivable", 0, 820_000, "INV-1042"],
      ["receivable", 0, 614_000, "INV-1051"],
      ["receivable", 0, 408_000, "INV-1058"],
    ]);
    expect((await getQueue(getPool())).map((item) => item.paymentId)).not.toContain(PAYMENT);
    expect(await booksPass()).toBe(true);
    expect(await getActivity(getPool())).toMatchObject([
      { visitorNumber: 12, action: "approved a payment match" },
      { visitorNumber: 12, action: "asked the cash matching agent" },
    ]);
  });

  it("lets the reviewer select the other set, and no set outside the proposal", async () => {
    const id = await propose();
    expect(await approve(id, ["INV-1042"])).toMatchObject({ ok: false });
    expect(await approve(id, ["INV-1042", "INV-1063"])).toMatchObject({ ok: true });
  });

  it("accepts only the first of two approvals at the same time", async () => {
    const id = await propose();
    const results = await Promise.all([approve(id), approve(id)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({
      reason: expect.stringContaining("Someone else decided this first"),
    });
    expect(await booksPass()).toBe(true);
  });

  it("refuses an approval if the invoices changed after the proposal", async () => {
    const id = await propose();
    await transaction((client) =>
      issueServiceInvoice(client, {
        number: "INV-1064",
        customerId: 1,
        issued: "2026-08-12",
        due: "2026-09-11",
        amount: 5000,
      }),
    );
    expect(await approve(id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("changed"),
    });
  });

  it("refuses every role except the billing specialist", async () => {
    const id = await propose();
    for (const role of ["account_owner", "controller", "cfo", "auditor"] as const) {
      const actor = { visitorNumber: 3, role };
      expect(await approve(id, OLDEST, actor)).toMatchObject({ ok: false });
      const rejected = await transaction((client) =>
        rejectMatch(client, { proposalId: id, actor }),
      );
      expect(rejected).toMatchObject({ ok: false });
    }
  });

  it("can ask again after a rejection, but not while a proposal waits", async () => {
    const id = await propose();
    expect(await requestMatch(PAYMENT, user)).toMatchObject({ ok: false });
    await transaction((client) => rejectMatch(client, { proposalId: id, actor: specialist }));
    expect(await approve(id)).toMatchObject({ ok: false });
    expect(await approve(await propose())).toMatchObject({ ok: true });
  });

  it("starts only one run when two people ask at the same time", async () => {
    // Repeats, because the order of the two requests changes from one time to the next.
    for (let i = 0; i < 25; i++) {
      const results = await Promise.all(
        Array.from({ length: 4 }, () => requestMatch(PAYMENT, user)),
      );
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      await getPool().query("update company.proposals set status = 'rejected'");
    }
  });

  it("has a database that refuses bad entries by itself", async () => {
    const insertEntry = (client: PoolClient, date: string) =>
      client.query(
        `insert into company.entries (number, date, description, source_type, source_id)
         values ('JE-X', $1, 'Bad', 'test', '1') returning id`,
        [date],
      );
    const unbalanced = transaction(async (client) => {
      const { rows } = await insertEntry(client, "2026-08-12");
      await client.query(
        `insert into company.entry_lines values ($1, 1, 'cash', 100, 0), ($1, 2, 'deferred', 0, 99)`,
        [rows[0].id],
      );
    });
    await expect(unbalanced).rejects.toThrow("does not balance");
    await expect(transaction((c) => insertEntry(c, "2026-08-12"))).rejects.toThrow("not balance");
    await expect(transaction((c) => insertEntry(c, "2027-01-01"))).rejects.toThrow("not open");
    for (const change of [
      "update company.entry_lines set debit = debit + 1 where debit > 0",
      "delete from company.entries",
      "update company.audit_events set action = 'x'",
    ]) {
      if (change.includes("audit")) await propose();
      await expect(getPool().query(change)).rejects.toThrow("cannot be changed");
    }
  });

  it("leaves no gap in the entry numbers after a failed post", async () => {
    const entry = {
      date: "2026-08-12",
      description: "Test",
      lines: [debit("badDebt", 100), credit("allowance", 100)],
    };
    const [last] = await listEntries(getPool(), { limit: 1 });
    const failed = transaction(async (client) => {
      await postEntry(client, entry, { type: "test", id: "1" });
      throw new Error("Stop");
    });
    await expect(failed).rejects.toThrow("Stop");
    const posted = await transaction((c) => postEntry(c, entry, { type: "test", id: "1" }));
    expect(posted.number).toBe(`JE-${Number(last?.number.slice(3)) + 1}`);
    expect(await booksPass()).toBe(true);
  });
});
