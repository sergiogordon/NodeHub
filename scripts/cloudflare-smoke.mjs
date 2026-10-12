#!/usr/bin/env node
/**
 * Read-only smoke check for the deployed NodeHub origin.
 *
 * The publish pipeline reports success when `npx wrangler deploy` exits 0, and
 * that only proves the upload was accepted. It says nothing about whether the
 * origin answers: a missing binding, a bad route, a certificate problem or an
 * asset-routing regression all leave the run green with the site broken. This
 * reads the origin back and fails the publish when it does not answer.
 *
 * This is deliberately not `scripts/cloudflare-acceptance.mjs`:
 *
 *   - it issues GET requests only. There is no POST, no wallet, no signature,
 *     no cookie, and no Origin override anywhere in this file;
 *   - it provisions nothing and mutates nothing, so unlike the acceptance
 *     harness it is safe to point at the production origin;
 *   - nothing here can print a credential, because nothing here is sent one.
 *
 * Target resolution reuses `acceptanceBaseUrl` from `./acceptance-target.mjs`,
 * so it resolves exactly as the harness does: `SMOKE_BASE_URL` wins, a
 * positional argument (`npm run cf:smoke -- <url>`) is next, and
 * `PRODUCTION_BASE_URL` is the last resort. Trailing slashes are stripped by
 * that same helper, so request paths never build a doubled slash.
 *
 * Guard: a smoke run has to reach the origin over TLS, because plaintext to a
 * deployed origin proves nothing about what a browser sees. `http:` is
 * accepted only on loopback, and only when the caller asks for it in code
 * (`allowInsecureLoopback`). The default follows the environment — a
 * workstation allows it, CI does not — so a job that resolved its target to
 * `http://127.0.0.1` fails closed instead of smoking a plaintext origin. There
 * is deliberately no environment variable that turns it back on.
 *
 * Two bounds keep a hostile or broken origin from deciding what this job does:
 * every body is read through a hard byte cap (`MAX_RESPONSE_BYTES`) and every
 * request through a timeout, and both fail the check rather than truncate or
 * hang. Because the origin also controls the text that lands in the publish
 * log, every logged field is flattened of newlines: the Actions runner parses a
 * line that begins with `::` as a workflow command, and a value is not allowed
 * to start one.
 */

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { acceptanceBaseUrl } from "./acceptance-target.mjs";

export const DEFAULT_TIMEOUT_MS = 15000;

// One cap for every route, because every route here is small: the built
// `index.html` is about 1 KiB and the JSON envelopes are smaller still. 256 KiB
// is far above anything this check should ever read and far below the point
// where a publish gate has to hold an origin's chosen amount of memory.
export const MAX_RESPONSE_BYTES = 256 * 1024;

// The refusal a smoke run can rely on being anonymous in live mode. It is
// deliberately NOT `/api/session`: that route answers 200 with
// `data.authenticated === false` for an anonymous caller — `server/bff.mjs`
// catches the broker's 401 and returns `view(null)` — so a check demanding 401
// there would fail every publish instead of catching a regression. Reading an
// authenticated route anonymously is the call that is actually refused, and
// `server/cloudflare-routes.test.mjs` pins it at 401 `SIGN_IN_REQUIRED`.
export const ANONYMOUS_READ_PATH = "/api/account/status";

// The Overview layouts are account-owned state the operator can write, so an
// anonymous read has to be refused for the same reason as any other account
// read. It gets its own check because a route added ahead of the session gate
// would leak one account's saved dashboards to every visitor.
export const ANONYMOUS_LAYOUTS_PATH = "/api/dashboard-layouts";

export const SMOKE_CHECKS = Object.freeze([
  "GET /api/health reports live mode with a session-required upstream",
  "GET / serves the built app behind the static security policy",
  "an anonymous API read is refused with SIGN_IN_REQUIRED",
  "GET /server/bff.mjs is not served",
  "GET /api/definitely-not-a-route is answered by the API boundary",
  "an anonymous layout read is refused with SIGN_IN_REQUIRED",
]);

// A 404 for a source path carries no body. Anything that looks like a module
// the asset handler handed back is the regression this check exists for.
const SERVER_SOURCE_SIGNATURE = /^\s*(?:import|export)\s/m;

