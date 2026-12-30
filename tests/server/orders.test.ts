import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, type IsoDate } from "@/core/dates";
import type { Vendor } from "@/crm/order";
import type { Actor } from "@/server/cash";
import { checkBooksNow } from "@/server/checks";
import {
  changeConnection,
  getConnection,
  getMapping,
  readOrders,
  salesforceAddress,
  saveMapping,
  saveOrders,
  usesRealAccount,
} from "@/server/crm";
import { getPool, transaction } from "@/server/db";
import {
  decideOrder,
  decideTwin,
  listExceptions,
  listOrders,
  requestReading,
  type SavedOrder,
} from "@/server/orders";
import type { Role } from "@/server/roles";
import { runDay } from "@/server/simulator";
import { restoreStart, saveStart } from "./start";

const as = (role: Role): Actor => ({ visitorNumber: 12, role });
const one = async (sql: string, values: unknown[] = []) =>
  (await getPool().query(sql, values)).rows[0];
const failed = async () => (await checkBooksNow()).filter((check) => !check.passed);
async function bring(vendor: Vendor = "salesforce") {
  const { mapping, version } = await getMapping(getPool(), vendor);
  const sources = await readOrders(vendor, mapping);
  return transaction((client) =>
    saveOrders(client, { vendor, version, sources, actor: as("billing_specialist") }),
  );
}
const connect = (vendor: Vendor, isOn = true, role: Role = "controller") =>
  transaction((client) => changeConnection(client, { vendor, isOn, actor: as(role) }));
async function find(customer: string, vendor: Vendor = "salesforce"): Promise<SavedOrder> {
  const order = (await listOrders(getPool())).find(
    (o) => o.vendor === vendor && Object.values(o.source.header).includes(customer),
  );
  if (!order) throw new Error(`No order for ${customer}.`);
  return order;
}
const read = (id: string) => requestReading(id, { id: "user", actor: as("billing_specialist") });
const decide = (id: string, role: Role, approve = true) =>
  transaction((client) => decideOrder(client, { id, approve, actor: as(role) }));
const runTo = (day: IsoDate) =>
  transaction(async (client) => {
    let today = (await client.query("select today from company.clock")).rows[0].today as IsoDate;
    while (today < day) {
      today = addDays(today, 1);
      await runDay(client, today);
    }
  });

