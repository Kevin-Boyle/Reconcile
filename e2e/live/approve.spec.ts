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
  await expect(page.getByRole("row", { name: /Aug 31, 2026/ })).toContainText("All 13 passed");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("the signed-in pages fit a phone", async ({ browser }) => {
  const page = await visitor(browser, "phone");
  await page.setViewportSize({ width: 375, height: 740 });
  const payment = await page
    .getByRole("link", { name: /Alder|Kestrel|Juniper/ })
    .first()
    .getAttribute("href");
  for (const path of [
    "/app",
    "/app/contracts",
    "/app/contracts/C-0308",
    "/app/reports",
    "/app/bank",
    "/app/orders",
    "/app/connections",
    "/app/connections/mapping",
    "/app/contracts/exceptions",
    "/app/purchasing",
    "/app/purchasing/bills/40",
    "/app/purchasing/orders/PO-5107",
    "/app/renewals",
    "/app/renewals/C-0317",
    "/app/planning?renew=80&new=5000",
    "/app/close",
    "/app/close/2026-07-01",
    "/app/connections/accounts",
    "/app/ledger",
    "/app/simulator",
    "/checks",
    payment ?? "",
  ]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, path).toBeLessThanOrEqual(375);
  }
});

test("a copied page request shows nothing without the sign-in cookie", async ({ browser }) => {
  const page = await visitor(browser, "attacker");
  const requests: { url: string; headers: Record<string, string> }[] = [];
  page.on("request", async (request) => {
    const headers = await request.allHeaders();
    if (headers.rsc && !headers["next-router-prefetch"])
      requests.push({ url: request.url(), headers });
  });
  for (const name of ["Ledger", "Contracts", "Bank", "Reports", "Queue"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  }
  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(4);
  for (const { url, headers } of requests) {
    const allowed = Object.entries(headers).filter(
      ([name]) => !name.startsWith(":") && !["cookie", "host"].includes(name),
    );
    const response = await fetch(url, { headers: Object.fromEntries(allowed), redirect: "manual" });
    expect(await response.text(), url).not.toMatch(
      /JE-\d|Alder Finch|Brightwater|Deferred revenue/,
    );
  }
});

test("the account owner corrects a meter error and issues the invoice", async ({ browser }) => {
  const page = await visitor(browser, "owner");
  await page.getByLabel("Role").selectOption({ label: "Account owner" });
  await page.getByRole("link", { name: "Simulator" }).click();
  // An earlier test can leave the clock on the last day of a month, when usage is closed.
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.getByText(/It is now/)).toBeVisible();
  await page.getByRole("button", { name: "Send: Report usage twice" }).click();
  await expect(page.getByText(/24 days of usage in one day/)).toBeVisible();
  await page.getByRole("button", { name: "To the end of the month" }).click();
  await expect(page.getByText(/It is now \w+ (30|31), 2026/)).toBeVisible();
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.getByText(/It is now \w+ 1, 2026/)).toBeVisible();
  await page.getByRole("link", { name: "Queue", exact: true }).click();
  const row = page.getByRole("row", { name: /Unusual usage/ }).first();
  await row.getByRole("link").click();
  await page.getByRole("button", { name: "Leave out the meter error" }).click();
  await expect(page.getByText(/was corrected/)).toBeVisible();
  await page.getByRole("button", { name: "Approve and issue" }).click();
  await expect(page.getByRole("heading", { name: /Invoice INV-\d+/ })).toBeVisible();
  await expect(page.getByText("Not paid yet.")).toBeVisible();
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("a dispute becomes a credit memo that the controller approves", async ({ browser }) => {
  const page = await visitor(browser, "dispute");
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "Send: Dispute an invoice" }).click();
  await page.getByRole("link", { name: "Open the invoice" }).click();
  await page.getByRole("button", { name: "Accept the dispute" }).click();
  await expect(page.getByRole("heading", { name: /Credit memo of/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/^Ledger entry/)).toBeVisible();
  await expect(page.getByRole("row", { name: /Usage revenue/ })).toBeVisible();
});

