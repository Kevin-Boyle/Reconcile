import type { Cents } from "@/core/money";

/**
 * The parts of a Stripe payment event that matter here, in Stripe's own format.
 * It is written from Stripe's published types, not copied from a real account.
 */
export function samplePaymentEvent(input: {
  id: string;
  amount: Cents;
  invoice: string;
  run: string;
}) {
  return {
    id: `evt_${input.id}`,
    object: "event" as const,
    api_version: "2026-12-16.endive",
    created: 1_788_000_000,
    livemode: false as const,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: "payment_intent.succeeded" as const,
    data: {
      object: {
        id: `pi_${input.id}`,
        object: "payment_intent" as const,
        amount: input.amount,
        amount_received: input.amount,
        currency: "usd",
        latest_charge: `ch_${input.id}`,
        livemode: false,
        metadata: { invoice: input.invoice, run: input.run },
        status: "succeeded" as const,
      },
    },
  };
}
