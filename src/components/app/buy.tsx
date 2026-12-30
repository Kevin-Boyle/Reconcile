"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { orderItems, startRun } from "@/app/app/actions";
import { formatDate, type IsoDate } from "@/core/dates";
import { type Cents, formatCents, sum } from "@/core/money";
import { type CatalogItem, catalog } from "@/demo/suppliers";
import { Button } from "../ui";
import { Problem } from "./live-review";

const field = "min-h-10 rounded-md border border-edge bg-panel px-3";

/** Asks for goods from a short list. A visitor types nothing but a number. */
export function OrderForm({ isAllowed, max }: { isAllowed: boolean; max: number }) {
  const [item, setItem] = useState<CatalogItem>("monitor");
  const [quantity, setQuantity] = useState(2);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const isRight = Number.isInteger(quantity) && quantity >= 1 && quantity <= max;
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await orderItems({ item, quantity });
          setProblem(result.ok ? null : result.reason);
          setMade(result.ok && "number" in result ? (result.number ?? null) : null);
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[13px] text-muted">
          Item
          <select
            value={item}
            onChange={(event) => setItem(event.target.value as CatalogItem)}
            className={`${field} text-sm text-ink`}
          >
            {Object.entries(catalog).map(([key, { item: name, unitPrice }]) => (
              <option key={key} value={key}>
                {name}, {formatCents(unitPrice)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[13px] text-muted">
          Quantity
          <input
            type="number"
            min={1}
            max={max}
            required
            value={Number.isNaN(quantity) ? "" : quantity}
            onChange={(event) => setQuantity(event.target.valueAsNumber)}
            className={`${field} w-24 text-sm text-ink`}
          />
        </label>
        <Button type="submit" disabled={busy || !isAllowed || !isRight}>
          {isRight ? `Ask for ${formatCents(quantity * catalog[item].unitPrice)}` : "Ask"}
        </Button>
      </div>
      <Problem text={problem} />
      <p role="status" className="empty:hidden">
        {made && (
          <>
            <Link href={`/app/purchasing/orders/${made}`}>{made}</Link> waits for approval.
          </>
        )}
      </p>
      {!isAllowed && (
        <p className="text-[13px] text-soft">
          An account owner or a billing specialist can ask for an order. Change your role in the bar
          at the top.
        </p>
      )}
    </form>
  );
}

export interface PayableBill {
  id: number;
  vendor: string;
  number: string;
  due: IsoDate;
  amount: Cents;
}

/** Chooses the bills of the next payment run. */
export function RunForm({ bills, isAllowed }: { bills: PayableBill[]; isAllowed: boolean }) {
  const [left, setLeft] = useState<number[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const chosen = bills.filter((bill) => !left.includes(bill.id));
  return (
    <div className="flex flex-col items-start gap-3">
      <ul className="w-full divide-y divide-line border-line border-y">
        {bills.map((bill) => (
          <li key={bill.id}>
            <label className="flex min-h-11 flex-wrap items-center gap-x-3 py-2">
              <input
                type="checkbox"
                checked={!left.includes(bill.id)}
                onChange={(event) =>
                  setLeft(
                    event.target.checked ? left.filter((id) => id !== bill.id) : [...left, bill.id],
                  )
                }
              />
              <span className="flex-1 basis-40">
                {bill.vendor}, {bill.number}
              </span>
              <span className="text-muted">Due {formatDate(bill.due)}</span>
              <span className="tabular-nums">{formatCents(bill.amount)}</span>
            </label>
          </li>
        ))}
      </ul>
      <Problem text={problem} />
      <Button
        disabled={busy || !isAllowed || chosen.length === 0}
        onClick={() =>
          start(async () => {
            const result = await startRun({ bills: chosen.map((bill) => bill.id) });
            setProblem(result.ok ? null : result.reason);
          })
        }
      >
        Prepare a payment of {formatCents(sum(chosen.map((bill) => bill.amount)))}
      </Button>
      {!isAllowed && (
        <p className="text-[13px] text-soft">
          Only a billing specialist can prepare a payment run. Change your role in the bar at the
          top.
        </p>
      )}
    </div>
  );
}
