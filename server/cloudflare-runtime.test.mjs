import assert from "node:assert/strict";
import { test } from "node:test";
import { createCloudflareAssetSite, createCloudflareRuntime } from "./runtime/cloudflare-runtime.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";

const HOST = "app.nodehub.test";
const ORIGIN = `https://${HOST}`;

function publicEnv(extra = {}) {
  return { NODE_ENV: "development", BFF_MODE: "public", UNETWORK_ALLOWED_ORIGINS: ORIGIN, ...extra };
}

function fakeAssets(files = {}) {
  return {
    async fetch(request) {
      const file = files[new URL(request.url).pathname];
      if (!file) return new Response("missing", { status: 404 });
      return new Response(file.body, { status: 200, headers: file.headers ?? {} });
    },
  };
}

const builtAssets = fakeAssets({
  "/index.html": { body: "<!doctype html><html><body><div id=\"root\"></div><script>boot()</script></body></html>", headers: { "content-type": "text/html" } },
  "/robots.txt": { body: "User-agent: *\nDisallow: /api/", headers: { "content-type": "text/plain" } },
  "/sitemap.xml": { body: "<urlset />", headers: { "content-type": "application/xml" } },
  "/llms.txt": { body: "# NodeHub\n" },
  "/docs/license-pass.md": { body: "# NodeHub License Pass\n" },
  "/assets/app-abc123.js": { body: "console.log(1)", headers: { "content-type": "text/javascript" } },
  "/assets/landing/overview-light-v1.webp": { body: new Uint8Array([82, 73, 70, 70]) },
});

test("an abandoned API request keeps shared durable work alive and still waits for commit", async () => {
  let release;
  const commit = new Promise(resolve => { release = resolve; });
  const lifetimes = [];
  const runtime = createCloudflareRuntime({
    env: publicEnv(), assets: builtAssets,
    requestHandler: async (_req, res) => { await commit; res.end('{"ok":true}'); },
  });
  const controller = new AbortController();
  let answered = false;
  const operation = runtime.fetch(new Request(`${ORIGIN}/api/session`, { signal: controller.signal }), { waitUntil: work => lifetimes.push(work) });
  void operation.then(() => { answered = true; });
  assert.equal(lifetimes.length, 1, "the full operation is registered before awaiting shared I/O");
  controller.abort();
  await Promise.resolve();
  assert.equal(answered, false, "a response cannot announce success before durable work completes");
  release();
  assert.deepEqual(await (await operation).json(), { ok: true });
  await Promise.all(lifetimes);
});

