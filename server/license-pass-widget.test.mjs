/**
 * Contract tests for the public License Pass Widget embed asset.
 *
 * WHY these assertions are shaped this way: the emitted script runs on a
 * partner's page, so the invariants worth locking down are the ones a later
 * edit could silently break - the three API paths the runtime lane serves, the
 * anonymous request posture, the idempotency key persistence, the absence of
 * HTML-injection helpers, and byte-stable output from the exporter.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  LICENSE_PASS_WIDGET_ATTRIBUTE,
  LICENSE_PASS_WIDGET_CLAIM_HEADER,
  LICENSE_PASS_WIDGET_SCRIPT_PATH,
  LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE,
  LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE,
  buildLicensePassEmbedSnippet,
  licensePassWidgetAssetHeaders,
  licensePassWidgetScript,
} from "./license-pass-widget.mjs";

const WIDGET_ID = "widget_01J9Z6K4Q7";
const TOKEN = "token_7Qh2Vb9Lm4Tx8Rc1";
const ORIGIN = "https://manage.unetworknodes.io";

function occurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

test("the widget contract constants are the exported exact strings", () => {
  // Served by the BFF itself: /api/* is the only prefix both runtime profiles
  // route to the NodeHub handler, so the asset URL must live under it.
  assert.equal(LICENSE_PASS_WIDGET_SCRIPT_PATH, "/api/public/license-pass/widget.js");
  assert.equal(LICENSE_PASS_WIDGET_ATTRIBUTE, "data-nodehub-license-pass");
  assert.equal(LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE, "data-nodehub-license-pass-token");
  assert.equal(LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE, "data-nodehub-license-pass-target");
  assert.equal(LICENSE_PASS_WIDGET_CLAIM_HEADER, "x-license-pass-claim");
});

test("the emitted script is a real dependency-free IIFE with no HTML injection helpers", () => {
  const source = licensePassWidgetScript();
  assert.equal(typeof source, "string");
  assert.ok(source.length > 2000, `script source is only ${source.length} characters`);
  for (const forbidden of ["innerHTML", "insertAdjacentHTML", "document.write", "outerHTML", "eval", "new Function"]) {
    assert.equal(source.includes(forbidden), false, `script source must not contain ${forbidden}`);
  }
  // A leaked template literal would mean an unsubstituted placeholder reached
  // the wire, or worse, host-side interpolation of partner-controlled values.
  assert.equal(source.includes("${"), false);
  assert.equal(source.includes("__LICENSE_PASS"), false);
  assert.ok(source.startsWith("(function () {"));
  assert.ok(source.trimEnd().endsWith("})();"));
});

test("the emitted script names every API path the runtime lane must serve", () => {
  const source = licensePassWidgetScript();
  for (const route of [
    "/api/public/license-pass/widget/",
    "/api/public/license-pass/claim",
    "/api/public/license-pass/pass/",
  ]) {
    assert.ok(source.includes(route), `script source is missing ${route}`);
  }
  assert.ok(source.includes(LICENSE_PASS_WIDGET_CLAIM_HEADER));
  assert.ok(source.includes(LICENSE_PASS_WIDGET_ATTRIBUTE));
  assert.ok(source.includes(LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE));
  assert.ok(source.includes(LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE));
  assert.ok(source.includes(LICENSE_PASS_WIDGET_SCRIPT_PATH));
});

test("the emitted script stays anonymous and persists its idempotency key", () => {
  const source = licensePassWidgetScript();
  assert.ok(source.includes('credentials: "omit"'));
  // One anonymous request per contract call: descriptor, claim, pass readback.
  assert.equal(occurrences(source, 'credentials: "omit"'), 3);
  assert.ok(source.includes("localStorage"));
  assert.ok(source.includes("localStorage.setItem"));
  assert.ok(source.includes("crypto.getRandomValues"));
  assert.ok(source.includes('"nodehub.license-pass."'));
  // The API base is derived from the script's own src; no host is hardcoded.
  assert.ok(source.includes("doc.currentScript"));
  assert.equal(source.includes("://"), false, "script source must not contain a literal origin");
  // Polling stays bounded and slower than the 3s floor the contract requires.
  const interval = /var POLL_INTERVAL_MS = (\d+);/.exec(source);
  assert.ok(interval);
  assert.ok(Number(interval[1]) >= 3000);
  assert.ok(/var MAX_POLLS = (\d+);/.test(source));
});

test("the emitted script keeps every reference inside one namespaced guard", () => {
  const source = licensePassWidgetScript();
  const globals = source.match(/win\.__[A-Za-z0-9_]+/g) || [];
  assert.deepEqual([...new Set(globals)], ["win.__nodehubLicensePassWidget"]);
  assert.equal(source.includes("window.__nodehub"), false);
});

test("the emitted script is a syntactically valid program", () => {
  const source = licensePassWidgetScript();
  // Compile-only check; the source is never executed here.
  const compiled = new Function(source);
  assert.equal(typeof compiled, "function");
});

test("licensePassWidgetScript output is deterministic", () => {
  const first = licensePassWidgetScript();
  const second = licensePassWidgetScript();
  assert.equal(first, second);
  assert.equal(first, licensePassWidgetScript());
});

test("both the widget module and the emitted script stay ASCII-only", () => {
  const module = readFileSync(new URL("./license-pass-widget.mjs", import.meta.url), "utf8");
  assert.equal(/[^\x00-\x7f]/.test(module), false);
  assert.equal(/[^\x00-\x7f]/.test(licensePassWidgetScript()), false);
});

test("buildLicensePassEmbedSnippet returns the script tag plus the mount point", () => {
  const embed = buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: TOKEN });
  assert.ok(Object.isFrozen(embed));
  assert.deepEqual([...Object.keys(embed)].sort(), ["elementTag", "scriptTag", "snippet"]);
  assert.equal(embed.scriptTag, `<script src="${ORIGIN}${LICENSE_PASS_WIDGET_SCRIPT_PATH}" defer></script>`);
  assert.equal(
    embed.elementTag,
    `<div ${LICENSE_PASS_WIDGET_ATTRIBUTE}="${WIDGET_ID}" ${LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE}="${TOKEN}"></div>`,
  );
  assert.equal(embed.snippet, `${embed.scriptTag}\n${embed.elementTag}`);
  assert.equal(embed.snippet.split("\n").length, 2);
  assert.equal(occurrences(embed.snippet, WIDGET_ID), 1);
  assert.equal(occurrences(embed.snippet, TOKEN), 1);
  assert.throws(() => {
    embed.snippet = "replaced";
  }, TypeError);
});

test("buildLicensePassEmbedSnippet normalizes a trailing slash on the origin", () => {
  const embed = buildLicensePassEmbedSnippet({ origin: `${ORIGIN}/`, widgetId: WIDGET_ID, token: TOKEN });
  assert.equal(embed.scriptTag, `<script src="${ORIGIN}${LICENSE_PASS_WIDGET_SCRIPT_PATH}" defer></script>`);
  assert.equal(embed.snippet.includes(`${ORIGIN}//`), false);
  const pathOrigin = buildLicensePassEmbedSnippet({ origin: `${ORIGIN}/some/path/`, widgetId: WIDGET_ID, token: TOKEN });
  assert.equal(pathOrigin.scriptTag, `<script src="${ORIGIN}${LICENSE_PASS_WIDGET_SCRIPT_PATH}" defer></script>`);
});

test("buildLicensePassEmbedSnippet escapes a hostile origin attribute value", () => {
  const hostile = 'https://example.com".evil.example';
  const embed = buildLicensePassEmbedSnippet({ origin: hostile, widgetId: WIDGET_ID, token: TOKEN });
  assert.equal(embed.scriptTag.includes(hostile), false);
  assert.ok(embed.scriptTag.includes(`example.com&quot;.evil.example${LICENSE_PASS_WIDGET_SCRIPT_PATH}`));
  assert.equal(embed.snippet.includes('="https://example.com"'), false);
  // Only the two src delimiters survive; the hostile quote was escaped.
  assert.equal(occurrences(embed.scriptTag, '"'), 2);
});

test("buildLicensePassEmbedSnippet rejects every malformed argument", () => {
  const invalid = /^LICENSE_PASS_EMBED_ARGUMENT_INVALID$/;
  const rejected = [
    () => buildLicensePassEmbedSnippet(),
    () => buildLicensePassEmbedSnippet({}),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID }),
    () => buildLicensePassEmbedSnippet({ widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: "", widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: "not a url", widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: "ftp://example.com", widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: "javascript:alert(1)", widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: "https://example.com>", widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: `${ORIGIN}" onload="alert(1)`, widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: 7, widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: 'short"><script>', token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: "a".repeat(65), token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: "short" }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: "x".repeat(129) }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: 'token"><script>' }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: null, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: 42 }),
  ];
  for (const call of rejected) {
    assert.throws(call, (error) => error instanceof Error && invalid.test(error.message));
  }
});

test("licensePassWidgetAssetHeaders is frozen and carries the exact header set", () => {
  const headers = licensePassWidgetAssetHeaders();
  assert.ok(Object.isFrozen(headers));
  assert.deepEqual(headers, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "cross-origin",
  });
  assert.equal(Object.keys(headers).length, 6);
  assert.throws(() => {
    headers["content-type"] = "text/html";
  }, TypeError);
});

/**
 * Minimal DOM stub. The emitted script is pure browser code, so the only way to
 * prove its behaviour without a headless browser is to run it against a fake
 * window and observe the requests it makes.
 */
