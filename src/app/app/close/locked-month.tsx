import Link from "next/link";
import { BOOKS } from "@/accounting/books";
import { LateEntry, SendCopy } from "@/components/app/close-buttons";
import { Panel, PanelTitle } from "@/components/ui";
import type { IsoDate } from "@/core/dates";
import { type CopyState, getCopyState, usesRealBooks } from "@/server/books";
import type { Actor } from "@/server/cash";
import { getPool } from "@/server/db";

function Copy({ copy, month, actor }: { copy: CopyState; month: IsoDate; actor: Actor }) {
  const vendor = BOOKS[copy.vendor];
  return (
    <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
      <PanelTitle
        note={
          usesRealBooks()
            ? "This goes to a test account."
            : `This demo has a sample ${vendor} with its own records. No outside account is connected.`
        }
      >
        Copy for the accounting package
      </PanelTitle>
      {copy.isOn ? (
        <>
          <p>
            {copy.copied} of {copy.entries} entries are in {vendor}.
            {copy.atVendor !== null &&
              copy.copied > 0 &&
              ` It holds ${copy.atVendor} for this month.`}
          </p>
          {copy.refused.length > 0 && (
            <ul>
              {copy.refused.slice(0, 10).map((item) => (
                <li key={item.entryId}>
                  {item.number} was refused: {item.problem}
                </li>
              ))}
            </ul>
          )}
          <SendCopy
            month={month}
            vendor={vendor}
            isRepeat={copy.copied > 0}
            canSend={actor.role === "controller" || actor.role === "cfo"}
          />
        </>
      ) : (
        <p>
          The accounting package is off. Switch it on in{" "}
          <Link href="/app/connections">Connections</Link>.
        </p>
      )}
    </Panel>
  );
}

/** What a person can do with a month after it is locked. */
export async function LockedMonth({ month, actor }: { month: IsoDate; actor: Actor }) {
  return (
    <>
      <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
        <PanelTitle note="This tries to add $1.00 to the locked month. It saves nothing.">
          Test the lock
        </PanelTitle>
        <LateEntry month={month} />
      </Panel>
      <Copy copy={await getCopyState(getPool(), month)} month={month} actor={actor} />
    </>
  );
}
