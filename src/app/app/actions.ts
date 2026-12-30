"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { isBooksVendor } from "@/accounting/books";
import { isVendor, VENDORS } from "@/crm/order";
import { isCatalogItem } from "@/demo/suppliers";
import {
  type AdjustmentKind,
  decideAdjustment,
  decideDispute,
  identifySender,
  REASONS,
  requestAdjustment,
} from "@/server/adjustments";
import { requestMatch } from "@/server/agent-runs";
import { getAuth, getVisitor, requireVisitor } from "@/server/auth";
import { settleDifference } from "@/server/bank";
import { addPurchaseOrder, approveInvoice, excludeUsage } from "@/server/billing";
import {
  accountMappingInput,
  type CopyResult,
  changeBooks,
  copyMonth,
  listTheirAccounts,
  saveAccountMapping,
} from "@/server/books";
import { openCheckout, payWithSample } from "@/server/card";
import {
  type Actor,
  approveMatch,
  type DecisionResult,
  matchByHand,
  rejectMatch,
} from "@/server/cash";
import {
  acceptExplanations,
  lockMonth,
  requestExplanations,
  startClose,
  tryLateEntry,
} from "@/server/close";
import {
  CONTROLLER_ONLY,
  changeConnection,
  getConnection,
  getMapping,
  type ImportResult,
  mappingInput,
  readOrders,
  saveMapping,
  saveOrders,
} from "@/server/crm";
import { type Client, getPool, transaction } from "@/server/db";
import { decideOrder, decideTwin, requestReading } from "@/server/orders";
import {
  decideBill,
  decideRun,
  decideVendorOrder,
  MAX_ITEMS,
  prepareRun,
  requestBillReading,
  requestOrder,
} from "@/server/purchasing";
import { decideRenewal, requestRenewalDraft, sendRenewal } from "@/server/renewals";
import { isRole, type Role } from "@/server/roles";
import { advanceClock, isTrouble, makeTrouble } from "@/server/simulator";
import { isTask } from "@/server/task-list";
import { startTask } from "@/server/tasks";

// The browser can call every function in this file with any value. Each one
// checks who is calling and what they sent.

const SIGNED_OUT_REASON = "Your sign-in ended. Sign in again.";
const SIGNED_OUT: DecisionResult = { ok: false, reason: SIGNED_OUT_REASON };
const READ_ONLY = "An auditor can read everything and change nothing.";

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

const handMatch = z.object({
  paymentId: z.string().max(40),
  invoices: z.array(z.string().max(20)).min(1).max(5),
});

export async function match(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = handMatch.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const result = await transaction((client) =>
    matchByHand(client, { ...parsed.data, actor: visitor.actor }),
  );
  revalidatePath("/app", "layout");
  return result;
}

export async function moveClock(by: unknown): Promise<Awaited<ReturnType<typeof advanceClock>>> {
  const visitor = await getVisitor();
  if (!visitor) return { ok: false, reason: "Your sign-in ended. Sign in again." };
  if (by !== "day" && by !== "month") return { ok: false, reason: "The request was not valid." };
  const result = await transaction((client) => advanceClock(client, { by, actor: visitor.actor }));
  revalidatePath("/app", "layout");
  return result;
}

export async function breakIt(kind: unknown): Promise<Awaited<ReturnType<typeof makeTrouble>>> {
  const visitor = await getVisitor();
  if (!visitor) return { ok: false, reason: "Your sign-in ended. Sign in again." };
  if (!isTrouble(kind)) return { ok: false, reason: "The request was not valid." };
  const result = await transaction((client) => makeTrouble(client, { kind, actor: visitor.actor }));
  revalidatePath("/app", "layout");
  return result;
}

const draftDecision = z.discriminatedUnion("do", [
  z.object({ do: z.literal("approve"), draftId: z.uuid() }),
  z.object({ do: z.literal("add purchase order"), draftId: z.uuid() }),
  z.object({ do: z.literal("exclude"), draftId: z.uuid(), day: z.iso.date() }),
]);

export async function decideDraft(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = draftDecision.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const { actor } = visitor;
  const decision = parsed.data;
  const result = await transaction((client) => {
    if (decision.do === "approve") return approveInvoice(client, { ...decision, actor });
    if (decision.do === "exclude") return excludeUsage(client, { ...decision, actor });
    return addPurchaseOrder(client, { ...decision, actor });
  });
  revalidatePath("/app", "layout");
  return result;
}

const correction = z
  .object({
    kind: z.enum(Object.keys(REASONS) as [AdjustmentKind, ...AdjustmentKind[]]),
    invoiceNumber: z.string().max(20).optional(),
    paymentId: z.string().max(40).optional(),
    lineNumber: z.int().positive().nullable(),
    amount: z.int().positive().optional(),
    reason: z.string().max(60),
  })
  .refine((input) => Boolean(input.invoiceNumber) !== Boolean(input.paymentId));

