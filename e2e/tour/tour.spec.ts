import { expect, type Page, test } from "@playwright/test";

const PAGES = [
  "/",
  "/how-it-works",
  "/tour/match",
  "/tour/match/run",
  "/tour/contract",
  "/tour/invoice",
  "/tour/agents",
];

/** Collects browser errors, so a test fails even if the page looks correct. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

for (const path of PAGES) {
  test(`${path} fits the screen and has no errors`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(path);
    await expect(page.locator("h1")).toHaveCount(1);
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(extra).toBe(0);
    expect(errors).toEqual([]);
  });
}

test("the whole tour works from start to end", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Start the tour" }).click();

  await expect(page.getByText("Not posted yet")).toBeVisible();
  await page.getByRole("button", { name: "Approve and post" }).click();
  await expect(page.getByText("Posted as JE-2291")).toBeVisible();
  await expect(page.getByText("The customer still owes $10,220.00.")).toBeVisible();
  await page.getByRole("link", { name: "Next: read a contract" }).click();

  await expect(page.getByRole("heading", { name: "Brightwater Clinics" })).toBeVisible();
  await page.getByRole("button", { name: /Payment terms/ }).click();
  await expect(page.locator("mark:visible").first()).toContainText("forty-five (45) days");
  await page.getByRole("link", { name: "Next: its July invoice" }).click();

  await expect(page.getByRole("row", { name: /Total due/ })).toContainText("$10,467.10");
  await page.getByRole("button", { name: /API calls/ }).click();
  await expect(page.getByText("1,720,000 used less 1,000,000 included")).toBeVisible();
  await page.getByRole("link", { name: "Next: the test results" }).click();

  await expect(page.getByText("That is the end of the tour")).toBeVisible();
});

test("a different choice posts its own invoices", async ({ page }) => {
  await page.goto("/tour/match");
  await page.getByRole("radio", { name: /June and August/ }).check();
  await page.getByRole("button", { name: "Approve and post" }).click();
  const entry = page.getByRole("table", { name: "Ledger entry" });
  await expect(entry).toContainText("INV-1063");
  await expect(entry).not.toContainText("INV-1051");

  await page.getByRole("button", { name: "Try this step again" }).click();
  await expect(page.getByRole("radio", { name: /The three oldest/ })).toBeChecked();
});

test("a rejected match posts nothing", async ({ page }) => {
  await page.goto("/tour/match");
  await page.getByRole("button", { name: "Reject" }).click();
  await expect(page.getByText("Nothing was posted")).toBeVisible();
  await expect(page.getByRole("table", { name: "Ledger entry" })).toHaveCount(0);
});
