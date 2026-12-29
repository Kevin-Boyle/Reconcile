// Prepares the database.
//   pnpm db:migrate  makes the sign-in and visitor tables. It is safe to repeat.
//   pnpm db:reset    also builds the demo company again from its starting data.
import { readFile } from "node:fs/promises";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { getPool, transaction } from "../src/server/db";
import { resetCompany } from "../src/server/seed";

const command = process.argv[2];
if (command !== "migrate" && command !== "reset") {
  console.error("Use: database.ts migrate | reset");
  process.exit(1);
}

const pool = getPool();
const { runMigrations } = await getMigrations(betterAuth({ database: pool }).options);
await runMigrations();
await pool.query(await readFile("db/visitors.sql", "utf8"));
console.log("The sign-in tables are ready.");

if (command === "reset") {
  await transaction(resetCompany);
  console.log("The demo company is at its starting data.");
}
await pool.end();
