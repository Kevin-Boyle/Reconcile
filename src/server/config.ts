/** Reads a setting that must be a number. A wrong value stops the server, because
 * a comparison with NaN is always false and would remove a limit without a sign. */
export function numberSetting(name: string, standard: number): number {
  const text = process.env[name];
  if (!text) return standard;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number, 0 or more.`);
  return value;
}

/** Gives the address of the app. Only this computer can use plain HTTP. */
export function appAddress(text = process.env.BETTER_AUTH_URL): URL {
  if (!text) throw new Error("Set BETTER_AUTH_URL to the address of the app.");
  const url = new URL(text);
  if (url.protocol !== "https:" && !isThisComputer(url)) {
    throw new Error("BETTER_AUTH_URL must start with https:// on a public server.");
  }
  return url;
}

export const isThisComputer = (url: URL) => ["localhost", "127.0.0.1"].includes(url.hostname);

/**
 * Reads a setting that is "samples" for the shared demo and "account" for a private copy.
 * Real records must never be on a server that anyone can sign in to.
 */
export function usesAccount(name: string, text = process.env[name]): boolean {
  if (text && text !== "samples" && text !== "account") {
    throw new Error(`${name} must be samples or account.`);
  }
  if (text !== "account") return false;
  if (allowedEmails().length === 0) {
    throw new Error("Set ALLOWED_EMAILS before you connect a real account.");
  }
  return true;
}

/** The only people who can sign in, if this is set. A private copy of the app needs it. */
export const allowedEmails = (text = process.env.ALLOWED_EMAILS ?? ""): string[] =>
  text
    .toLowerCase()
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean);