test("retained API work observes failures while the response still fails closed", async () => {
  const lifetimes = [];
  const runtime = createCloudflareRuntime({
    env: publicEnv(), assets: builtAssets, log: () => {},
    requestHandler: async () => { throw new Error("write failed"); },
  });
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/session`), { waitUntil: work => lifetimes.push(work) });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: { code: "INTERNAL_SERVER_ERROR" } });
  await Promise.all(lifetimes);
});

test("the Node bridge adapts a Web request to the handler contract", async () => {
  const seen = [];
  const handler = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk).toString("utf8"));
    seen.push({ method: req.method, url: req.url, host: req.headers.host, remote: req.socket.remoteAddress, authorization: req.headers.authorization, body: chunks.join("") });
    res.statusCode = 201;
    res.setHeader("x-test", "ok");
    res.end(JSON.stringify({ ok: true }));
  };
  const request = new Request(`${ORIGIN}/api/session?page=2`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer test" },
    body: "{\"a\":1}",
  });
  const response = await runNodeHandler(handler, request, { remoteAddress: "203.0.113.7" });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-test"), "ok");
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(seen, [{
    method: "POST",
    url: "/api/session?page=2",
    host: HOST,
    remote: "203.0.113.7",
    authorization: "Bearer test",
    body: "{\"a\":1}",
  }]);
});

test("the bridge derives a Host header and never hangs or leaks a partial body", async () => {
  let host;
  const withoutHost = await runNodeHandler(async (req, res) => { host = req.headers.host; res.setHeader("x-empty", "1"); }, new Request(`${ORIGIN}/api/health`));
  assert.equal(host, HOST);
  assert.equal(withoutHost.status, 200);
  assert.equal(await withoutHost.text(), "");

  const destroyed = await runNodeHandler(async (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{\"partial\":true");
    res.destroy();
  }, new Request(`${ORIGIN}/api/health`));
  assert.equal(destroyed.status, 200);
  assert.equal(await destroyed.text(), "");
});

test("the Cloudflare runtime enforces the canonical host, HSTS, and a JSON failure body", async () => {
  const runtime = createCloudflareRuntime({
    env: publicEnv(),
    assets: builtAssets,
    requestHandler: async (_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); },
  });
  assert.equal(runtime.host, HOST);
  assert.equal((await runtime.fetch(new Request("https://evil.example/api/health"))).status, 421);

  const ok = await runtime.fetch(new Request(`${ORIGIN}/api/health`));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("strict-transport-security"), "max-age=31536000");
  assert.deepEqual(await ok.json(), { ok: true });

  const failures = [];
  const failing = createCloudflareRuntime({
    env: publicEnv(),
    assets: builtAssets,
    log: (line) => failures.push(line),
    requestHandler: async () => { throw new Error("handler exploded"); },
  });
  const failure = await failing.fetch(new Request(`${ORIGIN}/api/health`));
  assert.equal(failure.status, 500);
  assert.equal(failure.headers.get("strict-transport-security"), "max-age=31536000");
  assert.deepEqual(await failure.json(), { error: { code: "INTERNAL_SERVER_ERROR" } });
  assert.deepEqual(failures, ['{"event":"request_failed"}']);
});

test("the Worker execution context reaches the Node handler's waitUntil hook", async () => {
  const tasks = [];
  const runtime = createCloudflareRuntime({
    env: publicEnv(),
    assets: builtAssets,
    requestHandler: async (req, res) => {
      req.waitUntil(Promise.resolve("background-complete"));
      res.end("ok");
    },
  });
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/health`), { waitUntil: task => tasks.push(task) });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
  assert.equal(tasks.length, 2);
  assert.equal(await tasks[0], "background-complete");
  await tasks[1];
});

test("terminal automation failures retry into the configured dead-letter queue", async () => {
  const actions = [];
  const handler = async () => {};
  handler.automation = { process: async () => ({ state: "failed" }) };
  const failedRuntime = createCloudflareRuntime({
    env: publicEnv({ AUTOMATION_QUEUE: { async send() {} } }),
    assets: builtAssets,
    requestHandler: handler,
  });
  await failedRuntime.queue({ messages: [{
    body: { workId: "work-12345678" },
    ack() { actions.push("ack"); },
    retry(options) { actions.push(["retry", options.delaySeconds]); },
  }] });
  assert.deepEqual(actions, [["retry", 3600]]);
});

test("the runtime serves the real BFF health route through the bridge", async () => {
  const runtime = createCloudflareRuntime({ env: publicEnv(), assets: builtAssets });
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/health`));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ok");
  assert.equal(body.mode, "public");
  assert.equal(body.service, "unetwork-uno-dashboard-bff");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("the dispenser loader is routed to the application handler", async () => {
  const seen = [];
  const runtime = createCloudflareRuntime({
    env: publicEnv(),
    assets: builtAssets,
    requestHandler: (req, res) => {
      seen.push(new URL(req.url, ORIGIN).pathname);
      res.statusCode = 200;
      res.setHeader("content-type", "text/javascript");
      res.end("loader");
    },
  });
  const response = await runtime.fetch(new Request(`${ORIGIN}/widget.js`));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "loader");
  assert.deepEqual(seen, ["/widget.js"]);
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/privacy`))).status, 200);
});

