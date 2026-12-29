import { readFile } from "node:fs/promises";
import { getMigrations } from "better-auth/db/migration";
import { getPool, transaction } from "./db";

/** Makes the sign-in and visitor tables. It is safe to repeat. */
export async function migrate(): Promise<void> {
  const { runMigrations } = await getMigrations({ database: getPool() });
  await runMigrations();
  await transaction(async (client) => {
    await client.query(await readFile("db/visitors.sql", "utf8"));
  });
}
