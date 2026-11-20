import assert from "node:assert/strict";
import { test } from "node:test";
import middleware, { config, handle } from "../middleware.ts";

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

test("matcher covers only /api and /widget.js", () => {
  assert.deepEqual(config.matcher, ["/api/:path*", "/widget.js"]);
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

test("fails closed with 503 no-store when env is missing or invalid", () => {
  for (const env of [{}, { NODEHUB_ORIGIN_URL: ENV.NODEHUB_ORIGIN_URL }, { NODEHUB_ORIGIN_SECRET: "s" }, { ...ENV, NODEHUB_ORIGIN_URL: "not a url" }, { ...ENV, NODEHUB_ORIGIN_SECRET: "" }]) {
    const res = handle(req("/api/x"), env);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-middleware-rewrite"), null);
  }
});

test("default export reads process.env", () => {
  const saved = { ...process.env };
  delete process.env.NODEHUB_ORIGIN_URL;
  delete process.env.NODEHUB_ORIGIN_SECRET;
  try { assert.equal(middleware(req("/api/x")).status, 503); } finally { Object.assign(process.env, saved); }
});