test("static hosting serves the entry document and build assets with no SPA fallback", async () => {
  const runtime = createCloudflareRuntime({ env: publicEnv(), assets: builtAssets, requestHandler: async (_req, res) => res.end() });

  const index = await runtime.fetch(new Request(`${ORIGIN}/`));
  assert.equal(index.status, 200);
  assert.equal(index.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(index.headers.get("cache-control"), "no-store");
  assert.equal(index.headers.get("x-frame-options"), "DENY");
  assert.match(index.headers.get("content-security-policy"), /^default-src 'self'; script-src 'self' 'sha256-[A-Za-z0-9+/=]+' https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/; /);
  assert.match(index.headers.get("content-security-policy"), /upgrade-insecure-requests/);
  assert.equal(index.headers.get("permissions-policy"), "camera=(), geolocation=(), microphone=()");
  assert.match(await index.text(), /boot\(\)/);

  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/index.html`))).status, 200);
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/privacy`))).status, 200);
  assert.equal(await (await runtime.fetch(new Request(`${ORIGIN}/robots.txt`))).text(), "User-agent: *\nDisallow: /api/");
  assert.equal(await (await runtime.fetch(new Request(`${ORIGIN}/sitemap.xml`))).text(), "<urlset />");
  assert.equal(await (await runtime.fetch(new Request(`${ORIGIN}/llms.txt`))).text(), "# NodeHub\n");
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/llms.txt`))).headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await (await runtime.fetch(new Request(`${ORIGIN}/docs/license-pass.md`))).text(), "# NodeHub License Pass\n");
  assert.equal(await (await runtime.fetch(new Request(`${ORIGIN}/docs/license-pass`))).text(), "# NodeHub License Pass\n");
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/docs/license-pass.md`))).headers.get("content-type"), "text/markdown; charset=utf-8");
  const head = await runtime.fetch(new Request(`${ORIGIN}/`, { method: "HEAD" }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const asset = await runtime.fetch(new Request(`${ORIGIN}/assets/app-abc123.js`));
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(asset.headers.get("content-type"), "text/javascript");
  assert.equal(asset.headers.get("referrer-policy"), "no-referrer");
  assert.equal(await asset.text(), "console.log(1)");

  for (const method of ["GET", "HEAD"]) {
    const preview = await runtime.fetch(new Request(`${ORIGIN}/assets/landing/overview-light-v1.webp`, { method }));
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/webp");
    assert.equal(preview.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
    assert.equal(preview.headers.get("x-frame-options"), "DENY");
    assert.equal(preview.headers.get("content-security-policy"), index.headers.get("content-security-policy"));
    assert.match(preview.headers.get("strict-transport-security"), /max-age=/);
    assert.equal(await preview.text(), method === "HEAD" ? "" : "RIFF");
  }

  // No source, no unknown asset, no SPA fallback for an unknown route.
  const missingPage = await runtime.fetch(new Request(`${ORIGIN}/settings`));
  assert.equal(missingPage.status, 404);
  assert.match(await missingPage.text(), /id="root"/);
  // An extensionless miss under /assets/ stays an empty 404 rather than
  // becoming a page-shaped response with the entry document.
  const missingAssetPage = await runtime.fetch(new Request(`${ORIGIN}/assets/missing`));
  assert.equal(missingAssetPage.status, 404);
  assert.equal(await missingAssetPage.text(), "");
  for (const path of ["/src/main.tsx", "/assets/", "/assets/missing.js", "/assets/missing"]) {
    assert.equal((await runtime.fetch(new Request(`${ORIGIN}${path}`))).status, 404, path);
  }
  const posted = await runtime.fetch(new Request(`${ORIGIN}/`, { method: "POST" }));
  assert.equal(posted.status, 405);
  assert.equal(posted.headers.get("allow"), "GET, HEAD");
});

test("the asset site refuses to build without an assets binding or env", () => {
  assert.throws(() => createCloudflareAssetSite({}), /CLOUDFLARE_ASSETS_BINDING_REQUIRED/);
  assert.throws(() => createCloudflareRuntime({ env: publicEnv() }), /CLOUDFLARE_ASSETS_BINDING_REQUIRED/);
  assert.throws(() => createCloudflareRuntime({}), /CLOUDFLARE_ENV_REQUIRED/);
});

/**
 * Regression: the bridge used to join an array-valued header with ", ".
 * `/api/auth/verify` sets two Set-Cookie values — the session it just created
 * and the challenge it just consumed — so the join produced one comma-joined
 * line. A browser parses that as a *single* cookie with a mangled attribute
 * list, so it never stored the session cookie and sign-in could not complete in
 * a real browser, while a client that splits on ";" (the acceptance harness)
 * still read the first name/value pair and reported a pass.
 */
test("the bridge keeps each Set-Cookie value a separate header", async () => {
  const session = "__Host-nodehub_session=opaque-handle; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000";
  const clearChallenge = "__Host-nodehub_challenge=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
  const response = await runNodeHandler(async (_req, res) => {
    res.setHeader("set-cookie", [session, clearChallenge]);
    res.setHeader("content-type", "application/json");
    res.end("{}");
  }, new Request(`${ORIGIN}/api/auth/verify`, { method: "POST" }));

  assert.deepEqual(response.headers.getSetCookie(), [session, clearChallenge]);
  for (const value of response.headers.getSetCookie()) assert.doesNotMatch(value, /,/, `a Set-Cookie value must not contain a comma: ${value}`);
});

test("a repeated non-cookie header is still one comma-joined line, as Node sends it", async () => {
  const response = await runNodeHandler(async (_req, res) => {
    res.setHeader("vary", ["origin", "cookie"]);
    res.setHeader("x-single", "one");
    res.end();
  }, new Request(`${ORIGIN}/api/health`));
  assert.equal(response.headers.get("vary"), "origin, cookie");
  assert.equal(response.headers.get("x-single"), "one");
});

test("a sign-in through the Worker returns both cookies as separate headers", async () => {
  const runtime = createCloudflareRuntime({
    env: publicEnv(),
    assets: builtAssets,
    requestHandler: async (_req, res) => {
      // The order `bff.mjs` uses: the cookies are set, then the body is sent.
      res.setHeader("set-cookie", [
        "__Host-nodehub_session=opaque-handle; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000",
        "__Host-nodehub_challenge=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
      ]);
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    },
  });
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/auth/verify`, { method: "POST", headers: { origin: ORIGIN } }));
  assert.equal(response.status, 200);
  assert.deepEqual(response.headers.getSetCookie().map((value) => value.split("=", 1)[0]), [
    "__Host-nodehub_session",
    "__Host-nodehub_challenge",
  ]);
});

test("rescheduled queue generations use the returned work ID and delay only after send succeeds", async () => {
  const actions = [];
  const handler = async () => {};
  handler.automation = { process: async () => ({ state: 'rescheduled', workId: 'work-license-pass-ready-synthetic01-2', delaySeconds: 60 }) };
  let fail = true;
  const runtime = createCloudflareRuntime({ env: publicEnv({ AUTOMATION_QUEUE: { async send(body, options) {
    if (fail) throw new Error('SYNTHETIC_QUEUE_UNAVAILABLE');
    actions.push(['send', body.workId, options.delaySeconds]);
  } } }), assets: builtAssets, requestHandler: handler });
  const message = { body: { workId: 'work-license-pass-ready-synthetic01-1' }, ack() { actions.push('ack'); }, retry(options) { actions.push(['retry', options.delaySeconds]); } };
  await runtime.queue({ messages: [message] });
  assert.deepEqual(actions, [['retry', 60]]);
  fail = false;
  actions.length = 0;
  await runtime.queue({ messages: [message] });
  assert.deepEqual(actions, [['send', 'work-license-pass-ready-synthetic01-2', 60], 'ack']);
});

// --- Vercel front door: authenticated origin-host proxy -------------------

const ORIGIN_HOST = "origin.nodehub.test";
const PROXY_SECRET = "test-only-origin-secret";
const AUTH = "x-nodehub-origin-auth";
const CLIENT_IP = "x-nodehub-client-ip";

function proxyRuntime(envExtra = { NODEHUB_ORIGIN_HOST: ORIGIN_HOST, NODEHUB_ORIGIN_SECRET: PROXY_SECRET }) {
  const seen = [];
  const runtime = createCloudflareRuntime({
    env: publicEnv(envExtra),
    assets: builtAssets,
    requestHandler: async (req, res) => {
      seen.push({ url: req.url, host: req.headers.host, remote: req.socket.remoteAddress, headers: { ...req.headers } });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    },
  });
  return { runtime, seen };
}

const onOrigin = (path, headers = {}, init = {}) => new Request(`https://${ORIGIN_HOST}${path}`, { ...init, headers });

test("origin host matrix: only the authenticated proxy is accepted", async () => {
  const { runtime, seen } = proxyRuntime();
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/api/health`))).status, 200, "canonical");
  assert.equal((await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET }))).status, 200, "origin + correct secret");
  assert.equal((await runtime.fetch(onOrigin("/api/health"))).status, 421, "origin without secret");
  assert.equal((await runtime.fetch(onOrigin("/api/health", { [AUTH]: "wrong" }))).status, 421, "origin wrong secret");
  assert.equal((await runtime.fetch(onOrigin("/api/health", { [AUTH]: "" }))).status, 421, "origin empty secret");
  assert.equal((await runtime.fetch(new Request("https://evil.example/api/health", { headers: { [AUTH]: PROXY_SECRET } }))).status, 421, "foreign host with valid secret");
  const refused = await runtime.fetch(onOrigin("/api/health"));
  assert.equal(await refused.text(), "");
  assert.equal(seen.length, 2, "refused requests never reach the BFF");
});

test("origin host is refused when the feature is not fully configured", async () => {
  for (const extra of [
    {},
    { NODEHUB_ORIGIN_HOST: ORIGIN_HOST },
    { NODEHUB_ORIGIN_HOST: ORIGIN_HOST, NODEHUB_ORIGIN_SECRET: "" },
    { NODEHUB_ORIGIN_SECRET: PROXY_SECRET },
    { NODEHUB_ORIGIN_HOST: "not a host/", NODEHUB_ORIGIN_SECRET: PROXY_SECRET },
  ]) {
    const { runtime } = proxyRuntime(extra);
    assert.equal((await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET }))).status, 421, JSON.stringify(Object.keys(extra)));
    assert.equal((await runtime.fetch(new Request(`${ORIGIN}/api/health`))).status, 200);
  }
});

test("the auth header has no effect on the canonical host and never reaches the BFF", async () => {
  const { runtime, seen } = proxyRuntime();
  const response = await runtime.fetch(new Request(`${ORIGIN}/api/health`, { headers: { [AUTH]: PROXY_SECRET, [CLIENT_IP]: "198.51.100.7", "cf-connecting-ip": "203.0.113.9" } }));
  assert.equal(response.status, 200);
  assert.equal(seen[0].host, HOST);
  assert.equal(seen[0].remote, "203.0.113.9", "client-ip header ignored on the canonical host");
  assert.equal(AUTH in seen[0].headers, false);
  assert.equal(CLIENT_IP in seen[0].headers, false);
  // A wrong secret on the canonical host is also simply ignored.
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/api/health`, { headers: { [AUTH]: "wrong" } }))).status, 200);
});

