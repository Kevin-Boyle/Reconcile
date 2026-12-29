"use client";

import { createAuthClient } from "better-auth/react";
import { useState } from "react";
import { Button } from "../ui";

const client = createAuthClient();

export function GoogleButton() {
  const [state, setState] = useState<"ready" | "busy" | "failed">("ready");
  const signIn = async () => {
    setState("busy");
    const { error } = await client.signIn.social({ provider: "google", callbackURL: "/app" });
    if (error) setState("failed");
  };
  return (
    <>
      <Button look="primary" className="w-full" disabled={state === "busy"} onClick={signIn}>
        Continue with Google
      </Button>
      {state === "failed" && (
        <p role="alert" className="mt-2 text-warn">
          Google sign-in did not start. Try again.
        </p>
      )}
    </>
  );
}
