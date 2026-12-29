"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requestMatch } from "@/server/agent-runs";
import { getAuth, getVisitor, requireVisitor } from "@/server/auth";
import { approveMatch, type DecisionResult, rejectMatch } from "@/server/cash";
import { getPool, transaction } from "@/server/db";
import { isRole } from "@/server/roles";

// The browser can call every function in this file with any value. Each one
// checks who is calling and what they sent.

const SIGNED_OUT: DecisionResult = { ok: false, reason: "Your sign-in ended. Sign in again." };

const approval = z.object({
  proposalId: z.uuid(),
  invoices: z.array(z.string().max(20)).min(1).max(5),
});

export async function approve(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = approval.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const result = await transaction((client) =>
    approveMatch(client, { ...parsed.data, actor: visitor.actor }),
  );
  revalidatePath("/app", "layout");
  return result;
}

export async function reject(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = z.object({ proposalId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const result = await transaction((client) =>
    rejectMatch(client, { ...parsed.data, actor: visitor.actor }),
  );
  revalidatePath("/app", "layout");
  return result;
}

export async function askAgent(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = z.object({ paymentId: z.string().max(40) }).safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role === "auditor") {
    return { ok: false, reason: "An auditor can read everything and change nothing." };
  }
  const result = await requestMatch(parsed.data.paymentId, {
    id: visitor.userId,
    actor: visitor.actor,
  });
  revalidatePath("/app", "layout");
  return result;
}

export async function switchRole(form: FormData): Promise<void> {
  const visitor = await requireVisitor();
  const role = form.get("role");
  if (!isRole(role)) return;
  await getPool().query("update public.visitors set role = $2 where user_id = $1", [
    visitor.userId,
    role,
  ]);
  revalidatePath("/app", "layout");
}

export async function signOut(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() });
  redirect("/");
}
