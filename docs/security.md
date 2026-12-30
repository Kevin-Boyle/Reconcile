# Security

## Secrets

| Secret                     | Used for                                              |
| -------------------------- | ----------------------------------------------------- |
| `BETTER_AUTH_SECRET`       | Signs the sign-in cookies                             |
| `DATABASE_URL`             | The web server's limited database role                |
| `OWNER_DATABASE_URL`       | The migration and reset scripts                       |
| `GOOGLE_CLIENT_SECRET`     | Google sign-in                                        |
| `STRIPE_SECRET_KEY`        | Opens a payment page in a Stripe sandbox. Optional    |
| `STRIPE_WEBHOOK_SECRET`    | Proves that a message came from Stripe. Optional      |
| `SALESFORCE_CLIENT_SECRET` | Reads orders from a real Salesforce account. Optional |
| `HUBSPOT_ACCESS_TOKEN`     | Reads orders from a real HubSpot account. Optional    |
| `QUICKBOOKS_CLIENT_SECRET` | Signs in to a QuickBooks sandbox. Optional            |
| `QUICKBOOKS_REFRESH_TOKEN` | Gives access to one sandbox company. Optional         |
| `NETSUITE_PRIVATE_KEY`     | Signs in to a NetSuite test account. Optional         |
| `ANTHROPIC_API_KEY`        | The live agent. Give this key its own spending limit  |

The app looks in secret files first and then in the macOS Keychain, under the service `reconcile`. It never uses a secret from the environment. `pnpm secrets` adds, lists and removes them, and never shows a value.

## What is in place

- **Pages.** Each signed-in page and action checks the sign-in itself. Next.js can send a page without its layout, so a check in the layout alone is not enough. A test repeats real page requests without the cookie.
- **Decisions.** The server reads the visitor's role from the database for each decision. A visitor can change role, because that is part of the demo.
- **The books.** The web role cannot change or delete an entry. The database refuses an entry that does not balance.
- **The agent.** It can only propose. Each run reserves $0.50 of the daily limit before it starts, and each visitor has a daily number of runs. A visitor cannot type text for the agent.
- **Sign-in.** Google only. Attempts are limited by address. The app does not keep a visitor's address or browser, and deletes accounts after 30 days away.
- **Card payments.** The visitor types a test card on Stripe's page, never here. The app refuses a live key and a payment in real money. The webhook has no sign-in, so it accepts only a message with a fresh Stripe signature, and it stops reading after 256 KB.
- **CRM accounts.** The shared demo uses sample data. A real account needs `CRM_DATA=account` and `ALLOWED_EMAILS`, and then only those people can sign in. The app only reads. It sends the Salesforce secret only to an address of Salesforce, follows no redirects, and leaves replies out of its errors.
- **Bills.** The text of a bill is data for the agent. One kind of sample bill tells the system to approve it and names another bank account. The agent can only record values, code compares them, and a payment goes to the account on file. The web role cannot change a supplier, an order line or the text of a bill. The database refuses a second approval of the same bill number.
- **Renewals.** The agent gets six sentences that code wrote and the name of the customer, which is data. It can only propose three numbers, and code refuses a proposal outside the policy. The web role can add a contract and cannot change one, and the database allows one next term for each contract.
- **Accounting packages.** A real one needs `BOOKS_DATA=account` and `ALLOWED_EMAILS`. The app accepts only test accounts, follows no redirects, and leaves tokens out of its errors. If Intuit replaces the refresh token, the app saves the new one in the Keychain through standard input, because other users can see the arguments of a command.
- **Locked months.** The web role can move a month forward and cannot open it again.
- **Contracts.** The text of a contract is data for the agent. One sample contract contains an instruction to the reader, and the agent has no tool that could act on it. A person confirms every contract.
- **Browser rules.** Responses set a content security policy, HTTPS only, and no framing.
- **Packages.** Continuous integration stops on a known serious vulnerability.

## What is not covered

- The Keychain code was tested with a stand-in, not on a Mac.
- Card payments were tested with sample messages signed by Stripe's own library, not with a Stripe account.
- The CRM connections were tested with sample replies, not with a Salesforce or HubSpot account.
- The accounting connections were tested with samples, not with QuickBooks or NetSuite. In a container, a replaced QuickBooks token is lost at the next start.
- A program that runs as the same Mac user can ask the Keychain for these secrets.
- A container cannot read the Keychain. Something on the Mac must pass the secrets to it as files. That is not built.
- The content security policy allows inline scripts, because Next.js uses them.
- The static tour needs its web host to send these headers.
- Nobody outside the project has reviewed or attacked the app.