function fakeNode(tag) {
  const node = {
    tagName: tag.toUpperCase(),
    attributes: {},
    children: [],
    listeners: {},
    textContent: "",
    className: "",
    disabled: false,
    get firstChild() {
      return node.children[0] || null;
    },
    setAttribute(name, value) {
      node.attributes[name] = String(value);
    },
    getAttribute(name) {
      return Object.hasOwn(node.attributes, name) ? node.attributes[name] : null;
    },
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    removeChild(child) {
      const index = node.children.indexOf(child);
      if (index !== -1) node.children.splice(index, 1);
      return child;
    },
    addEventListener(type, handler) {
      node.listeners[type] = node.listeners[type] || [];
      node.listeners[type].push(handler);
    },
    click() {
      for (const handler of node.listeners.click || []) handler();
    },
  };
  return node;
}

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function blockedStorage() {
  const refuse = () => {
    throw new Error("storage blocked by the browser");
  };
  return { getItem: refuse, setItem: refuse, removeItem: refuse };
}

function createPage({ storage, respond }) {
  const requests = [];
  const timers = [];
  let nextTimerId = 1;
  const mount = fakeNode("div");
  mount.setAttribute(LICENSE_PASS_WIDGET_ATTRIBUTE, WIDGET_ID);
  mount.setAttribute(LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE, TOKEN);
  const script = fakeNode("script");
  script.src = `${ORIGIN}${LICENSE_PASS_WIDGET_SCRIPT_PATH}`;
  const windowObject = {
    crypto: {
      getRandomValues(array) {
        for (let index = 0; index < array.length; index += 1) array[index] = (index * 37 + 11) % 256;
        return array;
      },
    },
    localStorage: storage,
    setTimeout(handler, delay) {
      timers.push({ id: nextTimerId, handler, delay });
      return nextTimerId++;
    },
    clearTimeout(id) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index !== -1) timers.splice(index, 1);
    },
    async fetch(url, options) {
      requests.push({ url, options });
      const reply = respond(url, options);
      return { status: reply.status, json: async () => reply.body };
    },
  };
  windowObject.document = {
    baseURI: `${ORIGIN}/partner/page`,
    readyState: "complete",
    currentScript: script,
    createElement: fakeNode,
    querySelectorAll: () => [mount],
    querySelector: () => null,
    getElementsByTagName: () => [script],
    addEventListener() {},
  };
  return { windowObject, requests, timers, mount };
}

