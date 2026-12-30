import { execFileSync } from "node:child_process";
import { chmodSync, globSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appAddress, numberSetting } from "@/server/config";
import { findSecret, SECRETS, type SecretSource } from "@/server/secrets";

const mac = (runSecurity: SecretSource["runSecurity"]): SecretSource => ({
  platform: "darwin",
  folder: undefined,
  runSecurity,
});

afterEach(() => vi.unstubAllEnvs());

describe("secrets", () => {
  it("come from the Keychain on a Mac", () => {
    const calls: string[][] = [];
    const source = mac((args) => {
      calls.push(args);
      return "value-from-keychain\n";
    });
    expect(findSecret("ANTHROPIC_API_KEY", source)).toBe("value-from-keychain");
    expect(calls).toEqual([
      ["find-generic-password", "-s", "reconcile", "-a", "ANTHROPIC_API_KEY", "-w"],
    ]);
  });

  it("are null if the Keychain has no entry, and stop the app if it is locked", () => {
    const fail = (status: number) =>
      mac(() => {
        throw Object.assign(new Error("the-secret-text"), { status });
      });
    expect(findSecret("ANTHROPIC_API_KEY", fail(44))).toBeNull();
    expect(() => findSecret("ANTHROPIC_API_KEY", fail(36))).toThrow(/Unlock it/);
    expect(() => findSecret("ANTHROPIC_API_KEY", fail(36))).not.toThrow(/the-secret-text/);
  });

  it("come from a private file in a container, and never from a file that others can read", () => {
    const folder = mkdtempSync(join(tmpdir(), "secrets-"));
    const path = join(folder, "GOOGLE_CLIENT_SECRET");
    writeFileSync(path, "from-file\n", { mode: 0o600 });
    const source: SecretSource = { platform: "linux", folder, runSecurity: () => "" };
    expect(findSecret("GOOGLE_CLIENT_SECRET", source)).toBe("from-file");
    expect(findSecret("ANTHROPIC_API_KEY", source)).toBeNull();
    chmodSync(path, 0o644);
    expect(() => findSecret("GOOGLE_CLIENT_SECRET", source)).toThrow(/chmod 600/);
  });

  it("are never read from the environment", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "from-environment");
    const source: SecretSource = { platform: "linux", folder: undefined, runSecurity: () => "" };
    expect(findSecret("ANTHROPIC_API_KEY", source)).toBeNull();
  });

  it("are not in any file that git tracks", () => {
    const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
    const shapes = new RegExp(
      [
        "sk-ant-[\\w-]{20}",
        "GOCSPX-[\\w-]{10}",
        "gh[pousr]_\\w{30}",
        "AKIA\\w{16}",
        "-BEGIN [A-Z ]*PRIVATE KEY-",
      ].join("|"),
    );
    const found = files.filter((file) => {
      if (!file || /\.(png|ico|woff2?)$/.test(file)) return false;
      try {
        return shapes.test(readFileSync(file, "utf8"));
      } catch {
        return false; // The file was deleted and the change is not committed yet.
      }
    });
    expect(found).toEqual([]);
    const example = readFileSync(".env.example", "utf8");
    for (const name of Object.keys(SECRETS)) expect(example).not.toContain(`${name}=`);
  });
});

describe("settings", () => {
  it("must be numbers, so a typing mistake cannot remove a limit", () => {
    expect(numberSetting("LIMIT", 5)).toBe(5);
    vi.stubEnv("LIMIT", "0");
    expect(numberSetting("LIMIT", 5)).toBe(0);
    vi.stubEnv("LIMIT", "$5");
    expect(() => numberSetting("LIMIT", 5)).toThrow();
  });

  it("must use https, except on this computer", () => {
    expect(appAddress("http://localhost:3000").port).toBe("3000");
    expect(() => appAddress("http://demo.example.com")).toThrow(/https/);
    expect(() => appAddress("http://localhost.example.com")).toThrow(/https/);
    expect(appAddress("https://demo.example.com").origin).toBe("https://demo.example.com");
  });
});

describe("the signed-in pages", () => {
  it("each check the sign-in, because Next.js can send a page without its layout", () => {
    const pages = globSync("src/app/app/**/{page.server.tsx,route.server.ts}");
    expect(pages.length).toBeGreaterThan(5);
    const open = pages.filter(
      (page) => !readFileSync(page, "utf8").includes("await requireVisitor()"),
    );
    expect(open).toEqual([]);
  });
});
