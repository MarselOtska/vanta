import path from "node:path";
import type { NextConfig } from "next";

const root = path.join(__dirname, "../..");
const api = process.env.API_URL ?? "http://127.0.0.1:5180";

const config: NextConfig = {
  turbopack: { root },
  transpilePackages: ["@vanta/motor"],
  poweredByHeader: false,
  // Same origin for the browser, so the API needs no CORS policy.
  rewrites: async () => ["api", "media", "hubs"].map((p) => ({ source: `/${p}/:path*`, destination: `${api}/${p}/:path*` })),
  headers: async () => [{
    source: "/:path*",
    headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "same-origin" },
    ],
  }],
};
export default config;
