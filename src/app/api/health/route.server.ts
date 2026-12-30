import { getPool } from "@/server/db";

export const dynamic = "force-dynamic";

/** The published tour calls this from another address before it links here. */
export async function GET() {
  const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };
  try {
    await getPool().query("select today from company.clock");
    return Response.json({ ok: true }, { headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
