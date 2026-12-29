import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireVisitor } from "@/server/auth";
import { cardMode, readCheckout, recordCardPayment } from "@/server/card";
import { transaction } from "@/server/db";

/**
 * Stripe sends the visitor here after a payment. The webhook can be late, so this
 * asks Stripe for the result too. The payment is recorded once, whichever comes first.
 */
export async function GET(request: Request) {
  await requireVisitor();
  const id = new URL(request.url).searchParams.get("session") ?? "";
  if (cardMode() !== "stripe" || !/^cs_test_\w{1,200}$/.test(id)) redirect("/app");
  const { invoice, intent } = await readCheckout(id);
  await transaction((client) => recordCardPayment(client, intent));
  revalidatePath("/app", "layout");
  redirect(invoice ? `/app/invoices/${encodeURIComponent(invoice)}` : "/app");
}
