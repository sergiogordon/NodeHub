/**
 * Contract tests for the public License Pass embed.
 *
 * The loader runs on a partner page and relays the frame's public request so
 * the browser supplies the actual partner Origin. Both are locked here so a
 * later edit cannot put the token in the frame URL or spend a second license
 * on a repeated click.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  LICENSE_PASS_EMBED_CONFIG,
  LICENSE_PASS_EMBED_HEIGHT,
  LICENSE_PASS_EMBED_PATH,
  LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX,
  licensePassHostedRequestScript,
  LICENSE_PASS_EMBED_READY,
  LICENSE_PASS_UDASH_ATTRIBUTE,
  LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE,
  LICENSE_PASS_WIDGET_ATTRIBUTE,
  LICENSE_PASS_WIDGET_ID_ATTRIBUTE,
  LICENSE_PASS_WIDGET_ROOT_PATH,
  LICENSE_PASS_WIDGET_SCRIPT_PATH,
  LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE,
  buildLicensePassEmbedSnippet,
  isLicensePassWidgetScriptPath,
  licensePassEmbedContentSecurityPolicy,
  licensePassEmbedDocument,
  licensePassEmbedScript,
  licensePassWidgetAssetHeaders,
  licensePassWidgetScript,
} from "./license-pass-widget.mjs";

const WIDGET_ID = "widget_01J9Z6K4Q7";
const TOKEN = "token_7Qh2Vb9Lm4Tx8Rc1";
const ORIGIN = "https://manage.unetworknodes.io";

function occurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function textOf(node) {
  return `${node.textContent || ""} ${(node.children || []).map(textOf).join(" ")}`;
}

test("the widget contract constants are the exported exact strings", () => {
  assert.equal(LICENSE_PASS_WIDGET_SCRIPT_PATH, "/api/public/license-pass/widget.js");
  assert.equal(LICENSE_PASS_WIDGET_ROOT_PATH, "/widget.js");
  assert.equal(LICENSE_PASS_EMBED_PATH, "/api/public/license-pass/embed");
  assert.equal(LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX, "/api/public/license-pass/hosted/");
  assert.equal(isLicensePassWidgetScriptPath(LICENSE_PASS_WIDGET_SCRIPT_PATH), true);
  assert.equal(isLicensePassWidgetScriptPath(LICENSE_PASS_WIDGET_ROOT_PATH), true);
  assert.equal(isLicensePassWidgetScriptPath(LICENSE_PASS_EMBED_PATH), false);
  assert.equal(LICENSE_PASS_WIDGET_ATTRIBUTE, "data-nodehub-license-pass");
  assert.equal(LICENSE_PASS_UDASH_ATTRIBUTE, "data-udash-dispenser");
  assert.equal(LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE, "data-token");
  assert.equal(LICENSE_PASS_EMBED_READY, "nodehub-license-pass-ready");
  assert.equal(LICENSE_PASS_EMBED_CONFIG, "nodehub-license-pass-config");
  assert.equal(LICENSE_PASS_EMBED_HEIGHT, "nodehub-license-pass-height");
});

test("the loader and the frame are dependency-free IIFEs with no HTML injection helpers", () => {
  for (const source of [licensePassWidgetScript(), licensePassEmbedScript(), licensePassHostedRequestScript()]) {
    assert.ok(source.length > 500, `script source is only ${source.length} characters`);
    for (const forbidden of ["innerHTML", "insertAdjacentHTML", "document.write", "outerHTML", "eval", "new Function"]) {
      assert.equal(source.includes(forbidden), false, `script source must not contain ${forbidden}`);
    }
    assert.equal(source.includes("${"), false);
    assert.equal(source.includes("__LICENSE_PASS"), false);
    assert.ok(source.startsWith("(function () {"));
    assert.ok(source.trimEnd().endsWith("})();"));
    assert.equal(typeof new Function(source), "function");
  }
});

test("the loader preserves the partner Origin by relaying the frame request", () => {
  const loader = licensePassWidgetScript();
  const frame = licensePassEmbedScript();
  assert.ok(loader.includes(LICENSE_PASS_EMBED_PATH));
  assert.ok(loader.includes(LICENSE_PASS_UDASH_ATTRIBUTE));
  assert.ok(loader.includes(LICENSE_PASS_WIDGET_ATTRIBUTE));
  assert.ok(loader.includes(LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE));
  assert.ok(loader.includes(LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE));
  assert.ok(loader.includes("/api/public/license-pass/request"));
  assert.ok(loader.includes('credentials: "omit"'));
  assert.ok(frame.includes("nodehub-license-pass-request"));
  assert.ok(frame.includes("/api/public/license-pass/request"));
  assert.ok(frame.includes('credentials: "omit"'));
  assert.equal(occurrences(frame, 'credentials: "omit"'), 1);
  assert.equal(frame.includes("localStorage"), false);
  assert.equal(frame.includes("sessionStorage"), false);
  assert.ok(frame.includes("crypto.getRandomValues"));
  assert.equal(loader.includes("://"), false);
  assert.ok(frame.includes("leaseCode"));
  const globals = loader.match(/win\.__[A-Za-z0-9_]+/g) || [];
  assert.deepEqual([...new Set(globals)], ["win.__nodehubLicensePassWidget"]);
});

test("loader and frame output are deterministic and ASCII-only", () => {
  assert.equal(licensePassWidgetScript(), licensePassWidgetScript());
  assert.equal(licensePassEmbedScript(), licensePassEmbedScript());
  const module = readFileSync(new URL("./license-pass-widget.mjs", import.meta.url), "utf8");
  assert.equal(/[^\x00-\x7f]/.test(module), false);
  assert.equal(/[^\x00-\x7f]/.test(licensePassWidgetScript()), false);
  assert.equal(/[^\x00-\x7f]/.test(licensePassEmbedScript()), false);
  assert.equal(/[^\x00-\x7f]/.test(licensePassHostedRequestScript()), false);
});

test("buildLicensePassEmbedSnippet returns the Udash-shaped paste with the NodeHub widget URL", () => {
  const embed = buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: TOKEN });
  assert.ok(Object.isFrozen(embed));
  assert.deepEqual([...Object.keys(embed)].sort(), ["elementTag", "scriptTag", "snippet"]);
  assert.equal(embed.elementTag, `<div ${LICENSE_PASS_WIDGET_ATTRIBUTE} ${LICENSE_PASS_WIDGET_ID_ATTRIBUTE}="${WIDGET_ID}" ${LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE}="${TOKEN}" data-theme="dark"></div>`);
  assert.equal(embed.scriptTag, `<script src="${ORIGIN}${LICENSE_PASS_WIDGET_ROOT_PATH}" async></script>`);
  assert.equal(embed.snippet, `${embed.elementTag}\n${embed.scriptTag}`);
  assert.equal(occurrences(embed.snippet, WIDGET_ID), 1);
  assert.equal(occurrences(embed.snippet, TOKEN), 1);
  assert.throws(() => { embed.snippet = "replaced"; }, TypeError);
  const workspace = readFileSync(new URL("../src/components/dispenser-workspace.tsx", import.meta.url), "utf8");
  assert.ok(workspace.includes('data-nodehub-license-pass data-widget='));
  assert.ok(workspace.includes('data-token='));
  assert.ok(workspace.includes('data-theme="dark"'));
  assert.ok(workspace.includes('/widget.js" async'));
});

test("buildLicensePassEmbedSnippet normalizes a trailing slash and escapes a hostile origin", () => {
  const embed = buildLicensePassEmbedSnippet({ origin: `${ORIGIN}/`, widgetId: WIDGET_ID, token: TOKEN });
  assert.equal(embed.scriptTag, `<script src="${ORIGIN}${LICENSE_PASS_WIDGET_ROOT_PATH}" async></script>`);
  const hostile = 'https://example.com".evil.example';
  const escaped = buildLicensePassEmbedSnippet({ origin: hostile, widgetId: WIDGET_ID, token: TOKEN });
  assert.equal(escaped.scriptTag.includes(hostile), false);
  assert.ok(escaped.scriptTag.includes(`example.com&quot;.evil.example${LICENSE_PASS_WIDGET_ROOT_PATH}`));
  assert.equal(occurrences(escaped.scriptTag, '"'), 2);
});

test("buildLicensePassEmbedSnippet rejects every malformed argument", () => {
  const invalid = /^LICENSE_PASS_EMBED_ARGUMENT_INVALID$/;
  const rejected = [
    () => buildLicensePassEmbedSnippet(),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: TOKEN, theme: "auto" }),
    () => buildLicensePassEmbedSnippet({ origin: "javascript:alert(1)", widgetId: WIDGET_ID, token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: "short", token: TOKEN }),
    () => buildLicensePassEmbedSnippet({ origin: ORIGIN, widgetId: WIDGET_ID, token: "short" }),
  ];
  for (const call of rejected) assert.throws(call, (error) => error instanceof Error && invalid.test(error.message));
});

test("licensePassWidgetAssetHeaders is frozen and carries the exact header set", () => {
  const headers = licensePassWidgetAssetHeaders();
  assert.ok(Object.isFrozen(headers));
  assert.equal(headers["content-type"], "text/javascript; charset=utf-8");
  assert.equal(headers["access-control-allow-origin"], "*");
  assert.equal(Object.keys(headers).length, 6);
});

test("the frame document hashes its script and allows framing only there", async () => {
  const document = licensePassEmbedDocument();
  assert.ok(document.html.includes(`<script>${document.script}</script>`));
  assert.equal(document.html.includes(TOKEN), false);
  assert.equal(document.html.includes(WIDGET_ID), false);
  const policy = await licensePassEmbedContentSecurityPolicy(document.script);
  assert.match(policy, /frame-ancestors \*/);
  assert.match(policy, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.equal(policy.includes("script-src 'unsafe-inline'"), false);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(document.script));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  assert.ok(policy.includes(`sha256-${btoa(binary)}`));
});

