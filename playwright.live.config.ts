import { defineConfig, devices } from "@playwright/test";

const url = "http://127.0.0.1:4174";

// These tests need a database in TEST_DATABASE_URL and a build from "pnpm build".
// They delete and rebuild the demo company in that database.
export default defineConfig({
  testDir: "e2e/live",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL: url },
  webServer: {
    command:
      "tsx scripts/database.ts reset && cp -r .next/static .next/standalone/.next/ && node .next/standalone/server.js",
    url: `${url}/api/health`,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
      BETTER_AUTH_SECRET: "only-for-tests-0123456789abcdefghij",
      BETTER_AUTH_URL: url,
      TEST_SIGN_IN: "1",
      ANTHROPIC_API_KEY: "",
      HOSTNAME: "127.0.0.1",
      PORT: "4174",
    },
  },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"] } }],
});
