import type { Metadata } from "next";
import Link from "next/link";
import { connectCrm } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { PageHeader, Panel, PanelTitle, Tag } from "@/components/ui";
import { VENDORS, type Vendor } from "@/crm/order";
import { requireVisitor } from "@/server/auth";
import { cardMode } from "@/server/card";
import { getConnection, hasCredentials, usesRealAccount } from "@/server/crm";
import { getPool } from "@/server/db";

export const metadata: Metadata = { title: "Connections" };

const CARDS = {
  mock: "Sample payments. Stripe is not called.",
  stripe: "A Stripe test account. No real card is charged.",
  off: "Card payments are off.",
};

export default async function ConnectionsPage() {
  const { actor } = await requireVisitor();
  const { isOn, vendor: current } = await getConnection(getPool());
  const isReal = usesRealAccount();
  return (
    <>
      <PageHeader title="Connections">
        {isReal
          ? "This private copy reads real accounts. It never writes to a CRM."
          : "This demo uses sample data in the format of each vendor. No outside account is connected."}
      </PageHeader>
      <Panel>
        <div className="border-line border-b px-5 py-3.5 sm:px-6">
          <PanelTitle note="Orders come from one CRM at a time. If you change it, the orders that are here already stay.">
            CRM
          </PanelTitle>
        </div>
        <ul className="divide-y divide-line">
          {(Object.keys(VENDORS) as Vendor[]).map((vendor) => {
            const isThis = isOn && vendor === current;
            const isReady = !isReal || hasCredentials(vendor);
            return (
              <li
                key={vendor}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6"
              >
                <div>
                  <span className="mr-2 font-medium">{VENDORS[vendor]}</span>
                  <Tag tone={isThis ? "done" : "plain"}>{isThis ? "On" : "Off"}</Tag>
                  <div className="mt-0.5 text-[13.5px] text-muted">
                    {isReady ? (isReal ? "A real account" : "Sample data") : "Not set up yet"}.{" "}
                    <Link href={`/app/connections/mapping?crm=${vendor}`}>
                      {VENDORS[vendor]} field mapping
                    </Link>
                  </div>
                </div>
                <ActionButtons
                  isAllowed={actor.role === "controller" && (isThis || isReady)}
                  actions={[
                    {
                      label: isThis ? `Switch off ${VENDORS[vendor]}` : `Use ${VENDORS[vendor]}`,
                      run: connectCrm.bind(null, { vendor, isOn: !isThis }),
                    },
                  ]}
                />
              </li>
            );
          })}
        </ul>
        {actor.role !== "controller" && (
          <p className="border-line border-t px-5 py-3 text-[13px] text-soft sm:px-6">
            Only the controller can change this. Change your role in the bar at the top.
          </p>
        )}
      </Panel>
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle>Card payments</PanelTitle>
        <p className="mt-1">{CARDS[cardMode()]}</p>
      </Panel>
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle>Copy of the ledger</PanelTitle>
        <p className="mt-1 text-muted">
          QuickBooks and NetSuite are not built yet. They come with the month-end close.
        </p>
      </Panel>
    </>
  );
}
