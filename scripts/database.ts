// Prepares the database.
//   pnpm db:migrate  makes the sign-in and visitor tables. It is safe to repeat.
//   pnpm db:reset    also builds the demo company again from its starting data.
//   pnpm db:worker   does both, then stays open and resets the company every night.
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { getMigrations } from "better-auth/db/migration";
import { connectAsOwner, getPool, transaction } from "../src/server/db";
import { deleteOldVisitors, resetIfDue } from "../src/server/reset";
import { resetCompany } from "../src/server/seed";

const command = process.argv[2];
if (command !== "migrate" && command !== "reset" && command !== "worker") {
  console.error("Use: database.ts migrate | reset | worker");
  process.exit(1);
}

connectAsOwner();
const pool = getPool();
const { runMigrations } = await getMigrations({ database: pool });
await runMigrations();
await transaction(async (client) => {
  await client.query(await readFile("db/visitors.sql", "utf8"));
});
console.log("The sign-in tables are ready.");

if (command === "reset") {
  await transaction((client) => resetCompany(client));
  console.log("The demo company is at its starting data.");
}
if (command === "worker") {
  let stopped = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stopped = true;
    });
  }
  console.log("The worker is ready.");
  // It looks at the time in the database, so a reset that was missed runs at the next start.
  for (let second = 0; !stopped; second++) {
    if (second % 30 === 0) {
      try {
        if (await resetIfDue()) {
          console.log(new Date().toISOString(), "The company was reset.");
          console.log(await deleteOldVisitors(), "old visitor accounts were deleted.");
        }
      } catch (error) {
        console.error("The reset failed. The worker will try again.", error);
      }
    }
    await setTimeout(1000);
  }
}
await pool.end();
