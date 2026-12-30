import { requireVisitor } from "@/server/auth";
import { getPool } from "@/server/db";
import { billPdf } from "@/server/pdf";
import { listBills } from "@/server/purchasing";

/** Gives a bill as the supplier sent it. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireVisitor();
  const { id } = await params;
  const [bill] = /^\d{1,9}$/.test(id) ? await listBills(getPool(), { id: Number(id) }) : [];
  if (!bill) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(billPdf(bill.document)), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": 'inline; filename="bill.pdf"',
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
