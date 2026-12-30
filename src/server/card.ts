import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { z } from "zod";
import { type Cents, formatCents } from "@/core/money";
import { samplePaymentEvent } from "@/demo/stripe-samples";
import { payLess } from "./adjustments";
import {
  type Actor,
  applyByRules,
  type DecisionResult,
  getToday,
  lockCompany,
  receivePayment,
  recordAudit,
} from "./cash";
import { appAddress } from "./config";
import type { Client, Db } from "./db";
import { nextNumber } from "./ledger";
import { getSecret, requireSecret } from "./secrets";

const MODES = ["off", "mock", "stripe"] as const;
export type CardMode = (typeof MODES)[number];

/** Tells who takes a card payment. Only the owner of the server can change this. */
export function cardMode(text = process.env.CARD_PAYMENTS): CardMode {
  const mode = MODES.find((item) => item === (text || "mock"));
  if (!mode) throw new Error(`CARD_PAYMENTS must be one of: ${MODES.join(", ")}.`);
  return mode;
}

/** Refuses a live key, so that no real money can move. */
export function checkSandboxKey(key: string): string {
  if (!/^(sk|rk)_test_/.test(key)) {
    throw new Error("STRIPE_SECRET_KEY must be a test key. This app never takes real money.");
  }
  return key;
}

let client: Stripe | undefined;

function getStripe(): Stripe {
  client ??= new Stripe(checkSandboxKey(requireSecret("STRIPE_SECRET_KEY")), {
    maxNetworkRetries: 2,
    timeout: 10_000,
    telemetry: false,
  });
  return client;
}

/** Stripe can take no more than this in one payment. */
const MOST = 99_999_999;
const LEAST = 50;

interface Payable {
  number: string;
  customer: string;
  amount: Cents;
  /** Names the demo company between two resets. Invoice numbers come back after a reset. */
  run: string;
}

/** Gives what a card payment must cover, or a reason why it is not possible. */
async function getPayable(
  db: Db,
  number: string,
  actor: Actor,
): Promise<{ ok: true; payable: Payable } | { ok: false; reason: string }> {
  if (actor.role === "auditor") {
    return { ok: false, reason: "An auditor can read everything and change nothing." };
  }
  const { rows } = await db.query(
    `select i.number, c.name as customer, i.balance as amount,
       (select extract(epoch from started_at)::text from company.clock) as run
     from company.invoice_balances i join company.customers c on c.id = i.customer_id
     where i.number = $1`,
    [number],
  );
  const payable: Payable | undefined = rows[0];
  if (!payable || payable.amount < LEAST || payable.amount > MOST) {
    return { ok: false, reason: "This invoice has no balance that a card can pay." };
  }
  return { ok: true, payable };
}

/** Gives the newest invoice that a card can pay, for a visitor who wants to try it. */
export async function findPayable(db: Db): Promise<string | null> {
  if (cardMode() === "off") return null;
  const { rows } = await db.query(
    `select i.number from company.invoice_balances i
     where i.balance between $1 and $2
       and not exists (select 1 from company.disputes d
                       where d.invoice_number = i.number and d.status <> 'closed')
     order by i.issued desc, i.number limit 1`,
    [LEAST, MOST],
  );
  return rows[0]?.number ?? null;
}

/** What the app asks Stripe for. The visitor types the card on Stripe's page, never here. */
export function checkoutRequest(
  payable: Payable,
  address: string,
): Stripe.Checkout.SessionCreateParams {
  const metadata = { invoice: payable.number, run: payable.run };
  const page = `${address}/app/invoices/${payable.number}`;
  return {
    mode: "payment",
    // Other methods can confirm days later. The demo needs an answer at once.
    allowed_payment_method_types: ["card"],
    // The books are in US dollars only.
    adaptive_pricing: { enabled: false },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: payable.amount,
          product_data: { name: `Invoice ${payable.number}, ${payable.customer}` },
        },
      },
    ],
    client_reference_id: payable.number,
    // Stripe requires an email. This one stops visitors from giving their own.
    customer_email: "accounts.payable@example.com",
    metadata,
    payment_intent_data: { metadata },
    success_url: `${address}/api/stripe/return?session={CHECKOUT_SESSION_ID}`,
    cancel_url: page,
  };
}

