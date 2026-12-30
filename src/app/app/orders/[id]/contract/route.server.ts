import { z } from "zod";
import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { getSignedContract, listOrders } from "@/server/orders";
import { contractPdf } from "@/server/pdf";

/** Gives the signed contract of an order. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireVisitor();
  const { id } = await params;
  const [order] = z.uuid().safeParse(id).success ? await listOrders(getPool(), id) : [];
  const signed = order && getSignedContract(order);
  if (!signed) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(contractPdf(signed.customer, signed.clauses)), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="contract.pdf"',
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
