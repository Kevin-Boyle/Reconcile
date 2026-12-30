import {
  BILL_PROMPT_VERSION,
  type BillReading,
  type BillRun,
  describeBill,
  runBillReading,
} from "@/agents/bill-reading";
import { DEFAULT_MODEL, NO_USAGE } from "@/agents/models";
import { addDays, type IsoDate } from "@/core/dates";
import { assertPostable, credit, debit } from "@/core/ledger";
import { type Cents, sum } from "@/core/money";
import {
  type AcceptedLine,
  acceptedLines,
  approverAbove,
  type BillDocument,
  type BillMatch,
  billEntry,
  billText,
  deliveryEntry,
  matchBill,
  type OpenLine,
  ORDER_LIMIT,
  type OrderLine,
  PRICE_LIMIT,
  RUN_LIMIT,
} from "@/core/purchasing";
import { type CatalogItem, catalog, OFFICE_SUPPLIER } from "@/demo/suppliers";
import { endInterruptedRuns, finishRun, runLive } from "./agent-runs";
import { type Actor, type DecisionResult, getToday, lockCompany, recordAudit } from "./cash";
import { type Client, type Db, getPool, transaction } from "./db";
import { nextNumber, postEntry } from "./ledger";
import { billPdf } from "./pdf";
import { roleName } from "./roles";

const TAKEN = "Someone else decided this first. Load the page again to see the result.";
/** The limits keep a shared demo from filling up. */
const MAX_WAITING_ORDERS = 10;
export const MAX_ITEMS = 20;

export type BillStatus = "new" | "held" | "approved" | "paid" | "rejected";

export interface SavedBill {
  id: number;
  vendorId: number;
  vendor: string;
  bankOnFile: string;
  arrived: IsoDate;
  format: "electronic" | "pdf";
  document: BillDocument;
  reading: BillReading | null;
  status: BillStatus;
  accepted: AcceptedLine[] | null;
  amount: Cents | null;
  runNumber: string | null;
  /** An earlier bill of this supplier has the same number. */
  isRepeat: boolean;
}

/** Lists the bills. Those that need a person come first. */
export async function listBills(
  db: Db,
  where: { id?: number; open?: boolean } = {},
): Promise<SavedBill[]> {
  const { rows } = await db.query(
    `select b.id, b.vendor_id as "vendorId", v.name as vendor, v.bank as "bankOnFile", b.arrived,
       b.format, b.document, b.reading, b.status, b.accepted, b.amount,
       b.run_number as "runNumber",
       exists (select 1 from company.bills x where x.vendor_id = b.vendor_id and x.id < b.id
         and x.status <> 'rejected' and x.document ->> 'number' = b.reading ->> 'number')
         as "isRepeat"
     from company.bills b join company.vendors v on v.id = b.vendor_id
     where ($1::bigint is null or b.id = $1)
       and (not $2 or b.status in ('new', 'held', 'approved'))
     order by b.status not in ('new', 'held'), b.status <> 'approved', b.arrived desc, b.id desc
     limit 100`,
    [where.id ?? null, where.open ?? false],
  );
  return rows;
}

export interface VendorOrder {
  number: string;
  vendorId: number;
  vendor: string;
  placed: IsoDate;
  lines: OpenLine[];
  total: Cents;
  status: "waiting" | "approved" | "rejected";
  deliveries: { date: IsoDate; lines: { item: string; quantity: number }[] }[];
}