describe.skipIf(!process.env.TEST_DATABASE_URL)("orders from a CRM", () => {
  beforeAll(saveStart, 30_000);
  beforeEach(restoreStart);
  afterAll(() => getPool().end());

  it("imports each order once and stops the one with an unknown product", async () => {
    expect(await bring()).toEqual({ ok: true, added: 4, stopped: 1, known: 0 });
    expect(await bring()).toEqual({ ok: true, added: 0, stopped: 1, known: 4 });
    const stopped = await find("Thistledown Travel");
    expect(stopped).toMatchObject({ status: "stopped", order: null });
    expect(stopped.problems.join()).toMatch(/not in the value table/);
    expect((await one("select count(*)::int as n from company.orders")).n).toBe(5);
  });

  it("imports the stopped order after the controller adds its product", async () => {
    await bring();
    const { mapping, version } = await getMapping(getPool(), "salesforce");
    const input = {
      vendor: "salesforce" as const,
      version,
      ...mapping,
      products: { ...mapping.products, "01t5g000003SUPPAA2": "support" as const },
    } as Omit<Parameters<typeof saveMapping>[1], "actor">;
    const save = (role: Role, change = {}) =>
      transaction((client) => saveMapping(client, { ...input, ...change, actor: as(role) }));
    expect((await save("billing_specialist")).ok).toBe(false);
    expect((await save("controller", { rows: input.rows.slice(1) })).ok).toBe(false);
    expect(
      await save("controller", { rows: input.rows.map((row) => ({ ...row, ours: null })) }),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/not filled/) });
    expect(await save("controller")).toEqual({ ok: true });
    expect((await save("controller")).ok).toBe(false);
    expect(await bring()).toMatchObject({ added: 1, stopped: 0, known: 4 });
    expect(await find("Thistledown Travel")).toMatchObject({ status: "new", mappingVersion: 2 });
    expect((await find("Larchwood Libraries")).mappingVersion).toBe(1);
  });

  it("changes the CRM, keeps the imported orders and marks the same sale", async () => {
    await bring();
    expect((await connect("hubspot", true, "billing_specialist")).ok).toBe(false);
    await connect("salesforce", false);
    expect((await bring()).ok).toBe(false);
    await connect("hubspot");
    expect(await getConnection(getPool())).toEqual({ vendor: "hubspot", isOn: true });
    expect((await bring("salesforce")).ok).toBe(false);
    expect(await bring("hubspot")).toMatchObject({ added: 4, stopped: 1 });
    const [first, second] = [
      await find("Larchwood Libraries"),
      await find("Larchwood Libraries", "hubspot"),
    ];
    expect(first.looksLike).toBeNull();
    expect(second.looksLike).toBe("an order from salesforce");
    expect(second.order).toEqual(first.order);

    const settle = (isSame: boolean, role: Role) =>
      transaction((client) => decideTwin(client, { id: second.id, isSame, actor: as(role) }));
    expect((await settle(true, "controller")).ok).toBe(false);
    expect((await settle(true, "billing_specialist")).ok).toBe(true);
    expect((await settle(true, "billing_specialist")).ok).toBe(false);
    expect((await find("Larchwood Libraries", "hubspot")).status).toBe("rejected");
  });

  it("does not let an order that is billed already become a second contract", async () => {
    await bring();
    const order = await find("Brightwater Clinics");
    expect(order.looksLike).toBe("contract C-0317");
    await read(order.id);
    for (const role of ["billing_specialist", "controller", "cfo"] as const) {
      expect((await decide(order.id, role)).ok).toBe(false);
    }
  });

  it("needs a reading and the right role, then makes a contract that bills", async () => {
    await bring();
    const { id } = await find("Larchwood Libraries");
    expect((await decide(id, "billing_specialist")).ok).toBe(false);
    expect(await read(id)).toEqual({ ok: true });
    expect((await read(id)).ok).toBe(false);
    expect((await decide(id, "controller")).ok).toBe(false);
    const result = await decide(id, "billing_specialist");
    expect(result).toEqual({ ok: true, contractId: "C-0401" });
    expect((await decide(id, "billing_specialist")).ok).toBe(false);
    expect(await failed()).toEqual([]);
    await runTo("2026-09-01");
    const invoice = await one(
      "select amount from company.invoices where contract_id = 'C-0401' and billing_date = '2026-09-01'",
    );
    expect(invoice.amount).toBe(360_000);
    expect(await failed()).toEqual([]);
  });

  it("uses the contract's terms and logs who accepted each exception", async () => {
    await bring();
    const { id } = await find("Harrow Vale Hospitals");
    await read(id);
    expect((await decide(id, "billing_specialist")).ok).toBe(false);
    expect((await decide(id, "controller")).ok).toBe(true);
    const { document } = await one("select document from company.contracts where id = 'C-0401'");
    expect(document.netDays).toBe(60);
    const logged = (await listExceptions(getPool())).filter((x) => x.contractId === "C-0401");
    expect(logged.map((x) => x.type)).toEqual(
      expect.arrayContaining(["Payment terms", "Free period"]),
    );
    expect(logged.every((x) => x.approvedRole === "controller" && x.approvedBy === 12)).toBe(true);
    expect(await failed()).toEqual([]);
  });

  it("sends a contract with a deep discount to the CFO, who can reject it", async () => {
    await bring();
    const { id } = await find("Copperfin Robotics");
    await read(id);
    expect((await decide(id, "controller", false)).ok).toBe(false);
    expect(await decide(id, "cfo", false)).toEqual({ ok: true });
    expect(await find("Copperfin Robotics")).toMatchObject({ status: "rejected" });
    expect(
      (await one("select count(*)::int as n from company.contracts where id > 'C-0400'")).n,
    ).toBe(0);
  });

  it("bills the past dates of a contract that is confirmed late", async () => {
    await bring();
    await runTo("2026-11-15");
    for (const [customer, role] of [
      ["Larchwood Libraries", "billing_specialist"],
      ["Harrow Vale Hospitals", "controller"],
      ["Copperfin Robotics", "cfo"],
    ] as const) {
      const { id } = await find(customer);
      await read(id);
      expect((await decide(id, role)).ok).toBe(true);
      expect(await failed()).toEqual([]);
    }
    const { rows } = await getPool().query(
      "select billing_date, issued, amount from company.invoices where contract_id = 'C-0401' order by 1",
    );
    expect(rows.map((row) => row.billing_date)).toEqual(["2026-09-01", "2026-10-01", "2026-11-01"]);
    expect(rows.every((row) => row.issued === "2026-11-15" && row.amount === 360_000)).toBe(true);
    await runTo("2026-12-31");
    expect(await failed()).toEqual([]);
  }, 60_000);

  it("saves the example reading as an example", async () => {
    await bring();
    const { id } = await find("Larchwood Libraries");
    await read(id);
    expect(
      await one(
        "select status, is_example, payment_id from company.agent_runs where order_id = $1",
        [id],
      ),
    ).toEqual({ status: "proposed", is_example: true, payment_id: null });
  });
});