const EXPECTED_REQUEST_ID = Array.from(
  { length: 16 },
  (unused, index) => (((index * 37 + 11) % 256) + 256).toString(16).slice(1),
).join("");

async function flush() {
  for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
}

function openDescriptor() {
  return {
    status: 200,
    body: { version: 1, route: "/api/public/license-pass/widget", state: "ok", data: { widgetId: WIDGET_ID, name: "Acme pass", terms: "One pass per visitor.", state: "open", available: true, availableCount: 3, reservationTtlMs: 60000 } },
  };
}

test("the emitted script mounts once, claims with one key, and renders the lease code", async () => {
  const storage = memoryStorage();
  const page = createPage({
    storage,
    respond: (url) => {
      if (url.endsWith("/api/public/license-pass/claim")) {
        // The public answer carries a label and no provider license id, which is
        // exactly what this fixture must prove the script can render from.
        return { status: 200, body: { version: 1, route: "/api/public/license-pass/claim", state: "ok", data: { passId: "pass_1", widgetId: WIDGET_ID, state: "reserved", issuedAt: "2026-09-16T00:00:00.000Z", expiresAt: "2026-09-16T00:01:00.000Z", licenseLabel: "Acme", leaseCode: "", providerGeneration: "queued", providerGenerationReason: "WRITE_NOT_APPROVED", replayed: false } } };
      }
      if (url.includes("/api/public/license-pass/pass/")) {
        return { status: 200, body: { version: 1, route: "/api/public/license-pass/pass", state: "ok", data: { passId: "pass_1", widgetId: WIDGET_ID, state: "assigned", issuedAt: "2026-09-16T00:00:00.000Z", expiresAt: "2026-09-16T00:30:00.000Z", licenseLabel: "Acme", leaseCode: "LEASE-1234-5678", providerGeneration: "completed", providerGenerationReason: "READBACK_CONFIRMED", replayed: false } } };
      }
      return openDescriptor();
    },
  });

  const before = new Set(Object.keys(page.windowObject));
  const run = new Function("window", "document", licensePassWidgetScript());
  run(page.windowObject, page.windowObject.document);
  run(page.windowObject, page.windowObject.document);
  const added = Object.keys(page.windowObject).filter((key) => !before.has(key));
  assert.deepEqual(added, ["__nodehubLicensePassWidget"]);
  // A second run of the same script must not add a second control.
  assert.equal(page.mount.children.length, 1);
  const shell = page.mount.children[0];
  const button = shell.children[0];
  assert.equal(shell.children.length, 4);
  assert.equal(button.tagName, "BUTTON");
  await flush();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Get a license pass");
  assert.equal(shell.children[3].textContent, "One pass per visitor.");

  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, `${ORIGIN}/api/public/license-pass/widget/${WIDGET_ID}`);
  assert.equal(page.requests[0].options.credentials, "omit");

  button.click();
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Reserving a license pass...");
  await flush();
  assert.equal(page.requests.length, 2);
  const claim = page.requests[1];
  assert.equal(claim.url, `${ORIGIN}/api/public/license-pass/claim`);
  assert.equal(claim.options.credentials, "omit");
  assert.equal(claim.options.headers["content-type"], "application/json");
  // Canonical wire name: the server reads `requestKey`, and the same value is
  // presented back to the pass read as the claim header.
  assert.deepEqual(JSON.parse(claim.options.body), { widgetId: WIDGET_ID, token: TOKEN, requestKey: EXPECTED_REQUEST_ID });
  assert.ok(EXPECTED_REQUEST_ID.length < 128);
  assert.equal(button.disabled, true);
  assert.equal(page.timers.length, 1);
  assert.ok(page.timers[0].delay >= 3000);

  page.timers[0].handler();
  await flush();
  const readback = page.requests[2];
  assert.equal(readback.url, `${ORIGIN}/api/public/license-pass/pass/pass_1`);
  assert.equal(readback.options.headers[LICENSE_PASS_WIDGET_CLAIM_HEADER], EXPECTED_REQUEST_ID);
  assert.equal(readback.options.credentials, "omit");
  assert.equal(shell.children[2].textContent, "LEASE-1234-5678");
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "License pass ready");
  // Locale-formatted expiry follows the alias, so only the prefix is stable.
  assert.ok(shell.children[1].textContent.startsWith("License Acme"));
  // The idempotency key and pass id are persisted for the next page load.
  assert.deepEqual(JSON.parse(storage.map.get(`nodehub.license-pass.${WIDGET_ID}`)), {
    requestKey: EXPECTED_REQUEST_ID,
    passId: "pass_1",
  });
});

