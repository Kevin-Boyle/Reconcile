import { type Browser, expect, type Page, test } from "@playwright/test";

/** Signs in a new test visitor. The server accepts this only with TEST_SIGN_IN. */
async function visitor(browser: Browser, name: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/sign-in");
  const response = await context.request.post("/api/auth/sign-up/email", {
    data: { name, email: `${name}-${Date.now()}@example.com`, password: "a-long-test-password" },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(response.ok()).toBe(true);
  await page.goto("/app");
  return page;
}

test("a person who is not signed in sees only the sign-in page", async ({ page, request }) => {
  await page.goto("/app/ledger");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText("Google sign-in is not set up")).toBeVisible();
  expect((await request.get("/api/health")).ok()).toBe(true);
});

test("two visitors, one payment: the first approval counts", async ({ browser }) => {
  const first = await visitor(browser, "first");
  await first.getByRole("link", { name: /Match a payment from Alder Finch/ }).click();
  await first.getByRole("button", { name: "Ask the agent" }).click();
  await expect(first.getByText("Not posted yet")).toBeVisible();
  await expect(first.getByText("An example written by hand")).toBeVisible();

  const second = await visitor(browser, "second");
  await expect(second.getByText("Proposal ready")).toBeVisible();
  await second.getByRole("link", { name: /Match a payment from Alder Finch/ }).click();
  await expect(second.getByText("Not posted yet")).toBeVisible();

  // Another role can read the proposal and cannot approve it.
  await second.getByLabel("Role").selectOption({ label: "Auditor" });
  await expect(second.getByText("Only a billing specialist can decide this")).toBeVisible();
  await expect(second.getByRole("button", { name: "Approve and post" })).toBeDisabled();
  await second.getByLabel("Role").selectOption({ label: "Billing specialist" });
  await expect(second.getByRole("button", { name: "Approve and post" })).toBeEnabled();

  await first.getByRole("button", { name: "Approve and post" }).click();
  await expect(first.getByText("Posted as JE-2024")).toBeVisible();

  await second.getByRole("button", { name: "Approve and post" }).click();
  await expect(second.getByText("This payment is matched")).toBeVisible();

  await first.getByRole("link", { name: "See the ledger" }).click();
  await expect(first.getByRole("heading", { name: /Apply BL-5517/ })).toBeVisible();
  await expect(first.getByText("Failed:")).toHaveCount(0);

  await first.getByRole("link", { name: "Queue" }).click();
  await expect(first.getByText("All payments are matched")).toBeVisible();
  await expect(first.getByText(/approved a payment match/)).toHaveCount(1);
  await expect(first.getByText("first")).toHaveCount(0);

  await first.getByRole("button", { name: "Sign out" }).click();
  await expect(first).toHaveURL("/");
  await first.goto("/app");
  await expect(first).toHaveURL(/\/sign-in$/);
});
