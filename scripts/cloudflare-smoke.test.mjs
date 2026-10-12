import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { PRODUCTION_BASE_URL } from "./acceptance-target.mjs";
import {
  ANONYMOUS_LAYOUTS_PATH,
  ANONYMOUS_READ_PATH,
  DEFAULT_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  SMOKE_CHECKS,
  assertSmokeTarget,
  resolveSmokeBaseUrl,
  resolveTimeoutMs,
  runSmoke,
  sanitizeLogField,
} from "./cloudflare-smoke.mjs";

// A stand-in for the deployed origin: it answers the six routes the way
// production does, and each failure mode is flipped on through `fault`. The
// point of the negative half is that every check has to be able to go red —
// a smoke run that cannot fail is worth nothing on a publish gate.
const ORIGIN_STATE = { fault: null, methods: [] };

const INDEX_HTML = "<!doctype html><html><head></head><body><div id=\"root\"></div></body></html>";
const HEALTH_BODY = Object.freeze({
  version: 1,
  status: "ok",
  service: "unetwork-uno-dashboard-bff",
  mode: "live",
  upstream: "session-required",
  requestId: "5b1f0c2a-smoke-fixture",
});
const SERVER_SOURCE = "import { createServer } from \"node:http\";\nexport function createBffRequestHandler() {}\n";

const JSON_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
});
const HTML_HEADERS = Object.freeze({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "strict-transport-security": "max-age=31536000",
  "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
});

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

// A client that cancels mid-body destroys the socket the server is still
// writing to; that failure is the test's subject, not a reason to crash it.
function streamPastTheCap(res) {
  res.on("error", () => {});
  res.writeHead(200, JSON_HEADERS);
  const chunk = Buffer.alloc(64 * 1024, 0x61);
  for (let sent = 0; sent <= MAX_RESPONSE_BYTES + chunk.length; sent += chunk.length) res.write(chunk);
  res.end();
}

function handle(req, res) {
  ORIGIN_STATE.methods.push(req.method);
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const { fault } = ORIGIN_STATE;

  if (path === "/api/health") {
    if (fault === "oversize-declared") {
      res.on("error", () => {});
      res.writeHead(200, { ...JSON_HEADERS, "content-length": String(MAX_RESPONSE_BYTES + 1) });
      res.end("{}");
      return;
    }
    if (fault === "oversize-stream") return streamPastTheCap(res);
    const body = fault === "health-mode" ? { ...HEALTH_BODY, mode: "fixture" } : HEALTH_BODY;
    const headers = { ...JSON_HEADERS };
    if (fault !== "health-release-sha-missing") {
      headers["x-nodehub-release-sha"] = fault === "health-release-sha-mismatch" ? "b".repeat(40) : "a".repeat(40);
    }
    return send(res, 200, headers, JSON.stringify(body));
  }
  if (path === "/") {
    const headers = { ...HTML_HEADERS };
    // The one failure mode a header check exists for: the policy silently gone.
    if (fault === "csp") delete headers["content-security-policy"];
    return send(res, 200, headers, INDEX_HTML);
  }
  if (path === ANONYMOUS_READ_PATH) {
    if (fault === "anonymous-read") {
      return send(res, 200, JSON_HEADERS, JSON.stringify({ version: 1, route: ANONYMOUS_READ_PATH, state: "ok", data: {} }));
    }
    return send(res, 401, JSON_HEADERS, JSON.stringify({ version: 1, error: { code: "SIGN_IN_REQUIRED", message: "SIGN_IN_REQUIRED" } }));
  }
  if (path === ANONYMOUS_LAYOUTS_PATH) {
    if (fault === "anonymous-layouts") {
      return send(res, 200, JSON_HEADERS, JSON.stringify({ version: 1, route: ANONYMOUS_LAYOUTS_PATH, state: "ok", data: { revision: 0, config: { version: 1, defaultDashboardId: "main", dashboards: [] } } }));
    }
    return send(res, 401, JSON_HEADERS, JSON.stringify({ version: 1, error: { code: "SIGN_IN_REQUIRED", message: "SIGN_IN_REQUIRED" } }));
  }
  if (path === "/server/bff.mjs") {
    if (fault === "server-source") {
      return send(res, 200, { "content-type": "text/javascript; charset=utf-8", "strict-transport-security": "max-age=31536000" }, SERVER_SOURCE);
    }
    return send(res, 404, { "strict-transport-security": "max-age=31536000" }, "");
  }
  if (path === "/api/definitely-not-a-route") {
    if (fault === "unknown-route") {
      return send(res, 200, JSON_HEADERS, JSON.stringify({ version: 1, route: path, state: "ok", data: {} }));
    }
    if (fault === "hostile-code") {
      // A real newline and a fake workflow command, which is what an origin
      // would reach for if it wanted to write into the publish gate's log.
      return send(res, 404, JSON_HEADERS, JSON.stringify({ version: 1, error: { code: "::stop-commands::\r\n::set-output name=nodehub::pwned" } }));
    }
    return send(res, 404, JSON_HEADERS, JSON.stringify({ version: 1, error: { code: "APP_ROUTE_NOT_FOUND", message: "APP_ROUTE_NOT_FOUND" } }));
  }
  return send(res, 404, { "strict-transport-security": "max-age=31536000" }, "");
}

