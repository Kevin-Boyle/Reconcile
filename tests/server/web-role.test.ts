import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool } from "@/server/db";
import { migrate } from "@/server/migrate";
import { saveStart } from "./start";

const url = process.env.TEST_WEB_DATABASE_URL;

/** The web app connects with this role. A fault in the app must not get past these limits. */
describe.skipIf(!url)("the database role of the web app", () => {
  const web = new pg.Pool({ connectionString: url });
  beforeAll(async () => {
    await migrate();
    await saveStart();
  }, 30_000);
  afterAll(async () => {
    await web.end();
    await getPool().end();
  });

  it("can read the books", async () => {
    const { rows } = await web.query("select count(*)::int as count from company.entries");
    expect(rows[0].count).toBeGreaterThan(100);
  });

  it.each([
    "drop schema company cascade",
    "drop table company.entries",
    "alter table company.entries disable trigger user",
    "truncate company.audit_events",
    "update company.entry_lines set debit = 1",
    "delete from company.entries",
    "update company.invoices set amount = 1",
    "update company.payments set amount = 1",
    "delete from company.applications",
    "update company.contracts set document = '{}'",
    "update company.periods set month = '2020-01-01'",
    "delete from company.periods",
    "update company.bills set document = '{}'",
    "update company.vendors set bank = '6604'",
    "update company.vendor_orders set lines = '[]'",
    "delete from public.agent_usage",
    "create table public.mine (id int)",
    "create role mine",
  ])("cannot run: %s", async (statement) => {
    await expect(web.query(statement)).rejects.toThrow(/permission denied|must be owner/);
  });
});
