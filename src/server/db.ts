import pg from "pg";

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

const globals = globalThis as { reconcilePool?: pg.Pool };

/** Gives the shared pool. It connects on first use, so a build needs no database. */
export function getPool(): pg.Pool {
  if (!globals.reconcilePool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("Set DATABASE_URL.");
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
