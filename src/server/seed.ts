import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { addDays, addMonths, type IsoDate, monthStart } from "@/core/dates";
import type { OpenInvoice } from "@/core/ledger";
import { matchPayment } from "@/core/matching";
import { alderFinch } from "@/demo/alder-finch";
import { applyPayment, getOpenInvoices, getPayment, issueInvoice, receivePayment } from "./cash";
import type { Client } from "./db";

type Event = { date: IsoDate; run: () => Promise<void> };

/**
 * Builds the demo company from nothing. It uses the same functions as the live
 * app, so the starting books balance for the same reason that later ones do.
 */
export async function resetCompany(client: Client): Promise<void> {
  await client.query(await readFile(join(process.cwd(), "db/schema.sql"), "utf8"));
  const { today } = alderFinch;
  await client.query("insert into company.clock (today) values ($1)", [today]);
  await client.query("insert into company.counters values ('entry', 2000)");
  for (let month: IsoDate = "2026-01-01"; month <= monthStart(today); month = addMonths(month, 1)) {
    await client.query("insert into company.periods values ($1, 'open')", [month]);
  }
  const { rows } = await client.query(
    `insert into company.customers (name, source_system, source_id)
     values ($1, 'seed', 'alder-finch') returning id`,
    [alderFinch.customer],
  );
  const customerId = rows[0].id as number;

  const issue = (invoice: OpenInvoice): Event => ({
    date: invoice.issued,
    run: () =>
      issueInvoice(client, {
        number: invoice.number,
        customerId,
        issued: invoice.issued,
        due: invoice.due,
        amount: invoice.balance,
      }),
  });
  const receive = (id: string, date: IsoDate, amount: number, memo: string): Event => ({
    date,
    run: async () => {
      await receivePayment(client, { id, customerId, received: date, amount, memo });
      const payment = await getPayment(client, id);
      const open = await getOpenInvoices(client, customerId);
      if (!payment) throw new Error("The payment was not saved.");
      const match = matchPayment(payment, open);
      if (match.kind !== "applied") return;
      const invoices = open.filter((invoice) => match.invoices.includes(invoice.number));
      await applyPayment(client, { payment, invoices, date });
    },
  });

  const events: Event[] = [
    ...alderFinch.history.flatMap(({ paid, received, amount }, i) =>
      paid.flatMap(({ invoice, due }) => [
        issue({ number: invoice, issued: addDays(due, -30), due, balance: amount }),
        receive(`BL-${5390 + i * 21}`, received, amount, `ACH ${invoice}`),
      ]),
    ),
    ...alderFinch.openInvoices.map(issue),
    receive(alderFinch.bankLine, today, alderFinch.payment.amount, alderFinch.payment.memo),
  ];
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const event of events) await event.run();
}