function fakeNode(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attributes: {},
    children: [],
    listeners: {},
    textContent: "",
    className: "",
    disabled: false,
    src: "",
    title: "",
    loading: "",
    href: "",
    target: "",
    rel: "",
    style: {},
    contentWindow: null,
    setAttribute(name, value) { node.attributes[name] = String(value); },
    getAttribute(name) { return Object.hasOwn(node.attributes, name) ? node.attributes[name] : null; },
    appendChild(child) { node.children.push(child); return child; },
    addEventListener(type, handler) {
      node.listeners[type] = node.listeners[type] || [];
      node.listeners[type].push(handler);
    },
    click() { for (const handler of node.listeners.click || []) handler(); },
  };
  return node;
}

function createLoaderPage(attributes, src = `${ORIGIN}/widget.js`) {
  const mount = fakeNode("div");
  for (const [name, value] of Object.entries(attributes)) mount.setAttribute(name, value);
  const script = fakeNode("script");
  script.src = src;
  const posted = [];
  const messageHandlers = [];
  const windowObject = {
    addEventListener(type, handler) { if (type === "message") messageHandlers.push(handler); },
  };
  windowObject.document = {
    baseURI: `${ORIGIN}/partner/page`,
    readyState: "complete",
    currentScript: script,
    createElement(tag) {
      const node = fakeNode(tag);
      if (String(tag).toLowerCase() === "iframe") {
        node.contentWindow = { postMessage(data, target) { posted.push({ data, target }); } };
      }
      return node;
    },
    querySelectorAll: () => [mount],
    querySelector: () => null,
    getElementsByTagName: () => [script],
    addEventListener() {},
  };
  return { windowObject, mount, posted, messageHandlers };
}

