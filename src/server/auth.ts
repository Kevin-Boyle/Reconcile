import "server-only";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { Actor } from "./cash";
import { allowedEmails, appAddress, isThisComputer } from "./config";
import { getPool } from "./db";
import type { Role } from "./roles";
import { getSecret, requireSecret } from "./secrets";

export const hasGoogle = () =>
  Boolean(process.env.GOOGLE_CLIENT_ID && getSecret("GOOGLE_CLIENT_SECRET"));

/** Lets tests sign in without Google. It works only at an address on this computer. */
const hasTestSignIn = () => process.env.TEST_SIGN_IN === "1" && isThisComputer(appAddress());

/** The tests have no real visitors, so their cookies need no secret. */
const cookieSecret = () =>
  hasTestSignIn() ? "only-for-tests-0123456789abcdefghij" : requireSecret("BETTER_AUTH_SECRET");

function createAuth() {
  const secret = cookieSecret();
  if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET must have 32 characters or more.");
  return betterAuth({
    database: getPool(),
    secret,
    baseURL: appAddress().origin,
    emailAndPassword: { enabled: hasTestSignIn() },
    advanced: {
      // A visitor can send any other address header, and with it avoid the sign-in limits.
      ipAddress: { ipAddressHeaders: [process.env.CLIENT_IP_HEADER || "cf-connecting-ip"] },
    },
    // The browser tests make several visitors in a few seconds.
    ...(hasTestSignIn() && { rateLimit: { enabled: false } }),
    socialProviders: hasGoogle()
      ? {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID as string,
            clientSecret: requireSecret("GOOGLE_CLIENT_SECRET"),
            prompt: "select_account",
            // Only the name and email are kept.
            mapProfileToUser: () => ({ image: undefined }),
          },
        }
      : {},
    databaseHooks: {
      session: {
        create: {
          // The sign-in page says that only the name and email are kept.
          before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }),
        },
      },
      account: {
        create: {
          // The app never calls Google for a visitor, so it does not keep the tokens.
          before: async (account) => ({
            data: { ...account, accessToken: null, refreshToken: null, idToken: null },
          }),
        },
        update: {
          before: async (account) => ({
            data: { ...account, accessToken: null, refreshToken: null, idToken: null },
          }),
        },
      },
    },
    telemetry: { enabled: false },
    plugins: [nextCookies()],
  });
}

let instance: ReturnType<typeof createAuth> | undefined;

/** Gives the sign-in service. It starts on first use, so a build needs no database. */
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

export interface Visitor {
  userId: string;
  name: string;
  actor: Actor;
}

/** Gives the signed-in visitor, or null. The first visit assigns a visitor number. */
export const getVisitor = cache(async (): Promise<Visitor | null> => {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) return null;
  const allowed = allowedEmails();
  if (
    allowed.length > 0 &&
    !(session.user.emailVerified && allowed.includes(session.user.email.toLowerCase()))
  ) {
    return null;
  }
  const pool = getPool();
  await pool.query(
    `insert into public.visitors (user_id)
     select $1 where not exists (select 1 from public.visitors where user_id = $1)
     on conflict do nothing`,
    [session.user.id],
  );
  const { rows } = await pool.query("select number, role from public.visitors where user_id = $1", [
    session.user.id,
  ]);
  return {
    userId: session.user.id,
    name: session.user.name,
    actor: { visitorNumber: rows[0].number, role: rows[0].role as Role },
  };
});

/** Gives the signed-in visitor, or goes to the sign-in page. */
export async function requireVisitor(): Promise<Visitor> {
  return (await getVisitor()) ?? redirect("/sign-in");
}
