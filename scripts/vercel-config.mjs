// Generates vercel.json so the front-door headers cannot drift from the Worker's
// policy: the CSP comes from the same `contentSecurityPolicy` the Worker uses
// (index.html has no inline scripts, so the hash-less policy is the right one;
// scripts/vercel-config.test.mjs fails if that stops being true).
//
//   node scripts/vercel-config.mjs          # rewrite vercel.json
//   node scripts/vercel-config.mjs --check  # exit 1 if vercel.json is stale
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HSTS_MAX_AGE } from "../server/runtime/node-runtime.mjs";
import { contentSecurityPolicy } from "../server/static-policy.mjs";

const h = (key, value) => ({ key, value });

// Mirrors STATIC_SECURITY_HEADERS in server/runtime/cloudflare-runtime.mjs.
export const SECURITY_HEADERS = Object.freeze([
  h("x-content-type-options", "nosniff"),
  h("referrer-policy", "no-referrer"),
  h("x-frame-options", "DENY"),
  h("permissions-policy", "camera=(), geolocation=(), microphone=()"),
  h("content-security-policy", contentSecurityPolicy([])),
  h("strict-transport-security", HSTS_MAX_AGE),
]);

// Mirrors ROOT_ASSETS in the Worker runtime.
export const ROOT_ASSETS = Object.freeze({
  "/robots.txt": { type: "text/plain; charset=utf-8", cache: "public, max-age=3600" },
  "/sitemap.xml": { type: "application/xml; charset=utf-8", cache: "public, max-age=3600" },
  "/llms.txt": { type: "text/plain; charset=utf-8", cache: "public, max-age=300" },
  "/docs/license-pass.md": { type: "text/markdown; charset=utf-8", cache: "public, max-age=300" },
  "/docs/license-pass": { type: "text/markdown; charset=utf-8", cache: "public, max-age=300" },
});

// Mirrors ENTRY_PATHS in the Worker runtime (served 200 from index.html).
export const ENTRY_PATHS = Object.freeze(["/", "/index.html", "/privacy", "/privacy/", "/terms", "/terms/"]);

export function buildVercelConfig() {
  const noStore = [h("cache-control", "no-store")];
  return {
    $schema: "https://openapi.vercel.sh/vercel.json",
    framework: "vite",
    buildCommand: "npm run build:vercel",
    outputDirectory: "dist",
    // Page-like entry documents. Everything else extensionless falls through to
    // dist/404.html (the branded index, served with status 404).
    rewrites: [
      { source: "/privacy", destination: "/index.html" },
      { source: "/privacy/", destination: "/index.html" },
      { source: "/terms", destination: "/index.html" },
      { source: "/terms/", destination: "/index.html" },
      { source: "/docs/license-pass", destination: "/docs/license-pass.md" },
    ],
    headers: [
      // /api/* and /widget.js are proxied to the Worker, which sets its own headers.
      { source: "/((?!api/|widget\\.js).*)", headers: SECURITY_HEADERS.map((x) => ({ ...x })) },
      ...ENTRY_PATHS.filter((p) => p.endsWith(".html")).map((source) => ({
        source,
        headers: [h("content-type", "text/html; charset=utf-8"), ...noStore],
      })),
      // Extensionless page-like URLs, including the 404 document for unknown ones.
      { source: "/((?!assets/|api/|docs/license-pass$)[^.]*)", headers: [h("content-type", "text/html; charset=utf-8"), ...noStore] },
      { source: "/assets/(.*)", headers: [h("cache-control", "public, max-age=31536000, immutable")] },
      ...Object.entries(ROOT_ASSETS).map(([source, { type, cache }]) => ({
        source,
        headers: [h("content-type", type), h("cache-control", cache)],
      })),
    ],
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