function isLoopback(hostname) {
  return hostname === "localhost"
    || hostname === "::1"
    || hostname === "[::1]"
    || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

/**
 * Whether a plaintext loopback target may be smoked. True on a workstation,
 * false under CI, so the allowance is a property of the environment and never
 * of an argument a job could set for itself.
 */
export function allowInsecureLoopbackByDefault() {
  return !(process.env.CI || process.env.GITHUB_ACTIONS);
}

/** Resolve the origin to smoke. Same precedence as the acceptance harness. */
export function resolveSmokeBaseUrl(env = process.env, argv = process.argv) {
  return acceptanceBaseUrl(env.SMOKE_BASE_URL, argv.slice(2)[0]);
}

/**
 * A finite, positive millisecond timeout, or the default.
 *
 * `Number("banana")` is `NaN` and `setTimeout(fn, NaN)` fires on the next tick,
 * so a malformed `SMOKE_TIMEOUT_MS` would abort every request instantly and
 * report a timeout instead of naming the misconfiguration.
 */
export function resolveTimeoutMs(raw) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

/**
 * Origin-controlled text is interpolated into the publish gate's log, and the
 * Actions runner parses a line beginning with `::` as a workflow command.
 * Flattening removes the newline that would let a value start a line at all;
 * prefixing the `::` guards the case where the value is the whole line.
 */
export function sanitizeLogField(value) {
  return String(value).replace(/[\r\n\u2028\u2029]+/g, " ").replace(/^(\s*)::/, "$1 ::");
}

/** Reject a target that is not https, unless loopback is allowed in code. */
export function assertSmokeTarget(baseUrl, allowInsecureLoopback = allowInsecureLoopbackByDefault()) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`SMOKE_TARGET_INVALID: ${baseUrl}`);
  }
  const secured = url.protocol === "https:"
    || (allowInsecureLoopback && url.protocol === "http:" && isLoopback(url.hostname));
  assert.ok(secured, `SMOKE_TARGET_NOT_HTTPS: ${baseUrl} (https is required; loopback http is accepted only for a local run that passes the allowance in code)`);
  return url;
}

class SmokeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SmokeError";
    this.code = code;
  }
}

/**
 * Read a body under a hard byte cap, failing rather than truncating.
 *
 * A declared `content-length` over the cap is refused before a byte is read,
 * because trusting the stream alone would mean paying for the bytes first. The
 * reader loop is what actually enforces the cap: a chunked response can omit
 * the length, or lie about it, and the loop stops the read at the boundary
 * instead of following the origin until it decides to stop.
 */