const origin = createServer(handle);
let baseUrl = "";

before(async () => {
  await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${origin.address().port}`;
});

after(async () => {
  origin.closeAllConnections?.();
  await new Promise((resolve) => origin.close(resolve));
});

// The origin is plaintext loopback, so the test passes the allowance in code —
// which is also what keeps these tests honest under CI=true.
async function smoke(options) {
  const lines = [];
  const outcome = await runSmoke({ baseUrl, log: (line) => lines.push(line), allowInsecureLoopback: true, ...options });
  return { outcome, lines };
}

test("an honest origin passes every check", async () => {
  const { outcome, lines } = await smoke();
  assert.equal(outcome.total, SMOKE_CHECKS.length);
  assert.equal(outcome.failed, 0, lines.join("\n"));
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.results.map((result) => result.name), [...SMOKE_CHECKS]);
  assert.deepEqual(outcome.results.map((result) => result.ok), SMOKE_CHECKS.map(() => true));
  assert.equal(lines.filter((line) => line.startsWith("PASS  ")).length, SMOKE_CHECKS.length);
  assert.equal(lines.filter((line) => line.startsWith("FAIL  ")).length, 0);
  assert.match(lines.at(-1).trim(), /^6\/6 checks passed, 0 failed on http:\/\/127\.0\.0\.1:\d+\.$/);
});

test("an expected release SHA must match the health response header", async () => {
  const expectedReleaseSha = "a".repeat(40);
  const matched = await smoke({ expectedReleaseSha });
  assert.equal(matched.outcome.ok, true, matched.lines.join("\n"));
  assert.match(matched.lines[0], /release-sha=matched/);

  for (const fault of ["health-release-sha-mismatch", "health-release-sha-missing"]) {
    ORIGIN_STATE.fault = fault;
    try {
      const { outcome, lines } = await smoke({ expectedReleaseSha });
      assert.equal(outcome.results[0].ok, false, lines.join("\n"));
      assert.equal(outcome.failed, 1, lines.join("\n"));
      assert.match(outcome.results[0].detail, fault.endsWith("missing") ? /release-sha=missing/ : /release-sha=mismatch/);
    } finally {
      ORIGIN_STATE.fault = null;
    }
  }
});

test("an invalid expected release SHA is rejected before making a request", async () => {
  ORIGIN_STATE.methods.length = 0;
  await assert.rejects(
    () => runSmoke({ baseUrl, expectedReleaseSha: "latest", allowInsecureLoopback: true, log: () => {} }),
    /SMOKE_EXPECTED_RELEASE_SHA_INVALID/,
  );
  assert.deepEqual(ORIGIN_STATE.methods, []);
});

// One negative per check: the response is wrong in exactly one way and only
// that check may notice.
const NEGATIVES = Object.freeze([
  Object.freeze({ check: 0, fault: "health-mode", description: "the health body reports fixture mode" }),
  Object.freeze({ check: 1, fault: "csp", description: "the static policy header is missing" }),
  Object.freeze({ check: 2, fault: "anonymous-read", description: "an anonymous read answers 200" }),
  Object.freeze({ check: 3, fault: "server-source", description: "a server source file is served" }),
  Object.freeze({ check: 4, fault: "unknown-route", description: "an unknown API route answers 200" }),
  Object.freeze({ check: 5, fault: "anonymous-layouts", description: "an anonymous layout read answers 200" }),
]);

for (const { check, fault, description } of NEGATIVES) {
  test(`check ${check + 1} fails when ${description}`, async () => {
    ORIGIN_STATE.fault = fault;
    try {
      const { outcome, lines } = await smoke();
      assert.equal(outcome.results[check].ok, false, lines.join("\n"));
      assert.equal(outcome.failed, 1, `only check ${check + 1} may go red\n${lines.join("\n")}`);
      assert.equal(outcome.ok, false);
      const failedLines = lines.filter((line) => line.startsWith("FAIL  "));
      assert.equal(failedLines.length, 1);
      assert.ok(failedLines[0].startsWith(`FAIL  ${SMOKE_CHECKS[check]} - `), failedLines[0]);
      assert.equal(lines.filter((line) => line.startsWith("PASS  ")).length, SMOKE_CHECKS.length - 1);
      assert.match(lines.at(-1).trim(), /^5\/6 checks passed, 1 failed on /);
    } finally {
      ORIGIN_STATE.fault = null;
    }
  });
}

// The proof that only GETs leave this module is behavioural: a fetch impl
// records what the module actually asked for.
test("every request the module makes is an explicit GET", async () => {
  const calls = [];
  const lines = [];
  const outcome = await runSmoke({
    baseUrl,
    fetchImpl: (input, init) => {
      calls.push({ url: String(input), method: init?.method });
      return globalThis.fetch(input, init);
    },
    log: (line) => lines.push(line),
    allowInsecureLoopback: true,
  });
  assert.equal(outcome.ok, true, lines.join("\n"));
  assert.equal(calls.length, SMOKE_CHECKS.length, "one request per check");
  // Every call carried an explicit verb, and the only verb is GET.
  assert.deepEqual([...new Set(calls.map((call) => call.method))], ["GET"]);
  assert.deepEqual(calls.map((call) => call.url.slice(baseUrl.length)), [
    "/api/health",
    "/",
    ANONYMOUS_READ_PATH,
    "/server/bff.mjs",
    "/api/definitely-not-a-route",
    ANONYMOUS_LAYOUTS_PATH,
  ]);

  // And there is no second way out: the module reaches the network only through
  // the injected implementation, and imports no other transport.
  const source = readFileSync(new URL("./cloudflare-smoke.mjs", import.meta.url), "utf8");
  assert.match(source, /fetchImpl = globalThis\.fetch/);
  assert.doesNotMatch(source, /\bfetch\(/, "no bare global fetch call");
  assert.doesNotMatch(source, /from "node:(?:http|https|net|tls|dgram|dns)"/);
});

// The same claim from the origin's side of the socket.
test("the smoke run issues GET requests only", async () => {
  ORIGIN_STATE.methods.length = 0;
  await smoke();
  assert.deepEqual([...new Set(ORIGIN_STATE.methods)], ["GET"]);
  assert.ok(ORIGIN_STATE.methods.length >= SMOKE_CHECKS.length, "each check made at least one request");
});

// Secondary to the recorded calls above: a source scan only sees the spellings
// it was written for, so it is a smell test, not the proof.
test("the module's source names no verb other than GET", () => {
  const source = readFileSync(new URL("./cloudflare-smoke.mjs", import.meta.url), "utf8");
  const literals = [...source.matchAll(/method:\s*"([A-Z]+)"/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(literals)], ["GET"]);
  // The read-only contract is stated in the header, where a reviewer looks.
  assert.match(source, /GET requests only/);
});

test("a malformed timeout falls back to the default instead of aborting every check", async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 15000);
  assert.equal(resolveTimeoutMs("banana"), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs(""), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs("0"), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs("-5"), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs(Number.NaN), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs(Number.POSITIVE_INFINITY), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs(undefined), DEFAULT_TIMEOUT_MS);
  assert.equal(resolveTimeoutMs("250"), 250);
  assert.equal(resolveTimeoutMs(250), 250);

  const fromArgument = await smoke({ timeoutMs: "not-a-number" });
  assert.equal(fromArgument.outcome.ok, true, fromArgument.lines.join("\n"));
  assert.equal(fromArgument.outcome.results.length, SMOKE_CHECKS.length);
  assert.doesNotMatch(fromArgument.lines.join("\n"), /NaN/);

  const saved = process.env.SMOKE_TIMEOUT_MS;
  process.env.SMOKE_TIMEOUT_MS = "banana";
  try {
    const fromEnvironment = await smoke();
    assert.equal(fromEnvironment.outcome.ok, true, fromEnvironment.lines.join("\n"));
    assert.doesNotMatch(fromEnvironment.lines.join("\n"), /NaN/);
  } finally {
    if (saved === undefined) delete process.env.SMOKE_TIMEOUT_MS;
    else process.env.SMOKE_TIMEOUT_MS = saved;
  }
});

test("a declared content-length over the cap fails the check", async () => {
  ORIGIN_STATE.fault = "oversize-declared";
  try {
    const { outcome, lines } = await smoke();
    assert.equal(outcome.results[0].ok, false, lines.join("\n"));
    assert.match(outcome.results[0].detail, /RESPONSE_TOO_LARGE/);
    assert.ok(outcome.results[0].detail.includes(String(MAX_RESPONSE_BYTES)), outcome.results[0].detail);
    assert.equal(outcome.failed, 1, lines.join("\n"));
  } finally {
    ORIGIN_STATE.fault = null;
  }
});

test("a streamed body past the cap fails the check instead of hanging or truncating", async () => {
  ORIGIN_STATE.fault = "oversize-stream";
  try {
    const { outcome, lines } = await smoke();
    assert.equal(outcome.results[0].ok, false, lines.join("\n"));
    assert.match(outcome.results[0].detail, /RESPONSE_TOO_LARGE/);
    assert.equal(outcome.failed, 1, lines.join("\n"));
  } finally {
    ORIGIN_STATE.fault = null;
  }
});

test("an origin cannot inject a workflow command into the log", async () => {
  // The field-level contract first: a value that is the whole line, and a value
  // that tries to start a new one.
  assert.equal(sanitizeLogField("::stop-commands::"), " ::stop-commands::");
  assert.equal(sanitizeLogField("ok\r\n::evil"), "ok ::evil");
  assert.equal(sanitizeLogField("plain - detail"), "plain - detail");

  ORIGIN_STATE.fault = "hostile-code";
  try {
    const { outcome, lines } = await smoke();
    // A non-empty code on a 404 satisfies the check, which is exactly when its
    // text reaches the log.
    assert.equal(outcome.results[4].ok, true, lines.join("\n"));
    const checkLines = lines.filter((line) => /^(?:PASS|FAIL) {2}/.test(line));
    assert.equal(checkLines.length, SMOKE_CHECKS.length);
    for (const line of checkLines) {
      assert.doesNotMatch(line, /[\r\n]/, line);
      assert.doesNotMatch(line, /^\s*::/, line);
    }
    assert.ok(lines.some((line) => line.includes("stop-commands")), "the hostile code did reach the log");
  } finally {
    ORIGIN_STATE.fault = null;
  }
});

test("a stalled origin fails the checks instead of hanging", async () => {
  const stalled = createServer((req, res) => {
    res.writeHead(200, JSON_HEADERS);
    // Deliberately never ends the body: the per-request AbortController is the
    // only thing that can close this.
  });
  await new Promise((resolve) => stalled.listen(0, "127.0.0.1", resolve));
  try {
    const lines = [];
    const outcome = await runSmoke({
      baseUrl: `http://127.0.0.1:${stalled.address().port}`,
      log: (line) => lines.push(line),
      timeoutMs: 60,
      allowInsecureLoopback: true,
    });
    assert.equal(outcome.failed, SMOKE_CHECKS.length, lines.join("\n"));
    assert.match(lines.join("\n"), /timeout after 60ms/);
  } finally {
    stalled.closeAllConnections?.();
    await new Promise((resolve) => stalled.close(resolve));
  }
});

