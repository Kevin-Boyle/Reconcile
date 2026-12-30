"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import { signOut, switchRole } from "@/app/app/actions";
import { DEMO_COMPANY, PRODUCT } from "@/brand";
import { formatDate, type IsoDate } from "@/core/dates";
import { ROLES, type Role } from "@/server/roles";
import { cx } from "../ui";
import { TaskBanner } from "./tasks";

const MENU: { href: string; label: string; also?: string }[] = [
  { href: "/app", label: "Queue" },
  { href: "/app/orders", label: "Orders" },
  { href: "/app/contracts", label: "Contracts", also: "/app/invoices" },
  { href: "/app/renewals", label: "Renewals" },
  { href: "/app/purchasing", label: "Purchasing" },
  { href: "/app/bank", label: "Bank" },
  { href: "/app/close", label: "Close" },
  { href: "/app/reports", label: "Reports" },
  { href: "/app/planning", label: "Planning" },
  { href: "/app/ledger", label: "Ledger" },
  { href: "/app/connections", label: "Connections" },
  { href: "/app/simulator", label: "Simulator" },
];

export function AppShell(props: {
  today: IsoDate;
  role: Role;
  visitorNumber: number;
  /** Hours until the demo company goes back to its starting data. */
  hoursToReset: number;
  children: ReactNode;
}) {
  const path = usePathname();
  // The queue also owns the pages for payments, agent runs and invoices to review.
  const current =
    MENU.find(
      ({ href, also }) =>
        href !== "/app" && (path.startsWith(href) || (also && path.startsWith(also))),
    ) ?? MENU[0];
  return (
    <div className="min-h-screen">
      <div className="flex min-h-11 flex-wrap items-center gap-x-5 gap-y-1.5 bg-ink px-4 py-2 text-[13px] text-white sm:px-6">
        <strong className="font-semibold">Shared demo</strong>
        <span className="text-accent-mid">{formatDate(props.today, { year: true })}</span>
        <span className="text-accent-mid">
          Resets in {props.hoursToReset === 1 ? "an hour" : `${props.hoursToReset} hours`}
        </span>
        <form action={switchRole} className="flex items-center gap-2 sm:ml-auto">
          <label htmlFor="role" className="text-accent-mid">
            Role
          </label>
          <select
            id="role"
            name="role"
            // A new key shows the saved role after the server answers.
            key={props.role}
            defaultValue={props.role}
            onChange={(event) => event.currentTarget.form?.requestSubmit()}
            className="min-h-8 rounded border border-muted bg-ink px-2 text-white"
          >
            {Object.entries(ROLES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </form>
        <span className="text-accent-mid">You are Visitor {props.visitorNumber}</span>
        <form action={signOut}>
          <button type="submit" className="underline">
            Sign out
          </button>
        </form>
      </div>
      <div className="flex flex-col md:min-h-[calc(100vh-3rem)] md:flex-row">
        <nav
          aria-label="Main"
          className="shrink-0 border-line border-b px-4 py-2 md:w-52 md:border-b-0 md:px-3 md:py-5"
        >
          <div className="hidden px-3 pb-4 md:block">
            <div className="text-[15px] font-semibold">{DEMO_COMPANY}</div>
            <div className="text-[12.5px] text-muted">Demo company in {PRODUCT}</div>
          </div>
          <ul className="flex gap-1 overflow-x-auto md:flex-col md:gap-0.5">
            {MENU.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={item === current ? "page" : undefined}
                  className={cx(
                    "flex min-h-11 items-center rounded-md px-3 no-underline md:min-h-9",
                    item === current
                      ? "bg-pick font-semibold text-ink"
                      : "text-soft hover:bg-pick hover:text-ink",
                  )}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <main className="flex min-w-0 max-w-6xl flex-1 flex-col gap-5 px-4 pt-6 pb-12 md:border-line md:border-l sm:px-8">
          <Suspense>
            <TaskBanner />
          </Suspense>
          {props.children}
        </main>
      </div>
    </div>
  );
}
