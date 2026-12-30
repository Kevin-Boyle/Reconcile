import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { z } from "zod";
import {
  type AccountMapping,
  BOOKS,
  type Books,
  type BooksVendor,
  type Call,
  type CopyEntry,
  isBooksVendor,
  RefusedEntry,
  type TheirAccount,
} from "@/accounting/books";
import { netsuite } from "@/accounting/netsuite";
import { quickbooks } from "@/accounting/quickbooks";
import {
  type SampleStore,
  sampleAccounts,
  sampleNetsuite,
  sampleQuickbooks,
} from "@/accounting/samples";
import { type IsoDate, monthEnd } from "@/core/dates";
import { ACCOUNTS, type AccountKey } from "@/core/ledger";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import { ENTRY_CUSTOMER, ENTRY_VENDOR, monthName } from "./close";
import { usesAccount } from "./config";
import { CONTROLLER_ONLY } from "./crm";
import { type Client, type Db, getPool, transaction } from "./db";
import { getSecret, replaceSecret, requireSecret } from "./secrets";

/** The setting BOOKS_DATA is "samples" for the shared demo and "account" for a private copy. */
export const usesRealBooks = (text?: string) => usesAccount("BOOKS_DATA", text);

async function request(address: string, init: RequestInit): Promise<Response> {
  return fetch(address, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
}

/** Gets an access token. The reply is never in an error, because it can hold a token. */
async function getToken<T>(address: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
  const reply = await request(address, { ...init, method: "POST" });
  if (!reply.ok) throw new Error(`The sign-in was refused with status ${reply.status}.`);
  return schema.parse(await reply.json());
}

const caller =
  (address: string, token: string, headers: Record<string, string> = {}): Call =>
  async (method, path, body) => {
    const reply = await request(`${address}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body && { "content-type": "application/json" }),
        ...headers,
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await reply.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // A page of HTML is not a reply that the code can use. The status says enough.
    }
    return { status: reply.status, location: reply.headers.get("location"), body: parsed };
  };

// The entries are invented, so they must never reach the books of a real company.
const QUICKBOOKS_SANDBOX = "https://sandbox-quickbooks.api.intuit.com";
const INTUIT_TOKENS = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";

/** Accepts only a test account of NetSuite. */
export function netsuiteAccount(text: string | undefined): string {
  if (!text || !/^(TSTDRV\d+|TD\d+|\d+[_-]SB\d+)$/i.test(text)) {
    throw new Error("NETSUITE_ACCOUNT must be a sandbox or a development account.");
  }
  return text;
}

async function openQuickbooks(): Promise<Books> {
  const realm = process.env.QUICKBOOKS_COMPANY ?? "";
  const id = process.env.QUICKBOOKS_CLIENT_ID;
  if (!/^\d{5,25}$/.test(realm) || !id) {
    throw new Error("Set QUICKBOOKS_COMPANY and QUICKBOOKS_CLIENT_ID.");
  }
  const old = requireSecret("QUICKBOOKS_REFRESH_TOKEN");
  const login = Buffer.from(`${id}:${requireSecret("QUICKBOOKS_CLIENT_SECRET")}`);
  const token = await getToken(
    INTUIT_TOKENS,
    {
      headers: { authorization: `Basic ${login.toString("base64")}`, accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: old }),
    },
    z.object({ access_token: z.string(), refresh_token: z.string() }),
  );
  // Intuit can give a new refresh token at any time, and then the old one stops.
  if (token.refresh_token !== old) replaceSecret("QUICKBOOKS_REFRESH_TOKEN", token.refresh_token);
  return quickbooks(caller(QUICKBOOKS_SANDBOX, token.access_token), realm);
}

const encode = (value: object | Buffer) =>
  (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString("base64url");

/** Signs the request for a token with the private key of the certificate. */
export function netsuiteAssertion(input: {
  key: string;
  certificate: string;
  client: string;
  address: string;
  now: number;
}): string {
  const key = createPrivateKey({
    key: Buffer.from(input.key, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const isCurve = key.asymmetricKeyType === "ec";
  const header = { typ: "JWT", alg: isCurve ? "ES256" : "PS256", kid: input.certificate };
  const payload = {
    iss: input.client,
    scope: "rest_webservices",
    aud: input.address,
    iat: input.now,
    exp: input.now + 300,
    jti: randomUUID(),
  };
  const text = `${encode(header)}.${encode(payload)}`;
  const signature = sign(
    "sha256",
    Buffer.from(text),
    // The JWT standard needs these forms. 6 is the PSS padding, with a salt as long as the hash.
    isCurve ? { key, dsaEncoding: "ieee-p1363" } : { key, padding: 6, saltLength: 32 },
  );
  return `${text}.${encode(signature)}`;
}

async function openNetsuite(): Promise<Books> {
  const account = netsuiteAccount(process.env.NETSUITE_ACCOUNT);
  const { NETSUITE_CERTIFICATE_ID: certificate, NETSUITE_CLIENT_ID: client } = process.env;
  if (!certificate || !client) {
    throw new Error("Set NETSUITE_CLIENT_ID and NETSUITE_CERTIFICATE_ID.");
  }
  const host = account.toLowerCase().replace("_", "-");
  const address = `https://${host}.suitetalk.api.netsuite.com`;
  const tokens = `${address}/services/rest/auth/oauth2/v1/token`;
  const assertion = netsuiteAssertion({
    key: requireSecret("NETSUITE_PRIVATE_KEY"),
    certificate,
    client,
    address: tokens,
    now: Math.floor(Date.now() / 1000),
  });
  const token = await getToken(
    tokens,
    {
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: assertion,
      }),
    },
    z.object({ access_token: z.string() }),
  );
  return netsuite(caller(address, token.access_token, { prefer: "transient" }));
}