test("the loader frames a Udash placeholder without putting the token in the URL", () => {
  const page = createLoaderPage({
    [LICENSE_PASS_UDASH_ATTRIBUTE]: "",
    [LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE]: TOKEN,
    "data-theme": "dark",
    "data-accent": "#0b8f4e",
    "data-steps": "0",
  });
  const run = new Function("window", "document", licensePassWidgetScript());
  run(page.windowObject, page.windowObject.document);
  run(page.windowObject, page.windowObject.document);
  assert.equal(page.mount.children.length, 1);
  const iframe = page.mount.children[0];
  assert.equal(iframe.tagName, "IFRAME");
  assert.equal(iframe.title, "Get a lease code");
  assert.equal(iframe.style.maxWidth, "480px");
  assert.equal(iframe.style.height, "440px");
  assert.equal(iframe.src.includes(TOKEN), false);
  assert.equal(iframe.src, `${ORIGIN}${LICENSE_PASS_EMBED_PATH}?theme=dark&accent=0b8f4e&steps=0`);
  page.messageHandlers[0]({ origin: ORIGIN, source: iframe.contentWindow, data: { type: LICENSE_PASS_EMBED_READY } });
  assert.equal(page.posted.length, 1);
  assert.equal(page.posted[0].target, ORIGIN);
  assert.equal(page.posted[0].data.type, LICENSE_PASS_EMBED_CONFIG);
  assert.equal(page.posted[0].data.token, TOKEN);
  assert.equal(page.posted[0].data.widgetId, undefined);
  page.messageHandlers[0]({ origin: ORIGIN, source: iframe.contentWindow, data: { type: LICENSE_PASS_EMBED_HEIGHT, height: 420 } });
  assert.equal(iframe.style.height, "420px");
  page.messageHandlers[0]({ origin: "https://evil.example", source: iframe.contentWindow, data: { type: LICENSE_PASS_EMBED_HEIGHT, height: 20 } });
  assert.equal(iframe.style.height, "420px");
});

