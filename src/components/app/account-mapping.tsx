"use client";

import { useState } from "react";
import {
  type AccountMapping,
  BOOKS,
  type BooksVendor,
  type TheirAccount,
} from "@/accounting/books";
import { approveAccounts } from "@/app/app/actions";
import { ACCOUNTS, type AccountKey } from "@/core/ledger";
import { Panel, PanelTitle, RowHead, Table, Td, Th } from "../ui";
import { ActionButtons } from "./action-buttons";

/** Lets the controller choose which of their accounts takes each of ours. */
export function AccountMappingForm(props: {
  vendor: BooksVendor;
  version: number;
  saved: AccountMapping;
  theirs: TheirAccount[];
  canApprove: boolean;
}) {
  const { saved, theirs, vendor, version } = props;
  const [accounts, setAccounts] = useState(saved.accounts);
  const keys = Object.keys(ACCOUNTS) as AccountKey[];
  const isChanged = keys.some((key) => (accounts[key] ?? "") !== (saved.accounts[key] ?? ""));
  return (
    <>
      <Panel className="overflow-hidden">
        <Table label="Accounts">
          <thead>
            <tr>
              <Th>Our account</Th>
              <Th>{BOOKS[vendor]} account</Th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => (
              <tr key={key}>
                <RowHead>
                  {ACCOUNTS[key].number} {ACCOUNTS[key].name}
                </RowHead>
                <Td>
                  <select
                    aria-label={`${BOOKS[vendor]} account for ${ACCOUNTS[key].name}`}
                    className="min-h-9 w-full min-w-40 rounded-md border border-edge bg-panel px-2.5"
                    value={accounts[key] ?? ""}
                    onChange={(event) => {
                      const { [key]: _, ...others } = accounts;
                      const { value } = event.target;
                      setAccounts(value ? { ...others, [key]: value } : others);
                    }}
                  >
                    <option value="">Not set, so its entries stop</option>
                    {theirs.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <Panel className="flex flex-col items-start gap-3 p-5 sm:px-6">
        <PanelTitle
          note={`This makes version ${version + 1}. Entries that were sent already do not change.`}
        >
          Approve the changes
        </PanelTitle>
        <ActionButtons
          isMain
          isAllowed={props.canApprove && isChanged}
          who={props.canApprove ? undefined : "Only the controller can approve this."}
          actions={[
            { label: "Approve", run: () => approveAccounts({ vendor, version, accounts }) },
          ]}
        />
      </Panel>
    </>
  );
}