/** Runs a change for the signed-in visitor, after the input passes its schema. */
async function change<Input, Result extends DecisionResult>(
  schema: z.ZodType<Input>,
  input: unknown,
  run: (client: Client, input: Input & { actor: Actor }) => Promise<Result>,
): Promise<Result | DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const result = await transaction((client) =>
    run(client, { ...parsed.data, actor: visitor.actor }),
  );
  revalidatePath("/app", "layout");
  return result;
}

export async function correct(input: unknown): Promise<DecisionResult & { id?: string }> {
  return change(correction, input, requestAdjustment);
}

export async function decideCorrection(input: unknown): Promise<DecisionResult> {
  return change(z.object({ id: z.uuid(), approve: z.boolean() }), input, decideAdjustment);
}

export async function answerDispute(input: unknown): Promise<DecisionResult & { id?: string }> {
  return change(z.object({ id: z.uuid(), accept: z.boolean() }), input, decideDispute);
}

export async function settle(input: unknown): Promise<DecisionResult> {
  return change(z.object({ id: z.uuid(), how: z.enum(["fee", "ask"]) }), input, settleDifference);
}

export async function payBySampleCard(input: unknown): Promise<DecisionResult> {
  const schema = z.object({
    invoiceNumber: z.string().max(20),
    card: z.enum(["good", "declined"]),
  });
  return change(schema, input, payWithSample);
}

/** Sends the visitor to a payment page at Stripe. */
export async function payAtStripe(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = z.object({ invoiceNumber: z.string().max(20) }).safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const result = await openCheckout(getPool(), { ...parsed.data, actor: visitor.actor });
  if (!result.ok) return result;
  redirect(result.url);
}

export async function sayWhoSent(input: unknown): Promise<DecisionResult> {
  const schema = z.object({ paymentId: z.string().max(40), customerId: z.int().positive() });
  return change(schema, input, identifySender);
}

export async function askAgent(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = z.object({ paymentId: z.string().max(40) }).safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role === "auditor") {
    return { ok: false, reason: READ_ONLY };
  }
  const result = await requestMatch(parsed.data.paymentId, {
    id: visitor.userId,
    actor: visitor.actor,
  });
  revalidatePath("/app", "layout");
  return result;
}

export async function connectCrm(input: unknown): Promise<DecisionResult> {
  const schema = z.object({ vendor: z.string().refine(isVendor), isOn: z.boolean() });
  return change(schema, input, changeConnection);
}

export async function approveMapping(input: unknown): Promise<DecisionResult> {
  return change(mappingInput, input, saveMapping);
}

/** Reads the orders of the CRM that is on, then saves them. */
export async function importOrders(): Promise<ImportResult> {
  const visitor = await getVisitor();
  if (!visitor) return { ok: false, reason: SIGNED_OUT_REASON };
  const { actor } = visitor;
  if (actor.role === "auditor") return { ok: false, reason: READ_ONLY };
  const { isOn, vendor } = await getConnection(getPool());
  if (!isOn) return { ok: false, reason: "The CRM is off. A controller can switch it on." };
  const { mapping, version } = await getMapping(getPool(), vendor);
  try {
    const sources = await readOrders(vendor, mapping);
    return await transaction((client) => saveOrders(client, { vendor, version, sources, actor }));
  } catch (error) {
    console.error("The import failed.", error);
    return { ok: false, reason: `${VENDORS[vendor]} did not give its orders. Try again later.` };
  } finally {
    revalidatePath("/app", "layout");
  }
}

export async function readContract(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = z.object({ id: z.uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role === "auditor") return { ok: false, reason: READ_ONLY };
  const result = await requestReading(parsed.data.id, {
    id: visitor.userId,
    actor: visitor.actor,
  });
  revalidatePath("/app", "layout");
  return result;
}

export async function confirmOrder(input: unknown): Promise<DecisionResult> {
  return change(z.object({ id: z.uuid(), approve: z.boolean() }), input, decideOrder);
}

export async function settleTwin(input: unknown): Promise<DecisionResult> {
  return change(z.object({ id: z.uuid(), isSame: z.boolean() }), input, decideTwin);
}

const monthInput = z.object({ month: z.iso.date().regex(/-01$/) });

export async function beginClose(input: unknown): Promise<DecisionResult> {
  return change(monthInput, input, startClose);
}

export async function acceptMovements(input: unknown): Promise<DecisionResult> {
  return change(monthInput, input, acceptExplanations);
}

export async function signOff(input: unknown): Promise<DecisionResult> {
  return change(monthInput, input, lockMonth);
}

export async function explainMovements(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = monthInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role === "auditor") return { ok: false, reason: READ_ONLY };
  const result = await requestExplanations(parsed.data.month, {
    id: visitor.userId,
    actor: visitor.actor,
  });
  revalidatePath("/app", "layout");
  return result;
}

