import type { IsoDate } from "@/core/dates";
import type { OpenInvoice } from "@/core/ledger";
import { type Cents, dollars } from "@/core/money";

export interface PastPayment {
  received: IsoDate;
  amount: Cents;
  /** The invoices that the customer paid, with their due dates. */
  paid: { invoice: string; due: IsoDate }[];
}

const openInvoices: OpenInvoice[] = [
  { number: "INV-1042", issued: "2026-06-01", due: "2026-07-01", balance: dollars(8200) },
  { number: "INV-1051", issued: "2026-07-01", due: "2026-07-31", balance: dollars(6140) },
  { number: "INV-1058", issued: "2026-07-10", due: "2026-08-09", balance: dollars(4080) },
  { number: "INV-1063", issued: "2026-08-01", due: "2026-08-31", balance: dollars(10_220) },
];

/**
 * The first case in the tour. Two sets of invoices add up to the payment, so
 * the rules cannot choose. The customer's earlier payments support one of them.
 */
export const alderFinch = {
  customer: "Alder Finch Freight",
  today: "2026-08-12" as IsoDate,
  bankLine: "BL-5517",
  payment: { amount: dollars(18_420), memo: "ACH ALDER FINCH AP AUG" },
  openInvoices,
  /** The two sets that add up. The agent proposes the first. */
  choices: [
    {
      title: "The three oldest",
      note: "Proposed by the agent",
      invoices: ["INV-1042", "INV-1051", "INV-1058"],
    },
    { title: "June and August", note: "Your choice instead", invoices: ["INV-1042", "INV-1063"] },
  ],
  history: [
    ["2026-02-11", 7900, "INV-0974", "2026-01-31"],
    ["2026-03-12", 7900, "INV-0988", "2026-03-03"],
    ["2026-04-10", 8050, "INV-1001", "2026-03-31"],
    ["2026-05-13", 8050, "INV-1013", "2026-05-01"],
    ["2026-06-11", 8200, "INV-1024", "2026-05-31"],
    ["2026-07-10", 3960, "INV-1033", "2026-06-15"],
  ].map(([received, amount, invoice, due]) => ({
    received,
    amount: dollars(amount as number),
    paid: [{ invoice, due }],
  })) as PastPayment[],
};
