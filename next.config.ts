import type { NextConfig } from "next";

// The tour needs no server. TOUR_ONLY=1 builds only the tour as static files, so
// it can be published with the portfolio site. Files that need a server end in
// .server.ts or .server.tsx, and that build leaves them out.
const tourOnly = process.env.TOUR_ONLY === "1";

// Next.js adds small scripts to each page, so scripts in the page are allowed. No
// address outside the app can load a script, frame a page or receive a form.
const isDev = process.env.NODE_ENV === "development";
const securityHeaders = Object.entries({
  "Content-Security-Policy": [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}).map(([key, value]) => ({ key, value }));

const config: NextConfig = {
  output: tourOnly ? "export" : "standalone",
  pageExtensions: tourOnly ? ["tsx", "ts"] : ["server.tsx", "server.ts", "tsx", "ts"],
  poweredByHeader: false,
  // A static export has no server, so its web host must send these.
  ...(!tourOnly && { headers: async () => [{ source: "/:path*", headers: securityHeaders }] }),
};

export default config;
