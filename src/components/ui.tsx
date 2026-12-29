import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

const button = {
  base: "inline-flex min-h-10 items-center justify-center rounded-md border px-4 text-sm font-semibold no-underline disabled:cursor-not-allowed disabled:opacity-60",
  primary: "border-accent bg-accent text-white hover:bg-accent-deep hover:text-white",
  plain: "border-edge bg-panel text-ink hover:bg-pick hover:text-ink",
};

type Look = { look?: "primary" | "plain" };

export function Button({ look = "plain", className, ...props }: ComponentProps<"button"> & Look) {
  return <button type="button" className={cx(button.base, button[look], className)} {...props} />;
}

export function ButtonLink({
  look = "plain",
  className,
  ...props
}: ComponentProps<typeof Link> & Look) {
  return <Link className={cx(button.base, button[look], className)} {...props} />;
}

/** A proposed panel is violet with a dashed edge. Use it only for work that an agent proposed. */
export function Panel({
  proposed,
  className,
  ...props
}: ComponentProps<"section"> & { proposed?: boolean }) {
  return (
    <section
      className={cx(
        "min-w-0 rounded-lg border",
        proposed ? "border-agent border-dashed bg-agent-soft" : "border-line bg-panel",
        className,
      )}
      {...props}
    />
  );
}

export function PageHeader(props: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl/8 font-semibold tracking-tight">{props.title}</h1>
        {props.children && <p className="mt-1 text-muted">{props.children}</p>}
      </div>
      {props.action}
    </div>
  );
}

export function PanelTitle({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div>
      <h2 className="text-[15px]/[22px] font-semibold">{children}</h2>
      {note && <p className="text-[13.5px] text-muted">{note}</p>}
    </div>
  );
}

/** Record numbers use this typeface and no other text does. */
export function RecordId({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap font-mono text-[12.5px]">{children}</span>;
}

export function Table({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse text-[13.5px]/5">
        {children}
      </table>
    </div>
  );
}

const cell = "border-line border-b px-4 py-2.5 align-top sm:px-5";

export function Th({ right, className, ...props }: ComponentProps<"th"> & { right?: boolean }) {
  return (
    <th
      scope="col"
      className={cx(
        cell,
        "bg-head text-xs font-medium text-muted",
        right && "text-right",
        className,
      )}
      {...props}
    />
  );
}

export function RowHead({ className, ...props }: ComponentProps<"th">) {
  return <th scope="row" className={cx(cell, className)} {...props} />;
}

export function Td({ right, className, ...props }: ComponentProps<"td"> & { right?: boolean }) {
  return (
    <td
      className={cx(cell, right && "whitespace-nowrap text-right tabular-nums", className)}
      {...props}
    />
  );
}

export function Tick({ label, passed }: { label: string; passed: boolean }) {
  return (
    <li className="flex gap-2.5">
      <svg aria-hidden="true" width="16" height="20" viewBox="0 0 16 20" className="shrink-0">
        <path
          d={passed ? "M3 10.5l3.2 3.2L13 6.8" : "M4 6l8 8M12 6l-8 8"}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          className={passed ? "text-accent" : "text-warn"}
        />
      </svg>
      <span>
        {!passed && "Failed: "}
        {label}
      </span>
    </li>
  );
}

export function Tag({
  tone,
  children,
}: {
  tone: "agent" | "warn" | "done" | "plain";
  children: ReactNode;
}) {
  const tones = {
    agent: "bg-agent-soft text-agent-ink",
    warn: "bg-warn-soft text-warn",
    done: "bg-accent-soft text-accent-deep",
    plain: "bg-pick text-soft",
  };
  return (
    <span
      className={cx(
        "inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs/[18px] font-medium",
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}
