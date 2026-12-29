import { cardMode, readEvent, recordCardPayment } from "@/server/card";
import { transaction } from "@/server/db";

const MOST_BYTES = 256_000;

/**
 * Stripe calls this after a payment. The signature proves who sent it, so there is
 * no sign-in. An error gives status 500, and Stripe sends the event again.
 */
export async function POST(request: Request) {
  if (cardMode() !== "stripe") return new Response(null, { status: 404 });
  const body = await readText(request);
  const event = body && readEvent(body, request.headers.get("stripe-signature"));
  if (!event) return new Response(null, { status: 400 });
  if (event.type === "payment_intent.succeeded") {
    await transaction((client) => recordCardPayment(client, event.data.object));
  }
  return Response.json({ received: true });
}

/** Reads the body as it was sent, and stops early if it is too large. */
async function readText(request: Request): Promise<string | null> {
  if (!request.body) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body) {
    size += part.length;
    if (size > MOST_BYTES) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
