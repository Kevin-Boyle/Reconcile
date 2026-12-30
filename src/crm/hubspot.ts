import { z } from "zod";
import { type Send, type SourceOrder, withPrefix } from "./order";

const VERSION = "2026-09";
const MOST_PAGES = 10;
/** The standard id of the stage for a won deal. Another account can use its own. */
const WON = "closedwon";

const item = z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) });
const found = z.object({
  results: z.array(item),
  paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional(),
});
const links = z.object({
  results: z.array(
    z.object({
      from: z.object({ id: z.string() }),
      to: z.array(z.object({ toObjectId: z.union([z.string(), z.number()]).transform(String) })),
      paging: z.object({ next: z.unknown() }).optional(),
    }),
  ),
});

/** Reads every won deal with its company and lines. It changes nothing in HubSpot. */
export async function readHubspot(send: Send, mapped: string[]): Promise<SourceOrder[]> {
  const pick = (object: string) =>
    mapped.flatMap((name) =>
      name.startsWith(`${object}.`) ? [name.slice(object.length + 1)] : [],
    );

  const deals: z.infer<typeof item>[] = [];
  let after: string | undefined;
  for (let count = 0; count < MOST_PAGES; count++) {
    const reply = found.parse(
      await send("POST", `/crm/objects/${VERSION}/deals/search`, {
        filterGroups: [{ filters: [{ propertyName: "dealstage", operator: "EQ", value: WON }] }],
        sorts: [{ propertyName: "hs_lastmodifieddate", direction: "ASCENDING" }],
        properties: ["dealname", "amount", ...pick("deal")],
        limit: 100,
        ...(after && { after }),
      }),
    );
    deals.push(...reply.results);
    after = reply.paging?.next?.after;
    if (!after) break;
  }
  if (deals.length === 0) return [];

  const linked = async (to: string) => {
    const all = new Map<string, string[]>();
    for (const group of inGroups(deals)) {
      const reply = links.parse(
        await send("POST", `/crm/associations/${VERSION}/deals/${to}/batch/read`, {
          inputs: group.map(({ id }) => ({ id })),
        }),
      );
      for (const { from, to: ids, paging } of reply.results) {
        // A missing line would make every invoice too small, so stop.
        if (paging?.next) throw new Error("A deal has more lines than one page can hold.");
        all.set(
          from.id,
          ids.map((link) => link.toObjectId),
        );
      }
    }
    return all;
  };
  const readAll = async (object: string, ids: string[], properties: string[]) => {
    const all = new Map<string, Record<string, unknown>>();
    for (const group of inGroups([...new Set(ids)])) {
      const reply = found.parse(
        await send("POST", `/crm/objects/${VERSION}/${object}/batch/read`, {
          inputs: group.map((id) => ({ id })),
          properties,
        }),
      );
      for (const { id, properties: values } of reply.results) all.set(id, values);
    }
    return all;
  };

  const [lineIds, companyIds] = await Promise.all([linked("line_items"), linked("companies")]);
  const [lines, companies] = await Promise.all([
    readAll("line_items", [...lineIds.values()].flat(), ["name", ...pick("line_item")]),
    readAll("companies", [...companyIds.values()].flat(), ["name", ...pick("company")]),
  ]);
  return deals.map((deal) => {
    const companyId = companyIds.get(deal.id)?.[0] ?? "";
    return {
      id: deal.id,
      customerId: companyId,
      header: {
        ...withPrefix("deal", deal.properties),
        ...withPrefix("company", companies.get(companyId) ?? {}),
      },
      lines: (lineIds.get(deal.id) ?? []).map((id) => {
        const line = lines.get(id);
        if (!line) throw new Error("HubSpot did not give every line of a deal.");
        return withPrefix("line_item", line);
      }),
    };
  });
}

/** One batch request can name up to 100 records. */
function inGroups<T>(all: T[]): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < all.length; i += 100) groups.push(all.slice(i, i + 100));
  return groups;
}