/** Keeps the records of the sample package in the database, apart from the ledger. */
const sampleStore = (vendor: BooksVendor): SampleStore => {
  const find = async (kind: string, key: string): Promise<string | null> => {
    const { rows } = await getPool().query(
      "select id from company.sample_books where vendor = $1 and kind = $2 and key = $3",
      [vendor, kind, key],
    );
    return rows[0] ? String(rows[0].id) : null;
  };
  return {
    find,
    async add(kind, key, document) {
      const { rows } = await getPool().query(
        `insert into company.sample_books (vendor, kind, key, document) values ($1, $2, $3, $4)
         on conflict do nothing returning id`,
        [vendor, kind, key, JSON.stringify(document)],
      );
      const id = rows[0] ? String(rows[0].id) : await find(kind, key);
      if (!id) throw new Error("The sample record was not saved.");
      return id;
    },
  };
};

async function openBooks(vendor: BooksVendor): Promise<Books> {
  if (usesRealBooks()) return vendor === "quickbooks" ? openQuickbooks() : openNetsuite();
  const store = sampleStore(vendor);
  return vendor === "quickbooks"
    ? quickbooks(sampleQuickbooks(store), "1000000")
    : netsuite(sampleNetsuite(store));
}

export const hasBooksCredentials = (vendor: BooksVendor) =>
  vendor === "quickbooks"
    ? Boolean(getSecret("QUICKBOOKS_CLIENT_SECRET") && getSecret("QUICKBOOKS_REFRESH_TOKEN"))
    : Boolean(getSecret("NETSUITE_PRIVATE_KEY"));

/** Lists the accounts of the package. A real account is asked each time. */
export async function listTheirAccounts(vendor: BooksVendor): Promise<TheirAccount[]> {
  if (!usesRealBooks()) return sampleAccounts(vendor);
  return (await openBooks(vendor)).listAccounts();
}

export interface BooksConnection {
  vendor: BooksVendor;
  isOn: boolean;
}

export async function getBooksConnection(db: Db): Promise<BooksConnection> {
  const { rows } = await db.query(
    `select vendor, is_on as "isOn" from company.connections where slot = 'books'`,
  );
  return rows[0];
}

