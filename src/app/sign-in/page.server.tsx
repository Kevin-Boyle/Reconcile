import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PRODUCT } from "@/brand";
import { GoogleButton } from "@/components/app/google-button";
import { getVisitor, hasGoogle } from "@/server/auth";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function SignInPage() {
  if (await getVisitor()) redirect("/app");
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-5 py-10">
      <main className="w-full max-w-sm rounded-lg border border-line bg-panel p-7">
        <Link href="/" className="font-semibold text-ink no-underline">
          {PRODUCT}
        </Link>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">Try it yourself</h1>
        <p className="mt-2 text-soft">
          Everyone who signs in shares one demo company, so you may see changes that other visitors
          made.
        </p>
        <div className="mt-6">
          {hasGoogle() ? (
            <GoogleButton />
          ) : (
            <p className="rounded-md bg-warn-soft px-3 py-2 text-warn">
              Google sign-in is not set up on this server yet.
            </p>
          )}
        </div>
        <p className="mt-6 text-[13px] text-muted">
          Google shares your name and email. They are used to limit how often each person can run
          the agent. Other visitors see only a number, such as Visitor 12. Your account is deleted
          after 30 days away.
        </p>
      </main>
    </div>
  );
}