/** Opens a payment page at Stripe and gives its address. */
export async function openCheckout(
  db: Db,
  input: { invoiceNumber: string; actor: Actor },
): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
  if (cardMode() !== "stripe") return { ok: false, reason: "Card payments are off." };
  const found = await getPayable(db, input.invoiceNumber, input.actor);
  if (!found.ok) return found;
  try {
    const session = await getStripe().checkout.sessions.create(
      checkoutRequest(found.payable, appAddress().origin),
    );
    if (session.url) return { ok: true, url: session.url };
  } catch (error) {
    // The text of a Stripe error can name the account, so only its type is logged.
    console.error("Stripe refused a payment page:", error instanceof Error ? error.name : "?");
  }
  return { ok: false, reason: "Stripe did not open a payment page. Try again in a minute." };
}

const paymentIntent = z.object({
  id: z.string().startsWith("pi_").max(255),
  status: z.literal("succeeded"),
  livemode: z.literal(false),
  amount_received: z.int().positive(),
  currency: z.literal("usd"),
  metadata: z.object({ invoice: z.string().max(20), run: z.string().max(40) }),
});

export type CardResult = "recorded" | "repeated" | "not ours";

/**
 * Records a payment that Stripe confirmed. Stripe can send the same news more than
 * once and in any order, so the payment's own id decides if it is new.
 */
export async function recordCardPayment(client: Client, data: unknown): Promise<CardResult> {
  const parsed = paymentIntent.safeParse(data);
  if (!parsed.success) return "not ours";
  const intent = parsed.data;
  await lockCompany(client);
  const { rows } = await client.query(
    `select i.number, i.customer_id, c.name,
       exists (select 1 from company.payments
               where source_system = 'stripe' and source_id = $2) as repeated
     from company.invoices i join company.customers c on c.id = i.customer_id
     where i.number = $1
       and $3 = (select extract(epoch from started_at)::text from company.clock)`,
    [intent.metadata.invoice, intent.id, intent.metadata.run],
  );
  const invoice = rows[0];
  if (!invoice) return "not ours";
  if (invoice.repeated) return "repeated";
  const today = await getToday(client);
  const id = `BL-${await nextNumber(client, "bank")}`;
  await receivePayment(client, {
    id,
    customerId: invoice.customer_id,
    received: today,
    amount: intent.amount_received,
    memo: `CARD ${invoice.name.toUpperCase()} ${invoice.number}`,
    method: "card",
    source: { system: "stripe", id: intent.id },
  });
  // If the balance changed on the way, the money waits in the queue for a person.
  await applyByRules(client, id, today);
  await payLess(client, invoice.number, intent.amount_received);
  await recordAudit(client, {
    actor: null,
    action: "received a card payment",
    subject: id,
    detail: { invoice: invoice.number, amount: formatCents(intent.amount_received) },
  });
  return "recorded";
}

/** Takes a simulated card. It sends a sample event through the same code as Stripe's. */
export async function payWithSample(
  client: Client,
  input: { invoiceNumber: string; card: "good" | "declined"; actor: Actor },
): Promise<DecisionResult> {
  if (cardMode() !== "mock") return { ok: false, reason: "Simulated cards are off." };
  await lockCompany(client);
  const found = await getPayable(client, input.invoiceNumber, input.actor);
  if (!found.ok) return found;
  if (input.card === "declined") {
    return { ok: false, reason: "The card was declined. Nothing was paid and nothing changed." };
  }
  const { number, amount, run } = found.payable;
  const event = samplePaymentEvent({
    id: `sample_${randomUUID().replaceAll("-", "")}`,
    amount,
    invoice: number,
    run,
  });
  const result = await recordCardPayment(client, event.data.object);
  if (result !== "recorded") throw new Error("The sample payment was not recorded.");
  return { ok: true };
}

/** Checks that Stripe signed this message. The result is null if it did not. */
export function readEvent(
  body: string,
  signature: string | null,
  secret = getSecret("STRIPE_WEBHOOK_SECRET"),
): Stripe.Event | null {
  if (!secret || !signature) return null;
  try {
    return Stripe.webhooks.constructEvent(body, signature, secret);
  } catch {
    return null;
  }
}

/** Reads a payment page from Stripe after the visitor comes back from it. */
export async function readCheckout(
  id: string,
): Promise<{ invoice: string | null; intent: unknown }> {
  const session = await getStripe().checkout.sessions.retrieve(id, {
    expand: ["payment_intent"],
  });
  return { invoice: session.client_reference_id, intent: session.payment_intent };
}
