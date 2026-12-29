# Reconcile

A web-based ERP demo for an invented software company. AI agents propose, people approve, and ordinary code does the arithmetic.

It takes a signed order through billing, payment and the general ledger. The company, its customers and its payments are all invented.

## What works now

- **The guided tour**, which needs no sign-in: approve a payment match, read a contract, check an invoice, see the matching test results.
- **The calculation code** in `src/core`: price segments, calendar and anniversary billing, proration, usage, ARR, daily revenue, balanced ledger entries, payment matching, late charges and purchase order forecasts.
- **120 test payments with known answers** in `src/eval`, scored against the matching rules. The agent has not been scored yet.

The agent run in the tour is an example written by hand, and it says so on screen.

## Run it

Needs Node 22 and pnpm.

```sh
pnpm install
pnpm dev
```

| Command           | What it does                                                    |
| ----------------- | --------------------------------------------------------------- |
| `pnpm test`       | Runs the calculation tests, including 1,000 generated contracts |
| `pnpm build:tour` | Builds the tour as static files in `out/`, for any web host     |
| `pnpm e2e`        | Clicks through the built tour at desktop and phone width        |
| `pnpm lint`       | Checks format and code rules                                    |

Set `NEXT_PUBLIC_LIVE_URL` when you build the tour to show the "Try it yourself" link. The link appears only after the live version answers.

## Where things are

| Folder                      | Contents                                                                  |
| --------------------------- | ------------------------------------------------------------------------- |
| `src/core`                  | Calculations. These are pure functions with no database, network or clock |
| `src/demo`                  | The invented customers and contracts                                      |
| `src/eval`                  | Test payments and scoring                                                 |
| `src/components`, `src/app` | Screens                                                                   |
| `docs/decisions.md`         | The main design decisions and their reasons                               |

## Limits

The accounting treatment is a reading of the US standards and no accountant has checked it. Sales tax and currencies other than US dollars are left out.