describe("a real CRM account", () => {
  it("needs a list of the people who can sign in", () => {
    vi.stubEnv("ALLOWED_EMAILS", "");
    expect(usesRealAccount(undefined)).toBe(false);
    expect(usesRealAccount("samples")).toBe(false);
    expect(() => usesRealAccount("account")).toThrow(/ALLOWED_EMAILS/);
    expect(() => usesRealAccount("live")).toThrow();
    vi.stubEnv("ALLOWED_EMAILS", "owner@example.com");
    expect(usesRealAccount("account")).toBe(true);
    vi.unstubAllEnvs();
  });

  it("sends the secret only to Salesforce", () => {
    expect(salesforceAddress("https://example.my.salesforce.com/")).toBe(
      "https://example.my.salesforce.com",
    );
    for (const text of [
      undefined,
      "http://example.my.salesforce.com",
      "https://salesforce.com.example.com",
      "https://example.com/.salesforce.com",
      "https://a@evil.example/?.salesforce.com",
    ]) {
      expect(() => salesforceAddress(text)).toThrow(/SALESFORCE_ADDRESS/);
    }
  });

  it("signs in to Salesforce, reads orders, and keeps the secret out of errors", async () => {
    vi.stubEnv("CRM_DATA", "account");
    vi.stubEnv("ALLOWED_EMAILS", "owner@example.com");
    vi.stubEnv("SALESFORCE_ADDRESS", "https://example.my.salesforce.com");
    vi.stubEnv("SALESFORCE_CLIENT_ID", "id");
    const secrets = await import("@/server/secrets");
    vi.spyOn(secrets, "requireSecret").mockReturnValue("test-secret");
    const calls: { url: string; init: RequestInit }[] = [];
    let refuses = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (refuses) return new Response("bad test-secret", { status: 401 });
      if (url.endsWith("/token")) {
        return Response.json({
          access_token: "token",
          instance_url: "https://example.my.salesforce.com",
        });
      }
      if (url.includes("/describe")) return Response.json({ fields: [] });
      return Response.json({ done: true, totalSize: 0, records: [] });
    });
    const { DEFAULT_MAPPINGS } = await import("@/crm/mapping");
    expect(await readOrders("salesforce", DEFAULT_MAPPINGS.salesforce)).toEqual([]);
    expect(String(calls[0]?.init.body)).toContain("grant_type=client_credentials");
    expect(
      calls
        .slice(1)
        .every(({ url }) => url.startsWith("https://example.my.salesforce.com/services/data/")),
    ).toBe(true);
    refuses = true;
    await expect(readOrders("salesforce", DEFAULT_MAPPINGS.salesforce)).rejects.toThrow(
      "The CRM refused a request with status 401.",
    );
    expect(calls.every(({ url }) => !url.includes("test-secret"))).toBe(true);

    calls.length = 0;
    await expect(readOrders("hubspot", DEFAULT_MAPPINGS.hubspot)).rejects.toThrow(/status 401/);
    expect(calls[0]?.url).toMatch(/^https:\/\/api\.hubapi\.com\//);
    expect(calls[0]?.init.headers).toMatchObject({ authorization: "Bearer test-secret" });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
});
