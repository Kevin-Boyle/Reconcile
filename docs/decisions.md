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

## A correction posts in the current month

A credit memo reduces the revenue of the month in which it is approved, even if the invoice is older, because a closed month does not change. Every correction has a reason and needs a role other than the one that prepared it. Up to $5,000 the controller approves. Above that the CFO must approve too.

One visitor can change role and approve a correction that the same visitor prepared. A real company would compare the two people.

## Interest is simple, and an open dispute stops it

A late charge is simple daily interest from the due date, billed on the next invoice after five days of grace. A disputed amount earns none while the dispute is open. If the customer has money in the queue that nobody matched yet, no late charge is billed, because that money may be the payment.

## Losses are estimated by age

The allowance is 1%, 5%, 15% or 50% of what is owed, by how late it is. These rates are assumptions and not taken from any company.

## A card payment is not cash until the payout arrives

The processor holds a card payment, so it goes to a clearing account first. The payout moves it to cash, less the fee. The platform compares payouts with the bank, and the bank with the ledger, each simulated day. The fee of 2.9% and 30 cents is an assumption for the demo. The comparison is ordinary code. No agent explains a difference yet.

## Stripe only collects

The platform issues the invoice. Stripe takes the card on its own page and reports the result, so no card number reaches this app. The payment's own id decides if a message is new, because Stripe can send one twice or in any order. Each payment also names the reset it belongs to, so yesterday's payment cannot settle an invoice of today that has the same number.

The webhook records the payment before it replies. Stripe advises a reply first and the work after. Here the work is one short transaction, and an error gives status 500, so Stripe sends the message again.

Only the payment goes through Stripe. Payouts to the bank, refunds and disputes stay simulated for every payment, and refunds go by bank transfer. `CARD_PAYMENTS` selects sample payments, a Stripe sandbox, or no card payments. The app refuses a live key.

## Every CRM gives the same order

The reader for each CRM knows only that vendor's calls. It gives plain fields, and the mapping turns them into one form of order that the rest of the app uses. A test checks that the same sales give equal orders from both vendors. A change to a mapping makes a new version, and each order names the version that it used.

A value that does not fit stops that one order. The import does not guess, because a wrong product or date becomes a wrong invoice later.

## The CRM can change without losing records

Each order keeps its vendor's name and id, and the record as it arrived. Those stay when the CRM is switched off or changed. The same sale can then arrive from both, so an order with the same customer and start date as another waits for a person.

## The signed contract decides

If the contract and the CRM disagree, the contract's term is used and the page shows both. The agent gives each term with its clause. Code checks that each clause exists, that each number is in the text and that the dates join up. Code cannot check the meaning, so a person compares the terms with the clauses.

The limits for standard terms are assumptions: net 30, a discount of up to 20%, and a late charge of 1.5% a month. The controller accepts other terms. The CFO accepts more than net 60 or a larger discount.

## A contract can be confirmed late

If a contract began before it is confirmed, its past invoices are issued that day. What it earned in closed months is recorded in the open month, because a closed month does not change. Its earlier usage was never metered and is not billed.

## A real CRM uses a stored credential

The integration plan has a sign-in page for each vendor. That needs refresh tokens kept in the database. This version uses the Salesforce client credentials flow and a HubSpot token instead, so both secrets stay in the Keychain. It suits one owner with one account. A product with many companies would need the sign-in page.

## A month moves only forward

A month goes from open to closing to locked, and the oldest one locks first. The database enforces this, so a fault in the app cannot open a month again. While a month closes, it accepts only the entry for a difference at the bank. After the lock, a correction goes in the open month.

The statements of a locked month are not saved apart. They are added up from the ledger each time, and give the same answer because no entry in that month can change.

## The agent explains, and code finds and checks

Code finds each account that moved by at least $1,000 and 10%, and its largest causes. The agent gets only those facts and writes a short text for each one. Code refuses a number that is not in the facts. If an entry changes the figures later, the text no longer counts and a person asks for a new one. Without an API key, code states the facts, and the page says so. The two limits are assumptions.

## The accounting package gets a copy

