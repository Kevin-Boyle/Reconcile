import type { NextConfig } from "next";

// The tour needs no server. TOUR_ONLY=1 builds only the tour as static files, so
// it can be published with the portfolio site. Files that need a server end in
// .server.ts or .server.tsx, and that build leaves them out.
const tourOnly = process.env.TOUR_ONLY === "1";

const config: NextConfig = {
  output: tourOnly ? "export" : "standalone",
  pageExtensions: tourOnly ? ["tsx", "ts"] : ["server.tsx", "server.ts", "tsx", "ts"],
  poweredByHeader: false,
};

export default config;
