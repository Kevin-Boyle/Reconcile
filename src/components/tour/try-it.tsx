"use client";

import { useEffect, useState } from "react";
import { ButtonLink } from "../ui";

// The address of the live version. The tour can be published without it.
const LIVE_URL = process.env.NEXT_PUBLIC_LIVE_URL;

/**
 * Links to the live version, but only after that version answers. If it is
 * down, the reader sees a message and does not go to an error page.
 */
export function TryItLink({ className }: { className?: string }) {
  const [state, setState] = useState<"checking" | "up" | "down">("checking");

  useEffect(() => {
    if (!LIVE_URL) return;
    const stop = AbortSignal.timeout(5000);
    fetch(`${LIVE_URL}/api/health`, { signal: stop })
      .then((response) => setState(response.ok ? "up" : "down"))
      .catch(() => setState("down"));
  }, []);

  if (!LIVE_URL) return null;
  if (state === "down") {
    return (
      <span className="self-center text-[13px] text-muted">
        The sign-in version is offline right now. The tour still works.
      </span>
    );
  }
  return (
    <ButtonLink href={`${LIVE_URL}/app`} look="plain" className={className} prefetch={false}>
      Try it yourself with Google
    </ButtonLink>
  );
}
