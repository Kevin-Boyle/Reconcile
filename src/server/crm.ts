import { z } from "zod";
import type { IsoDate } from "@/core/dates";
import { readHubspot } from "@/crm/hubspot";
import { applyMapping, checkMapping, type Mapping, OUR_FIELDS, PRICE_PERIODS } from "@/crm/mapping";
import {
  isProduct,
  isVendor,
  type Order,
  type Send,
  type SourceOrder,
  VENDORS,
  type Vendor,
} from "@/crm/order";
import { readSalesforce } from "@/crm/salesforce";
import { sampleSender } from "@/crm/samples";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import { allowedEmails } from "./config";
import type { Client, Db } from "./db";
import { getSecret, requireSecret } from "./secrets";

/** The setting CRM_DATA is "samples" for the shared demo and "account" for a private copy. */
export function usesRealAccount(text = process.env.CRM_DATA): boolean {
  if (text && text !== "samples" && text !== "account") {
    throw new Error("CRM_DATA must be samples or account.");
  }
  if (text !== "account") return false;
  // Real customer records must never be on a server that anyone can sign in to.
  if (allowedEmails().length === 0) {
    throw new Error("Set ALLOWED_EMAILS before you connect a real CRM account.");
  }
  return true;
}

/** Sends a request and never puts the reply or the token in an error. */
async function request(address: string, init: RequestInit): Promise<unknown> {
  const reply = await fetch(address, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!reply.ok) throw new Error(`The CRM refused a request with status ${reply.status}.`);
  return reply.json();
}