test("a page reload replays the stored pass instead of claiming a second one", async () => {
  const storage = memoryStorage();
  storage.setItem(`nodehub.license-pass.${WIDGET_ID}`, JSON.stringify({ requestKey: EXPECTED_REQUEST_ID, passId: "pass_1" }));
  const page = createPage({
    storage,
    respond: (url) => {
      if (url.endsWith("/api/public/license-pass/claim")) throw new Error("a reload must not claim a new pass");
      if (url.includes("/api/public/license-pass/pass/")) {
        return { status: 200, body: { version: 1, route: "/api/public/license-pass/pass", state: "ok", data: { passId: "pass_1", widgetId: WIDGET_ID, state: "assigned", issuedAt: "2026-09-16T00:00:00.000Z", expiresAt: "2026-09-16T00:30:00.000Z", licenseLabel: "Acme", leaseCode: "LEASE-1234-5678", providerGeneration: "completed", providerGenerationReason: "READBACK_CONFIRMED", replayed: true } } };
      }
      return { status: 200, body: { version: 1, route: "/api/public/license-pass/widget", state: "ok", data: { widgetId: WIDGET_ID, name: "Acme pass", terms: "One pass per visitor.", state: "closed", available: false, availableCount: 0, reservationTtlMs: 60000 } } };
    },
  });
  const run = new Function("window", "document", licensePassWidgetScript());
  run(page.windowObject, page.windowObject.document);
  await flush();
  assert.equal(page.requests.length, 1);
  assert.equal(page.timers.length, 1);
  page.timers[0].handler();
  await flush();
  assert.equal(page.requests.length, 2);
  assert.equal(page.requests[1].options.headers[LICENSE_PASS_WIDGET_CLAIM_HEADER], EXPECTED_REQUEST_ID);
  assert.equal(page.mount.children[0].children[2].textContent, "LEASE-1234-5678");
});

