import { getPool, transaction } from "./db";
import { resetCompany } from "./seed";

const HOUR = Number(process.env.RESET_HOUR_UTC ?? 8);
const DAY_MS = 86_400_000;

/** Gives the last time that a reset was due. */
export function lastReset(now: Date): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), HOUR);
  return new Date(today <= now.getTime() ? today : today - DAY_MS);
}

/** Gives the hours until the next reset, rounded up. It is never less than one. */
export function hoursToReset(now = new Date()): number {
  return Math.max(1, Math.ceil((lastReset(now).getTime() + DAY_MS - now.getTime()) / 3_600_000));
}

/** Resets the company if it has not been reset since the last due time. */
export async function resetIfDue(now = new Date()): Promise<boolean> {
  const pool = getPool();
  const { rows } = await pool.query("select to_regclass('company.clock') is not null as exists");
  if (rows[0].exists) {
    const clock = await pool.query("select started_at from company.clock");
    if (clock.rows[0]?.started_at >= lastReset(now)) return false;
  }
  await transaction((client) => resetCompany(client));
  return true;
}