/** Shows that a locked month refuses an entry. It saves nothing. */
export async function postLate(
  input: unknown,
): Promise<{ ok: true; message: string } | { ok: false; reason: string }> {
  const visitor = await getVisitor();
  if (!visitor) return { ok: false, reason: SIGNED_OUT_REASON };
  const parsed = monthInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const { message, wasRefused } = await tryLateEntry(parsed.data.month);
  return wasRefused ? { ok: true, message } : { ok: false, reason: message };
}

export async function sendCopy(input: unknown): Promise<CopyResult> {
  const visitor = await getVisitor();
  if (!visitor) return { ok: false, reason: SIGNED_OUT_REASON };
  const parsed = monthInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  const result = await copyMonth({ ...parsed.data, actor: visitor.actor });
  revalidatePath("/app", "layout");
  return result;
}

export async function connectBooks(input: unknown): Promise<DecisionResult> {
  const schema = z.object({ vendor: z.string().refine(isBooksVendor), isOn: z.boolean() });
  return change(schema, input, changeBooks);
}

export async function approveAccounts(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = accountMappingInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role !== "controller") return { ok: false, reason: CONTROLLER_ONLY };
  try {
    const known = await listTheirAccounts(parsed.data.vendor);
    return await transaction((client) =>
      saveAccountMapping(client, { ...parsed.data, known, actor: visitor.actor }),
    );
  } catch (error) {
    console.error("The account mapping was not saved.", error);
    return { ok: false, reason: "The list of accounts is not available. Try again later." };
  } finally {
    revalidatePath("/app", "layout");
  }
}

const billId = z.object({ id: z.int().positive() });

export async function readBill(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = billId.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role === "auditor") return { ok: false, reason: READ_ONLY };
  const result = await requestBillReading(parsed.data.id, {
    id: visitor.userId,
    actor: visitor.actor,
  });
  revalidatePath("/app", "layout");
  return result;
}

export async function answerBill(input: unknown): Promise<DecisionResult> {
  return change(billId.extend({ how: z.enum(["matched", "billed", "reject"]) }), input, decideBill);
}

export async function orderItems(input: unknown): Promise<DecisionResult & { number?: string }> {
  const schema = z.object({
    item: z.string().refine(isCatalogItem),
    quantity: z.int().min(1).max(MAX_ITEMS),
  });
  return change(schema, input, requestOrder);
}

export async function answerVendorOrder(input: unknown): Promise<DecisionResult> {
  const schema = z.object({ number: z.string().max(20), approve: z.boolean() });
  return change(schema, input, decideVendorOrder);
}

export async function startRun(input: unknown): Promise<DecisionResult> {
  return change(
    z.object({ bills: z.array(z.int().positive()).min(1).max(100) }),
    input,
    prepareRun,
  );
}

export async function answerRun(input: unknown): Promise<DecisionResult> {
  const schema = z.object({ number: z.string().max(20), approve: z.boolean() });
  return change(schema, input, decideRun);
}

const contractId = z.object({ contractId: z.string().regex(/^C-\d{3,6}$/) });

export async function draftRenewal(input: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  const parsed = contractId.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "The request was not valid." };
  if (visitor.actor.role === "auditor") return { ok: false, reason: READ_ONLY };
  const result = await requestRenewalDraft(parsed.data.contractId, {
    id: visitor.userId,
    actor: visitor.actor,
  });
  revalidatePath("/app", "layout");
  return result;
}

export async function sendRenewalTerms(input: unknown): Promise<DecisionResult> {
  const terms = z.object({
    months: z.int().min(1).max(60),
    priceChange: z.int().min(-100).max(100),
    seats: z.int().min(0).max(100_000),
  });
  return change(contractId.extend({ terms }), input, sendRenewal);
}

export async function answerRenewal(input: unknown): Promise<DecisionResult> {
  return change(contractId.extend({ approve: z.boolean() }), input, decideRenewal);
}

/** Gives the visitor the role of a task and opens its page. */
export async function beginTask(kind: unknown): Promise<DecisionResult> {
  const visitor = await getVisitor();
  if (!visitor) return SIGNED_OUT;
  if (!isTask(kind)) return { ok: false, reason: "The request was not valid." };
  const task = await transaction((client) => startTask(client, kind, visitor.actor.visitorNumber));
  if (!task) {
    return {
      ok: false,
      reason: "No record fits this task now. Move the clock, or check that the CRM is on.",
    };
  }
  await saveRole(visitor.userId, task.role);
  revalidatePath("/app", "layout");
  redirect(`${task.href}?task=${kind}`);
}

async function saveRole(userId: string, role: Role): Promise<void> {
  await getPool().query("update public.visitors set role = $2 where user_id = $1", [userId, role]);
}

export async function switchRole(form: FormData): Promise<void> {
  const visitor = await requireVisitor();
  const role = form.get("role");
  if (!isRole(role)) return;
  await saveRole(visitor.userId, role);
  revalidatePath("/app", "layout");
}

export async function signOut(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() });
  redirect("/");
}
