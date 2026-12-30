"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { answerDispute, correct, decideCorrection, sayWhoSent } from "@/app/app/actions";
import { type Cents, formatCents } from "@/core/money";
import { Button, Panel, PanelTitle } from "../ui";
import { Problem } from "./live-review";

const field = "min-h-10 w-full rounded-md border border-edge bg-panel px-3";

/** One correction that fits this invoice or payment. */
export interface CorrectionOption {
  label: string;
  kind: "credit memo" | "waiver" | "refund" | "write-off";
  lineNumber: number | null;
  /** The most that it can be. */
  most: Cents;
  reasons: readonly string[];
}

/** Lets a billing specialist prepare a correction. Another role approves it. */
export function CorrectionForm(props: {
  title: string;
  invoiceNumber?: string;
  paymentId?: string;
  options: CorrectionOption[];
  canPrepare: boolean;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState(0);
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const option = props.options[choice];
  if (!option) return null;
  const isCredit = option.kind === "credit memo";
  const send = () =>
    start(async () => {
      const result = await correct({
        kind: option.kind,
        lineNumber: option.lineNumber,
        invoiceNumber: props.invoiceNumber,
        paymentId: props.paymentId,
        reason: option.reasons.includes(reason) ? reason : option.reasons[0],
        ...(isCredit && amount && { amount: Math.round(Number(amount) * 100) }),
      });
      if (result.ok && result.id) router.push(`/app/corrections/${result.id}`);
      else setProblem(result.ok ? null : result.reason);
    });
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle note="You prepare it, and a controller or the CFO approves it.">
        {props.title}
      </PanelTitle>
      {props.options.length === 1 ? (
        <p>
          {option.label}, {formatCents(option.most)}
        </p>
      ) : (
        <label className="w-full">
          <span className="mb-1 block font-medium">Correction</span>
          <select
            className={field}
            value={choice}
            onChange={(event) => {
              setChoice(Number(event.target.value));
              setAmount("");
            }}
          >
            {props.options.map((item, i) => (
              <option key={item.label} value={i}>
                {item.label}, {item.kind === "credit memo" && "up to "}
                {formatCents(item.most)}
              </option>
            ))}
          </select>
        </label>
      )}
      {isCredit && (
        <label className="w-full">
          <span className="mb-1 block font-medium">Amount in dollars</span>
          <input
            className={field}
            type="number"
            inputMode="decimal"
            min="0.01"
            step="0.01"
            max={option.most / 100}
            placeholder={(option.most / 100).toFixed(2)}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
      )}
      <label className="w-full">
        <span className="mb-1 block font-medium">Reason</span>
        <select
          className={field}
          value={option.reasons.includes(reason) ? reason : option.reasons[0]}
          onChange={(event) => setReason(event.target.value)}
        >
          {option.reasons.map((text) => (
            <option key={text}>{text}</option>
          ))}
        </select>
      </label>
      <Problem text={problem} />
      <Button disabled={busy || !props.canPrepare} onClick={send}>
        Send for approval
      </Button>
      {!props.canPrepare && <WrongRole>Only a billing specialist can prepare this.</WrongRole>}
    </Panel>
  );
}

function WrongRole({ children }: { children: ReactNode }) {
  return (
    <p className="text-[13px] text-soft">{children} Change your role in the bar at the top.</p>
  );
}

/** Two buttons for a decision that the server checks again. */
export function Decision(props: {
  id: string;
  what: "correction" | "dispute";
  yes: string;
  no: string;
  canDecide: boolean;
  /** Who can decide, for a person with another role. */
  who: string;
}) {
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const decide = (yes: boolean) =>
    start(async () => {
      const result =
        props.what === "correction"
          ? await decideCorrection({ id: props.id, approve: yes })
          : await answerDispute({ id: props.id, accept: yes });
      setProblem(result.ok ? null : result.reason);
      if (result.ok && "id" in result && result.id) router.push(`/app/corrections/${result.id}`);
    });
  return (
    <div className="flex flex-col items-start gap-3">
      <Problem text={problem} />
      <div className="flex flex-wrap gap-2.5">
        <Button look="primary" disabled={busy || !props.canDecide} onClick={() => decide(true)}>
          {props.yes}
        </Button>
        <Button disabled={busy || !props.canDecide} onClick={() => decide(false)}>
          {props.no}
        </Button>
      </div>
      {!props.canDecide && <WrongRole>{props.who}</WrongRole>}
    </div>
  );
}

/** Lets a person say which customer sent a payment. */
export function SenderForm(props: {
  paymentId: string;
  senders: { id: number; name: string; invoice: string | null }[];
  canDecide: boolean;
}) {
  const [customerId, setCustomerId] = useState(props.senders[0]?.id ?? 0);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle note="A customer that owes exactly this amount comes first.">
        Who sent this money?
      </PanelTitle>
      <label className="w-full">
        <span className="mb-1 block font-medium">Customer</span>
        <select
          className={field}
          value={customerId}
          onChange={(event) => setCustomerId(Number(event.target.value))}
        >
          {props.senders.map((sender) => (
            <option key={sender.id} value={sender.id}>
              {sender.name}
              {sender.invoice && `, owes this amount on ${sender.invoice}`}
            </option>
          ))}
        </select>
      </label>
      <Problem text={problem} />
      <Button
        look="primary"
        disabled={busy || !props.canDecide}
        onClick={() =>
          start(async () => {
            const result = await sayWhoSent({ paymentId: props.paymentId, customerId });
            setProblem(result.ok ? null : result.reason);
          })
        }
      >
        Record the sender
      </Button>
      {!props.canDecide && <WrongRole>Only a billing specialist can do this.</WrongRole>}
    </Panel>
  );
}

/** Says that a correction waits for a decision. */
export function WaitingCorrection({
  id,
  kind,
  amount,
}: {
  id: string;
  kind: string;
  amount: Cents;
}) {
  return (
    <Panel className="flex flex-col items-start gap-2 p-5 sm:px-6">
      <PanelTitle>A correction waits for approval</PanelTitle>
      <p>
        {kind[0]?.toUpperCase()}
        {kind.slice(1)} for {formatCents(amount)}.{" "}
        <Link href={`/app/corrections/${id}`}>Open the request</Link>
      </p>
    </Panel>
  );
}