async function readBoundedBody(response) {
  const declared = response.headers.get("content-length");
  const declaredLength = declared === null ? null : Number(declared);
  if (declaredLength !== null && Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new SmokeError("RESPONSE_TOO_LARGE", `declared content-length ${declaredLength} exceeds the ${MAX_RESPONSE_BYTES}-byte cap`);
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new SmokeError("RESPONSE_TOO_LARGE", `streamed body passed the ${MAX_RESPONSE_BYTES}-byte cap`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Run every check against `baseUrl` and report each as `PASS`/`FAIL`.
 *
 * `fetchImpl` is injectable so the test can drive a local origin without this
 * module reaching for the network. Returns a summary the caller can assert on;
 * the CLI below is the only thing that touches `process.exitCode`.
 *
 * `allowInsecureLoopback` defaults to the environment's answer and is never set
 * from an argument the caller reads out of the environment or the command line.
 */
export async function runSmoke({
  baseUrl,
  expectedReleaseSha,
  fetchImpl = globalThis.fetch,
  timeoutMs,
  log = console.log,
  allowInsecureLoopback = allowInsecureLoopbackByDefault(),
} = {}) {
  assertSmokeTarget(baseUrl, allowInsecureLoopback);
  if (expectedReleaseSha !== undefined) {
    assert.match(expectedReleaseSha, /^[a-f0-9]{40}$/, "SMOKE_EXPECTED_RELEASE_SHA_INVALID");
  }
  const timeout = resolveTimeoutMs(timeoutMs ?? process.env.SMOKE_TIMEOUT_MS);
  const results = [];

  // Nothing an origin supplied is printed: only this module's own codes and the
  // network error's code, and the whole line is flattened before it is logged.
  function describeFailure(error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") return `timeout after ${timeout}ms`;
    if (error instanceof SmokeError) return `request failed: ${error.code} - ${error.message}`;
    // A refused connection arrives as a TypeError whose cause (an
    // AggregateError, when the host resolves to several addresses) carries the
    // code worth printing.
    const cause = error?.cause;
    const code = error?.code ?? cause?.code ?? cause?.errors?.[0]?.code ?? error?.name ?? "unknown";
    return `request failed: ${code}`;
  }

  async function record(name, check) {
    let outcome;
    try {
      outcome = await check();
    } catch (error) {
      outcome = { ok: false, detail: describeFailure(error) };
    }
    results.push({ name, ok: outcome.ok === true, detail: outcome.detail });
    log(`${outcome.ok === true ? "PASS" : "FAIL"}  ${sanitizeLogField(name)} - ${sanitizeLogField(outcome.detail)}`);
  }

  // One GET, bounded by its own AbortController. A hung origin fails the check
  // instead of hanging the deploy job, and the signal covers the body read too,
  // so a stalled response cannot outlive the timeout either.
  async function get(path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      const text = await readBoundedBody(response);
      let json = null;
      try { json = JSON.parse(text); } catch { /* not every route is JSON */ }
      return { status: response.status, headers: response.headers, text, json };
    } finally {
      clearTimeout(timer);
    }
  }

  await record(SMOKE_CHECKS[0], async () => {
    const { status, headers, json } = await get("/api/health");
    const cacheControl = headers.get("cache-control") ?? "";
    const hsts = headers.get("strict-transport-security") ?? "";
    const releaseSha = headers.get("x-nodehub-release-sha") ?? "";
    const releaseShaOk = expectedReleaseSha === undefined || releaseSha === expectedReleaseSha;
    const requestId = typeof json?.requestId === "string" ? json.requestId.trim() : "";
    const ok = status === 200
      && json?.status === "ok"
      && json?.mode === "live"
      && json?.upstream === "session-required"
      && requestId.length > 0
      && cacheControl.includes("no-store")
      && hsts.length > 0
      && releaseShaOk;
    return {
      ok,
      detail: `status=${status} status-field=${json?.status ?? "missing"} mode=${json?.mode ?? "missing"} upstream=${json?.upstream ?? "missing"} requestId=${requestId ? "present" : "missing"} cache-control=${cacheControl || "missing"} hsts=${hsts ? "present" : "missing"} release-sha=${expectedReleaseSha === undefined ? "unchecked" : releaseShaOk ? "matched" : releaseSha ? "mismatch" : "missing"}`,
    };
  });

  await record(SMOKE_CHECKS[1], async () => {
    const { status, headers, text } = await get("/");
    const contentType = headers.get("content-type") ?? "";
    const csp = headers.get("content-security-policy") ?? "";
    const mounted = text.includes('<div id="root">');
    const xFrameOptions = headers.get("x-frame-options") ?? "";
    const xContentTypeOptions = headers.get("x-content-type-options") ?? "";
    const referrerPolicy = headers.get("referrer-policy") ?? "";
    const ok = status === 200
      && contentType.includes("text/html")
      && mounted
      && csp.includes("frame-ancestors 'none'")
      && xFrameOptions === "DENY"
      && xContentTypeOptions === "nosniff"
      && referrerPolicy === "no-referrer";
    return {
      ok,
      detail: `status=${status} content-type=${contentType || "missing"} mount=${mounted ? "present" : "missing"} csp=${csp ? "present" : "missing"} x-frame-options=${xFrameOptions || "missing"} x-content-type-options=${xContentTypeOptions || "missing"} referrer-policy=${referrerPolicy || "missing"}`,
    };
  });

  await record(SMOKE_CHECKS[2], async () => {
    const { status, json } = await get(ANONYMOUS_READ_PATH);
    const code = json?.error?.code ?? "";
    const ok = status === 401 && code === "SIGN_IN_REQUIRED";
    return { ok, detail: `${ANONYMOUS_READ_PATH} status=${status} code=${code || "missing"}` };
  });

  await record(SMOKE_CHECKS[3], async () => {
    const { status, text } = await get("/server/bff.mjs");
    const leaked = SERVER_SOURCE_SIGNATURE.test(text);
    const ok = status === 404 && !leaked;
    return { ok, detail: `status=${status} body=${text.length > 0 ? `${text.length} bytes${leaked ? " of module source" : ""}` : "empty"}` };
  });

  await record(SMOKE_CHECKS[4], async () => {
    const { status, json } = await get("/api/definitely-not-a-route");
    const code = json?.error?.code ?? "";
    const ok = status === 404 && code.length > 0;
    return { ok, detail: `status=${status} code=${code || "missing"}` };
  });

  await record(SMOKE_CHECKS[5], async () => {
    const { status, json } = await get(ANONYMOUS_LAYOUTS_PATH);
    const code = json?.error?.code ?? "";
    const ok = status === 401 && code === "SIGN_IN_REQUIRED";
    return { ok, detail: `${ANONYMOUS_LAYOUTS_PATH} status=${status} code=${code || "missing"}` };
  });

  const failed = results.filter((result) => !result.ok);
  log(`\n${sanitizeLogField(`${results.length - failed.length}/${results.length} checks passed, ${failed.length} failed on ${baseUrl}.`)}`);
  return Object.freeze({
    baseUrl,
    ok: failed.length === 0,
    passed: results.length - failed.length,
    failed: failed.length,
    total: results.length,
    results: Object.freeze(results),
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const outcome = await runSmoke({
      baseUrl: resolveSmokeBaseUrl(),
      expectedReleaseSha: process.env.SMOKE_EXPECTED_RELEASE_SHA,
    });
    process.exitCode = outcome.ok ? 0 : 1;
  } catch (error) {
    console.error(`Smoke run refused: ${error.message}`);
    process.exitCode = 1;
  }
}