test("the target resolves the way the acceptance harness resolves it", () => {
  assert.equal(
    resolveSmokeBaseUrl({ SMOKE_BASE_URL: "https://staging.unetworknodes.io/" }, ["node", "script", "https://example.com"]),
    "https://staging.unetworknodes.io",
  );
  assert.equal(resolveSmokeBaseUrl({}, ["node", "script", "https://example.com/"]), "https://example.com");
  assert.equal(resolveSmokeBaseUrl({}, ["node", "script"]), PRODUCTION_BASE_URL);
});

test("the loopback allowance is asked for in code, and CI never grants it", async () => {
  const saved = { CI: process.env.CI, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS };
  try {
    delete process.env.CI;
    delete process.env.GITHUB_ACTIONS;
    // A workstation may smoke a local server...
    assert.doesNotThrow(() => assertSmokeTarget("http://127.0.0.1:8080"));
    // ...but the allowance is still a code decision.
    assert.throws(() => assertSmokeTarget("http://127.0.0.1:8080", false), /SMOKE_TARGET_NOT_HTTPS/);

    // In CI the same target is refused by default, and an argument overrides it.
    process.env.CI = "true";
    assert.throws(() => assertSmokeTarget("http://127.0.0.1:8080"), /SMOKE_TARGET_NOT_HTTPS/);
    assert.doesNotThrow(() => assertSmokeTarget("http://127.0.0.1:8080", true));

    delete process.env.CI;
    process.env.GITHUB_ACTIONS = "true";
    assert.throws(() => assertSmokeTarget("http://localhost:8080"), /SMOKE_TARGET_NOT_HTTPS/);
    assert.doesNotThrow(() => assertSmokeTarget("http://localhost:8080", true));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  // And the run itself refuses before it makes a request.
  await assert.rejects(
    () => runSmoke({ baseUrl: "http://127.0.0.1:1", allowInsecureLoopback: false, log: () => {} }),
    /SMOKE_TARGET_NOT_HTTPS/,
  );
});

test("a plaintext non-loopback target is refused before any request", async () => {
  assert.throws(() => assertSmokeTarget("http://example.com"), /SMOKE_TARGET_NOT_HTTPS/);
  assert.throws(() => assertSmokeTarget("ftp://manage.unetworknodes.io"), /SMOKE_TARGET_NOT_HTTPS/);
  assert.doesNotThrow(() => assertSmokeTarget(PRODUCTION_BASE_URL));
  await assert.rejects(
    () => runSmoke({ baseUrl: "http://example.com", fetchImpl: async () => { throw new Error("the guard must fire first"); }, log: () => {} }),
    /SMOKE_TARGET_NOT_HTTPS/,
  );
});
