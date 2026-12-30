import { alderFinch } from "./alder-finch";

/** Written by hand to show what the agent produces. The screens label it as an example. */
export const exampleSummary =
  "Two sets of open invoices add up to this payment, so the rules could not choose. The payment history points to the three oldest.";

export const exampleEvidence = [
  {
    text: "Paid one invoice at a time, oldest first, on its last six transfers",
    source: "Payment history, Feb to Jul",
  },
  {
    text: "Has never paid an invoice before its due date. INV-1063 is not due until Aug 31.",
    source: "Payment history, INV-1063",
  },
  {
    text: "The memo says AUG but names no invoice, so it does not settle the question",
    source: `Bank line ${alderFinch.bankLine}: ${alderFinch.payment.memo}`,
  },
];