const bearer =
  (address: string, token: string): Send =>
  (method, path, body) =>
    request(`${address}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });

/** Accepts only an address of Salesforce itself, because the secret goes there. */
export function salesforceAddress(text: string | undefined): string {
  const url = URL.canParse(text ?? "") ? new URL(text as string) : null;
  if (url?.protocol !== "https:" || !url.hostname.endsWith(".salesforce.com") || url.port) {
    throw new Error("SALESFORCE_ADDRESS must look like https://example.my.salesforce.com");
  }
  return url.origin;
}

async function signInToSalesforce(): Promise<Send> {
  const id = process.env.SALESFORCE_CLIENT_ID;
  if (!id) throw new Error("Set SALESFORCE_CLIENT_ID.");
  const reply = await request(
    `${salesforceAddress(process.env.SALESFORCE_ADDRESS)}/services/oauth2/token`,
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: id,
        client_secret: requireSecret("SALESFORCE_CLIENT_SECRET"),
      }),
    },
  );
  const token = z.object({ access_token: z.string(), instance_url: z.string() }).parse(reply);
  return bearer(salesforceAddress(token.instance_url), token.access_token);
}

async function getSender(vendor: Vendor): Promise<Send> {
  if (!usesRealAccount()) return sampleSender(vendor);
  return vendor === "salesforce"
    ? signInToSalesforce()
    : bearer("https://api.hubapi.com", requireSecret("HUBSPOT_ACCESS_TOKEN"));
}

/** Reads the sold orders of a CRM. It changes nothing there. */
export async function readOrders(vendor: Vendor, mapping: Mapping): Promise<SourceOrder[]> {
  const fields = mapping.rows.map(({ theirs }) => theirs);
  const send = await getSender(vendor);
  return vendor === "salesforce" ? readSalesforce(send, fields) : readHubspot(send, fields);
}

export const hasCredentials = (vendor: Vendor) =>
  vendor === "salesforce"
    ? Boolean(process.env.SALESFORCE_CLIENT_ID && getSecret("SALESFORCE_CLIENT_SECRET"))
    : Boolean(getSecret("HUBSPOT_ACCESS_TOKEN"));

export interface CrmConnection {
  vendor: Vendor;
  isOn: boolean;
}

export async function getConnection(db: Db): Promise<CrmConnection> {
  const { rows } = await db.query(
    `select vendor, is_on as "isOn" from company.connections where slot = 'crm'`,
  );
  return rows[0];
}

/** Gives the mapping that the next import uses. */
export async function getMapping(
  db: Db,
  vendor: Vendor,
): Promise<{ version: number; mapping: Mapping }> {
  const { rows } = await db.query(
    `select version, document as mapping from company.mappings
     where vendor = $1 order by version desc limit 1`,
    [vendor],
  );
  return rows[0];
}

const CONTROLLER_ONLY = "Only the controller can change a connection.";

/** Switches the CRM on or off, or changes the vendor. Imported orders stay. */
export async function changeConnection(
  client: Client,
  input: CrmConnection & { actor: Actor },
): Promise<DecisionResult> {
  const { actor, isOn, vendor } = input;
  if (actor.role !== "controller") return { ok: false, reason: CONTROLLER_ONLY };
  await lockCompany(client);
  await client.query("update company.connections set vendor = $1, is_on = $2 where slot = 'crm'", [
    vendor,
    isOn,
  ]);
  await recordAudit(client, {
    actor,
    action: isOn ? "connected a CRM" : "switched a CRM off",
    subject: VENDORS[vendor],
  });
  return { ok: true };
}

export const mappingInput = z.object({
  vendor: z.string().refine(isVendor),
  version: z.int(),
  rows: z
    .array(
      z.object({
        theirs: z.string().max(80),
        ours: z.enum(Object.keys(OUR_FIELDS) as [keyof typeof OUR_FIELDS]).nullable(),
      }),
    )
    .max(40),
  pricePeriod: z.enum(Object.keys(PRICE_PERIODS) as [keyof typeof PRICE_PERIODS]),
  products: z.record(z.string().max(40), z.string().refine(isProduct)),
});

/** Saves a new version of a mapping. Orders that were imported before do not change. */
export async function saveMapping(
  client: Client,
  input: z.infer<typeof mappingInput> & { actor: Actor },
): Promise<DecisionResult> {
  const { actor, vendor, version, ...mapping } = input;
  if (actor.role !== "controller") return { ok: false, reason: CONTROLLER_ONLY };
  await lockCompany(client);
  const current = await getMapping(client, vendor);
  if (current.version !== version) {
    return { ok: false, reason: "Someone else changed this mapping. Load the page again." };
  }
  // A visitor can choose what a field fills. Visitors cannot type the name of a field.
  const names = (rows: Mapping["rows"]) => rows.map((row) => row.theirs).join();
  if (names(mapping.rows) !== names(current.mapping.rows)) {
    return { ok: false, reason: "The request was not valid." };
  }
  if (Object.keys(mapping.products).length > 50) return { ok: false, reason: "Too many products." };
  const [problem] = checkMapping(mapping);
  if (problem) return { ok: false, reason: problem };
  await client.query("insert into company.mappings values ($1, $2, $3, $4)", [
    vendor,
    version + 1,
    JSON.stringify(mapping),
    actor.visitorNumber,
  ]);
  await recordAudit(client, {
    actor,
    action: "changed a field mapping",
    subject: `${VENDORS[vendor]}, version ${version + 1}`,
  });
  return { ok: true };
}

export type ImportResult =
  { ok: true; added: number; stopped: number; known: number } | { ok: false; reason: string };

/** Names an order or a contract that has the same customer and start date. */
async function findTwin(client: Client, order: Order, system: string): Promise<string | null> {
  const { rows } = await client.query(
    `select 'contract ' || id as name from company.contracts
     where lower(document ->> 'customer') = lower($1) and document ->> 'start' = $2
     union all
     select 'an order from ' || source_system from company.orders
     where lower(document ->> 'customer') = lower($1) and document ->> 'start' = $2
       and source_system <> $3 and status not in ('rejected', 'confirmed')
     limit 1`,
    [order.customer, order.start, system],
  );
  return rows[0]?.name ?? null;
}

/**
 * Saves the orders that a CRM gave. An order that is here already does not change,
 * unless its import stopped. The CRM is read before this, outside the transaction.
 */
export async function saveOrders(
  client: Client,
  input: { vendor: Vendor; version: number; sources: readonly SourceOrder[]; actor: Actor },
): Promise<ImportResult> {
  const { actor, sources, vendor, version } = input;
  await lockCompany(client);
  const connection = await getConnection(client);
  if (!connection.isOn || connection.vendor !== vendor) {
    return { ok: false, reason: "The connection changed. Load the page again." };
  }
  const { mapping, version: current } = await getMapping(client, vendor);
  if (current !== version) {
    return { ok: false, reason: "The field mapping changed. Import again." };
  }
  const today: IsoDate = await getToday(client);
  const result = { ok: true as const, added: 0, stopped: 0, known: 0 };
  for (const source of sources) {
    const { order, problems } = applyMapping(source, mapping);
    const twin = order && (await findTwin(client, order, vendor));
    const saved = await client.query(
      `insert into company.orders (source_system, source_id, source_customer_id, mapping_version,
         source, document, problems, imported, status, looks_like)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (source_system, source_id) do update set mapping_version = $4, source = $5,
         document = $6, problems = $7, imported = $8, status = $9, looks_like = $10
         where orders.status = 'stopped'`,
      [
        vendor,
        source.id,
        source.customerId,
        version,
        JSON.stringify(source),
        order ? JSON.stringify(order) : null,
        problems,
        today,
        order ? "new" : "stopped",
        twin,
      ],
    );
    if (saved.rowCount === 0) result.known++;
    else if (order) result.added++;
    else result.stopped++;
  }
  await recordAudit(client, {
    actor,
    action: "imported orders",
    subject: VENDORS[vendor],
    detail: result,
  });
  return result;
}