test("proxied requests look like they arrived on the canonical origin", async () => {
  const { runtime, seen } = proxyRuntime();
  await runtime.fetch(onOrigin("/api/session?x=1", {
    [AUTH]: PROXY_SECRET, origin: ORIGIN, cookie: "__Host-nodehub_session=abc", "content-type": "application/json",
  }, { method: "POST", body: "{\"a\":1}" }));
  const [request] = seen;
  assert.equal(request.host, HOST, "Host used for the allowed-origin lookup and __Host- cookie scope");
  assert.equal(request.url, "/api/session?x=1");
  assert.equal(request.headers.origin, ORIGIN);
  assert.equal(request.headers.cookie, "__Host-nodehub_session=abc");
  assert.equal(AUTH in request.headers, false);
  assert.equal(CLIENT_IP in request.headers, false);
});

test("a real BFF handler answers a proxied request exactly as it answers the canonical host", async () => {
  const env = publicEnv({ NODEHUB_ORIGIN_HOST: ORIGIN_HOST, NODEHUB_ORIGIN_SECRET: PROXY_SECRET });
  const runtime = createCloudflareRuntime({ env, assets: builtAssets });
  const direct = await runtime.fetch(new Request(`${ORIGIN}/api/health`));
  const proxied = await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET }));
  assert.equal(proxied.status, direct.status);
  const strip = ({ requestId: _ignored, ...rest }) => rest;
  assert.deepEqual(strip(await proxied.json()), strip(await direct.json()));
});

