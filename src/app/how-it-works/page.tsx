import type { Metadata } from "next";
import Link from "next/link";
import { PRODUCT, REPOSITORY } from "@/brand";
import { ButtonLink } from "@/components/ui";

export const metadata: Metadata = { title: "How it works" };

const SECTIONS = [
  {
    title: "Who does what",
    text: "Ordinary code calculates every amount and posts every entry. Agents read documents, compare records and write proposals. They have no tool that posts an entry, sends an email or moves money. When a person approves a proposal, code checks it again and posts exactly the version they saw.",
  },
  {
    title: "How a contract becomes an invoice",
    text: "A contract is stored as dated price segments: free months, step-ups and discounts are all the same kind of record. ARR, invoices and revenue are calculated from those segments, so the three always agree. The tests bill 1,000 generated contracts under two billing alignments and check that each one adds up to its contract value to the cent.",
  },
  {
    title: "How a payment is matched",
    text: "Rules run first: an invoice number in the memo, then an exact amount, then a set of up to five invoices that adds up. If two sets add up, the rules do not guess. An agent reads the payment history and proposes one, and a person decides.",
  },
  {
    title: "How the books stay correct",
    text: "The app has its own general ledger. Money is stored as whole cents. An entry that does not balance is refused, and a posted entry is never edited, only reversed.",
  },
  {
    title: "What is simulated",
    text: "The company, its customers, its bank and its payments are invented. The accounting treatment is a reading of the US standards and has not been checked by an accountant. Sales tax and other currencies are left out.",
  },
];

export default function HowItWorksPage() {
  return (
    <div className="min-h-screen bg-panel">
      <div className="mx-auto max-w-2xl px-5 pt-7 pb-16 text-base/[26px]">
        <Link href="/" className="text-[17px] font-semibold text-ink no-underline">
          {PRODUCT}
        </Link>
        <main>
          <h1 className="mt-12 text-3xl font-semibold tracking-tight">How it works</h1>
          {SECTIONS.map((section) => (
            <section key={section.title} className="mt-8">
              <h2 className="text-lg font-semibold">{section.title}</h2>
              <p className="mt-1.5 text-soft">{section.text}</p>
            </section>
          ))}
          <div className="mt-10 flex flex-wrap gap-3">
            <ButtonLink href="/tour/match" look="primary">
              Start the tour
            </ButtonLink>
            <ButtonLink href={REPOSITORY}>Read the code</ButtonLink>
          </div>
        </main>
      </div>
    </div>
  );
}
