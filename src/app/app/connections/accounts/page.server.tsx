import type { Metadata } from "next";
import Link from "next/link";
import { BOOKS, isBooksVendor, type TheirAccount } from "@/accounting/books";
import { AccountMappingForm } from "@/components/app/account-mapping";
import { PageHeader, Panel } from "@/components/ui";
import { requireVisitor } from "@/server/auth";
import { getAccountMapping, getBooksConnection, listTheirAccounts } from "@/server/books";
import { getPool } from "@/server/db";

export const metadata: Metadata = { title: "Account mapping" };

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ package?: string | string[] }>;
}) {
  const { actor } = await requireVisitor();
  const { package: name } = await searchParams;
  const pool = getPool();
  const vendor = isBooksVendor(name) ? name : (await getBooksConnection(pool)).vendor;
  const { mapping, version } = await getAccountMapping(pool, vendor);
  let theirs: TheirAccount[] | null = null;
  try {
    theirs = await listTheirAccounts(vendor);
  } catch (error) {
    console.error("The list of accounts is not available.", error);
  }
  return (
    <>
      <div>
        <Link href="/app/connections">Connections</Link>
        <div className="mt-1">
          <PageHeader title={`${BOOKS[vendor]} account mapping`}>
            Version {version}. Each of our accounts goes to one of theirs.
          </PageHeader>
        </div>
      </div>
      {theirs ? (
        <AccountMappingForm
          key={`${vendor} ${version}`}
          vendor={vendor}
          version={version}
          saved={mapping}
          theirs={theirs}
          canApprove={actor.role === "controller"}
        />
      ) : (
        <Panel className="px-5 py-4 sm:px-6">
          {BOOKS[vendor]} did not give its list of accounts. Try again later.
        </Panel>
      )}
    </>
  );
}