test("the client IP header is honoured only for authenticated proxy requests", async () => {
  const { runtime, seen } = proxyRuntime();
  await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET, [CLIENT_IP]: "198.51.100.7", "cf-connecting-ip": "192.0.2.1" }));
  await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET, [CLIENT_IP]: "2001:db8::1" }));
  assert.equal(seen[0].remote, "198.51.100.7");
  assert.equal(seen[0].headers["cf-connecting-ip"], "198.51.100.7");
  assert.equal(seen[1].remote, "2001:db8::1");

  // Unauthenticated: the origin host refuses; canonical ignores the header.
  assert.equal((await runtime.fetch(onOrigin("/api/health", { [CLIENT_IP]: "198.51.100.7" }))).status, 421);
  await runtime.fetch(new Request(`${ORIGIN}/api/health`, { headers: { [CLIENT_IP]: "198.51.100.7" } }));
  assert.equal(seen[2].remote, "127.0.0.1");
});

test("an invalid proxy client IP falls back to the existing behaviour", async () => {
  const { runtime, seen } = proxyRuntime();
  for (const bad of ["not-an-ip", "198.51.100.7, 203.0.113.1", "198.51.100.7:443", "999.1.1.1", "[2001:db8::1]", "", "1.2.3"]) {
    await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET, [CLIENT_IP]: bad, "cf-connecting-ip": "192.0.2.1" }));
  }
  assert.ok(seen.every((entry) => entry.remote === "192.0.2.1"), JSON.stringify(seen.map((entry) => entry.remote)));
  await runtime.fetch(onOrigin("/api/health", { [AUTH]: PROXY_SECRET, [CLIENT_IP]: "bad" }));
  assert.equal(seen.at(-1).remote, "127.0.0.1", "no cf-connecting-ip either: default");
});

test("static and entry paths return 404 on the origin host; only /api/* and /widget.js reach the BFF", async () => {
  const { runtime, seen } = proxyRuntime();
  for (const path of ["/", "/index.html", "/privacy", "/assets/app-abc123.js", "/robots.txt", "/llms.txt", "/nope"]) {
    const response = await runtime.fetch(onOrigin(path, { [AUTH]: PROXY_SECRET }));
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000");
    assert.equal(await response.text(), "");
  }
  assert.equal(seen.length, 0);
  assert.equal((await runtime.fetch(onOrigin("/widget.js", { [AUTH]: PROXY_SECRET }))).status, 200);
  assert.equal(seen.length, 1);
  // The canonical host still serves static files.
  assert.equal((await runtime.fetch(new Request(`${ORIGIN}/`))).status, 200);
});
