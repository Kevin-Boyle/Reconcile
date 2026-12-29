import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/400.css";
import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { PRODUCT } from "@/brand";

export const metadata: Metadata = {
  title: { default: PRODUCT, template: `%s | ${PRODUCT}` },
  description:
    "A working ERP demo where agents propose, people approve, and code does the arithmetic.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
