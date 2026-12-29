import type { ReactNode } from "react";
import { TourShell } from "@/components/tour/shell";

export default function TourLayout({ children }: { children: ReactNode }) {
  return <TourShell>{children}</TourShell>;
}
