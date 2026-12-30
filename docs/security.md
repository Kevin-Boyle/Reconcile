# Security

## Secrets

| Secret                 | Used for                                             |
| ---------------------- | ---------------------------------------------------- |
| `BETTER_AUTH_SECRET`   | Signs the sign-in cookies                            |
| `DATABASE_URL`         | The web server's limited database role               |
| `OWNER_DATABASE_URL`   | The migration and reset scripts                      |
| `GOOGLE_CLIENT_SECRET` | Google sign-in                                       |
| `ANTHROPIC_API_KEY`    | The live agent. Give this key its own spending limit |

The app looks in secret files first and then in the macOS Keychain, under the service `reconcile`. It never uses a secret from the environment. `pnpm secrets` adds, lists and removes them, and never shows a value.

## What is in place

- **Pages.** Each signed-in page and action checks the sign-in itself. Next.js can send a page without its layout, so a check in the layout alone is not enough. A test repeats real page requests without the cookie.
- **Decisions.** The server reads the visitor's role from the database for each decision. A visitor can change role, because that is part of the demo.
- **The books.** The web role cannot change or delete an entry. The database refuses an entry that does not balance.
- **The agent.** It can only propose. Each run reserves $0.50 of the daily limit before it starts, and each visitor has a daily number of runs. A visitor cannot type text for the agent.
- **Sign-in.** Google only. Attempts are limited by address. The app does not keep a visitor's address or browser, and deletes accounts after 30 days away.
- **Browser rules.** Responses set a content security policy, HTTPS only, and no framing.
- **Packages.** Continuous integration stops on a known serious vulnerability.

## What is not covered

- The Keychain code was tested with a stand-in, not on a Mac.
- A program that runs as the same Mac user can ask the Keychain for these secrets.
- A container cannot read the Keychain. Something on the Mac must pass the secrets to it as files. That is not built.
- The content security policy allows inline scripts, because Next.js uses them.
- The static tour needs its web host to send these headers.
- Nobody outside the project has reviewed or attacked the app.