export async function changeBooks(
  client: Client,
  input: BooksConnection & { actor: Actor },
): Promise<DecisionResult> {
  const { actor, isOn, vendor } = input;
  if (actor.role !== "controller") return { ok: false, reason: CONTROLLER_ONLY };
  await lockCompany(client);
  await client.query(
    "update company.connections set vendor = $1, is_on = $2 where slot = 'books'",
    [vendor, isOn],
  );
  await recordAudit(client, {
    actor,
    action: isOn ? "connected an accounting package" : "switched an accounting package off",
    subject: BOOKS[vendor],
  });
  return { ok: true };
}

export async function getAccountMapping(
  db: Db,
  vendor: BooksVendor,
): Promise<{ version: number; mapping: AccountMapping }> {
  const { rows } = await db.query(
    `select version, document as mapping from company.mappings
     where vendor = $1 order by version desc limit 1`,
    [vendor],
  );
  return rows[0];
}

const accountKeys = Object.keys(ACCOUNTS) as [AccountKey, ...AccountKey[]];

export const accountMappingInput = z.object({
  vendor: z.string().refine(isBooksVendor),
  version: z.int(),
  accounts: z.partialRecord(z.enum(accountKeys), z.string().max(40)),
});

export async function saveAccountMapping(
  client: Client,
  input: z.infer<typeof accountMappingInput> & { known: readonly TheirAccount[]; actor: Actor },
): Promise<DecisionResult> {
  const { accounts, actor, known, vendor, version } = input;
  if (actor.role !== "controller") return { ok: false, reason: CONTROLLER_ONLY };
  await lockCompany(client);
  const current = await getAccountMapping(client, vendor);
  if (current.version !== version) {
    return { ok: false, reason: "Someone else changed this mapping. Load the page again." };
  }
  const ids = new Set(known.map((account) => account.id));
  if (Object.values(accounts).some((id) => !ids.has(id))) {
    return { ok: false, reason: `Choose an account that ${BOOKS[vendor]} has.` };
  }
  await client.query("insert into company.mappings values ($1, $2, $3, $4)", [
    vendor,
    version + 1,
    JSON.stringify({ ...current.mapping, accounts }),
    actor.visitorNumber,
  ]);
  await recordAudit(client, {
    actor,
    action: "changed an account mapping",
    subject: `${BOOKS[vendor]}, version ${version + 1}`,
  });
  return { ok: true };
}

/** Gives the entries of a month in the form that a package needs. */
async function listCopyEntries(db: Db, month: IsoDate): Promise<(CopyEntry & { id: number })[]> {
  // Entry numbers come back after a reset, so the key also names the time of the reset.
  const { rows } = await db.query(
    `select e.id, e.number, e.date, e.description,
       (select extract(epoch from started_at)::bigint from company.clock) as run,
       (select json_build_object('id', c.id, 'name', c.name) from company.customers c
                where c.id = e.customer_id) as customer,
       (select json_build_object('id', v.id, 'name', v.name) from company.vendors v
        where v.id = e.vendor_id) as vendor,
       (select json_agg(json_build_object('account', l.account, 'debit', l.debit,
          'credit', l.credit, 'note', l.note) order by l.line_number)
        from company.entry_lines l where l.entry_id = e.id) as lines
     from (select e.*, ${ENTRY_CUSTOMER} as customer_id, ${ENTRY_VENDOR} as vendor_id
           from company.entries e where e.date between $1 and $2) e order by e.id`,
    [month, monthEnd(month)],
  );
  return rows.map(({ customer, run, vendor, ...entry }) => {
    const start = `R${run.toString(36)}`;
    const party = customer
      ? { kind: "customer", key: `${start}-C${customer.id}`, name: customer.name }
      : vendor && { kind: "vendor", key: `${start}-V${vendor.id}`, name: vendor.name };
    return { ...entry, key: `${start}-E${entry.id}`, party };
  });
}