/** Gives purchase orders with what arrived and what the approved bills took. */
export async function listVendorOrders(
  db: Db,
  where: { number?: string } = {},
): Promise<VendorOrder[]> {
  const { rows } = await db.query(
    `select o.number, o.vendor_id as "vendorId", v.name as vendor, o.placed, o.lines, o.total,
       o.status,
       (select coalesce(json_agg(json_build_object('date', d.date, 'lines', d.lines)
          order by d.id), '[]') from company.deliveries d where d.order_number = o.number)
         as deliveries,
       (select coalesce(json_agg(b.accepted), '[]') from company.bills b
        where b.order_number = o.number and b.accepted is not null) as accepted
     from company.vendor_orders o join company.vendors v on v.id = o.vendor_id
     where $1::text is null or o.number = $1
     order by o.status <> 'waiting', o.placed desc, o.number desc limit 50`,
    [where.number ?? null],
  );
  return rows.map(({ accepted, ...row }) => {
    const total = (lists: { item: string; quantity: number }[][], item: string) =>
      sum(lists.flat().flatMap((line) => (line.item === item ? [line.quantity] : [])));
    return {
      ...row,
      lines: (row.lines as OrderLine[]).map((line) => ({
        ...line,
        received: total(
          (row as VendorOrder).deliveries.map((delivery) => delivery.lines),
          line.item,
        ),
        billed: total(accepted, line.item),
      })),
    };
  });
}

/** Compares a bill that was read with its order and with the deliveries. */
export async function reviewBill(
  db: Db,
  bill: SavedBill,
): Promise<{ match: BillMatch; order: VendorOrder | null } | null> {
  if (!bill.reading) return null;
  const number = bill.reading.order;
  const [found] = number ? await listVendorOrders(db, { number }) : [];
  const order = found?.status === "approved" && found.vendorId === bill.vendorId ? found : null;
  const match = matchBill(bill.reading, order, {
    bank: bill.bankOnFile,
    isRepeat: bill.isRepeat,
  });
  return { match, order };
}

/** Records what arrived. The cost and the debt to the supplier start on this day. */
export async function receiveDelivery(
  client: Client,
  input: { order: string; date: IsoDate; lines: { item: string; quantity: number }[] },
): Promise<void> {
  const [order] = await listVendorOrders(client, { number: input.order });
  if (order?.status !== "approved") throw new Error(`No approved order ${input.order}.`);
  const lines = input.lines.map(({ item, quantity }) => {
    const line = order.lines.find((other) => other.item === item);
    if (!line) throw new Error(`${item} is not on ${input.order}.`);
    return { line, quantity };
  });
  const { rows } = await client.query(
    "insert into company.deliveries (order_number, date, lines) values ($1, $2, $3) returning id",
    [input.order, input.date, JSON.stringify(input.lines)],
  );
  await postEntry(client, deliveryEntry(input.date, input.order, lines), {
    type: "delivery",
    id: String(rows[0].id),
  });
}

async function saveApproval(
  client: Client,
  input: {
    bill: SavedBill;
    order: VendorOrder;
    accepted: AcceptedLine[];
    date: IsoDate;
    by: number | null;
  },
): Promise<void> {
  const { accepted, bill, by, date, order } = input;
  const accountOf = (item: string) => {
    const line = order.lines.find((other) => other.item === item);
    if (!line) throw new Error(`${item} is not on ${order.number}.`);
    return line.account;
  };
  // The order can write an item in other letters than the bill.
  const lines = accepted.map((line) => ({
    ...line,
    item:
      order.lines.find((other) => other.item.toLowerCase() === line.item.trim().toLowerCase())
        ?.item ?? line.item,
  }));
  const number = bill.reading?.number ?? bill.document.number;
  await client.query(
    `update company.bills set status = 'approved', number = $2, order_number = $3, accepted = $4,
       amount = $5, decided_by = $6 where id = $1`,
    [
      bill.id,
      number,
      order.number,
      JSON.stringify(lines),
      sum(lines.map((line) => line.quantity * line.price)),
      by,
    ],
  );
  await postEntry(client, billEntry(date, { number, vendor: bill.vendor }, lines, accountOf), {
    type: "bill",
    id: String(bill.id),
  });
}

