import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { addDays, type IsoDate } from "@/core/dates";
import { alderFinch } from "@/demo/alder-finch";
import { demoCustomers } from "@/demo/customers";
import { applyByRules, issueInvoice, lockCompany, receivePayment } from "./cash";
import type { Client } from "./db";
import { FIRST_INVOICE } from "./ledger";
import { FIRST_DAY, prepareTrouble, recordChecks, runDay, sendPayment } from "./simulator";

const HISTORY_STARTS: IsoDate = "2025-03-01";

/**
 * Builds the demo company from nothing. The history comes from the simulator
 * and the same posting code as the live app, so the starting books balance for
 * the same reason that later ones do.
 */
export async function resetCompany(
  client: Client,
  /** Tests use a later date, because less history is faster to build. */
  historyStarts = HISTORY_STARTS,
): Promise<void> {
  await lockCompany(client);
  await client.query(await readFile(join(process.cwd(), "db/schema.sql"), "utf8"));
  await client.query("insert into company.clock (today) values ($1)", [FIRST_DAY]);
  await client.query(
    "insert into company.counters values ('entry', 1000), ('invoice', $1), ('bank', 7000)",
    [FIRST_INVOICE],
  );
  const customerId = await addCustomer(client, alderFinch.customer);
  for (const customer of demoCustomers) {
    await client.query(
      `insert into company.simulated_customers
         (customer_id, habit, monthly_fee, bill_day, terms, starts)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        await addCustomer(client, customer.name),
        customer.habit,
        customer.monthlyFee,
        customer.billDay,
        customer.terms,
        customer.starts,
      ],
    );
  }

  const tour = tourEvents(client, customerId);
  for (let day = historyStarts; day <= FIRST_DAY; day = addDays(day, 1)) {
    await runDay(client, day);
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
  await recordChecks(client, FIRST_DAY);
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
      issueInvoice(client, { ...invoice, customerId, amount: invoice.balance }),
    );
  }
  alderFinch.history.forEach(({ paid, received, amount }, i) => {
    receive(`BL-${5390 + i * 21}`, received, amount, `ACH ${paid[0]?.invoice}`);
  });
  receive(alderFinch.bankLine, FIRST_DAY, alderFinch.payment.amount, alderFinch.payment.memo);
  return events;
}
