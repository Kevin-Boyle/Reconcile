# Reconcile

A web-based ERP demo for an invented software company. AI agents propose, people approve, and ordinary code does the arithmetic.

It takes a signed order through billing, payment and the general ledger. The company, its customers and its payments are all invented.

## What works now

- **The guided tour**, which needs no sign-in: approve a payment match, read a contract, check an invoice, see the matching test results.
- **One signed-in path**: open the queue, ask the agent to match a payment, approve or reject its proposal, and see the balanced entry in the ledger. Visitors share one company, so the first approval counts.
- **The simulator**: 25 invented customers with 18 months of history. Visitors move the clock by a day or to the end of the month, and send bad payments to see what happens. The same start and the same number of days always give the same books.
- **Full billing for the live company**: calendar and anniversary contracts, free months, temporary seats, metered usage, one-time credits and purchase orders. Invoices with unusual usage or no purchase order wait for an account owner.
- **Reports**: ARR, revenue by month and deferred revenue, from the contracts and the ledger.
- **Checks on the books**, on a page that anyone can open. They run after every simulated day.
- **The calculation code** in `src/core`: price segments, calendar and anniversary billing, proration, usage, ARR, daily revenue, balanced ledger entries, payment matching, late charges and purchase order forecasts.
- **Corrections**: late charges, credit memos, waivers, refunds, write-offs and disputes. One role prepares each correction and another approves it.
- **Daily reconciliation** of the card processor, the bank and the ledger. A short payout or an unexpected bank fee waits for a person.
- **Card payments**, with sample payments or a Stripe sandbox. The Stripe path has not been tested with a Stripe account.
- **Orders from a CRM**: Salesforce or HubSpot, one at a time. A mapping page sets which field fills which, shows the effect first, and keeps each version. The demo uses sample data in each vendor's format. The code for a real account has not been tested with one.
- **Contract reading**: an agent lists the terms of a signed contract with the clause for each one. Code compares them with the CRM and with the standard terms, and the right role confirms or rejects them. Then the contract bills.
- **Month-end close**: a list of steps, a statement of income and a balance sheet for each month, and a lock that the database enforces. An agent explains the large movements from figures that code calculated.
- **A copy of the ledger** for QuickBooks or NetSuite after a month is locked. A repeated send makes no duplicate. The demo sends it to a sample package inside the app. The code for a real account has not been tested with one.
- **Purchasing**: suppliers, purchase orders, deliveries and bills. An agent reads a PDF bill, and code compares it with the order and with what arrived. A bill that agrees is approved without a person. Any other bill is held with the reasons, and the right role pays what is owed or rejects it. A payment run needs one role to prepare it and another to approve it.
- **Renewals**: a list of the contracts that end in the next nine months, with usage against the allowance, payment history and open disputes. An agent drafts the next term, code checks it against the policy, an account owner can change it, and another role approves it. The renewal is a new contract that starts on the day after the old one ends.
- **Planning**: a forecast of ARR, invoices and cash for 12 months, from signed contracts alone or with assumptions for renewals and new sales. A table compares an invented budget with the ledger.
- **Seven guided tasks** for new visitors. Each one gives the visitor the role that it needs.
- **120 test payments with known answers** in `src/eval`, scored against the matching rules. The agent has not been scored yet.

The agent run in the tour is an example written by hand, and it says so on screen. The signed-in version shows the same example when the server has no Claude API key. The agent code is tested with scripted replies and has not run against the live API yet. Google sign-in has not been tested with a real Google account.

## Run it

The tour needs Node 22 and pnpm.

```sh
pnpm install
pnpm dev
```

The signed-in version also needs PostgreSQL 16 with two roles. One owns the tables. The other, `reconcile_web`, runs the web server and cannot change or delete an entry.

```sh
createuser --pwprompt reconcile
createuser --pwprompt reconcile_web
createdb --owner reconcile reconcile
```

Copy `.env.example` to `.env` for the settings. No secret goes in that file. On a Mac, put the secrets in the Keychain. Each `set` command asks for the value and does not show it.

