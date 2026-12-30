import { generateKeyPairSync, verify } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Call, type CopyEntry, RefusedEntry } from "@/accounting/books";
import { netsuite } from "@/accounting/netsuite";
import { quickbooks } from "@/accounting/quickbooks";
import {
  defaultAccounts,
  type SampleStore,
  sampleNetsuite,
  sampleQuickbooks,
} from "@/accounting/samples";
import { runCloseAssistant } from "@/agents/close-assistant";
import { describeMovement, findMovements, type Movement } from "@/core/close";
import { dollars } from "@/core/money";
import { netsuiteAccount, netsuiteAssertion, usesRealBooks } from "@/server/books";
import * as secrets from "@/server/secrets";

const entry: CopyEntry = {
  key: "Rabc-E1",
  number: "JE-1001",
  date: "2026-07-31",
  description: "Issue INV-2280",
  party: { kind: "customer", key: "Rabc-C1", name: "O'Hara \\ Sons" },
  lines: [
    { account: "receivable", debit: 1046710, credit: 0, note: null },
    { account: "deferred", debit: 0, credit: 1046710, note: "Billed early" },
  ],
};

function memoryStore(): SampleStore & { size: () => number } {
  const records = new Map<string, string>();
  return {
    size: () => records.size,
    find: async (kind, key) => records.get(`${kind} ${key}`) ?? null,
    async add(kind, key) {
      const id = records.get(`${kind} ${key}`) ?? String(records.size + 1);
      records.set(`${kind} ${key}`, id);
      return id;
    },
  };
}

/** Saves each request on its way to a sample package. */
function watch(call: Call) {
  const requests: { method: string; path: string; body?: object }[] = [];
  const watched: Call = (method, path, body) => {
    requests.push({ method, path, body });
    return call(method, path, body);
  };
  return { call: watched, requests };
}

describe("the copy to an accounting package", () => {
  it("writes an entry in the form of QuickBooks and finds the customer once", async () => {
    const store = memoryStore();
    const { call, requests } = watch(sampleQuickbooks(store));
    const books = quickbooks(call, "123");
    const mapping = defaultAccounts("quickbooks");
    const id = await books.send(entry, mapping);
    expect(await books.send(entry, mapping)).toBe(id);
    expect(await quickbooks(call, "123").send(entry, mapping)).toBe(id);
    expect(store.size()).toBe(2);
    const sent = requests.find((request) => request.path.includes("/journalentry"));
    expect(sent?.path).toBe("/v3/company/123/journalentry?minorversion=75&requestid=Rabc-E1");
    expect(sent?.body).toMatchObject({
      DocNumber: "JE-1001",
      TxnDate: "2026-07-31",
      Line: [
        {
          Amount: 10467.1,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Debit",
            AccountRef: { value: mapping.accounts.receivable },
            Entity: { Type: "Customer" },
          },
        },
        { JournalEntryLineDetail: { PostingType: "Credit" } },
      ],
    });
    // A quote in a name must not end the text in the query.
    expect(decodeURIComponent(requests[0]?.path ?? "")).toContain(
      String.raw`DisplayName = 'O\'Hara \\ Sons'`,
    );
  });

  it("names the supplier on a bill, because both packages need one", async () => {
    const bill: CopyEntry = {
      ...entry,
      key: "Rabc-E2",
      party: { kind: "vendor", key: "Rabc-V1", name: "Bramley Offices" },
      lines: [
        { account: "received", debit: 950_000, credit: 0, note: null },
        { account: "payable", debit: 0, credit: 950_000, note: null },
      ],
    };
    const qb = watch(sampleQuickbooks(memoryStore()));
    await quickbooks(qb.call, "123").send(bill, defaultAccounts("quickbooks"));
    expect(decodeURIComponent(qb.requests[0]?.path ?? "")).toContain("from Vendor where");
    expect(qb.requests.at(-1)?.body).toMatchObject({
      Line: [{}, { JournalEntryLineDetail: { Entity: { Type: "Vendor" } } }],
    });
    await expect(
      quickbooks(qb.call, "123").send({ ...bill, party: null }, defaultAccounts("quickbooks")),
    ).rejects.toThrow(/you must choose a vendor/);
    const ns = watch(sampleNetsuite(memoryStore()));
    await netsuite(ns.call).send(bill, defaultAccounts("netsuite"));
    expect(ns.requests[1]).toMatchObject({
      path: "/services/rest/record/v1/vendor",
      body: { companyName: "Bramley Offices" },
    });
  });

  it("gives the words of QuickBooks when it refuses an entry", async () => {
    const books = quickbooks(sampleQuickbooks(memoryStore()), "123");
    await expect(
      books.send({ ...entry, party: null }, defaultAccounts("quickbooks")),
    ).rejects.toThrow(/you must choose a customer/);
    await expect(books.send(entry, { accounts: {}, subsidiary: null })).rejects.toThrow(
      RefusedEntry,
    );
  });

  it("writes an entry in the form of NetSuite and looks for it before it sends", async () => {
    const store = memoryStore();
    const { call, requests } = watch(sampleNetsuite(store));
    const mapping = defaultAccounts("netsuite");
    const id = await netsuite(call).send(entry, mapping);
    expect(await netsuite(call).send(entry, mapping)).toBe(id);
    expect(store.size()).toBe(2);
    const posts = requests.filter((request) => request.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toMatchObject({
      externalId: "Rabc-E1",
      subsidiary: { id: "1" },
      tranDate: "2026-07-31",
      line: {
        items: [
          { account: { id: mapping.accounts.receivable }, debit: 10467.1, entity: { id: "1" } },
          { account: { id: mapping.accounts.deferred }, credit: 10467.1 },
        ],
      },
    });
  });

  it("stops on a failure that is not about the entry", async () => {
    const down: Call = async () => ({ status: 503, location: null, body: null });
    const failure = quickbooks(down, "1").send(entry, defaultAccounts("quickbooks"));
    await expect(failure).rejects.toThrow("QuickBooks replied with status 503.");
    await expect(failure).rejects.not.toBeInstanceOf(RefusedEntry);
    await expect(netsuite(down).send(entry, defaultAccounts("netsuite"))).rejects.toThrow(/503/);
  });
});