export interface CopyState {
  vendor: BooksVendor;
  isOn: boolean;
  entries: number;
  copied: number;
  refused: { number: string; entryId: number; problem: string }[];
  /** How many entries of the month the sample package holds. Null for a real account. */
  atVendor: number | null;
}

export async function getCopyState(db: Db, month: IsoDate): Promise<CopyState> {
  const { isOn, vendor } = await getBooksConnection(db);
  const { rows } = await db.query(
    `select count(*)::int as entries, count(c.their_id)::int as copied,
       coalesce(json_agg(json_build_object('number', e.number, 'entryId', e.id,
         'problem', c.problem) order by e.id) filter (where c.problem is not null), '[]') as refused,
       (select count(*)::int from company.sample_books
        where vendor = $3 and kind = 'entry'
          and coalesce(document ->> 'TxnDate', document ->> 'tranDate') between $1::text and $2::text)
         as "atVendor"
     from company.entries e
     left join company.ledger_copies c on c.entry_id = e.id and c.vendor = $3
     where e.date between $1::text::date and $2::text::date`,
    [month, monthEnd(month), vendor],
  );
  return { vendor, isOn, ...rows[0], ...(usesRealBooks() && { atVendor: null }) };
}

export type CopyResult =
  { ok: true; added: number; known: number; refused: number } | { ok: false; reason: string };

/** The package gets this many entries at the same time. */
const AT_ONCE = 4;

/**
 * Sends each entry of a locked month to the accounting package. A repeat sends the same
 * keys, so an entry whose reply was lost is found there and not made again.
 */
export async function copyMonth(input: { month: IsoDate; actor: Actor }): Promise<CopyResult> {
  const { actor, month } = input;
  if (actor.role !== "controller" && actor.role !== "cfo") {
    return { ok: false, reason: "The controller or the CFO can send the copy." };
  }
  const pool = getPool();
  const { rows } = await pool.query(
    "select 1 from company.periods where month = $1 and status = 'locked'",
    [month],
  );
  if (rows.length === 0) return { ok: false, reason: "Sign off the month first." };
  const { isOn, vendor } = await getBooksConnection(pool);
  if (!isOn)
    return { ok: false, reason: "The accounting package is off. A controller can switch it on." };
  const { mapping } = await getAccountMapping(pool, vendor);
  const today = await getToday(pool);
  const entries = await listCopyEntries(pool, month);
  const before = await pool.query(
    "select entry_id from company.ledger_copies where vendor = $1 and their_id is not null",
    [vendor],
  );
  const known = new Set(before.rows.map((row) => row.entry_id as number));
  const result = { ok: true as const, added: 0, known: 0, refused: 0 };
  const save = (entryId: number, theirId: string | null, problem: string | null) =>
    pool.query(
      `insert into company.ledger_copies values ($1, $2, $3, $4, $5)
       on conflict (vendor, entry_id) do update set their_id = $3, problem = $4, sent = $5
         where ledger_copies.their_id is null`,
      [vendor, entryId, theirId, problem, today],
    );
  try {
    const books = await openBooks(vendor);
    const waiting = [...entries];
    const work = async () => {
      for (let entry = waiting.shift(); entry; entry = waiting.shift()) {
        try {
          const { id, ...copy } = entry;
          await save(id, await books.send(copy, mapping), null);
          if (known.has(id)) result.known++;
          else result.added++;
        } catch (error) {
          if (!(error instanceof RefusedEntry)) {
            // The others stop too. A later try sends all of them again.
            waiting.length = 0;
            throw error;
          }
          await save(entry.id, null, error.message);
          result.refused++;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  } catch (error) {
    console.error("The copy of the ledger stopped.", error);
    return {
      ok: false,
      reason: `${BOOKS[vendor]} stopped replying after ${result.added + result.known} entries. Send it again. No entry is made twice.`,
    };
  }
  await transaction((client) =>
    recordAudit(client, {
      actor,
      action: "sent a month to an accounting package",
      subject: `${monthName(month)}, ${BOOKS[vendor]}`,
      detail: result,
    }),
  );
  return result;
}