test("the loader accepts the NodeHub placeholder and the legacy widget id attribute", () => {
  const page = createLoaderPage({
    [LICENSE_PASS_WIDGET_ATTRIBUTE]: WIDGET_ID,
    [LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE]: TOKEN,
  }, `${ORIGIN}${LICENSE_PASS_WIDGET_SCRIPT_PATH}`);
  const run = new Function("window", "document", licensePassWidgetScript());
  run(page.windowObject, page.windowObject.document);
  const iframe = page.mount.children[0];
  assert.equal(iframe.src.includes(TOKEN), false);
  assert.equal(iframe.src.includes("theme="), false);
  iframe.listeners.load[0]();
  assert.equal(page.posted[0].data.widgetId, WIDGET_ID);
  assert.equal(page.posted[0].data.token, TOKEN);
});

test("the partner relay checks the frame origin/source and preserves its token and request key", async () => {
  const page = createLoaderPage({ [LICENSE_PASS_WIDGET_ATTRIBUTE]: WIDGET_ID, [LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE]: TOKEN });
  const calls = [];
  page.windowObject.fetch = async (url, options) => { calls.push({ url, options }); return { status: 200, json: async () => leaseReply().body }; };
  new Function("window", "document", licensePassWidgetScript())(page.windowObject, page.windowObject.document);
  const iframe = page.mount.children[0];
  const data = { type: "nodehub-license-pass-request", requestKey: "synthetic-relay-request-key", email: "Visitor@Example.com" };
  const receive = page.messageHandlers[0];
  receive({ origin: "https://evil.example", source: iframe.contentWindow, data });
  receive({ origin: ORIGIN, source: {}, data });
  receive({ origin: ORIGIN, source: iframe.contentWindow, data: { type: data.type, requestKey: data.requestKey } });
  assert.equal(calls.length, 0);
  receive({ origin: ORIGIN, source: iframe.contentWindow, data });
  receive({ origin: ORIGIN, source: iframe.contentWindow, data });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${ORIGIN}/api/public/license-pass/request`);
  assert.equal(calls[0].options.credentials, "omit");
  assert.deepEqual(JSON.parse(calls[0].options.body), { widgetId: WIDGET_ID, token: TOKEN, requestKey: data.requestKey, email: "visitor@example.com" });
  assert.equal(page.posted.at(-1).target, ORIGIN);
  assert.equal(page.posted.at(-1).data.requestKey, data.requestKey);
  assert.equal(page.posted.at(-1).data.result.body.data.leaseCode, "LEASE-1234-5678");
});

const EXPECTED_REQUEST_ID = Array.from(
  { length: 16 },
  (unused, index) => (((index * 37 + 11) % 256) + 256).toString(16).slice(1),
).join("");

function createEmbedPage({ search = "", respond }) {
  const root = fakeNode("div");
  const requests = [];
  const parentMessages = [];
  const parent = { postMessage(data) { parentMessages.push(data); } };
  const messageHandlers = [];
  const documentElement = {
    attributes: {},
    scrollHeight: 480,
    style: { setProperty(name, value) { this[name] = value; } },
    setAttribute(name, value) { this.attributes[name] = String(value); },
  };
  const windowObject = {
    location: { search },
    parent,
    crypto: {
      salt: 0,
      getRandomValues(array) {
        for (let index = 0; index < array.length; index += 1) array[index] = (index * 37 + 11 + this.salt) % 256;
        this.salt += 17;
        return array;
      },
    },
    addEventListener(type, handler) { if (type === "message") messageHandlers.push(handler); },
    async fetch(url, options) {
      requests.push({ url, options });
      const reply = respond(url, options);
      return { status: reply.status, json: async () => reply.body };
    },
  };
  windowObject.document = {
    documentElement,
    getElementById: (id) => id === "nodehub-license-pass-embed" ? root : null,
    createElement: fakeNode,
  };
  return { windowObject, root, requests, parentMessages, messageHandlers, parent, documentElement };
}

async function flush() {
  for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
}

function emailField(root) {
  const label = root.children.find(node => node.tagName === "LABEL");
  return label?.children.find(node => node.tagName === "INPUT");
}

function requestButton(root) {
  return root.children.find(node => node.tagName === "BUTTON" && node.className !== "copy");
}

function statusLine(root) {
  return root.children.find(node => node.tagName === "P");
}

function codeLine(root) {
  return root.children.find(node => node.tagName === "CODE");
}

function useEmail(root, value = "visitor@example.com") {
  const input = emailField(root);
  input.value = value;
  return input;
}

test("the relay frame rejects another parent origin, source, or request key", async () => {
  const page = createEmbedPage({ respond: () => { throw new Error("the frame must use the parent relay"); } });
  page.windowObject.setTimeout = () => 1;
  new Function("window", "document", licensePassEmbedScript())(page.windowObject, page.windowObject.document);
  const receive = page.messageHandlers[0];
  const parentOrigin = "https://partner.example";
  receive({ source: page.parent, origin: parentOrigin, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId: WIDGET_ID, relay: true } });
  useEmail(page.root);
  requestButton(page.root).click();
  const data = { type: "nodehub-license-pass-result", requestKey: EXPECTED_REQUEST_ID, result: leaseReply() };
  receive({ source: {}, origin: parentOrigin, data });
  receive({ source: page.parent, origin: "https://evil.example", data });
  receive({ source: page.parent, origin: parentOrigin, data: { ...data, requestKey: "another-synthetic-key" } });
  await flush();
  assert.equal(page.requests.length, 0);
  assert.equal(codeLine(page.root).textContent, "");
  assert.ok(page.parentMessages.some(row => row.type === "nodehub-license-pass-request" && row.requestKey === EXPECTED_REQUEST_ID && row.email === "visitor@example.com"));
  receive({ source: page.parent, origin: parentOrigin, data });
  await flush();
  assert.equal(codeLine(page.root).textContent, "LEASE-1234-5678");
});

function leaseReply() {
  return {
    status: 200,
    body: {
      version: 1,
      state: "ok",
      data: {
        leaseCode: "LEASE-1234-5678",
        issuedAt: "2026-09-16T00:00:00.000Z",
        leaseEndsAt: "2026-10-16T00:00:00.000Z",
        uloSharePercentage: 50,
        minimumUptimePercentage: 30,
        licenseId: "license-should-not-render",
      },
    },
  };
}

test("the frame requests one lease code and renders only that code", async () => {
  const page = createEmbedPage({ respond: () => leaseReply() });
  const run = new Function("window", "document", licensePassEmbedScript());
  run(page.windowObject, page.windowObject.document);
  const button = requestButton(page.root);
  assert.equal(button.textContent, "Get a lease code");
  assert.equal(button.disabled, true);
  assert.equal(emailField(page.root).placeholder, "you@example.com");
  assert.equal(page.parentMessages[0].type, LICENSE_PASS_EMBED_READY);
  assert.ok(textOf(page.root).includes("Download the official Unetwork app."));
  page.messageHandlers[0]({ source: {}, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId: WIDGET_ID } });
  assert.equal(button.disabled, true);
  page.messageHandlers[0]({ source: page.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId: WIDGET_ID } });
  assert.equal(button.disabled, false);
  button.click();
  await flush();
  assert.equal(page.requests.length, 0);
  assert.equal(statusLine(page.root).textContent, "Enter a valid email address.");
  useEmail(page.root, "  Visitor@Example.com ");
  button.click();
  button.click();
  await flush();
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].url, "/api/public/license-pass/request");
  assert.equal(page.requests[0].options.credentials, "omit");
  assert.deepEqual(JSON.parse(page.requests[0].options.body), { widgetId: WIDGET_ID, token: TOKEN, requestKey: EXPECTED_REQUEST_ID, email: "visitor@example.com" });
  assert.equal(codeLine(page.root).textContent, "LEASE-1234-5678");
  assert.equal(textOf(page.root).includes("license-should-not-render"), false);
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Lease code ready");
  button.click();
  await flush();
  assert.equal(page.requests.length, 1);
});

test("a browser without secure random keys cannot request a bearer code", async () => {
  const page = createEmbedPage({ respond: () => leaseReply() });
  page.windowObject.crypto = null;
  new Function("window", "document", licensePassEmbedScript())(page.windowObject, page.windowObject.document);
  page.messageHandlers[0]({ source: page.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN } });
  assert.equal(requestButton(page.root).disabled, true);
  requestButton(page.root).click();
  await flush();
  assert.equal(page.requests.length, 0);
  assert.equal(licensePassEmbedScript().includes("Math.random"), false);
});

test("a token-only frame still requests a code, and an empty pool stays a human message", async () => {
  const page = createEmbedPage({
    search: "?steps=0&apps=0",
    respond: () => ({ status: 409, body: { error: { code: "LICENSE_PASS_POOL_EMPTY" } } }),
  });
  const run = new Function("window", "document", licensePassEmbedScript());
  run(page.windowObject, page.windowObject.document);
  assert.equal(textOf(page.root).includes("Download the official Unetwork app."), false);
  assert.equal(textOf(page.root).includes("Google Play"), false);
  page.messageHandlers[0]({ source: page.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN } });
  useEmail(page.root);
  requestButton(page.root).click();
  await flush();
  assert.deepEqual(JSON.parse(page.requests[0].options.body), { token: TOKEN, requestKey: EXPECTED_REQUEST_ID, email: "visitor@example.com" });
  assert.equal(statusLine(page.root).textContent, "No lease codes are available right now.");
  assert.equal(statusLine(page.root).textContent.includes("LICENSE_PASS_POOL_EMPTY"), false);
  requestButton(page.root).click();
  await flush();
  assert.equal(page.requests.length, 1);
});

test("the frame tells the truth about a closed dispenser, a bad token, and an unknown widget", async () => {
  const cases = [
    [{ status: 503, body: { error: { code: "LICENSE_PASS_GENERATION_DISABLED" } } }, "Lease codes are not being issued right now."],
    [{ status: 401, body: { error: { code: "LICENSE_PASS_TOKEN_INVALID" } } }, "This embed is no longer authorized. Ask the site owner for a new code."],
    [{ status: 404, body: { error: { code: "LICENSE_PASS_WIDGET_NOT_FOUND" } } }, "This dispenser could not be found."],
    [{ status: 403, body: { error: { code: "LICENSE_PASS_WIDGET_CLOSED" } } }, "This dispenser is closed."],
    [{ status: 409, body: { error: { code: "LICENSE_PASS_PASS_NOT_ACTIVE" } } }, "That request ended before a lease code was issued. Try again."],
  ];
  for (const [reply, message] of cases) {
    const page = createEmbedPage({ search: "?theme=dark", respond: () => reply });
    const run = new Function("window", "document", licensePassEmbedScript());
    run(page.windowObject, page.windowObject.document);
    assert.equal(page.documentElement.attributes["data-theme"], "dark");
    page.messageHandlers[0]({ source: page.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN } });
    useEmail(page.root);
    const button = requestButton(page.root);
    button.click();
    button.click();
    await flush();
    assert.equal(page.requests.length, 1);
    assert.equal(statusLine(page.root).textContent, message);
    assert.equal(codeLine(page.root).textContent, "");
    assert.equal(statusLine(page.root).textContent.includes("No lease codes are available"), false);
  }
});

test("a busy published inventory keeps the same request key", async () => {
  const page = createEmbedPage({
    respond: () => ({ status: 503, body: { error: { code: "LICENSE_PASS_BUSY" } } }),
  });
  new Function("window", "document", licensePassEmbedScript())(page.windowObject, page.windowObject.document);
  page.messageHandlers[0]({ source: page.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId: WIDGET_ID } });
  useEmail(page.root);
  requestButton(page.root).click();
  await flush();
  requestButton(page.root).click();
  await flush();
  assert.equal(page.requests.length, 2);
  assert.equal(JSON.parse(page.requests[0].options.body).requestKey, JSON.parse(page.requests[1].options.body).requestKey);
  assert.equal(statusLine(page.root).textContent, "Inventory is still publishing. Try again in a moment.");
});

test("an unconfirmed issuance keeps the same request key, and a failed one starts a new request", async () => {
  const unconfirmed = createEmbedPage({
    respond: () => ({ status: 502, body: { error: { code: "LICENSE_PASS_GENERATION_UNCONFIRMED" } } }),
  });
  new Function("window", "document", licensePassEmbedScript())(unconfirmed.windowObject, unconfirmed.windowObject.document);
  unconfirmed.messageHandlers[0]({ source: unconfirmed.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId: WIDGET_ID } });
  useEmail(unconfirmed.root);
  requestButton(unconfirmed.root).click();
  await flush();
  requestButton(unconfirmed.root).click();
  await flush();
  assert.equal(unconfirmed.requests.length, 2);
  assert.equal(JSON.parse(unconfirmed.requests[0].options.body).requestKey, JSON.parse(unconfirmed.requests[1].options.body).requestKey);
  assert.equal(JSON.parse(unconfirmed.requests[0].options.body).email, "visitor@example.com");
  assert.equal(statusLine(unconfirmed.root).textContent, "Still confirming this lease code. Try again in a moment.");

  const failed = createEmbedPage({
    respond: () => ({ status: 502, body: { error: { code: "LICENSE_PASS_GENERATION_FAILED" } } }),
  });
  new Function("window", "document", licensePassEmbedScript())(failed.windowObject, failed.windowObject.document);
  failed.messageHandlers[0]({ source: failed.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN } });
  useEmail(failed.root);
  requestButton(failed.root).click();
  await flush();
  requestButton(failed.root).click();
  await flush();
  assert.equal(failed.requests.length, 2);
  assert.notEqual(JSON.parse(failed.requests[0].options.body).requestKey, JSON.parse(failed.requests[1].options.body).requestKey);
  assert.equal(JSON.parse(failed.requests[1].options.body).email, "visitor@example.com");
  assert.equal(statusLine(failed.root).textContent, "That request ended before a lease code was issued. Try again.");
  assert.equal(statusLine(failed.root).textContent.includes("LEASE-CODE"), false);
});
test("maintenance stops token-only and widget-bound embeds without repeated requests", async () => {
  const reply = { status: 503, body: { error: { code: "LICENSE_PASS_WRITES_FROZEN" } } };
  for (const widgetId of [undefined, WIDGET_ID]) {
    const page = createEmbedPage({ respond: () => reply });
    new Function("window", "document", licensePassEmbedScript())(page.windowObject, page.windowObject.document);
    const receive = page.messageHandlers[0], origin = "https://partner.example";
    receive({ source: page.parent, origin, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId } });
    useEmail(page.root);
    const button = requestButton(page.root); button.click();
    await flush();
    assert.equal(button.disabled, true); assert.equal(button.textContent, "Lease code unavailable");
    assert.match(statusLine(page.root).textContent, /License issuance is temporarily paused/);
    assert.equal(codeLine(page.root).textContent, "");
    button.click(); button.click(); await flush();
    assert.equal(page.requests.length, 1);
    assert.equal(JSON.parse(page.requests[0].options.body).widgetId, widgetId);
  }
});
test("maintenance stops partner-relay embeds without repeated requests", async () => {
  const page = createEmbedPage({ respond: () => { throw new Error("The relay frame must not call fetch"); } });
  page.windowObject.setTimeout = () => 1;
  new Function("window", "document", licensePassEmbedScript())(page.windowObject, page.windowObject.document);
  const receive = page.messageHandlers[0], origin = "https://partner.example";
  receive({ source: page.parent, origin, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN, widgetId: WIDGET_ID, relay: true } });
  useEmail(page.root);
  const button = requestButton(page.root); button.click();
  receive({ source: page.parent, origin, data: { type: "nodehub-license-pass-result", requestKey: EXPECTED_REQUEST_ID, result: { status: 503, body: { error: { code: "LICENSE_PASS_WRITES_FROZEN" } } } } });
  await flush(); assert.equal(button.disabled, true); assert.match(statusLine(page.root).textContent, /License issuance is temporarily paused/);
  button.click(); button.click(); await flush();
  assert.equal(page.requests.length, 0); assert.equal(page.parentMessages.filter(row => row.type === "nodehub-license-pass-request").length, 1);
});

test("each email keeps its request key across a lost response and a bare 502", async () => {
  const lost = createEmbedPage({ respond: () => { throw new Error("socket lost"); } });
  new Function("window", "document", licensePassEmbedScript())(lost.windowObject, lost.windowObject.document);
  lost.messageHandlers[0]({ source: lost.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN } });
  useEmail(lost.root);
  requestButton(lost.root).click();
  await flush();
  requestButton(lost.root).click();
  await flush();
  assert.equal(lost.requests.length, 2);
  assert.equal(JSON.parse(lost.requests[0].options.body).requestKey, JSON.parse(lost.requests[1].options.body).requestKey);
  assert.equal(JSON.parse(lost.requests[1].options.body).email, "visitor@example.com");

  const bare = createEmbedPage({ respond: () => ({ status: 502, body: null }) });
  new Function("window", "document", licensePassEmbedScript())(bare.windowObject, bare.windowObject.document);
  bare.messageHandlers[0]({ source: bare.parent, data: { type: LICENSE_PASS_EMBED_CONFIG, token: TOKEN } });
  useEmail(bare.root);
  requestButton(bare.root).click();
  await flush();
  const firstKey = JSON.parse(bare.requests[0].options.body).requestKey;
  useEmail(bare.root, "other@example.com");
  requestButton(bare.root).click();
  await flush();
  const secondKey = JSON.parse(bare.requests[1].options.body).requestKey;
  assert.notEqual(secondKey, firstKey);
  assert.equal(JSON.parse(bare.requests[1].options.body).email, "other@example.com");
  useEmail(bare.root, "visitor@example.com");
  requestButton(bare.root).click();
  await flush();
  assert.equal(JSON.parse(bare.requests[2].options.body).requestKey, firstKey);
  assert.equal(JSON.parse(bare.requests[2].options.body).email, "visitor@example.com");
  requestButton(bare.root).click();
  await flush();
  assert.equal(JSON.parse(bare.requests[3].options.body).requestKey, firstKey);
});
