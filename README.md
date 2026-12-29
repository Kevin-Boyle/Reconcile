# Reconcile

A web-based ERP demo for an invented software company. AI agents propose, people approve, and ordinary code does the arithmetic.

It takes a signed order through billing, payment and the general ledger. The company, its customers and its payments are all invented.

## What works now

- **The guided tour**, which needs no sign-in: approve a payment match, read a contract, check an invoice, see the matching test results.
- **One signed-in path**: open the queue, ask the agent to match a payment, approve or reject its proposal, and see the balanced entry in the ledger. Visitors share one company, so the first approval counts.
- **The simulator**: 25 invented customers with 18 months of history. Visitors move the clock by a day or to the end of the month, and send bad payments to see what happens. The same start and the same number of days always give the same books.
- **Checks on the books**, on a page that anyone can open. They run after every simulated day.
- **The calculation code** in `src/core`: price segments, calendar and anniversary billing, proration, usage, ARR, daily revenue, balanced ledger entries, payment matching, late charges and purchase order forecasts.
- **120 test payments with known answers** in `src/eval`, scored against the matching rules. The agent has not been scored yet.

The agent run in the tour is an example written by hand, and it says so on screen. The signed-in version shows the same example when the server has no Claude API key. The agent code is tested with scripted replies and has not run against the live API yet. Google sign-in has not been tested with a real Google account.

## Run it

The tour needs Node 22 and pnpm.

```sh
pnpm install
pnpm dev
```

The signed-in version also needs PostgreSQL 16. Create a database, copy `.env.example` to `.env` and fill it in. The comments in that file say where each value comes from. Then run:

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
| `pnpm e2e:live`   | Tests the signed-in path. Needs `pnpm build` and `TEST_DATABASE_URL`        |
| `pnpm eval:cash`  | Scores the agent on the test payments. Calls the Claude API and costs money |
| `pnpm lint`       | Checks format and code rules                                                |

The database tests run only when `TEST_DATABASE_URL` is set. They delete the demo company in that database, so do not use the one you work in.

Set `NEXT_PUBLIC_LIVE_URL` when you build the tour to show the "Try it yourself" link. The link appears only after the live version answers.

## Where things are

| Folder                      | Contents                                                                  |
| --------------------------- | ------------------------------------------------------------------------- |
| `src/core`                  | Calculations. These are pure functions with no database, network or clock |
| `src/demo`                  | The invented customers and contracts                                      |
| `src/eval`                  | Test payments and scoring                                                 |
| `src/agents`                | The matching agent: its prompt, tools and limits                          |
| `src/server`, `db`          | Database rules, posting, approvals, sign-in and starting data             |
| `src/components`, `src/app` | Screens                                                                   |
| `docs/decisions.md`         | The main design decisions and their reasons                               |

## Limits

The simulator bills a flat monthly fee and records all of it as deferred revenue. The full billing code in `src/core` is not connected to it yet, so the live company has no usage charges and no monthly revenue entries. A duplicate payment stays in the queue, because refunds are not built yet.

The accounting treatment is a reading of the US standards and no accountant has checked it. Sales tax and currencies other than US dollars are left out.
