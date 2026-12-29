// Keeps the secrets of this app in the macOS Keychain.
//   pnpm secrets list          shows which secrets are set, never their values
//   pnpm secrets set NAME      asks for a value and hides what you type
//   pnpm secrets generate      makes a new BETTER_AUTH_SECRET. It signs everyone out
//   pnpm secrets remove NAME
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { findSecret, KEYCHAIN_SERVICE, SECRETS, type SecretName } from "../src/server/secrets";

const [command, name] = process.argv.slice(2);

function stop(text: string): never {
  console.error(text);
  process.exit(1);
}

function nameFrom(text: string | undefined): SecretName {
  if (text && Object.hasOwn(SECRETS, text)) return text as SecretName;
  return stop(`Give one of these names: ${Object.keys(SECRETS).join(", ")}`);
}

/** Runs the Keychain tool. A secret must never be in the arguments, because other users can see them. */
function security(args: string[], input?: string): void {
  if (process.platform !== "darwin") {
    stop("This needs a Mac. On other systems, put one file for each secret in SECRETS_DIR.");
  }
  const { status } = spawnSync("/usr/bin/security", args, {
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });
  if (status !== 0) stop("The Keychain refused the change.");
}

if (command === "list") {
  for (const [key, text] of Object.entries(SECRETS)) {
    const isSet = findSecret(key as SecretName) !== null;
    console.log(`${isSet ? "set    " : "missing"}  ${key}  ${text}`);
  }
} else if (command === "set") {
  const key = nameFrom(name);
  // With -w last and no value, the tool asks for the value itself.
  security(["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", key, "-w"]);
  console.log(`${key} is in the Keychain. Restart the app to use it.`);
} else if (command === "generate") {
  const value = randomBytes(32).toString("base64url");
  security(
    ["-i"],
    `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a BETTER_AUTH_SECRET -w ${value}\n`,
  );
  // In this mode the tool can end without an error, so the value is read back.
  if (findSecret("BETTER_AUTH_SECRET") !== value) stop("The Keychain did not keep the value.");
  console.log("A new BETTER_AUTH_SECRET is in the Keychain. Restart the app to use it.");
} else if (command === "remove") {
  security(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", nameFrom(name)]);
} else {
  stop("Use: secrets list | set NAME | generate | remove NAME");
}
