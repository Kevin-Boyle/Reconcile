# Design decisions

## Code calculates and agents propose

Agents read records and write proposals. They have no tool that posts an entry, sends an email or moves money. Every amount comes from tested code, so the same inputs always give the same result.

## Money is whole cents

Amounts are integers in cents. Unit prices are integers in millionths of a dollar, because an API call can cost less than a cent. Multiplication uses `BigInt`, and each result is rounded once, half away from zero.

## A contract is a list of dated price segments

Free months, step-ups and temporary bursts are the same kind of record. ARR, invoices and revenue are all calculated from it.

## The last partial month is one month less the first

Months have different lengths. If each partial month were charged by its own days, a 12-month price could total slightly more or less than 12 months. When a price covers whole contract months, the last part is therefore one full month less the first part, and the invoices add up to the contract value.

## Revenue is rounded once for the contract

The exact daily amounts are added as fractions and rounded once. Rounding each line separately puts the February figure for the example contract one cent off its true total.

## Usage and fixed fees use different balances

An invoice clears the contract asset first, which is revenue earned before it was billed. The rest of the fixed fee is deferred revenue. Usage was accrued at month end, so its charge clears unbilled receivables.

## The rules never guess between two answers

A set of invoices is applied without review only if it is the only set that adds up. Two or more go to the agent, and then to a person.

The test payments show one weakness. A second payment for an invoice that is already paid, with no memo, has the same amount as the next monthly invoice, and the rules apply it there. They need a check for recent payments of the same amount.

## The tour is a static site

The tour builds without a server, so it can be published with a portfolio site and still works when the live version is down. Files that need a server end in `.server.ts` or `.server.tsx`, and the tour build leaves them out.
