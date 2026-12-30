import pg from "pg";
import { requireSecret, type SecretName } from "./secrets";

// Dates stay as YYYY-MM-DD text, so no time zone can move them. Amounts in
// cents are far below the largest safe integer, so numbers are safe for them.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError(`Too large for a number: ${value}`);
  return number;
});

export type Client = pg.PoolClient;
/** A pool or one connection. Reads accept both. */
export type Db = Pick<pg.PoolClient, "query">;

let databaseSecret: SecretName = "DATABASE_URL";

/** Makes this process connect as the owner of the tables. Only the scripts call it. */
export function connectAsOwner(): void {
  databaseSecret = "OWNER_DATABASE_URL";
}

const globals = globalThis as { reconcilePool?: pg.Pool };

/** Gives the shared pool. It connects on first use, so a build needs no database. */
export function getPool(): pg.Pool {
  if (!globals.reconcilePool) {
    // The tests use their own database, with an address that is not a secret.
    const connectionString = process.env.TEST_DATABASE_URL || requireSecret(databaseSecret);
    globals.reconcilePool = new pg.Pool({ connectionString, max: 10 });
  }
  return globals.reconcilePool;
}

/** Saves all the changes in the function together, or none of them. */
export async function transaction<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
