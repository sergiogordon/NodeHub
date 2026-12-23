import assert from "node:assert/strict";
import { test } from "node:test";
import proxy, { config, documentResponse, handle, NONCE_HEADER } from "../proxy.ts";

const ENV = { NODEHUB_ORIGIN_URL: "https://origin.example.test", NODEHUB_ORIGIN_SECRET: "test-secret" };
// `rewrite()` returns a Response carrying the platform control headers.
const upstream = (res) => {
  const names = (res.headers.get("x-middleware-override-headers") ?? "").split(",");
  return {
    url: res.headers.get("x-middleware-rewrite"),
    get: (name) => res.headers.get(`x-middleware-request-${name}`),
    names,
  };
};
const req = (path, headers = {}, method = "GET") => new Request(`https://manage.example.test${path}`, { method, headers });

test("matcher covers /api, /widget.js and documents, never build output or public files", () => {
  assert.deepEqual(config.matcher.slice(0, 2), ["/api/:path*", "/widget.js"]);
  const documents = new RegExp(`^${config.matcher[2]}$`);
  for (const path of ["/", "/privacy", "/terms", "/nope"]) assert.ok(documents.test(path), path);
  for (const path of ["/_next/static/chunks/a.js", "/api/x", "/.well-known/workflow/v1/flow", "/assets/landing/a.webp", "/docs/license-pass", "/widget.js", "/robots.txt", "/icon.svg"]) assert.ok(!documents.test(path), path);
  assert.equal(handle(req("/privacy"), ENV), undefined);
  assert.equal(handle(req("/assets/a.js"), ENV), undefined);
  assert.equal(handle(req("/apixyz"), ENV), undefined);
});

test("rewrites to the origin with path and query preserved", () => {
  const u = upstream(handle(req("/api/licenses?x=1&y=%20z", { cookie: "a=b" }), ENV));
  assert.equal(u.url, "https://origin.example.test/api/licenses?x=1&y=%20z");
  assert.equal(u.get("cookie"), "a=b");
  assert.equal(upstream(handle(req("/widget.js"), ENV)).url, "https://origin.example.test/widget.js");
});

test("stamps the secret and client IP, overwriting spoofed values", () => {
  const u = upstream(handle(req("/api/x", {
    "x-nodehub-origin-auth": "spoofed",
    "x-nodehub-client-ip": "6.6.6.6",
    "x-real-ip": "203.0.113.9",
    "x-forwarded-for": "1.1.1.1, 2.2.2.2",
  }, "POST"), ENV));
  assert.equal(u.get("x-nodehub-origin-auth"), "test-secret");
  assert.equal(u.get("x-nodehub-client-ip"), "203.0.113.9");
});

test("falls back to the first x-forwarded-for entry, and never forwards a spoofed IP", () => {
  assert.equal(upstream(handle(req("/api/x", { "x-forwarded-for": "198.51.100.4, 10.0.0.1" }), ENV)).get("x-nodehub-client-ip"), "198.51.100.4");
  const u = upstream(handle(req("/api/x", { "x-nodehub-client-ip": "6.6.6.6" }), ENV));
  assert.equal(u.get("x-nodehub-client-ip"), null);
  assert.equal(u.get("x-nodehub-origin-auth"), "test-secret");
});

test("fails closed with 503 no-store when the origin is configured but incomplete or invalid", () => {
  for (const env of [{ NODEHUB_ORIGIN_URL: ENV.NODEHUB_ORIGIN_URL }, { ...ENV, NODEHUB_ORIGIN_URL: "not a url" }, { ...ENV, NODEHUB_ORIGIN_SECRET: "" }, { ...ENV, NODEHUB_ORIGIN_URL: "ftp://origin.example.test" }]) {
    const res = handle(req("/api/x"), env);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-middleware-rewrite"), null);
  }
});

test("with no origin configured the API passes through to the Vercel route handlers", () => {
  for (const env of [{}, { NODEHUB_ORIGIN_SECRET: "s" }, { NODEHUB_ORIGIN_URL: "  " }]) {
    const res = handle(req("/api/x", { "x-nodehub-origin-auth": "spoofed" }), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-middleware-next"), "1");
    assert.equal(res.headers.get("x-middleware-rewrite"), null);
    assert.equal(res.headers.get("x-middleware-request-x-nodehub-origin-auth"), null);
    assert.equal(res.headers.get("content-security-policy"), null);
  }
});

test("default export reads process.env", () => {
  const saved = { ...process.env };
  delete process.env.NODEHUB_ORIGIN_URL;
  delete process.env.NODEHUB_ORIGIN_SECRET;
  try { assert.equal(proxy(req("/api/x")).headers.get("x-middleware-next"), "1"); } finally { Object.assign(process.env, saved); }
  process.env.NODEHUB_ORIGIN_URL = ENV.NODEHUB_ORIGIN_URL;
  delete process.env.NODEHUB_ORIGIN_SECRET;
  try { assert.equal(proxy(req("/api/x")).status, 503); } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
});

test("documents get a per-request nonce on both the request and the response CSP", () => {
  const res = documentResponse(req("/", { [NONCE_HEADER]: "spoofed-client-nonce-value" }), { NODE_ENV: "production" }, "AbCdEfGhIjKlMnOpQrStUvWx");
  const csp = res.headers.get("content-security-policy");
  assert.match(csp, /script-src 'self' 'nonce-AbCdEfGhIjKlMnOpQrStUvWx' /);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get(`x-middleware-request-${NONCE_HEADER}`), "AbCdEfGhIjKlMnOpQrStUvWx");
  assert.equal(res.headers.get("x-middleware-request-content-security-policy"), csp);
  assert.equal(res.headers.get("x-middleware-rewrite"), null);
});

test("fresh nonces differ per document and only next dev allows eval", () => {
  const a = proxy(req("/")).headers.get("content-security-policy");
  const b = proxy(req("/")).headers.get("content-security-policy");
  assert.notEqual(a, b);
  assert.match(documentResponse(req("/"), { NODE_ENV: "development" }).headers.get("content-security-policy"), /'unsafe-eval'/);
});
