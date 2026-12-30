import type { Client } from "@/server/db";
import { transaction } from "@/server/db";
import { resetCompany } from "@/server/seed";

/** Every table with rows at the start. A table comes after the ones that it refers to. */
const TABLES = [
  "clock",
  "customers",
  "contracts",
  "simulated_customers",
  "purchase_orders",
  "usage_events",
  "periods",
  "counters",
  "entries",
  "entry_lines",
  "invoices",
  "invoice_lines",
  "usage_months",
  "payouts",
  "payments",
  "applications",
  "seen_invoices",
  "planned_payments",
  "day_checks",
  "late_charges",
  "bank_lines",
  "differences",
  "connections",
  "mappings",
  "exceptions",
  "vendors",
  "vendor_orders",
  "deliveries",
  "payment_runs",
  "bills",
  "supplier_events",
];

/** Builds the company once and keeps a copy, because a full build takes seconds. */
export async function saveStart(): Promise<void> {
  await transaction(async (client) => {
    await resetCompany(client);
    await client.query("drop schema if exists saved cascade; create schema saved");
    for (const table of TABLES) {
      await client.query(`create table saved.${table} as table company.${table}`);
    }
  });
}

/** Puts the saved copy back. Each test starts from it. */
export const restoreStart = () => transaction(restore);

async function restore(client: Client): Promise<void> {
  const { rows } = await client.query(
    "select tablename from pg_tables where schemaname = 'company' order by tablename",
  );
  const all = rows.map((row) => row.tablename as string);
  await client.query(
    `truncate ${all.map((table) => `company.${table}`).join(", ")} restart identity`,
  );
  for (const table of TABLES) {
    await client.query(`alter table company.${table} disable trigger user`);
    await client.query(`insert into company.${table} overriding system value table saved.${table}`);
    await client.query("set constraints all immediate");
    await client.query(`alter table company.${table} enable trigger user`);
  }
  for (const table of [
    "customers",
    "entries",
    "planned_payments",
    "late_charges",
    "bank_lines",
    "exceptions",
    "vendors",
    "deliveries",
    "bills",
    "supplier_events",
  ]) {
    await client.query(
      `select setval(pg_get_serial_sequence('company.${table}', 'id'), max(id)) from company.${table}`,
    );
  }
}
