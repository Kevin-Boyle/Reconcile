export interface Clause {
  number: string;
  text: string;
}

export const clauses: Clause[] = [
  {
    number: "2.1",
    text: "This Agreement begins on January 14, 2026 and continues for twelve (12) months.",
  },
  {
    number: "3.1",
    text: "Customer shall pay a platform fee of $4,000 per month, invoiced in advance.",
  },
  {
    number: "3.2",
    text: "Fifty (50) user seats at $60 per seat per month. Seat fees are waived for the first three months.",
  },
  {
    number: "3.3",
    text: "From July 14, 2026 the number of seats increases to eighty (80) at the same price.",
  },
  {
    number: "3.4",
    text: "API calls above 1,000,000 in a calendar month are charged at $0.004 per call, in arrears.",
  },
  {
    number: "5.1",
    text: "Invoices are payable within forty-five (45) days of the invoice date.",
  },
];

export const terms = [
  { label: "Term", value: "Jan 14, 2026 to Jan 13, 2027", clause: "2.1" },
  { label: "Platform fee", value: "$4,000 a month", clause: "3.1" },
  { label: "Seats, first six months", value: "50 at $60, free until Apr 13", clause: "3.2" },
  { label: "Seats, from month seven", value: "80 at $60", clause: "3.3" },
  { label: "API calls", value: "$0.004 each above 1 million a month", clause: "3.4" },
  { label: "Payment terms", value: "Net 45", clause: "5.1" },
];
