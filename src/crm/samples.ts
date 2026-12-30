import { type CrmSale, crmSales } from "@/demo/crm-orders";
import type { Send, Vendor } from "./order";

// These replies follow the published format of each vendor. They were not copied from
// a real account. The same sales are in both, so changing the vendor can be tested.

const salesforceProducts = {
  platform: "01t5g000003PLATAA2",
  seats: "01t5g000003SEATAA2",
  support: "01t5g000003SUPPAA2",
};
const hubspotProducts = { platform: "2100000401", seats: "2100000402", support: "2100000403" };

const saleId = (vendor: Vendor, index: number) =>
  vendor === "salesforce" ? `8015g00000ORD0${index}AAC` : String(18_400_200_100 + index);

/** Finds the sale behind a sample record. A record from a real account has none. */
export function findSale(vendor: Vendor, sourceId: string): CrmSale | null {
  return crmSales.find((_, i) => saleId(vendor, i) === sourceId) ?? null;
}

const fields = (...names: string[]) => ({ fields: names.map((name) => ({ name })) });

function salesforceReply(path: string): unknown {
  if (path.endsWith("/sobjects/Order/describe")) {
    return fields(
      ...["Id", "OrderNumber", "AccountId", "EffectiveDate", "EndDate", "PoNumber", "StatusCode"],
      ...["Payment_Terms__c", "Billing_Cycle__c"],
    );
  }
  if (path.endsWith("/sobjects/OrderItem/describe")) {
    return fields(
      "Id",
      "Product2Id",
      "Quantity",
      "UnitPrice",
      "ServiceDate",
      "EndDate",
      "Description",
    );
  }
  const type = (name: string, id: string) => ({
    type: name,
    url: `/services/data/v68.0/sobjects/${name}/${id}`,
  });
  const records = crmSales.map((sale, i) => {
    const id = saleId("salesforce", i);
    const accountId = `0015g00000ACC0${i}AAA`;
    return {
      attributes: type("Order", id),
      Id: id,
      AccountId: accountId,
      Account: { attributes: type("Account", accountId), Name: sale.customer },
      OrderNumber: `0000${1040 + i}`,
      PoNumber: sale.purchaseOrder,
      EffectiveDate: sale.start,
      EndDate: sale.end,
      Payment_Terms__c: `Net ${sale.netDays}`,
      Billing_Cycle__c: "Monthly",
      OrderItems: {
        totalSize: sale.lines.length,
        done: true,
        records: sale.lines.map((line, n) => ({
          attributes: type("OrderItem", `8025g00000ITM${i}${n}AAD`),
          Id: `8025g00000ITM${i}${n}AAD`,
          Product2Id: salesforceProducts[line.product],
          Quantity: line.quantity,
          UnitPrice: line.price,
          ServiceDate: line.start,
          EndDate: line.end,
          Description: null,
        })),
      },
    };
  });
  // Two pages, so the demo also uses the code that asks for the next one.
  const next = "/services/data/v68.0/query/01g5g00000SAMPLEAA-3";
  const isSecond = path === next;
  return {
    totalSize: records.length,
    done: isSecond,
    ...(!isSecond && { nextRecordsUrl: next }),
    records: isSecond ? records.slice(3) : records.slice(0, 3),
  };
}

function hubspotReply(path: string, body: Record<string, unknown> = {}): unknown {
  const lineId = (i: number, n: number) => String(30_500_000_000 + i * 100 + n);
  const companyId = (i: number) => String(9_870_001_000 + i);
  const inputs = ((body.inputs ?? []) as { id: string }[]).map(({ id }) => id);
  const at = { createdAt: "2026-07-20T15:04:00.000Z", updatedAt: "2026-08-10T09:30:00.000Z" };
  const record = (id: string, properties: object) => ({
    id,
    properties: { hs_object_id: id, ...properties },
    ...at,
    archived: false,
  });
  const chosen = (records: ReturnType<typeof record>[]) => ({
    status: "COMPLETE",
    results: records.filter(({ id }) => inputs.includes(id)),
  });

  if (path.endsWith("/deals/search")) {
    const deals = crmSales.map((sale, i) =>
      record(saleId("hubspot", i), {
        dealname: `${sale.customer}, new contract`,
        dealstage: "closedwon",
        amount: String(sale.lines.reduce((sum, l) => sum + l.price * l.quantity * l.months, 0)),
        po_number: sale.purchaseOrder,
        payment_terms: `Net ${sale.netDays}`,
      }),
    );
    const isSecond = body.after === "3";
    return {
      total: deals.length,
      results: isSecond ? deals.slice(3) : deals.slice(0, 3),
      ...(!isSecond && { paging: { next: { after: "3" } } }),
    };
  }
  if (path.includes("/associations/")) {
    const toLines = path.includes("/line_items/");
    return {
      status: "COMPLETE",
      results: crmSales.flatMap((sale, i) => {
        const id = saleId("hubspot", i);
        if (!inputs.includes(id)) return [];
        const ids = toLines ? sale.lines.map((_, n) => lineId(i, n)) : [companyId(i)];
        return [
          {
            from: { id },
            to: ids.map((toObjectId) => ({
              toObjectId,
              associationTypes: [{ category: "HUBSPOT_DEFINED", typeId: toLines ? 19 : 5 }],
            })),
          },
        ];
      }),
    };
  }
  if (path.includes("/companies/")) {
    return chosen(crmSales.map((sale, i) => record(companyId(i), { name: sale.customer })));
  }
  return chosen(
    crmSales.flatMap((sale, i) =>
      sale.lines.map((line, n) =>
        record(lineId(i, n), {
          name: line.product,
          hs_product_id: hubspotProducts[line.product],
          quantity: String(line.quantity),
          price: line.price.toFixed(2),
          recurringbillingfrequency: "monthly",
          hs_recurring_billing_start_date: line.start,
          hs_recurring_billing_period: `P${line.months}M`,
        }),
      ),
    ),
  );
}

/** Answers like the vendor would, from the sample sales. No request leaves the server. */
export const sampleSender =
  (vendor: Vendor): Send =>
  async (_method, path, body) =>
    vendor === "salesforce" ? salesforceReply(path) : hubspotReply(path, body);