describe("a real accounting package", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("must be a test account in a private copy", () => {
    vi.stubEnv("ALLOWED_EMAILS", "");
    expect(() => usesRealBooks("account")).toThrow(/ALLOWED_EMAILS/);
    for (const text of ["TSTDRV1234567", "TD1234567", "1234567_SB1"]) {
      expect(netsuiteAccount(text)).toBe(text);
    }
    for (const text of [undefined, "", "1234567", "TD1.example.com/", "x_SB1"]) {
      expect(() => netsuiteAccount(text)).toThrow(/sandbox/);
    }
  });

  it.each([
    ["rsa", "PS256"],
    ["ec", "ES256"],
  ] as const)("signs the request to NetSuite with an %s key", (kind, alg) => {
    const { privateKey, publicKey } =
      kind === "rsa"
        ? generateKeyPairSync("rsa", { modulusLength: 3072 })
        : generateKeyPairSync("ec", { namedCurve: "P-256" });
    const token = netsuiteAssertion({
      key: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      certificate: "cert",
      client: "client",
      address: "https://td1.suitetalk.api.netsuite.com/token",
      now: 1_800_000_000,
    });
    const [header = "", payload = "", signature = ""] = token.split(".");
    const read = (text: string) => JSON.parse(Buffer.from(text, "base64url").toString());
    expect(read(header)).toEqual({ typ: "JWT", alg, kid: "cert" });
    expect(read(payload)).toMatchObject({
      iss: "client",
      scope: "rest_webservices",
      aud: "https://td1.suitetalk.api.netsuite.com/token",
      exp: 1_800_000_300,
    });
    const isRight = verify(
      "sha256",
      Buffer.from(`${header}.${payload}`),
      kind === "rsa"
        ? { key: publicKey, padding: 6, saltLength: 32 }
        : { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
    expect(isRight).toBe(true);
  });

  it("refuses a new secret that could change the Keychain command", () => {
    expect(() => secrets.replaceSecret("QUICKBOOKS_REFRESH_TOKEN", "a\nb")).toThrow(/not safe/);
    expect(() => secrets.replaceSecret("QUICKBOOKS_REFRESH_TOKEN", "a -s other")).toThrow();
  });
});

const movement: Movement = {
  account: "serviceRevenue",
  before: dollars(8200),
  after: dollars(10_220),
  percent: 25,
  drivers: [{ label: "Alder Finch Freight", change: dollars(2020) }],
};

describe("the large movements", () => {
  it("need both limits, and the largest causes come first", () => {
    const drivers = [
      { label: "A", change: 100 },
      { label: "B", change: -90_000 },
      { label: "C", change: 0 },
    ];
    const at = (before: number, after: number) =>
      findMovements([{ account: "cash", before, after, drivers }]);
    expect(at(1_000_000, 1_099_000)).toEqual([]);
    expect(at(100_000, 190_000)).toEqual([]);
    expect(at(0, 100_000)[0]?.percent).toBeNull();
    expect(at(1_000_000, 1_100_000)[0]?.drivers.map((driver) => driver.label)).toEqual(["B", "A"]);
    expect(describeMovement(movement)).toBe(
      "Service revenue rose by $2,020 (25%), from $8,200 to $10,220. Largest cause: Alder Finch Freight, up $2,020.",
    );
  });

  it("are explained by the agent only with numbers from the ledger", async () => {
    const texts = [
      "Service revenue grew by $2,500.",
      "Service revenue rose 25% to $10,220. Alder Finch Freight accounts for all of it.",
    ];
    const requests: Anthropic.MessageCreateParams[] = [];
    const create = async (request: Anthropic.MessageCreateParams) => {
      requests.push(structuredClone(request));
      const input = {
        explanations: [{ account: "serviceRevenue", text: texts[requests.length - 1] }],
      };
      return {
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "t", name: "record_explanations", input }],
        usage: { input_tokens: 100, output_tokens: 10 },
      };
    };
    const client = { messages: { create } } as unknown as Anthropic;
    const run = await runCloseAssistant(client, "claude-opus-5-6", [movement]);
    expect(run.explanations?.[0]?.text).toBe(texts[1]);
    expect(run.steps.map((step) => step.title)).toEqual([
      "Got the movements",
      "Refused the text",
      "Wrote the explanations",
      "Checked the numbers",
    ]);
    expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain("2500 is not in the facts");
  });
});
