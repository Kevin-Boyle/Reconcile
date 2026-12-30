import type { Metadata } from "next";
import Link from "next/link";
import { MappingForm } from "@/components/app/mapping-form";
import { PageHeader } from "@/components/ui";
import { isVendor, VENDORS } from "@/crm/order";
import { requireVisitor } from "@/server/auth";
import { getConnection, getMapping, readOrders, usesRealAccount } from "@/server/crm";
import { getPool } from "@/server/db";
import { listOrders } from "@/server/orders";

export const metadata: Metadata = { title: "Field mapping" };

export default async function MappingPage({
  searchParams,
}: {
  searchParams: Promise<{ crm?: string | string[] }>;
}) {
  const { actor } = await requireVisitor();
  const { crm } = await searchParams;
  const pool = getPool();
  const vendor = isVendor(crm) ? crm : (await getConnection(pool)).vendor;
  const { mapping, version } = await getMapping(pool, vendor);
  // A page view must not call a real account, so there the preview uses imported orders.
  const sources = usesRealAccount()
    ? (await listOrders(pool)).filter((o) => o.vendor === vendor).map((o) => o.source)
    : await readOrders(vendor, mapping);
  return (
    <>
      <div>
        <Link href="/app/connections">Connections</Link>
        <div className="mt-1">
          <PageHeader title={`${VENDORS[vendor]} field mapping`}>
            Version {version}. It decides which field fills which, and how each value is converted.
          </PageHeader>
        </div>
      </div>
      <MappingForm
        // A new version starts the form again from the saved values.
        key={`${vendor} ${version}`}
        vendor={vendor}
        version={version}
        saved={mapping}
        sources={sources.slice(0, 20)}
        canApprove={actor.role === "controller"}
      />
    </>
  );
}
