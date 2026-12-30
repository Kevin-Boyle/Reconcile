import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultAccounts } from "@/accounting/samples";
import { findExceptions } from "@/core/contract-reading";
import { addDays, addMonths, type IsoDate, monthEnd, monthStart } from "@/core/dates";
import { DEFAULT_MAPPINGS } from "@/crm/mapping";
import { alderFinch } from "@/demo/alder-finch";
import { demoCustomers } from "@/demo/customers";
import { chargeBankFee } from "./bank";
import { applyByRules, issueServiceInvoice, lockCompany, receivePayment } from "./cash";
import type { Client } from "./db";
import { FIRST_INVOICE } from "./ledger";
import { recordExceptions } from "./orders";
import { FIRST_DAY, prepareTrouble, recordChecks, runDay, sendPayment } from "./simulator";
import { addSuppliers } from "./suppliers";

const WIRE_FEE = { amount: 4215, description: "INTERNATIONAL WIRE FEE" };
const HISTORY_STARTS: IsoDate = "2025-03-01";

/**
 * Builds the demo company from nothing. The history comes from the simulator
 * and the same posting code as the live app, so the starting books balance for
 * the same reason that later ones do.
 */
export async function resetCompany(client: Client): Promise<void> {
  await lockCompany(client);
  await client.query(await readFile(join(process.cwd(), "db/schema.sql"), "utf8"));
  await client.query("insert into company.clock (today) values ($1)", [FIRST_DAY]);
  await client.query(
    "insert into company.counters values ('entry', 1000), ('invoice', $1), ('bank', 7000), ('purchase order', 9000), ('payout', 300), ('contract', 400), ('vendor order', 5100), ('payment run', 100)",
    [FIRST_INVOICE],
  );
  await addSuppliers(client);
  const customerId = await addCustomer(client, alderFinch.customer);
  for (const { contract, habit, meter, paysByCard, purchaseOrders } of demoCustomers) {
    const id = await addCustomer(client, contract.customer);
    await client.query("insert into company.simulated_customers values ($1, $2, $3, $4)", [
      id,
      habit,
      meter ? JSON.stringify(meter) : null,
      paysByCard ?? false,
    ]);
    await client.query("insert into company.contracts values ($1, $2, $3, $4)", [
      contract.id,
      id,
      JSON.stringify(contract),
      purchaseOrders !== undefined,
    ]);
    for (const order of purchaseOrders ?? []) {
      await client.query("insert into company.purchase_orders values ($1, $2, $3, $4, $5)", [
        order.number,
        contract.id,
        order.value,
        order.starts,
        order.ends,
      ]);
    }
  }

  const tour = tourEvents(client, customerId);
  // The last ended month stays open, so that visitors have one to close.
  const openMonth = addMonths(monthStart(FIRST_DAY), -1);
  const lastDay = monthEnd(openMonth);
  for (let day = HISTORY_STARTS; day <= FIRST_DAY; day = addDays(day, 1)) {
    if (day === monthStart(day) && day <= openMonth) await lockMonthBefore(client, day);
    // The bank took this fee, and nothing in the ledger explains it yet.
    if (day === addDays(lastDay, -1)) await chargeBankFee(client, day, WIRE_FEE);
    await runDay(client, day);
    if (day === lastDay) await recordChecks(client, day);
    for (const run of tour.get(day) ?? []) await run();
  }
  // The queue also starts with a short payment and a duplicate.
  for (const kind of ["short", "duplicate"] as const) {
    const payment = await prepareTrouble(client, kind);
    if (!payment) throw new Error(`No invoice fits the starting case: ${kind}.`);
    await sendPayment(client, payment, FIRST_DAY);
  }
  // This customer pays its last invoice later, by number. If a visitor used
  // that invoice for the tour payment, the transfer goes to the queue.
  const last = alderFinch.openInvoices.at(-1);
  if (last) {
    await client.query(
      `insert into company.planned_payments (customer_id, pay_on, amount, memo, invoices)
       values ($1, $2, $3, $4, $5)`,
      [customerId, addDays(last.due, 9), last.balance, `ACH ${last.number}`, [last.number]],
    );
  }
  await client.query(
    "insert into company.connections values ('crm', 'salesforce', true), ('books', 'quickbooks', true)",
  );
  for (const [vendor, mapping] of Object.entries(DEFAULT_MAPPINGS)) {
    await client.query("insert into company.mappings values ($1, 1, $2)", [
      vendor,
      JSON.stringify(mapping),
    ]);
  }
  for (const vendor of ["quickbooks", "netsuite"] as const) {
    await client.query("insert into company.mappings values ($1, 1, $2)", [
      vendor,
      JSON.stringify(defaultAccounts(vendor)),
    ]);
  }
  for (const { contract } of demoCustomers) {
    await recordExceptions(client, contract.id, findExceptions(contract), {
      role: null,
      visitorNumber: null,
      date: contract.start,
    });
  }
  await recordChecks(client, FIRST_DAY);
}

async function lockMonthBefore(client: Client, day: IsoDate): Promise<void> {
  for (const status of ["closing", "locked"]) {
    await client.query("update company.periods set status = $1 where month = $2", [
      status,
      addMonths(day, -1),
    ]);
  }
}

async function addCustomer(client: Client, name: string): Promise<number> {
  const { rows } = await client.query(
    `insert into company.customers (name, source_system, source_id)
     values ($1, 'seed', $2) returning id`,
    [name, name.toLowerCase().replaceAll(" ", "-")],
  );
  return rows[0].id;
}

/** Gives the invoices and payments of the tour customer, by day. */
function tourEvents(client: Client, customerId: number): Map<IsoDate, (() => Promise<void>)[]> {
  const events = new Map<IsoDate, (() => Promise<void>)[]>();
  const add = (day: IsoDate, run: () => Promise<void>) =>
    events.set(day, [...(events.get(day) ?? []), run]);
  const receive = (id: string, received: IsoDate, amount: number, memo: string) =>
    add(received, async () => {
      await receivePayment(client, { id, customerId, received, amount, memo });
      await applyByRules(client, id, received);
    });
  for (const invoice of [
    ...alderFinch.history.flatMap(({ paid, amount }) =>
      paid.map(({ invoice, due }) => ({
        number: invoice,
        issued: addDays(due, -30),
        due,
        balance: amount,
      })),
    ),
    ...alderFinch.openInvoices,
  ]) {
    add(invoice.issued, () =>
      issueServiceInvoice(client, { ...invoice, customerId, amount: invoice.balance }),
    );
  }
  alderFinch.history.forEach(({ paid, received, amount }, i) => {
    receive(`BL-${5390 + i * 21}`, received, amount, `ACH ${paid[0]?.invoice}`);
  });
  receive(alderFinch.bankLine, FIRST_DAY, alderFinch.payment.amount, alderFinch.payment.memo);
  return events;
}
