// Front-door configuration for the Vercel project, which builds the Next.js app.
//
// vercel.json only names the framework and build command. The header policy
// lives here and is applied by next.config.ts, so `next start` locally and
// Vercel serve the same headers. The CSP is not static any more: proxy.ts sets
// it per request with a nonce (contentSecurityPolicyWithNonce), because Next.js
// emits inline bootstrap scripts that a hash-less `script-src 'self'` refuses.
//
//   node scripts/vercel-config.mjs          # rewrite vercel.json
//   node scripts/vercel-config.mjs --check  # exit 1 if vercel.json is stale
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HSTS_MAX_AGE } from "../server/runtime/node-runtime.mjs";

const h = (key, value) => ({ key, value });

// Mirrors STATIC_SECURITY_HEADERS in server/runtime/cloudflare-runtime.mjs,
// minus the CSP, which proxy.ts owns.
export const SECURITY_HEADERS = Object.freeze([
  h("x-content-type-options", "nosniff"),
  h("referrer-policy", "no-referrer"),
  h("x-frame-options", "DENY"),
  h("permissions-policy", "camera=(), geolocation=(), microphone=()"),
  h("strict-transport-security", HSTS_MAX_AGE),
]);

// Mirrors ROOT_ASSETS in the Worker runtime (served from public/).
export const ROOT_ASSETS = Object.freeze({
  "/robots.txt": { type: "text/plain; charset=utf-8", cache: "public, max-age=3600" },
  "/sitemap.xml": { type: "application/xml; charset=utf-8", cache: "public, max-age=3600" },
  "/llms.txt": { type: "text/plain; charset=utf-8", cache: "public, max-age=300" },
  "/docs/license-pass.md": { type: "text/markdown; charset=utf-8", cache: "public, max-age=300" },
  "/docs/license-pass": { type: "text/markdown; charset=utf-8", cache: "public, max-age=300" },
});

// Public document routes the app renders (app/page.tsx, app/privacy,
// app/terms). The workspace routes (/overview, /nodes, ...) are listed in
// app/(workspace)/workspace-sections.ts. Anything else renders
// app/not-found.tsx with status 404.
export const ENTRY_PATHS = Object.freeze(["/", "/privacy", "/terms"]);

/** `headers()` for next.config.ts. /api/*, /widget.js, and /.well-known/workflow/* get their own headers. */
export function nextHeaders() {
  return [
    { source: "/((?!api/|widget\\.js|\\.well-known/workflow/).*)", headers: SECURITY_HEADERS.map((x) => ({ ...x })) },
    // public/assets holds versioned file names (e.g. overview-light-v5.webp).
    { source: "/assets/:path*", headers: [h("cache-control", "public, max-age=31536000, immutable")] },
    ...Object.entries(ROOT_ASSETS).map(([source, { type, cache }]) => ({
      source,
      headers: [h("content-type", type), h("cache-control", cache)],
    })),
  ];
}

/** `rewrites()` for next.config.ts: exact paths only, never a catch-all. */
export function nextRewrites() {
  return [{ source: "/docs/license-pass", destination: "/docs/license-pass.md" }];
}

// The automation schedule and queue consumer of the Vercel Functions runtime
// (docs/architecture/vercel-runtime.md). Before the backend cutover proxy.ts forwards
// /api/* to the Worker, so the cron request reaches the Worker and is refused
// there; Vercel's cron does nothing until NODEHUB_ORIGIN_URL is unset.
export const AUTOMATION_CRON = Object.freeze({ path: "/api/vercel/cron/automation", schedule: "*/15 * * * *" });
export const AUTOMATION_QUEUE_ROUTE = "app/api/vercel/queue/automation/route.ts";
export const AUTOMATION_TOPIC = "nodehub-automation";

export function buildVercelConfig() {
  return {
    $schema: "https://openapi.vercel.sh/vercel.json",
    framework: "nextjs",
    buildCommand: "npm run build:vercel",
    crons: [{ ...AUTOMATION_CRON }],
    functions: {
      [AUTOMATION_QUEUE_ROUTE]: { experimentalTriggers: [{ type: "queue/v2beta", topic: AUTOMATION_TOPIC, maxDeliveries: 12 }] },
    },
  };
}

export function renderVercelConfig() {
  return `${JSON.stringify(buildVercelConfig(), null, 2)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = new URL("../vercel.json", import.meta.url);
  const next = renderVercelConfig();
  if (process.argv.includes("--check")) {
    let current = "";
    try { current = readFileSync(target, "utf8"); } catch { /* missing file counts as stale */ }
    if (current !== next) { console.error("vercel.json is stale; run: node scripts/vercel-config.mjs"); process.exit(1); }
  } else writeFileSync(target, next);
}
