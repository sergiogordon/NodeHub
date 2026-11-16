import assert from "node:assert/strict";
import test from "node:test";
import { createProviderHttp, PROVIDER_RESPONSE_BYTE_CEILING, UNETWORK_API, UNETWORK_BRIDGE, UNETWORK_PUBLISHABLE_KEY } from "./provider-http.mjs";

const json = (value, init = {}) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" }, ...init });

test("opted-in client errors retain HTTP classification even for non-JSON bodies", async () => {
  const request = createProviderHttp({ fetchImpl: async () => new Response("refused", { status: 409 }) });
  await assert.rejects(() => request("/rest/v1/rpc/licenses_update_license_alias", { method: "POST", classifyClientError: true }), { code: "PROVIDER_HTTP_409" });
  await assert.rejects(() => request("/rest/v1/rpc/licenses_update_license_alias", { method: "POST" }), { code: "PROVIDER_INVALID_JSON" });
});

test("opted-in rate limit reports a bounded retry delay", async () => {
  const request = createProviderHttp({ fetchImpl: async () => new Response(null, { status: 429, headers: { "retry-after": "5" } }) });
  await assert.rejects(() => request("/rest/v1/rpc/licenses_update_license_alias", { classifyClientError: true }), { code: "PROVIDER_HTTP_429", retryAfterMs: 5000 });
});

test('bulk writes retain Retry-After despite exact-status checking or a non-JSON body', async () => {
  const request = createProviderHttp({ fetchImpl: async () => new Response('untrusted body', { status: 429, headers: { 'retry-after': '7' } }) });
  for (const [path, options] of [
    ['/rest/v1/rpc/licenses_bulk_create_license_leases', {}],
    ['/rest/v1/rpc/licenses_bulk_end_license_leases', { requireStatus200: true }],
  ]) {
    await assert.rejects(() => request(path, { method: 'POST', ...options }), error => {
      assert.equal(error.code, 'PROVIDER_HTTP_429');
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterMs, 7000);
      assert.equal(JSON.stringify(error).includes('untrusted body'), false);
      return true;
    });
  }
});

// The transport used to pass `redirect: "error"`, which Node accepts and workerd
// rejects outright:
//
//   TypeError: Invalid redirect value, must be one of "follow" or "manual"
//   ("error" won't be implemented since it does not make sense at the edge)
//
// Every upstream call from the Cloudflare Worker failed that way, so this pins
// both the option the runtime accepts and the policy the option was expressing:
// a provider redirect is an integrity failure, never a host to follow.
test("the transport asks for manual redirects and never follows one", async () => {
  const seen = [];
  const request = createProviderHttp({
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
    },
  });

  await assert.rejects(() => request("/auth/v1/token?grant_type=web3"), { code: "PROVIDER_REDIRECT_BLOCKED" });
  assert.equal(seen.length, 1, "the redirect target must never be fetched");
  assert.equal(seen[0].init.redirect, "manual");
  assert.notEqual(seen[0].init.redirect, "error", "workerd refuses this value");
});

test("an opaque redirect is refused even without a status", async () => {
  const request = createProviderHttp({
    fetchImpl: async () => ({ type: "opaqueredirect", status: 0, headers: new Headers() }),
  });
  await assert.rejects(() => request("/auth/v1/user"), { code: "PROVIDER_REDIRECT_BLOCKED" });
});

test("upstream status codes keep their own meaning instead of collapsing into a generic error", async () => {
  const cases = [
    { status: 401, code: "PROVIDER_HTTP_401", mapped: 401 },
    { status: 429, code: "PROVIDER_HTTP_429", mapped: 429 },
    { status: 500, code: "PROVIDER_HTTP_500", mapped: 502 },
  ];
  for (const { status, code, mapped } of cases) {
    const request = createProviderHttp({ fetchImpl: async () => json({ message: "nope" }, { status }) });
    await assert.rejects(() => request("/auth/v1/user"), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.status, mapped);
      return true;
    });
  }
});

test("a refused audience and a captcha challenge are named, not reported as a transport failure", async () => {
  const request = createProviderHttp({ fetchImpl: async () => json({ error_description: "URI not allowed" }, { status: 400 }) });
  await assert.rejects(() => request("/auth/v1/token?grant_type=web3"), { code: "UNETWORK_ORIGIN_NOT_ALLOWED", status: 403 });

  const captcha = createProviderHttp({ fetchImpl: async () => json({ msg: "captcha protection: request disallowed" }, { status: 400 }) });
  await assert.rejects(() => captcha("/auth/v1/token?grant_type=web3"), { code: "UNETWORK_CAPTCHA_REQUIRED", status: 403 });
});

test("an oversize response is refused before it is read", async () => {
  const request = createProviderHttp({ maxBytes: 8, fetchImpl: async () => json({ a: "x".repeat(64) }) });
  await assert.rejects(() => request("/auth/v1/user"), { code: "PROVIDER_RESPONSE_TOO_LARGE" });
});