/** Approves a bill that agrees with its order and the deliveries. Any other bill is held. */
export async function routeBill(client: Client, id: number, date: IsoDate): Promise<BillStatus> {
  const [bill] = await listBills(client, { id });
  if (!bill?.reading) throw new Error("A bill must be read before it is compared.");
  const review = await reviewBill(client, bill);
  if (review?.order && review.match.issues.length === 0 && bill.reading.unusual.length === 0) {
    const accepted = acceptedLines(review.match.lines, true);
    await saveApproval(client, { bill, order: review.order, accepted, date, by: null });
    return "approved";
  }
  await client.query("update company.bills set status = 'held' where id = $1", [id]);
  return "held";
}

/** Saves a bill that arrived. An electronic bill needs no reading, so it is compared now. */
export async function receiveBill(
  client: Client,
  input: {
    vendorId: number;
    date: IsoDate;
    format: "electronic" | "pdf";
    document: BillDocument;
    /** Reads a PDF by code, for the history. */
    readNow?: boolean;
  },
): Promise<{ id: number; status: BillStatus }> {
  const isRead = input.format === "electronic" || input.readNow === true;
  const { rows } = await client.query(
    `insert into company.bills (vendor_id, arrived, format, document, reading, status)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [
      input.vendorId,
      input.date,
      input.format,
      JSON.stringify(input.document),
      isRead ? JSON.stringify(readByCode(input.document)) : null,
      isRead ? "held" : "new",
    ],
  );
  const id: number = rows[0].id;
  return { id, status: isRead ? await routeBill(client, id, input.date) : "new" };
}

/** Takes the values of a sample bill from its source, where no model can be called. */
function readByCode({ note, ...bill }: BillDocument): BillReading {
  return { ...bill, unusual: note ? [note] : [] };
}

/** Asks the agent to read a PDF bill, then compares it. */
export async function requestBillReading(
  id: number,
  user: { id: string; actor: Actor },
): Promise<DecisionResult> {
  const [bill] = await listBills(getPool(), { id });
  if (bill?.status !== "new") return { ok: false, reason: "This bill does not need a reading." };
  await endInterruptedRuns("bill_id", id);
  const started = await getPool().query(
    `insert into company.agent_runs (agent, bill_id, status, is_example)
     values ('bill reading', $1, 'running', true) on conflict do nothing returning id`,
    [id],
  );
  const runId: string | undefined = started.rows[0]?.id;
  if (!runId) return { ok: false, reason: "The agent is already reading this bill." };

  let run: BillRun | null = null;
  try {
    run = await runLive(runId, user.id, BILL_PROMPT_VERSION, (client) =>
      runBillReading(client, DEFAULT_MODEL, {
        pdf: billPdf(bill.document),
        text: billText(bill.document),
      }),
    );
    if (!run) {
      const reading = readByCode(bill.document);
      run = { reading, reason: "", steps: describeBill(reading), usage: NO_USAGE };
    }
  } catch (error) {
    console.error("The bill reading agent failed.", error);
  }
  const finished: BillRun = run ?? {
    reading: null,
    reason: "The agent is not available. Try again later.",
    steps: [],
    usage: NO_USAGE,
  };
  return transaction(async (client) => {
    await lockCompany(client);
    const { reading } = finished;
    const isSaved = await finishRun(
      client,
      runId,
      finished,
      reading ? "proposed" : "failed",
      reading ? `Read bill ${reading.number}` : finished.reason,
    );
    if (!isSaved) {
      return {
        ok: false,
        reason: "The demo company was reset while the agent worked. Ask again.",
      };
    }
    if (!reading) return { ok: false, reason: finished.reason };
    const saved = await client.query(
      `update company.bills set reading = $2, status = 'held' where id = $1 and status = 'new'`,
      [id, JSON.stringify(reading)],
    );
    if (saved.rowCount === 0) return { ok: false, reason: TAKEN };
    const status = await routeBill(client, id, await getToday(client));
    await recordAudit(client, {
      actor: user.actor,
      action: "asked the agent to read a bill",
      subject: `${bill.vendor} ${reading.number}`,
      detail: { run: runId, status },
    });
    return { ok: true };
  });
}

/** Gives the newest run of the agent for a bill. */
export async function getBillRun(
  db: Db,
  billId: number,
): Promise<{ id: string; status: string; outcome: string | null; isExample: boolean } | null> {
  const { rows } = await db.query(
    `select id, status, outcome, is_example as "isExample" from company.agent_runs
     where bill_id = $1 order by started_at desc limit 1`,
    [billId],
  );
  return rows[0] ?? null;
}

export type BillDecision = "matched" | "billed" | "reject";

/** Who can accept the prices on a bill. */
export const priceApprover = (match: BillMatch) => approverAbove(PRICE_LIMIT, match.extra);

/**
 * Decides on a bill that was held. "matched" pays for what arrived at the lower price,
 * and "billed" accepts the prices on the bill. The supplier then bills what is left.
 */
export async function decideBill(
  client: Client,
  input: { id: number; how: BillDecision; actor: Actor },
): Promise<DecisionResult> {
  const { actor, how, id } = input;
  await lockCompany(client);
  const [bill] = await listBills(client, { id });
  if (bill?.status !== "held") return { ok: false, reason: TAKEN };
  const review = await reviewBill(client, bill);
  if (!review) return { ok: false, reason: TAKEN };
  const { match, order } = review;
  const approver = how === "billed" ? priceApprover(match) : "controller";
  if (actor.role !== approver) {
    return { ok: false, reason: `Only the ${roleName(approver)} can decide this.` };
  }
  const today = await getToday(client);
  if (how === "reject") {
    await client.query(
      "update company.bills set status = 'rejected', decided_by = $2 where id = $1",
      [id, actor.visitorNumber],
    );
  } else {
    if (!order || !(how === "billed" ? match.canPayBilled : match.canPayMatched)) {
      return { ok: false, reason: "This bill cannot be paid. Reject it." };
    }
    const accepted = acceptedLines(match.lines, how === "billed");
    await saveApproval(client, { bill, order, accepted, date: today, by: actor.visitorNumber });
  }
  // The supplier sends a new bill for anything that is still not billed.
  if (order && !bill.isRepeat && how !== "billed") {
    await client.query(
      "insert into company.supplier_events (day, order_number, plan) values ($1, $2, $3)",
      [addDays(today, 3), order.number, JSON.stringify({ kind: "bill" })],
    );
  }
  await recordAudit(client, {
    actor,
    action: {
      matched: "approved what arrived on a bill",
      billed: "approved a bill",
      reject: "rejected a bill",
    }[how],
    subject: `${bill.vendor} ${bill.reading?.number ?? ""}`,
    detail: { issues: match.issues.map((issue) => issue.kind) },
  });
  return { ok: true };
}

/** Asks for goods from the catalog. Another role must approve the order. */
export async function requestOrder(
  client: Client,
  input: { item: CatalogItem; quantity: number; actor: Actor },
): Promise<DecisionResult & { number?: string }> {
  const { actor, quantity } = input;
  if (actor.role !== "billing_specialist" && actor.role !== "account_owner") {
    return { ok: false, reason: "An account owner or a billing specialist can ask for an order." };
  }
  await lockCompany(client);
  const { rows } = await client.query(
    `select (select count(*)::int from company.vendor_orders where status = 'waiting') as waiting,
       (select id from company.vendors where name = $1) as vendor`,
    [OFFICE_SUPPLIER],
  );
  if (rows[0].waiting >= MAX_WAITING_ORDERS) {
    return { ok: false, reason: "Too many orders wait for approval. Decide some first." };
  }
  const { item, unitPrice } = catalog[input.item];
  const number = await saveOrder(client, {
    vendorId: rows[0].vendor,
    placed: await getToday(client),
    lines: [{ item, unitPrice, quantity, account: "equipment" }],
    status: "waiting",
    preparedBy: actor.visitorNumber,
  });
  await recordAudit(client, {
    actor,
    action: "asked for a purchase order",
    subject: number,
    detail: { item, quantity },
  });
  return { ok: true, number };
}

export async function saveOrder(
  client: Client,
  order: {
    vendorId: number;
    placed: IsoDate;
    lines: OrderLine[];
    status: "waiting" | "approved";
    preparedBy: number | null;
  },
): Promise<string> {
  const number = `PO-${await nextNumber(client, "vendor order")}`;
  await client.query(
    `insert into company.vendor_orders
       (number, vendor_id, placed, lines, total, status, prepared_by)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      number,
      order.vendorId,
      order.placed,
      JSON.stringify(order.lines),
      sum(order.lines.map((line) => line.quantity * line.unitPrice)),
      order.status,
      order.preparedBy,
    ],
  );
  return number;
}

