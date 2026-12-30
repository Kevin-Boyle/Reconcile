"use client";

import { useState, useTransition } from "react";
import { payAtStripe, payBySampleCard } from "@/app/app/actions";
import { Button, Panel, PanelTitle } from "../ui";
import { Problem } from "./live-review";

/** Lets the visitor pay an invoice as the customer. The app never sees a real card. */
export function CardPayment(props: { invoiceNumber: string; amount: string; atStripe: boolean }) {
  const { amount, atStripe, invoiceNumber } = props;
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const run = (action: () => Promise<{ ok: true } | { ok: false; reason: string }>) =>
    start(async () => {
      const result = await action();
      setProblem(result.ok ? null : result.reason);
    });
  return (
    <Panel className="flex flex-col items-start gap-4 p-5 sm:px-6">
      <PanelTitle note={atStripe ? "Stripe sandbox" : "Simulated"}>
        Pay by card as the customer
      </PanelTitle>
      <p>
        {atStripe
          ? "You type a test card on Stripe's own page: 4242 4242 4242 4242, any later date and any code. No real money moves."
          : "No card details are needed and no money moves. The payment waits at the card processor until its next payout to the bank."}
      </p>
      <Problem text={problem} />
      <div className="flex flex-wrap gap-2.5">
        {atStripe ? (
          <Button disabled={busy} onClick={() => run(() => payAtStripe({ invoiceNumber }))}>
            Pay {amount} at Stripe
          </Button>
        ) : (
          <>
            <Button
              disabled={busy}
              onClick={() => run(() => payBySampleCard({ invoiceNumber, card: "good" }))}
            >
              Pay {amount}
            </Button>
            <Button
              disabled={busy}
              onClick={() => run(() => payBySampleCard({ invoiceNumber, card: "declined" }))}
            >
              Try a card that is declined
            </Button>
          </>
        )}
      </div>
    </Panel>
  );
}