test("a payment from an unknown company finds its customer", async ({ browser }) => {
  const page = await visitor(browser, "stranger");
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "Send: Pay from an unknown company" }).click();
  await page.getByRole("link", { name: "Open the payment" }).click();
  await page.getByRole("button", { name: "Record the sender" }).click();
  await expect(page.getByText(/Posted as JE-\d+/)).toBeVisible();
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("a new visitor finishes each guided task", async ({ browser }) => {
  const page = await visitor(browser, "tasks");
  await page.getByRole("button", { name: "Start: Approve a credit" }).click();
  await expect(page.getByRole("complementary", { name: "Task" })).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/^Ledger entry/)).toBeVisible();

  await page.getByRole("link", { name: "Back to the tasks" }).click();
  await page.getByRole("button", { name: "Start: Find out why" }).click();
  await page.getByRole("button", { name: /smaller than a year/ }).click();
  await expect(page.getByText(/fixed fees alone come to \$82,680/)).toBeVisible();

  await page.getByRole("link", { name: "Back to the tasks" }).click();
  await page.getByRole("button", { name: "Start: Match a transfer" }).click();
  await expect(
    page.getByRole("heading", { name: /Match a payment from Alder Finch/ }),
  ).toBeVisible();
});

test("the bank page explains a short payout", async ({ browser }) => {
  const page = await visitor(browser, "bank");
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "Send: Send a short payout" }).click();
  await page.getByRole("link", { name: "Open the bank page" }).click();
  await page.getByRole("button", { name: "Ask the processor for the rest" }).click();
  await expect(page.getByText(/sends the rest tomorrow/)).toBeVisible();
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "Next day" }).click();
  await expect(page.getByText(/It is now/)).toBeVisible();
  await page.goto("/app/bank");
  await expect(page.getByText(/posted as JE-\d+/)).toBeVisible();
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("a card payment settles an invoice and waits at the processor", async ({ browser }) => {
  const page = await visitor(browser, "card");
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("link", { name: /^Open invoice/ }).click();
  await page.getByRole("button", { name: "Try a card that is declined" }).click();
  await expect(page.getByText(/The card was declined/)).toBeVisible();
  await page.getByRole("button", { name: /^Pay \$/ }).click();
  await expect(page.getByText(/Nothing is owed/)).toBeVisible();
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("the webhook address refuses a message when Stripe is off", async ({ request }) => {
  const reply = await request.post("/api/stripe/webhook", { data: { type: "x" } });
  expect(reply.status()).toBe(404);
});

test("an order is imported, read, confirmed and becomes a contract", async ({
  browser,
  request,
}) => {
  test.setTimeout(60_000);
  const page = await visitor(browser, "orders");
  await page.getByRole("link", { name: "Orders" }).click();
  await page.getByRole("button", { name: "Import from Salesforce" }).click();
  await expect(page.getByText("4 orders added, 1 order stopped")).toBeVisible();

  // The same sale is a contract already, so a person leaves it out.
  await page.getByRole("link", { name: "Brightwater Clinics" }).click();
  await page.getByRole("button", { name: "Leave it out" }).click();
  await expect(page.getByText("Left out")).toBeVisible();

  await page.goto("/app");
  await page.getByRole("button", { name: "Start: Confirm the terms" }).click();
  await page.getByRole("button", { name: "Ask the agent to read it" }).click();
  await expect(
    page.getByText("the contract says Net 60, and Salesforce says Net 30"),
  ).toBeVisible();
  await page.getByRole("button", { name: /Payment terms/ }).click();
  await expect(page.locator("mark:visible")).toHaveText(/sixty \(60\) days/);

  const link = await page.getByRole("link", { name: "Open the PDF" }).getAttribute("href");
  const pdf = await page.context().request.get(link ?? "");
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const signedOut = await request.get(link ?? "", { maxRedirects: 0 });
  expect(signedOut.status()).toBe(307);

  await page.getByLabel("Role").selectOption({ label: "Billing specialist" });
  await expect(page.getByText("Only the controller can decide this.")).toBeVisible();
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await expect(page.getByRole("button", { name: "Confirm the terms" })).toBeEnabled();
  await page.getByRole("button", { name: "Confirm the terms" }).click();
  await page.getByRole("link", { name: /Open contract C-0401/ }).click();
  await expect(page.getByText(/Seats are free until Oct 23, 2026/)).toBeVisible();
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("the controller corrects a mapping and changes the CRM", async ({ browser }) => {
  const page = await visitor(browser, "mapping");
  await page.getByRole("link", { name: "Connections" }).click();
  await expect(page.getByRole("button", { name: "Use HubSpot" })).toBeDisabled();
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await page.getByRole("button", { name: "Use HubSpot" }).click();
  await expect(page.getByRole("button", { name: "Switch off HubSpot" })).toBeVisible();

  await page.getByRole("link", { name: "HubSpot field mapping" }).click();
  await expect(page.getByText(/2100000403 is not in the value table/)).toBeVisible();
  await page.getByLabel("Our field for company.name").selectOption({ label: "Do not import" });
  await expect(page.getByText("Customer is not filled.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
  await page.getByLabel("Our field for company.name").selectOption({ label: "Customer" });
  await page.getByLabel("Our product for 2100000403").selectOption({ label: "Priority support" });
  await expect(page.getByText("Stops", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/^Version 2\./)).toBeVisible();

  await page.getByRole("link", { name: "Orders" }).click();
  await page.getByRole("button", { name: "Import from HubSpot" }).click();
  await expect(page.getByText("5 orders added")).toBeVisible();
});

test("July closes from start to sign-off, and its copy has no duplicates", async ({ browser }) => {
  test.setTimeout(60_000);
  const page = await visitor(browser, "close");
  await page.getByRole("button", { name: "Start: Close the books" }).click();
  await page.getByRole("button", { name: "Stop new entries" }).click();
  await page.getByRole("link", { name: "Open the bank page" }).click();
  await page.getByRole("button", { name: "Record it as a fee" }).click();
  await expect(page.getByText("Every bank line and payout is explained")).toBeVisible();

  await page.getByRole("link", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Ask the agent to explain them" }).click();
  await page.getByRole("button", { name: "Accept the explanations" }).click();
  await expect(page.getByText("Only the CFO can sign off a month.")).toBeVisible();
  await page.getByLabel("Role").selectOption({ label: "CFO" });
  await expect(page.getByRole("button", { name: "Sign off and lock" })).toBeEnabled();
  await page.getByRole("button", { name: "Sign off and lock" }).click();

  // If an earlier test moved the clock past August, the page moves on and names July.
  await expect(page.getByText(/(This month|Jul 2026) is locked/)).toBeVisible();
  await page.goto("/app/close/2026-07-01");
  await expect(page.getByRole("heading", { name: "Statements for Jul 2026" })).toBeVisible();

  await page.getByRole("button", { name: "Try to post a late entry" }).click();
  await expect(page.getByText(/The database refused it/)).toBeVisible();
  await page.getByRole("button", { name: "Send the month to QuickBooks" }).click();
  await expect(page.getByText(/^\d+ new, 0 there already, 0 refused/)).toBeVisible();
  await page.getByRole("button", { name: "Send it again to QuickBooks" }).click();
  await expect(page.getByText(/^0 new, \d+ there already, 0 refused/)).toBeVisible();

  const sheet = page.getByRole("table", { name: "Balance sheet" });
  const amount = (row: string) => sheet.getByRole("row", { name: row }).getByRole("cell").first();
  await expect(amount("Liabilities and earnings")).toHaveText(
    (await amount("Total assets").textContent()) ?? "",
  );
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("a bill that does not match is explained, resolved and paid", async ({ browser }) => {
  const page = await visitor(browser, "buyer");
  await page.getByRole("button", { name: "Start: Resolve a bill" }).click();
  await page.getByRole("button", { name: "Ask the agent to read it" }).click();
  await expect(page.getByText("Why this bill was held")).toBeVisible();
  await expect(page.getByText(/costs \$1,310 on the bill and \$1,240 on the order/)).toBeVisible();
  const pdf = await page.context().request.get(new URL("pdf", `${page.url().split("?")[0]}/`).href);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await page.getByRole("button", { name: /^Approve \$/ }).click();
  await expect(page.getByText(/^Ledger entry JE-/)).toBeVisible();

  await page.getByRole("link", { name: "Purchasing", exact: true }).first().click();
  await page.getByLabel("Role").selectOption({ label: "Billing specialist" });
  await expect(page.getByRole("checkbox", { name: /PD-2041/ })).toBeChecked();
  for (const box of await page.getByRole("checkbox", { name: /Tamsin|Bramley|Orrin/ }).all()) {
    await box.uncheck();
  }
  await page.getByRole("button", { name: /^Prepare a payment/ }).click();
  await expect(page.getByText("Only the controller can decide this.")).toBeVisible();
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await expect(page.getByRole("button", { name: "Approve and pay" })).toBeEnabled();
  await page.getByRole("button", { name: "Approve and pay" }).click();
  await expect(page.getByText("Approve and pay")).toHaveCount(0);
  await page.getByRole("link", { name: /Pennant Devices, PD-2041/ }).click();
  await expect(page.getByText(/to the account that ends in 9921/)).toBeVisible();
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});

test("a false bill is held, and an order needs a second role", async ({ browser }) => {
  const page = await visitor(browser, "careful");
  await page.getByRole("link", { name: "Simulator" }).click();
  await page.getByRole("button", { name: "Send: Send a false bill" }).click();
  await page.getByRole("link", { name: "Open the bill" }).click();
  await page.getByRole("button", { name: "Ask the agent to read it" }).click();
  await expect(page.getByText(/payment to an account that ends in 6604/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Approve|Accept)/ })).toHaveCount(0);
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await expect(page.getByRole("button", { name: "Reject the bill" })).toBeEnabled();
  await page.getByRole("button", { name: "Reject the bill" }).click();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Purchasing", exact: true }).first().click();
  await expect(page.getByRole("button", { name: /^Ask for \$/ })).toBeDisabled();
  await page.getByLabel("Role").selectOption({ label: "Account owner" });
  await expect(page.getByRole("button", { name: /^Ask for \$/ })).toBeEnabled();
  await page.getByRole("button", { name: /^Ask for \$/ }).click();
  await page.getByRole("status").getByRole("link", { name: /^PO-/ }).click();
  await expect(page.getByText("Only the controller can decide this.")).toBeVisible();
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await expect(page.getByRole("button", { name: "Approve" })).toBeEnabled();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Nothing arrived yet.")).toBeVisible();
});

test("a renewal becomes a new contract term and moves the forecast", async ({ browser }) => {
  const page = await visitor(browser, "renewer");
  // ARR from signed contracts at the end of February 2027, after the old term ends.
  const signedArr = async () => {
    await page.goto("/app/planning");
    const cell = page
      .getByRole("row", { name: /^Feb 2027/ })
      .getByRole("cell")
      .first();
    return Number((await cell.innerText()).replace(/[$,]/g, ""));
  };
  const before = await signedArr();
  await page.goto("/app");
  await page.getByRole("button", { name: "Start: Renew a contract" }).click();
  await page.getByRole("button", { name: "Ask the agent for a proposal" }).click();
  await expect(page.getByText("Proposal for the next term")).toBeVisible();
  await expect(page.getByText(/the increase for heavy use/)).toBeVisible();
  await expect(page.getByLabel("Price change")).toHaveValue("7");
  const arr = page.getByRole("row", { name: /^ARR/ });
  await expect(arr).toContainText("$112,992, $7,392 more");
  await page.getByLabel("Price change").selectOption("-5");
  await expect(arr).toContainText("$100,320, $5,280 less");
  await expect(page.getByText(/so the CFO approves it/)).toBeVisible();
  await expect(page.getByText(/You changed the terms/)).toBeVisible();
  await page.getByLabel("Price change").selectOption("7");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByText("Only the controller can decide this.")).toBeVisible();
  await page.getByLabel("Role").selectOption({ label: "Controller" });
  await expect(page.getByRole("button", { name: "Approve the renewal" })).toBeEnabled();
  await page.getByRole("button", { name: "Approve the renewal" }).click();
  await expect(page.getByText("The customer signed the next term")).toBeVisible();
  await page.getByRole("link", { name: /^Open contract C-0/ }).click();
  await expect(page.getByText(/This contract continues/)).toBeVisible();
  await expect(page.getByText(/12 months from Jan 14, 2027/)).toBeVisible();

  // A sum of contracts can end in cents, and the page shows whole dollars.
  expect(Math.abs((await signedArr()) - before - 112_992)).toBeLessThanOrEqual(1);
  await page.getByRole("link", { name: "All renew" }).click();
  await expect(page.getByRole("columnheader", { name: "ARR, assumed" })).toBeVisible();
  await expect(page.getByRole("link", { name: "All renew" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await page.getByRole("link", { name: "Renewals", exact: true }).click();
  await expect(page.getByRole("row", { name: /Brightwater Clinics/ })).toContainText("Renewed");
  await page.goto("/checks");
  await expect(page.getByText("Failed:")).toHaveCount(0);
});