export const orderApprover = (total: Cents) => approverAbove(ORDER_LIMIT, total);

export async function decideVendorOrder(
  client: Client,
  input: { number: string; approve: boolean; actor: Actor },
): Promise<DecisionResult> {
  const { actor, approve, number } = input;
  await lockCompany(client);
  const [order] = await listVendorOrders(client, { number });
  if (order?.status !== "waiting") return { ok: false, reason: TAKEN };
  const approver = orderApprover(order.total);
  if (actor.role !== approver) {
    return { ok: false, reason: `Only the ${roleName(approver)} can decide this.` };
  }
  await client.query(
    "update company.vendor_orders set status = $2, decided_by = $3 where number = $1",
    [number, approve ? "approved" : "rejected", actor.visitorNumber],
  );
  if (approve) {
    const lines = order.lines.map(({ item, quantity }) => ({ item, quantity }));
    await client.query(
      "insert into company.supplier_events (day, order_number, plan) values ($1, $2, $3)",
      [
        addDays(await getToday(client), 5),
        number,
        JSON.stringify({ kind: "delivery", lines, billAfter: 3 }),
      ],
    );
  }
  await recordAudit(client, {
    actor,
    action: approve ? "approved a purchase order" : "rejected a purchase order",
    subject: number,
  });
  return { ok: true };
}

