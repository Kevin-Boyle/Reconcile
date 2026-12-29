"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { DEMO_COMPANY, PRODUCT } from "@/brand";
import { cx } from "../ui";

export const TOUR_STEPS = [
  { href: "/tour/match", nav: "Cash", title: "Approve a match" },
  { href: "/tour/contract", nav: "Orders", title: "Read the contract" },
  { href: "/tour/invoice", nav: "Billing", title: "Check the invoice" },
  { href: "/tour/agents", nav: "Agents", title: "See the test results" },
] as const;

/** The menu follows the order of the work: orders, billing, cash. */
const MENU = [TOUR_STEPS[1], TOUR_STEPS[2], TOUR_STEPS[0], TOUR_STEPS[3]];

export function TourShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const index = TOUR_STEPS.findIndex((step) => path.startsWith(step.href));
  const step = TOUR_STEPS[index];

  return (
    <div className="min-h-screen">
      <div className="flex min-h-11 flex-wrap items-center gap-x-5 gap-y-1 bg-ink px-4 py-2 text-[13px] text-white sm:px-6">
        <strong className="hidden font-semibold sm:block">Guided tour</strong>
        {step && (
          <span className="text-accent-mid">
            Step {index + 1} of {TOUR_STEPS.length}: {step.title.toLowerCase()}
          </span>
        )}
        <Link href="/" className="ml-auto text-white underline hover:text-white">
          Leave tour
        </Link>
      </div>
      <div className="flex flex-col md:flex-row">
        <nav
          aria-label="Main"
          className="shrink-0 border-line border-b px-4 py-2 md:w-52 md:border-b-0 md:px-3 md:py-5"
        >
          <div className="hidden px-3 pb-4 md:block">
            <div className="text-[15px] font-semibold">{DEMO_COMPANY}</div>
            <div className="text-[12.5px] text-muted">Demo company in {PRODUCT}</div>
          </div>
          <ul className="flex gap-1 md:flex-col md:gap-0.5">
            {MENU.map((item) => {
              const current = item === step;
              return (
                <li key={item.href} className="flex-1">
                  <Link
                    href={item.href}
                    aria-current={current ? "page" : undefined}
                    className={cx(
                      "flex min-h-11 items-center justify-center rounded-md px-3 no-underline md:min-h-9 md:justify-start",
                      current
                        ? "bg-pick font-semibold text-ink"
                        : "text-soft hover:bg-pick hover:text-ink",
                    )}
                  >
                    {item.nav}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <main className="flex min-w-0 max-w-6xl flex-1 flex-col gap-5 px-4 pt-6 pb-12 md:border-line md:border-l sm:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