test("the emitted script still reserves a pass when localStorage refuses every call", async () => {
  const page = createPage({
    storage: blockedStorage(),
    respond: (url) => {
      if (url.endsWith("/api/public/license-pass/claim")) {
        return { status: 409, body: { version: 1, route: "/api/public/license-pass/claim", state: "error", error: { code: "LICENSE_PASS_POOL_EMPTY" } } };
      }
      return openDescriptor();
    },
  });
  const run = new Function("window", "document", licensePassWidgetScript());
  run(page.windowObject, page.windowObject.document);
  await flush();
  const shell = page.mount.children[0];
  const button = shell.children[0];
  button.click();
  await flush();
  const claim = page.requests[1];
  assert.deepEqual(JSON.parse(claim.options.body).requestKey, EXPECTED_REQUEST_ID);
  // The pool-empty answer is a human sentence, never the raw error object.
  assert.equal(button.disabled, true);
  assert.equal(shell.children[1].textContent, "No license passes are available right now.");
  assert.equal(shell.children[1].textContent.includes("LICENSE_PASS_POOL_EMPTY"), false);
});

test("a closed descriptor leaves the button unavailable with a short human message", async () => {
  const page = createPage({
    storage: memoryStorage(),
    respond: () => ({
      status: 200,
      body: { version: 1, route: "/api/public/license-pass/widget", state: "ok", data: { widgetId: WIDGET_ID, name: "Acme pass", terms: "", state: "closed", available: false, availableCount: 0, reservationTtlMs: 60000 } },
    }),
  });
  const run = new Function("window", "document", licensePassWidgetScript());
  run(page.windowObject, page.windowObject.document);
  await flush();
  const shell = page.mount.children[0];
  assert.equal(shell.children[0].disabled, true);
  assert.equal(shell.children[0].textContent, "License pass unavailable");
  assert.equal(shell.children[1].textContent, "No license passes are available right now.");
  assert.equal(page.requests.length, 1);
});