```sh
pnpm secrets generate                 # BETTER_AUTH_SECRET
pnpm secrets set DATABASE_URL         # postgres://reconcile_web:...@localhost:5432/reconcile
pnpm secrets set OWNER_DATABASE_URL   # postgres://reconcile:...@localhost:5432/reconcile
pnpm secrets set GOOGLE_CLIENT_SECRET
pnpm secrets set ANTHROPIC_API_KEY    # optional; without it the agent shows an example
pnpm secrets set STRIPE_SECRET_KEY       # optional; only for CARD_PAYMENTS=stripe
pnpm secrets set STRIPE_WEBHOOK_SECRET   # optional; only for CARD_PAYMENTS=stripe
pnpm secrets set SALESFORCE_CLIENT_SECRET  # optional; only for CRM_DATA=account
pnpm secrets set HUBSPOT_ACCESS_TOKEN      # optional; only for CRM_DATA=account
pnpm secrets set QUICKBOOKS_CLIENT_SECRET  # optional; only for BOOKS_DATA=account
pnpm secrets set QUICKBOOKS_REFRESH_TOKEN  # optional; only for BOOKS_DATA=account
pnpm secrets set NETSUITE_PRIVATE_KEY      # optional; only for BOOKS_DATA=account
pnpm secrets list                           # shows which are set, never their values
```

On other systems, and in containers, put each secret in its own file with the same name in `/run/secrets` or the folder in `SECRETS_DIR`. The app refuses a file in `SECRETS_DIR` that other users can read. Then run:

```sh
pnpm db:migrate
pnpm db:reset
```

`pnpm db:reset` puts the demo company back to its starting data. It deletes everything visitors did. `pnpm db:worker` does the same every night at the hour in `RESET_HOUR_UTC`, and catches up if it missed a night.

| Command           | What it does                                                                |
| ----------------- | --------------------------------------------------------------------------- |
| `pnpm test`       | Runs the calculation tests, including 1,000 generated contracts             |
| `pnpm build:tour` | Builds the tour as static files in `out/`, for any web host                 |
| `pnpm e2e`        | Clicks through the built tour at desktop and phone width                    |
| `pnpm e2e:live`   | Tests the signed-in path. Needs `pnpm build` and both test addresses        |
| `pnpm eval:cash`  | Scores the agent on the test payments. Calls the Claude API and costs money |
| `pnpm lint`       | Checks format and code rules                                                |

The database tests run only when `TEST_DATABASE_URL` is set. `TEST_WEB_DATABASE_URL` is the same database for the role `reconcile_web`. The tests delete the demo company in that database, so do not use the one you work in.

### Read a real CRM account

Do this only in a private copy. The app reads orders and never writes to the CRM. It refuses to start an import unless `ALLOWED_EMAILS` limits who can sign in.

1. Set `CRM_DATA=account` and `ALLOWED_EMAILS` in `.env`.
2. For Salesforce, make an External Client App with the client credentials flow and a user who can only read. Set `SALESFORCE_ADDRESS` and `SALESFORCE_CLIENT_ID` in `.env`, and the client secret in the Keychain.
3. For HubSpot, make an app token that can read deals, line items and companies, and put it in the Keychain.

A real order imports but cannot become a contract, because the app accepts no uploads and has no signed contract for it.

### Send the copy to a real accounting package

Do this only in a private copy, with `ALLOWED_EMAILS` and `BOOKS_DATA=account`. The entries are invented, so the app accepts only a QuickBooks sandbox company or a NetSuite sandbox or development account.

- For QuickBooks, set `QUICKBOOKS_COMPANY` and `QUICKBOOKS_CLIENT_ID` in `.env`. Put the client secret and a refresh token for the accounting scope in the Keychain. Intuit replaces the refresh token from time to time, and on a Mac the app saves the new one.
- For NetSuite, set `NETSUITE_ACCOUNT`, `NETSUITE_CLIENT_ID` and `NETSUITE_CERTIFICATE_ID` in `.env`. Put the private key in the Keychain as one line of base64, in the PKCS 8 DER form.

Then choose their account for each of ours on the account mapping page. The demo company gets new entries after each reset, so a second month sent after a reset adds to the first.

Set `NEXT_PUBLIC_LIVE_URL` when you build the tour to show the "Try it yourself" link. The link appears only after the live version answers.

## Where things are

| Folder                      | Contents                                                                  |
| --------------------------- | ------------------------------------------------------------------------- |
| `src/core`                  | Calculations. These are pure functions with no database, network or clock |
| `src/demo`                  | The invented customers and contracts                                      |
| `src/eval`                  | Test payments and scoring                                                 |
| `src/crm`                   | Reading Salesforce and HubSpot, field mapping and sample records          |
| `src/accounting`            | Copies for QuickBooks and NetSuite, and a sample of each                  |
| `src/agents`                | The five agents: their prompts, tools and limits                          |
| `src/server`, `db`          | Database rules, posting, approvals, sign-in and starting data             |
| `src/components`, `src/app` | Screens                                                                   |
| `docs/security.md`          | How the app protects keys, data and spending, and what is not covered     |
| `docs/decisions.md`         | The main design decisions and their reasons                               |

## Limits

The accounting treatment is a reading of the US standards and no accountant has checked it. Sales tax and currencies other than US dollars are left out.
