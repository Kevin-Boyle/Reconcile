import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every secret that the app uses. None of them is read from the environment. */
export const SECRETS = {
  DATABASE_URL: "The database address for the web app. This role cannot change tables.",
  OWNER_DATABASE_URL: "The database address for setup and the nightly reset.",
  BETTER_AUTH_SECRET: "Signs the sign-in cookies. Make it with: pnpm secrets generate",
  GOOGLE_CLIENT_SECRET: "From the Google Cloud OAuth client.",
  SALESFORCE_CLIENT_SECRET: "From an External Client App. Only for a private copy of the app.",
  HUBSPOT_ACCESS_TOKEN: "From a HubSpot private app. Only for a private copy of the app.",
  QUICKBOOKS_CLIENT_SECRET: "From an Intuit developer app. Only for a private copy of the app.",
  QUICKBOOKS_REFRESH_TOKEN: "For a QuickBooks sandbox company. The app replaces it as it expires.",
  NETSUITE_PRIVATE_KEY: "The key of the NetSuite certificate, on one line of base64.",
  ANTHROPIC_API_KEY: "A separate key for this demo, with its own spending limit.",
  STRIPE_SECRET_KEY: "A test key from Stripe, for card payments. The app refuses a live key.",
  STRIPE_WEBHOOK_SECRET: "Proves that a payment message came from Stripe.",
} as const;

export type SecretName = keyof typeof SECRETS;

/** The name of the entries in the Keychain. */
export const KEYCHAIN_SERVICE = "reconcile";
const CONTAINER_FOLDER = "/run/secrets";

export interface SecretSource {
  platform: NodeJS.Platform;
  folder: string | undefined;
  /** Runs the macOS "security" tool and gives what it prints. */
  runSecurity: (args: string[]) => string;
}

const thisComputer = (): SecretSource => ({
  platform: process.platform,
  folder: process.env.SECRETS_DIR,
  // The full path stops another program with the same name from running instead.
  // The time limit is for a locked Keychain, which can wait for a person forever.
  runSecurity: (args) =>
    execFileSync("/usr/bin/security", args, {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
});

function readFile(folder: string, name: SecretName): string | null {
  const path = join(folder, name);
  let mode: number;
  try {
    mode = statSync(path).mode;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  // Docker sets the permissions in its own folder. It exists only inside the container.
  if (folder !== CONTAINER_FOLDER && (mode & 0o077) !== 0) {
    throw new Error(`Other users can read ${path}. Run: chmod 600 ${path}`);
  }
  return readFileSync(path, "utf8").trim() || null;
}

function readKeychain(source: SecretSource, name: SecretName): string | null {
  try {
    return (
      source
        .runSecurity(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", name, "-w"])
        .trim() || null
    );
  } catch (error) {
    // The tool ends with 44 if there is no such entry.
    if ((error as { status?: number }).status === 44) return null;
    // The original error can hold what the tool printed, so it is not passed on.
    throw new Error(`The Keychain did not give ${name}. Unlock it and try again.`);
  }
}

/**
 * Finds a secret. A folder of files comes first, for containers. On a Mac, the
 * Keychain comes next. The result is null if the secret is not set.
 */
export function findSecret(name: SecretName, source = thisComputer()): string | null {
  const fromFile = readFile(source.folder ?? CONTAINER_FOLDER, name);
  if (fromFile || source.folder) return fromFile;
  return source.platform === "darwin" ? readKeychain(source, name) : null;
}

const saved = new Map<SecretName, string | null>();

/** Gives a secret, or null. It is read once, so a new value needs a restart. */
export function getSecret(name: SecretName): string | null {
  let value = saved.get(name);
  if (value === undefined) {
    value = findSecret(name);
    saved.set(name, value);
    if (value === null && process.env[name]) {
      console.warn(`${name} is in the environment and is ignored. Use: pnpm secrets set ${name}`);
    }
  }
  return value;
}

export function requireSecret(name: SecretName): string {
  const value = getSecret(name);
  if (!value) throw new Error(`The secret ${name} is not set. Run: pnpm secrets set ${name}`);
  return value;
}

/**
 * Keeps a new value of a secret that its vendor replaced. Only a Mac can save it. In a
 * container the value lasts until the next start, and the log says so.
 */
export function replaceSecret(name: SecretName, value: string): void {
  // The value goes into a command for the Keychain tool, so it can hold only these letters.
  if (!/^[\w.~+/=-]+$/.test(value))
    throw new Error(`The new ${name} has letters that are not safe.`);
  saved.set(name, value);
  if (process.platform !== "darwin" || process.env.SECRETS_DIR) {
    console.warn(`${name} changed and could not be saved. Set it again before the next start.`);
    return;
  }
  execFileSync("/usr/bin/security", ["-i"], {
    input: `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -w ${value}\n`,
    timeout: 10_000,
    stdio: ["pipe", "ignore", "ignore"],
  });
}