export interface PaymentRun {
  number: string;
  prepared: IsoDate;
  total: Cents;
  status: "waiting" | "approved" | "rejected";
  bills: { id: number; vendor: string; number: string; amount: Cents; due: IsoDate }[];
}

export async function listPaymentRuns(db: Db, onlyWaiting = false): Promise<PaymentRun[]> {
  const { rows } = await db.query(
    `select r.number, r.prepared, r.total, r.status,
       (select coalesce(json_agg(json_build_object('id', b.id, 'vendor', v.name,
          'number', b.number, 'amount', b.amount, 'due', b.reading ->> 'due') order by b.id), '[]')
        from company.bills b join company.vendors v on v.id = b.vendor_id
        where b.run_number = r.number) as bills
     from company.payment_runs r where not $1 or r.status = 'waiting'
     order by r.status <> 'waiting', r.prepared desc, length(r.number) desc, r.number desc limit 10`,
    [onlyWaiting],
  );
  return rows;
}

export const runApprover = (total: Cents) => approverAbove(RUN_LIMIT, total);

/** Puts approved bills together for one payment. Nothing is paid before an approval. */
export async function prepareRun(
  client: Client,
  input: { bills: number[]; actor: Actor },
): Promise<DecisionResult> {
  const { actor } = input;
  if (actor.role !== "billing_specialist") {
    return { ok: false, reason: "Only a billing specialist can prepare a payment run." };
  }
  await lockCompany(client);
  if ((await listPaymentRuns(client, true)).length > 0) {
    return { ok: false, reason: "A payment run waits already. Decide it first." };
  }
  const ids = [...new Set(input.bills)];
  const { rows } = await client.query(
    `select amount from company.bills
     where id = any ($1::bigint[]) and status = 'approved' and run_number is null`,
    [ids],
  );
  if (rows.length === 0 || rows.length !== ids.length) return { ok: false, reason: TAKEN };
  const number = await saveRun(client, {
    ids,
    date: await getToday(client),
    total: sum(rows.map((row) => row.amount)),
    by: actor.visitorNumber,
  });
  await recordAudit(client, { actor, action: "prepared a payment run", subject: number });
  return { ok: true };
}

