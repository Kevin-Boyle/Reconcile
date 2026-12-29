import type { ReactNode } from "react";
import { AppShell } from "@/components/app/shell";
import { requireVisitor } from "@/server/auth";
import { getToday } from "@/server/cash";
import { getPool } from "@/server/db";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { actor } = await requireVisitor();
  return (
    <AppShell
      today={await getToday(getPool())}
      role={actor.role}
      visitorNumber={actor.visitorNumber}
    >
      {children}
    </AppShell>
  );
}
