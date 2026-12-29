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
  await expect(first.getByText(/Posted as JE-\d+/)).toBeVisible();

  await second.getByRole("button", { name: "Approve and post" }).click();
  await expect(second.getByText("This payment is matched")).toBeVisible();

  await first.getByRole("link", { name: "See the ledger" }).click();
  await expect(first.getByRole("heading", { name: /Apply BL-5517/ })).toBeVisible();
  await expect(first.getByText("Failed:")).toHaveCount(0);

  await first.getByRole("link", { name: "Queue" }).click();
  await expect(first.getByRole("link", { name: /Match a payment from/ })).toHaveCount(2);
  await expect(first.getByText(/approved a payment match/)).toHaveCount(1);
  await expect(first.getByText("first")).toHaveCount(0);

  await first.getByRole("button", { name: "Sign out" }).click();
  await expect(first).toHaveURL("/");
  await first.goto("/app");
  await expect(first).toHaveURL(/\/sign-in$/);
});

test("a visitor breaks it, fixes it by hand and moves the clock", async ({ browser }) => {
  const page = await visitor(browser, "third");
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "Send: Pay $18 too little" }).click();
  await page.getByRole("link", { name: "Open the payment" }).click();
  await expect(page.getByText(/The amount differs from the invoices in the memo/)).toBeVisible();

  const memo = await page.getByText(/The memo says ACH INV-/).textContent();
  const invoice = memo?.match(/INV-\d+/)?.[0] ?? "";
  await expect(page.getByRole("button", { name: "Post this match" })).toBeDisabled();
  await page.getByRole("checkbox", { name: invoice }).check();
  await expect(page.getByText(/\$18\.00 more than the payment/)).toBeVisible();
  await page.getByRole("button", { name: "Post this match" }).click();
  await expect(page.getByText(/Posted as JE-\d+/)).toBeVisible();
  await expect(page.getByRole("row", { name: /Processing fees/ })).toContainText("$18.00");

  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "To the end of the month" }).click();
  await expect(page.getByText(/It is now Aug 31, 2026/)).toBeVisible();

  await page.getByRole("link", { name: "See the checks on the books" }).click();
  await expect(page.getByRole("row", { name: /Aug 31, 2026/ })).toContainText("All 5 passed");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("the signed-in pages fit a phone", async ({ browser }) => {
  const page = await visitor(browser, "phone");
  await page.setViewportSize({ width: 375, height: 740 });
  const payment = await page
    .getByRole("link", { name: /Alder|Kestrel|Juniper/ })
    .first()
    .getAttribute("href");
  for (const path of ["/app", "/app/ledger", "/app/simulator", "/checks", payment ?? ""]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, path).toBeLessThanOrEqual(375);
  }
});
