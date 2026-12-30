import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e/tour",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:4173" },
  // The tour tests use the static files, because that is what gets published.
  webServer: {
    command: "node e2e/serve-tour.mjs out 4173",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
});
