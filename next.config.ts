import type { NextConfig } from "next";
import { nextHeaders, nextRewrites } from "./scripts/vercel-config.mjs";

// The Vite build (dist/) stays the Worker and Node profiles' static bundle and
// the input to the client audits. This config builds the same src/ as a
// Next.js app for the Vercel front door. See docs/nextjs-migration.md.
const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Partial Prerendering: static shells plus per-request resumes. See
  // docs/nextjs-migration.md ("Phase 4").
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  typescript: { tsconfigPath: "tsconfig.next.json" },
  headers: async () => nextHeaders(),
  rewrites: async () => nextRewrites(),
};

export default nextConfig;
