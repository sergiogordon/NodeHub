import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HSTS_MAX_AGE } from "../server/runtime/node-runtime.mjs";
import { contentSecurityPolicy } from "../server/static-policy.mjs";
import { buildVercelConfig, renderVercelConfig } from "./vercel-config.mjs";

const root = new URL("..", import.meta.url).pathname;
const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
const header = (rule, key) => rule.headers.find((x) => x.key === key)?.value;

test("vercel.json is the generated config", () => {
  assert.equal(readFileSync(join(root, "vercel.json"), "utf8"), renderVercelConfig(), "run: npm run vercel:config");
});

test("vercel CSP equals the Worker's hash-less policy", () => {
  const rule = vercel.headers.find((r) => header(r, "content-security-policy"));
  assert.equal(header(rule, "content-security-policy"), contentSecurityPolicy([]));
  assert.equal(header(rule, "x-content-type-options"), "nosniff");
  assert.equal(header(rule, "x-frame-options"), "DENY");
  assert.equal(header(rule, "referrer-policy"), "no-referrer");
  assert.equal(header(rule, "strict-transport-security"), HSTS_MAX_AGE);
  assert.match(contentSecurityPolicy([]), /frame-ancestors 'none'/);
});

test("security headers are not applied to proxied API paths", () => {
  const rule = vercel.headers.find((r) => header(r, "content-security-policy"));
  const re = new RegExp(`^${rule.source.replace(/^\//, "\\/")}$`);
  assert.ok(re.test("/privacy"));
  assert.ok(!re.test("/api/health"));
  assert.ok(!re.test("/widget.js"));
});

test("no crons and no catch-all rewrite", () => {
  assert.equal(vercel.crons, undefined);
  assert.equal(buildVercelConfig().crons, undefined);
  for (const r of vercel.rewrites ?? []) {
    assert.ok(!/[(*:]/.test(r.source), `rewrite source must be an exact path: ${r.source}`);
    assert.notEqual(r.source, "/(.*)");
  }
  assert.equal(vercel.redirects, undefined);
  assert.equal(vercel.outputDirectory, "dist");
  assert.equal(vercel.buildCommand, "npm run build:vercel");
});

test("cache headers match the Worker", () => {
  const byPath = new Map(vercel.headers.map((r) => [r.source, r]));
  assert.equal(header(byPath.get("/assets/(.*)"), "cache-control"), "public, max-age=31536000, immutable");
  assert.equal(header(byPath.get("/robots.txt"), "cache-control"), "public, max-age=3600");
  assert.equal(header(byPath.get("/llms.txt"), "cache-control"), "public, max-age=300");
  assert.equal(header(byPath.get("/sitemap.xml"), "content-type"), "application/xml; charset=utf-8");
  assert.equal(header(byPath.get("/index.html"), "cache-control"), "no-store");
  const page = vercel.headers.find((r) => r.source.includes("[^.]*"));
  assert.equal(header(page, "cache-control"), "no-store");
});

const dist = join(root, "dist");
const built = existsSync(join(dist, "index.html"));

test("built index.html has no inline script (the static CSP has no hashes)", { skip: !built && "dist not built; run npm run build" }, () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.ok(/\bsrc=/.test(m[1]) && !m[2].trim(), `inline <script> found: ${m[0].slice(0, 80)}`);
  }
});

test("dist ships no source maps", { skip: !built && "dist not built; run npm run build" }, () => {
  const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  assert.deepEqual(walk(dist).filter((f) => f.endsWith(".map")), []);
});

test("dist/404.html is a copy of index.html when built for Vercel", { skip: !existsSync(join(dist, "404.html")) && "only present after npm run build:vercel" }, () => {
  assert.equal(readFileSync(join(dist, "404.html"), "utf8"), readFileSync(join(dist, "index.html"), "utf8"));
});
