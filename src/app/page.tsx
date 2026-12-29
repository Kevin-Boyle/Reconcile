import Link from "next/link";
import { PRODUCT } from "@/brand";
import { TryItLink } from "@/components/tour/try-it";
import { ButtonLink, cx } from "@/components/ui";
import { formatDate } from "@/core/dates";
import { formatCents } from "@/core/money";
import { alderFinch } from "@/demo/alder-finch";

const PRINCIPLES = [
  [
    "Code does the arithmetic",
    "Every amount opens to show the price, the days and the usage behind it.",
  ],
  [
    "Agents read and explain",
    "They propose a change and list the records they used. They cannot post it.",
  ],
  [
    "You approve the exact change",
    "You see the ledger entry before you approve, and only that version is posted.",
  ],
];

export default function StartPage() {
  const { choices, customer, openInvoices, payment, today } = alderFinch;
  const balance = new Map(openInvoices.map((invoice) => [invoice.number, invoice.balance]));
  return (
    <div className="min-h-screen bg-panel text-base/[25px]">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-14 px-5 pt-7 pb-14 sm:px-8">
        <header className="flex items-center justify-between">
          <strong className="text-[17px] font-semibold">{PRODUCT}</strong>
          <Link href="/how-it-works" className="text-[15px] font-medium">
            How it works
          </Link>
        </header>
        <main className="flex flex-col gap-14">
          <section className="grid items-center gap-x-14 gap-y-10 lg:grid-cols-2">
            <div className="flex flex-col gap-6">
              <h1 className="text-balance text-4xl/[1.15] font-semibold tracking-tight sm:text-[46px]/[52px]">
                A working ERP where agents propose and people approve
              </h1>
              <p className="max-w-xl text-lg/7 text-soft">
                It takes a software company’s orders through billing, payment and the books. Start
                with one bank transfer that nobody has matched yet.
              </p>
              <div className="flex flex-wrap gap-3">
                <ButtonLink href="/tour/match" look="primary" className="min-h-12 px-6 text-base">
                  Start the tour
                </ButtonLink>
                <TryItLink className="min-h-12 px-6 text-base" />
              </div>
              <p className="text-sm text-muted">
                The tour has four short steps and needs no account. The company and its customers
                are invented.
              </p>
            </div>
            <div className="flex flex-col gap-4 rounded-lg border border-line bg-page p-4 text-sm/[21px] sm:p-6">
              <div className="flex flex-wrap justify-between gap-2 rounded-lg border border-line bg-panel px-5 py-4">
                <div>
                  <div className="text-[13px] text-muted">
                    Bank transfer received {formatDate(today)}
                  </div>
                  <div className="text-base font-semibold">{customer}</div>
                  <div className="font-mono text-[12.5px] text-muted">{payment.memo}</div>
                </div>
                <div className="text-[26px]/[34px] font-semibold tabular-nums">
                  {formatCents(payment.amount)}
                </div>
              </div>
              <p className="text-soft">
                Four invoices are open. Two different sets add up to this amount.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {choices.map((choice, i) => (
                  <div
                    key={choice.title}
                    className={cx(
                      "flex flex-col gap-1 rounded-lg border px-4 py-3.5",
                      i === 0 ? "border-agent border-dashed bg-agent-soft" : "border-line bg-panel",
                    )}
                  >
                    <strong className={cx("font-semibold", i === 0 && "text-agent-ink")}>
                      {i === 0 ? "Agent’s proposal" : "Also possible"}
                    </strong>
                    {choice.invoices.map((number) => (
                      <div key={number} className="flex justify-between tabular-nums">
                        <span>{number}</span>
                        <span>{formatCents(balance.get(number) ?? 0)}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </section>
          <section className="grid gap-8 border-line border-t pt-8 text-[15px]/[23px] md:grid-cols-3">
            {PRINCIPLES.map(([title, text]) => (
              <div key={title}>
                <h2 className="mb-1.5 text-base font-semibold">{title}</h2>
                <p className="text-soft">{text}</p>
              </div>
            ))}
          </section>
        </main>
      </div>
    </div>
  );
}
