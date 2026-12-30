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

## The database also refuses bad entries

The posting code checks each entry, and PostgreSQL checks it again when the transaction commits. An entry that does not balance, changes a posted line or falls in a closed month is refused, even if the code has a fault.

## An approval is for the records the person saw

A proposal stores a digest of the payment and invoices the agent read. At approval, the server locks those records and calculates the digest again. If they changed, it refuses and asks for a new proposal. If two people approve together, the second one sees that the payment is already matched.

## The server works out who may approve

The role menu changes the visitor's role in the database, and the server checks that role again at approval. The disabled button only explains the rule.

## Other visitors see a number, not a name

Google gives a name and an email address. The sign-in tables keep them, and other visitors see only a label such as Visitor 12.

## The simulator plans payments when it issues an invoice

Each customer has a habit, such as early, late or two months at once. The invoice number starts the random choices, so the plan for an invoice never depends on what visitors did. A test runs 90 days twice and compares every entry, payment and invoice.

## One change to the books at a time

Every change takes the same lock first. A clock move, an approval and a new payment therefore run one after another and cannot block each other. This is enough for a demo. A company with many people posting at once would need a lock for each customer.

## A person can accept a small bank fee

If the memo names one invoice and the payment is short by $25 or less, a person can match it. The difference goes to processing fees. The rules do not do this by themselves yet, although the plan allows it, because the test scores in the tour measure the stricter rules.

## Secrets come from the Keychain or from files

A program can print its environment by accident, and every child process inherits it. The app therefore reads its secrets from the macOS Keychain, or from files in a container, and ignores a secret that it finds in the environment. See `docs/security.md`.

## The web server has its own database role

The web role can add entries but cannot change, delete or empty them, and it cannot change a table. The nightly reset uses the owner role in a separate process.

## Usage closes with its month

The last day of a month freezes its usage. A meter report that arrives later is refused, and a check compares each closed month with the metered calls. Billing late usage on the next invoice is not built.