test("a per-call byte cap can exceed the default and cannot exceed the ceiling", async () => {
  const payload = JSON.stringify({ ok: true, payload: "x".repeat(64) });
  assert.ok(Buffer.byteLength(payload) > 8);
  const request = createProviderHttp({
    maxBytes: 8,
    fetchImpl: async () => new Response(payload, { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => request("/auth/v1/user"), { code: "PROVIDER_RESPONSE_TOO_LARGE" });
  assert.deepEqual(await request("/auth/v1/user", { maxBytes: 1024 }), { ok: true, payload: "x".repeat(64) });
  const overCeiling = createProviderHttp({
    maxBytes: 8,
    fetchImpl: async () => new Response("{}", {
      headers: { "content-type": "application/json", "content-length": String(PROVIDER_RESPONSE_BYTE_CEILING + 1) },
    }),
  });
  await assert.rejects(
    () => overCeiling("/auth/v1/user", { maxBytes: PROVIDER_RESPONSE_BYTE_CEILING + 1 }),
    { code: "PROVIDER_RESPONSE_TOO_LARGE" },
  );
});

test("outbound calls send a product user-agent and log a timeout by operation only", async () => {
  const seen = [];
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(String(line));
  try {
    const request = createProviderHttp({
      fetchImpl: async (_url, init) => {
        seen.push(init.headers);
        const error = new Error("timed out secret-token");
        error.name = "TimeoutError";
        throw error;
      },
    });
    await assert.rejects(
      () => request("/rest/v1/rpc/licenses_create_license_lease", {
        accessToken: "secret-token",
        body: { licenseId: "secret-license" },
        headers: { "user-agent": "Mozilla/5.0" },
      }),
      { code: "PROVIDER_TIMEOUT", status: 504 },
    );
    assert.equal(seen[0]["user-agent"], "NodeHub");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), {
      event: "provider_request_failed",
      operation: "licenses_create_license_lease",
      code: "PROVIDER_TIMEOUT",
    });
    assert.equal(lines[0].includes("secret"), false);
  } finally {
    console.error = original;
  }
});

test("an upstream error logs only local classifications and HTTP status", async () => {
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(String(line));
  const leaseCode = "LEASECODEABCDEFGHIJKLMNOPQRSTUV";
  try {
    const request = createProviderHttp({
      fetchImpl: async () => json({
        code: "P0001",
        message: `lease already exists ${leaseCode}`,
        hint: "check the license",
        leaseCode,
      }, { status: 409 }),
    });
    await assert.rejects(() => request("/rest/v1/rpc/licenses_create_license_lease", { accessToken: "secret-token" }), { code: "PROVIDER_HTTP_409" });
    const logged = JSON.parse(lines[0]);
    assert.deepEqual(logged, {
      event: "provider_request_failed",
      operation: "licenses_create_license_lease",
      code: "PROVIDER_HTTP_409",
      status: 409,
    });
  } finally {
    console.error = original;
  }
});

test("short lease codes and arbitrary error fields never enter provider logs", async () => {
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(String(line));
  try {
    for (const value of ["x", "TEST-LEASE-CODE-001", "LEASE-CODE-1", "synthetic code with spaces", "synthetic/credential+value=", "合成コード", "x".repeat(256)]) {
      const request = createProviderHttp({
        fetchImpl: async () => json({
          code: value,
          error_code: value,
          message: `request rejected ${value}`,
          msg: value,
          error_description: value,
          hint: value,
          [value]: value,
        }, { status: 409 }),
      });
      await assert.rejects(() => request("/rest/v1/rpc/licenses_create_license_lease"), { code: "PROVIDER_HTTP_409", status: 502 });
    }
    assert.equal(lines.length, 7);
    for (const line of lines) assert.deepEqual(JSON.parse(line), {
      event: "provider_request_failed",
      operation: "licenses_create_license_lease",
      code: "PROVIDER_HTTP_409",
      status: 409,
    });
  } finally {
    console.error = original;
  }
});

test("special error classification does not log its upstream message", async () => {
  const lines = [];
  const original = console.error;
  console.error = (line) => lines.push(String(line));
  try {
    for (const { body, code } of [
      { body: { error_description: "URI not allowed: LEASE-CODE-1" }, code: "UNETWORK_ORIGIN_NOT_ALLOWED" },
      { body: { msg: "captcha rejected: LEASE-CODE-1" }, code: "UNETWORK_CAPTCHA_REQUIRED" },
    ]) {
      const request = createProviderHttp({ fetchImpl: async () => json(body, { status: 400 }) });
      await assert.rejects(() => request("/auth/v1/token?grant_type=web3", { accessToken: "synthetic-access-token" }), { code, status: 403 });
      assert.deepEqual(JSON.parse(lines.at(-1)), {
        event: "provider_request_failed", operation: "token", code, status: 400,
      });
    }
  } finally {
    console.error = original;
  }
});

test("a timeout and a transport failure stay distinct", async () => {
  const timedOut = createProviderHttp({ fetchImpl: async () => { const error = new Error("timed out"); error.name = "TimeoutError"; throw error; } });
  await assert.rejects(() => timedOut("/auth/v1/user"), { code: "PROVIDER_TIMEOUT", status: 504 });

  const refused = createProviderHttp({ fetchImpl: async () => { const error = new TypeError("fetch failed"); error.cause = { code: "ECONNREFUSED" }; throw error; } });
  await assert.rejects(() => refused("/auth/v1/user"), { code: "PROVIDER_NETWORK_ERROR" });
});

test("the publishable key goes to the API origin and never to the bridge", async () => {
  const seen = [];
  const request = createProviderHttp({ fetchImpl: async (url, init) => { seen.push({ url, headers: init.headers }); return json({ ok: true }); } });

  await request("/auth/v1/user", { accessToken: "token" });
  assert.equal(seen[0].url, `${UNETWORK_API}/auth/v1/user`);
  assert.equal(seen[0].headers.apikey, UNETWORK_PUBLISHABLE_KEY);
  assert.equal(seen[0].headers.authorization, "Bearer token");

  await request("/bridge/session", { bridge: true });
  assert.equal(seen[1].url, `${UNETWORK_BRIDGE}/bridge/session`);
  assert.equal(seen[1].headers.apikey, undefined);
  assert.equal(seen[1].headers.authorization, undefined);

  await assert.rejects(() => request("/bridge/session", { bridge: true, accessToken: "token" }), { code: "BRIDGE_CREDENTIAL_FORWARDING_FORBIDDEN" });
});

test("callers cannot smuggle a transport header through the extra headers", async () => {
  const seen = [];
  const request = createProviderHttp({ fetchImpl: async (_url, init) => { seen.push(init.headers); return json({}); } });
  // Forbidden headers are dropped rather than thrown, so the call still succeeds
  // with the transport's own key and no caller-supplied authority.
  await request("/auth/v1/user", { headers: { host: "evil.example", apikey: "stolen", authorization: "Bearer stolen", cookie: "session=stolen" } });
  assert.equal(seen[0].host, undefined);
  assert.equal(seen[0].cookie, undefined);
  assert.equal(seen[0].apikey, UNETWORK_PUBLISHABLE_KEY);
  assert.equal(seen[0].authorization, undefined);

  // A header value that could break out of the header is rejected outright.
  const strict = createProviderHttp({ fetchImpl: async () => json({}) });
  await assert.rejects(() => strict("/auth/v1/user", { headers: { "x-trace": "a\r\napikey: stolen" } }), { code: "PROVIDER_HEADER_INVALID" });
});

test("a path that could rewrite the request is refused before any fetch", async () => {
  let called = false;
  const request = createProviderHttp({ fetchImpl: async () => { called = true; return json({}); } });
  for (const path of ["/auth/../secrets", "/auth/%2e%2e/secrets", "//evil.example/x", "/auth/v1/user#frag"]) {
    await assert.rejects(() => request(path), { code: "PROVIDER_PATH_INVALID" });
  }
  assert.equal(called, false);
});

test("strict JSON reads distinguish an empty response from JSON null", async () => {
  const empty = createProviderHttp({ fetchImpl: async () => new Response("", { status: 200 }) });
  const jsonNull = createProviderHttp({ fetchImpl: async () => new Response("null", { status: 200 }) });
  assert.equal(await empty("/test", {}), null);
  await assert.rejects(empty("/test", { requireJsonBody: true }), { code: "PROVIDER_INVALID_JSON" });
  assert.equal(await jsonNull("/test", { requireJsonBody: true }), null);
});

test("quarantine reads retain Retry-After even for a non-JSON 429 body", async () => {
  const request = createProviderHttp({ fetchImpl: async () => new Response("rate limited", { status: 429, headers: { "retry-after": "123" } }) });
  await assert.rejects(() => request("/test", { captureRetryAfter: true, requireStatus200: true }), { code: "PROVIDER_HTTP_429", status: 429, retryAfterMs: 123000 });
});

test("strict quarantine reads require a completed 200 with JSON", async () => {
  for (const response of [new Response(null, { status: 204 }), new Response("", { status: 200 }), new Response("invalid", { status: 200 })]) {
    const request = createProviderHttp({ fetchImpl: async () => response });
    await assert.rejects(() => request("/test", { requireStatus200: true, requireJsonBody: true }));
  }
  const request = createProviderHttp({ fetchImpl: async () => new Response("null", { status: 200 }) });
  assert.equal(await request("/test", { requireStatus200: true, requireJsonBody: true }), null);
});

test("strict confirmation accepts only status 200 with a JSON body", async () => {
  const null200 = createProviderHttp({ fetchImpl: async () => json(null) });
  const null202 = createProviderHttp({ fetchImpl: async () => json(null, { status: 202 }) });
  const empty200 = createProviderHttp({ fetchImpl: async () => new Response("", { status: 200 }) });
  const options = { requireJsonBody: true, requireStatus200: true };
  assert.equal(await null200("/test", options), null);
  await assert.rejects(() => null202("/test", options), { code: "PROVIDER_UNEXPECTED_STATUS" });
  await assert.rejects(() => empty200("/test", options), { code: "PROVIDER_INVALID_JSON" });
});