async function saveRun(
  client: Client,
  input: { ids: number[]; date: IsoDate; total: Cents; by: number | null },
): Promise<string> {
  const number = `PR-${await nextNumber(client, "payment run")}`;
  await client.query(
    `insert into company.payment_runs (number, prepared, prepared_by, total, status)
     values ($1, $2, $3, $4, 'waiting')`,
    [number, input.date, input.by, input.total],
  );
  await client.query("update company.bills set run_number = $1 where id = any ($2::bigint[])", [
    number,
    input.ids,
  ]);
  return number;
}

/** Pays each bill of a run from the bank account. */
async function payRun(client: Client, run: string, date: IsoDate, by: number | null) {
  const { rows } = await client.query(
    `select b.id, b.number, b.amount, v.name, v.bank from company.bills b
     join company.vendors v on v.id = b.vendor_id where b.run_number = $1 order by b.id`,
    [run],
  );
  for (const bill of rows) {
    await postEntry(
      client,
      assertPostable({
        date,
        description: `Pay bill ${bill.number} from ${bill.name}`,
        lines: [
          debit("payable", bill.amount, bill.number),
          credit("cash", bill.amount, `${run}, to the account that ends in ${bill.bank}`),
        ],
      }),
      { type: "bill payment", id: String(bill.id) },
    );
    await client.query(
      "insert into company.bank_lines (date, amount, description) values ($1, $2, $3)",
      [date, -bill.amount, `ACH ${bill.name.toUpperCase()} ${bill.number}`],
    );
  }
  await client.query("update company.bills set status = 'paid' where run_number = $1", [run]);
  await client.query(
    `update company.payment_runs set status = 'approved', decided = $2, decided_by = $3
     where number = $1`,
    [run, date, by],
  );
}

export async function decideRun(
  client: Client,
  input: { number: string; approve: boolean; actor: Actor },
): Promise<DecisionResult> {
  const { actor, approve, number } = input;
  await lockCompany(client);
  const run = (await listPaymentRuns(client, true)).find((item) => item.number === number);
  if (!run) return { ok: false, reason: TAKEN };
  const approver = runApprover(run.total);
  if (actor.role !== approver) {
    return { ok: false, reason: `Only the ${roleName(approver)} can decide this.` };
  }
  const today = await getToday(client);
  if (approve) {
    const { rows } = await client.query(
      `select coalesce(sum(debit - credit), 0)::bigint as cash from company.entry_lines
       where account = 'cash'`,
    );
    if (rows[0].cash < run.total) return { ok: false, reason: "The bank account has too little." };
    await payRun(client, number, today, actor.visitorNumber);
  } else {
    await client.query("update company.bills set run_number = null where run_number = $1", [
      number,
    ]);
    await client.query(
      `update company.payment_runs set status = 'rejected', decided = $2, decided_by = $3
       where number = $1`,
      [number, today, actor.visitorNumber],
    );
  }
  await recordAudit(client, {
    actor,
    action: approve ? "approved a payment run" : "rejected a payment run",
    subject: number,
    detail: { total: run.total },
  });
  return { ok: true };
}

/** Pays the bills that are due, as people did before the demo starts. */
export async function payDueBills(client: Client, today: IsoDate): Promise<void> {
  const { rows } = await client.query(
    `select id, amount from company.bills
     where status = 'approved' and run_number is null and reading ->> 'due' <= $1 order by id`,
    [today],
  );
  if (rows.length === 0) return;
  const number = await saveRun(client, {
    ids: rows.map((row) => row.id),
    date: today,
    total: sum(rows.map((row) => row.amount)),
    by: null,
  });
  await payRun(client, number, today, null);
}