The ledger here is the record that counts. A month is sent only after it is locked, so the copy never needs a change. Each entry has a key that stays the same. QuickBooks gets it as the request id and gives its first reply again. NetSuite gets it as the external id, and the app looks for it before it sends. A lost reply therefore causes no duplicate.

An entry that the package refuses is shown with the reason, and the others continue. The demo has a sample of each package with its own records and the same rules for an entry, so the code that sends is the code that a real account would use.

## The agent reads a bill, and code compares it

The agent copies what a PDF bill says and nothing more. Code checks that each value is on the bill, then compares the bill with the order and the deliveries. A bill that agrees on every item, quantity, price and bank account is approved without a person, because no judgment is left. An electronic bill needs no reading, so no model is called for it. Without an API key, code takes the values from the source of the sample bill, and the page says so.

There is no tolerance. A price that is one cent off is held, also if it is lower. Many companies allow a small difference, and a limit is easy to add. This demo shows each case instead.

## A held bill has three answers

The controller can pay for what arrived at the lower price, or reject the bill. If only the price or the bank account differs, the bill can also be accepted as it is. The controller does this up to $5,000 above the order, and the CFO above that. The supplier then sends a new bill for anything that is still owed. These limits, and $25,000 for an order or a payment run, are assumptions.

A payment always goes to the bank account on file. A bill that names another account is a common kind of fraud, so the bill cannot change where the money goes. No page changes the account on file.

## The cost counts when the goods arrive

A delivery posts its cost at the price on the order, against an account for deliveries that are not billed yet. The bill clears that account. A month therefore holds its costs even if the bill comes later, and the close needs no separate estimate. If a different price is accepted, the difference is a cost of the day of the approval.

All equipment is an expense. A laptop costs less than the limit above which many companies record an asset, and the demo has no fixed assets, payroll or taxes.

## A renewal is a new contract

A contract does not change after it is confirmed, because its invoices and its revenue were calculated from it. So a renewal makes a second contract that names the first one and starts on the day after it ends. Each fixed line continues at its last price with the price change applied, and the usage terms stay. A temporary burst of seats does not continue. The database allows one next term for each contract.

The month in which the term changes has usage on both contracts. The check for unusual usage adds the two parts, because the customer's use did not change.

A contract that ended can still renew for 30 days. The invoices that it missed are issued on the day of the approval, and its usage in the gap was not metered. After 30 days the customer needs a new order from the CRM.

## The agent drafts a renewal, and the policy limits it

Code reads six facts from the records: the value, the term, usage against the allowance, payment history, the overdue amount and open disputes. The agent gets only those sentences and proposes a term length, a price change and a number of seats, with the fact behind each reason. Code refuses terms outside the policy and a number that is not in the facts. Without an API key, fixed rules give the proposal, and the page says so.

The policy is an assumption: terms of 12, 24 or 36 months, a standard increase of 5%, 7% for a customer that uses 120% of its allowance or more, no increase while a dispute is open, and a change between 20% less and 10% more. The account owner can change the draft inside those limits. The controller approves, and the CFO approves a lower price.

In the demo the customer signs when the approver approves. A real customer would get the proposal and answer later.

## The forecast counts what is signed

Without assumptions, a contract counts only to its end date, so the forecast falls when a contract ends and rises when its renewal is signed. The visitor can assume that a share of the ending contracts renews at the old price for 12 months, and that new sales add a fixed amount of ARR each month. The assumptions are in the address of the page and are not saved.

Some customers need a purchase order for each invoice. When no order can pay an invoice, the app holds it for a person. The forecast applies the same rule, shows those invoices in a separate column, and leaves them out of the invoices and the cash. A run of the simulator for one year found this: one customer's order runs out in October, and the first forecast was about 5% too high from that month.

The other rules are simple on purpose. Usage stays at the average of the last three months. Each customer pays after the same number of days as before. Money that arrived and is not matched yet is counted once. Spending stays at the average of the last three full months. The company has no payroll and no taxes, so the cash grows faster than it would for a real company.

The budget is a short list of invented amounts by account and month. The actual amounts come from the ledger.

## Four contracts run for two years

Most demo contracts run for three years and would not end during the demo. Four now run for two years, so that the list of renewals has more than one contract and the forecast shows what happens when a contract ends without a renewal.
