import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HSTS_MAX_AGE } from "../server/runtime/node-runtime.mjs";
import { contentSecurityPolicy } from "../server/static-policy.mjs";
import { contentSecurityPolicyWithNonce } from "../server/front-door-csp.mjs";
import { buildVercelConfig, nextHeaders, nextRewrites, renderVercelConfig } from "./vercel-config.mjs";

const root = new URL("..", import.meta.url).pathname;
const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
const headers = nextHeaders();
const header = (rule, key) => rule.headers.find((x) => x.key === key)?.value;
const matches = (source, path) => new RegExp(`^${source.replace(/:path\*/, ".*")}$`).test(path);

test("vercel.json is the generated config and names the Next.js build", () => {
  assert.equal(readFileSync(join(root, "vercel.json"), "utf8"), renderVercelConfig(), "run: npm run vercel:config");
  assert.equal(vercel.framework, "nextjs");
  assert.equal(vercel.buildCommand, "npm run build:vercel");
  assert.equal(vercel.outputDirectory, undefined);
});

test("next.config.ts applies the generated headers and rewrites", () => {
  const source = readFileSync(join(root, "next.config.ts"), "utf8");
  assert.match(source, /headers: async \(\) => nextHeaders\(\)/);
  assert.match(source, /rewrites: async \(\) => nextRewrites\(\)/);
  assert.match(source, /productionBrowserSourceMaps: false/);
  assert.match(source, /poweredByHeader: false/);
});

test("document security headers match the Worker, with the CSP owned by proxy.ts", () => {
  const rule = headers[0];
  assert.equal(header(rule, "x-content-type-options"), "nosniff");
  assert.equal(header(rule, "x-frame-options"), "DENY");
  assert.equal(header(rule, "referrer-policy"), "no-referrer");
  assert.equal(header(rule, "strict-transport-security"), HSTS_MAX_AGE);
  assert.equal(header(rule, "content-security-policy"), undefined);
  assert.ok(readFileSync(join(root, "proxy.ts"), "utf8").includes("contentSecurityPolicyWithNonce"));
});

test("the nonce CSP keeps every directive of the Worker policy", () => {
  const nonce = contentSecurityPolicyWithNonce("AbCdEfGhIjKlMnOpQrStUvWx");
  assert.equal(nonce, contentSecurityPolicy(["'nonce-AbCdEfGhIjKlMnOpQrStUvWx'"]));
  for (const directive of contentSecurityPolicy([]).split("; ").filter((d) => !d.startsWith("script-src"))) assert.ok(nonce.includes(directive), directive);
  assert.throws(() => contentSecurityPolicyWithNonce("x'; script-src *"), /CSP_NONCE_INVALID/);
  assert.throws(() => contentSecurityPolicyWithNonce(""), /CSP_NONCE_INVALID/);
});

test("security headers are not applied to proxied API paths", () => {
  const re = new RegExp(`^${headers[0].source}$`);
  assert.ok(re.test("/privacy"));
  assert.ok(!re.test("/api/health"));
  assert.ok(!re.test("/widget.js"));
  assert.ok(!re.test("/.well-known/workflow/v1/flow"));
});

test("exactly the automation cron and queue trigger, no redirects and no catch-all rewrite", () => {
  assert.deepEqual(vercel.crons, [{ path: "/api/vercel/cron/automation", schedule: "*/15 * * * *" }]);
  assert.deepEqual(Object.keys(vercel.functions), ["app/api/vercel/queue/automation/route.ts"]);
  assert.deepEqual(vercel.functions["app/api/vercel/queue/automation/route.ts"].experimentalTriggers, [{ type: "queue/v2beta", topic: "nodehub-automation", maxDeliveries: 12 }]);
  assert.ok(existsSync(join(root, "app/api/vercel/queue/automation/route.ts")));
  assert.ok(existsSync(join(root, "app/api/vercel/cron/automation/route.ts")));
  assert.equal(vercel.redirects, undefined);
  for (const r of nextRewrites()) {
    assert.ok(!/[(*:]/.test(r.source), `rewrite source must be an exact path: ${r.source}`);
  }
});

test("cache headers match the Worker", () => {
  const byPath = new Map(headers.map((r) => [r.source, r]));
  assert.ok(matches("/assets/:path*", "/assets/landing/overview-light-v4.webp"));
  assert.equal(header(byPath.get("/assets/:path*"), "cache-control"), "public, max-age=31536000, immutable");
  assert.equal(header(byPath.get("/robots.txt"), "cache-control"), "public, max-age=3600");
  assert.equal(header(byPath.get("/llms.txt"), "cache-control"), "public, max-age=300");
  assert.equal(header(byPath.get("/sitemap.xml"), "content-type"), "application/xml; charset=utf-8");
  assert.equal(header(byPath.get("/docs/license-pass"), "content-type"), "text/markdown; charset=utf-8");
});

const dist = join(root, "dist");
const built = existsSync(join(dist, "index.html"));

test("built index.html has no inline script (the Worker's static CSP has no hashes)", { skip: !built && "dist not built; run npm run build" }, () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.ok(/\bsrc=/.test(m[1]) && !m[2].trim(), `inline <script> found: ${m[0].slice(0, 80)}`);
  }
});

test("dist ships no source maps", { skip: !built && "dist not built; run npm run build" }, () => {
  const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  assert.deepEqual(walk(dist).filter((f) => f.endsWith(".map")), []);
});

const nextStatic = join(root, ".next", "static");
test("the Next.js build ships no browser source maps", { skip: !existsSync(nextStatic) && ".next not built; run npm run build:next" }, () => {
  const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  assert.deepEqual(walk(nextStatic).filter((f) => f.endsWith(".map")), []);
});

test("queue config has a delivery cap in both sources (bug: no platform backstop when consume never runs)", () => {
  const route = "app/api/vercel/queue/automation/route.ts";
  assert.equal(vercel.functions[route].experimentalTriggers[0].maxDeliveries, 12);
  assert.equal(buildVercelConfig().functions[route].experimentalTriggers[0].maxDeliveries, 12);
});
