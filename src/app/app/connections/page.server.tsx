import type { Metadata } from "next";
import Link from "next/link";
import { BOOKS, type BooksVendor } from "@/accounting/books";
import { connectBooks, connectCrm } from "@/app/app/actions";
import { ActionButtons } from "@/components/app/action-buttons";
import { PageHeader, Panel, PanelTitle, Tag } from "@/components/ui";
import { VENDORS, type Vendor } from "@/crm/order";
import { requireVisitor } from "@/server/auth";
import { getBooksConnection, hasBooksCredentials, usesRealBooks } from "@/server/books";
import { cardMode } from "@/server/card";
import type { DecisionResult } from "@/server/cash";
import { getConnection, hasCredentials, usesRealAccount } from "@/server/crm";
import { getPool } from "@/server/db";

export const metadata: Metadata = { title: "Connections" };

const CARDS = {
  mock: "Sample payments. Stripe is not called.",
  stripe: "A Stripe test account. No real card is charged.",
  off: "Card payments are off.",
};

interface ConnectionItem {
  name: string;
  isOn: boolean;
  isReady: boolean;
  source: string;
  mapping: { href: string; label: string };
  change: () => Promise<DecisionResult>;
}

/** Shows the products that can fill one place. Only one of them can be on. */
function ConnectionList(props: {
  title: string;
  note: string;
  isController: boolean;
  items: ConnectionItem[];
}) {
  return (
    <Panel>
      <div className="border-line border-b px-5 py-3.5 sm:px-6">
        <PanelTitle note={props.note}>{props.title}</PanelTitle>
      </div>
      <ul className="divide-y divide-line">
        {props.items.map((item) => (
          <li
            key={item.name}
            className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6"
          >
            <div>
              <span className="mr-2 font-medium">{item.name}</span>
              <Tag tone={item.isOn ? "done" : "plain"}>{item.isOn ? "On" : "Off"}</Tag>
              <div className="mt-0.5 text-[13.5px] text-muted">
                {item.source}.{" "}
                <Link href={item.mapping.href}>
                  {item.name} {item.mapping.label}
                </Link>
              </div>
            </div>
            <ActionButtons
              isAllowed={props.isController && (item.isOn || item.isReady)}
              actions={[
                { label: `${item.isOn ? "Switch off" : "Use"} ${item.name}`, run: item.change },
              ]}
            />
          </li>
        ))}
      </ul>
      {!props.isController && (
        <p className="border-line border-t px-5 py-3 text-[13px] text-soft sm:px-6">
          Only the controller can change this. Change your role in the bar at the top.
        </p>
      )}
    </Panel>
  );
}

export default async function ConnectionsPage() {
  const { actor } = await requireVisitor();
  const { isOn, vendor: current } = await getConnection(getPool());
  const isReal = usesRealAccount();
  const isRealBooks = usesRealBooks();
  const books = await getBooksConnection(getPool());
  return (
    <>
      <PageHeader title="Connections">
        {isReal || isRealBooks
          ? "This private copy reads real accounts. It never writes to a CRM."
          : "This demo uses sample data in the format of each vendor. No outside account is connected."}
      </PageHeader>
      <ConnectionList
        title="CRM"
        note="Orders come from one CRM at a time. If you change it, the orders that are here already stay."
        isController={actor.role === "controller"}
        items={(Object.keys(VENDORS) as Vendor[]).map((vendor) => {
          const isReady = !isReal || hasCredentials(vendor);
          const isThis = isOn && vendor === current;
          return {
            name: VENDORS[vendor],
            isOn: isThis,
            isReady,
            source: isReady ? (isReal ? "A real account" : "Sample data") : "Not set up yet",
            mapping: { href: `/app/connections/mapping?crm=${vendor}`, label: "field mapping" },
            change: connectCrm.bind(null, { vendor, isOn: !isThis }),
          };
        })}
      />
      <Panel className="px-5 py-4 sm:px-6">
        <PanelTitle>Card payments</PanelTitle>
        <p className="mt-1">{CARDS[cardMode()]}</p>
      </Panel>
      <ConnectionList
        title="Accounting package"
        note="It gets a copy of each entry after a month is locked. The ledger here stays the record that counts."
        isController={actor.role === "controller"}
        items={(Object.keys(BOOKS) as BooksVendor[]).map((vendor) => {
          const isReady = !isRealBooks || hasBooksCredentials(vendor);
          const isThis = books.isOn && vendor === books.vendor;
          return {
            name: BOOKS[vendor],
            isOn: isThis,
            isReady,
            source: isReady ? (isRealBooks ? "A test account" : "Sample data") : "Not set up yet",
            mapping: {
              href: `/app/connections/accounts?package=${vendor}`,
              label: "account mapping",
            },
            change: connectBooks.bind(null, { vendor, isOn: !isThis }),
          };
        })}
      />
    </>
  );
}
