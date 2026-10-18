/**
 * License Pass Widget: the public embed a partner pastes into their own site.
 *
 * The paste matches the Udash dispenser loader (`/widget.js` plus a placeholder
 * div). Udash injects an iframe pointed at `/embed/<token>`. NodeHub serves the
 * same kind of loader at `/widget.js` and at the long `/api/.../widget.js`
 * path, and the frame is `/api/public/license-pass/embed`. The token is posted
 * into that frame after it loads. It is not placed in the frame URL, so it
 * does not land in access logs, Referer, or history.
 *
 * The loader and the frame document are dependency-free IIFEs. This module
 * only builds strings, so the server lint config needs no browser globals.
 * The only global the loader creates is `window.__nodehubLicensePassWidget`.
 */

export const LICENSE_PASS_WIDGET_SCRIPT_PATH = "/api/public/license-pass/widget.js";
export const LICENSE_PASS_WIDGET_ROOT_PATH = "/widget.js";
export const LICENSE_PASS_EMBED_PATH = "/api/public/license-pass/embed";
export const LICENSE_PASS_HOSTED_REQUEST_PATH_PREFIX = "/api/public/license-pass/hosted/";
export const LICENSE_PASS_WIDGET_ATTRIBUTE = "data-nodehub-license-pass";
export const LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE = "data-nodehub-license-pass-token";
export const LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE = "data-nodehub-license-pass-target";
export const LICENSE_PASS_WIDGET_ID_ATTRIBUTE = "data-widget";
export const LICENSE_PASS_UDASH_ATTRIBUTE = "data-udash-dispenser";
export const LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE = "data-token";
export const LICENSE_PASS_WIDGET_CLAIM_HEADER = "x-license-pass-claim";
export const LICENSE_PASS_EMBED_READY = "nodehub-license-pass-ready";
export const LICENSE_PASS_EMBED_CONFIG = "nodehub-license-pass-config";
export const LICENSE_PASS_EMBED_HEIGHT = "nodehub-license-pass-height";

/** Widget ids and tokens are opaque, URL-safe, and bounded in length. */
const WIDGET_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const THEME_PATTERN = /^(dark|light)$/;

/**
 * Attribute values are the only injection surface in the snippet, so every
 * value that reaches one is escaped, including the known-safe constants.
 */
function escapeAttributeValue(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * `origin` normalizes to a bare scheme://host[:port] origin. The API base is
 * derived from the script's own origin at runtime, so a path or query here
 * would only be a way to smuggle a second host into the tag.
 */
function normalizeOrigin(origin) {
  if (typeof origin !== "string" || origin === "") throw new Error("LICENSE_PASS_EMBED_ARGUMENT_INVALID");
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error("LICENSE_PASS_EMBED_ARGUMENT_INVALID");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("LICENSE_PASS_EMBED_ARGUMENT_INVALID");
  const normalized = parsed.origin;
  if (typeof normalized !== "string" || normalized === "" || normalized === "null") throw new Error("LICENSE_PASS_EMBED_ARGUMENT_INVALID");
  return normalized.replace(/\/+$/, "");
}

function assertEmbedArgument(value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error("LICENSE_PASS_EMBED_ARGUMENT_INVALID");
  return value;
}

function substitute(source, pairs) {
  let output = source;
  for (const [placeholder, value] of pairs) output = output.split(placeholder).join(JSON.stringify(value));
  return output;
}

const LOADER_PAIRS = Object.freeze([
  ["__LICENSE_PASS_EMBED_PATH__", LICENSE_PASS_EMBED_PATH],
  ["__LICENSE_PASS_ATTRIBUTE__", LICENSE_PASS_WIDGET_ATTRIBUTE],
  ["__LICENSE_PASS_TOKEN_ATTRIBUTE__", LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE],
  ["__LICENSE_PASS_TARGET_ATTRIBUTE__", LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE],
  ["__LICENSE_PASS_WIDGET_ID_ATTRIBUTE__", LICENSE_PASS_WIDGET_ID_ATTRIBUTE],
  ["__LICENSE_PASS_UDASH_ATTRIBUTE__", LICENSE_PASS_UDASH_ATTRIBUTE],
  ["__LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE__", LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE],
  ["__LICENSE_PASS_EMBED_READY__", LICENSE_PASS_EMBED_READY],
  ["__LICENSE_PASS_EMBED_CONFIG__", LICENSE_PASS_EMBED_CONFIG],
  ["__LICENSE_PASS_EMBED_HEIGHT__", LICENSE_PASS_EMBED_HEIGHT],
]);

/** The loader served at `/widget.js` and at the long API path. */
export function licensePassWidgetScript() {
  return substitute(LICENSE_PASS_WIDGET_SOURCE, LOADER_PAIRS);
}

/** The document that runs inside the frame and calls the public request route. */
export function licensePassEmbedScript() {
  return LICENSE_PASS_EMBED_SOURCE;
}

export function licensePassEmbedDocument() {
  const script = licensePassEmbedScript();
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Get a lease code</title><style>${EMBED_STYLE}</style></head><body><div id="nodehub-license-pass-embed"></div><script>${script}</script></body></html>`;
  return Object.freeze({ html, script });
}

/** Standalone NodeHub page: email-only public request form for one integration token. */
export function licensePassHostedRequestScript() {
  return LICENSE_PASS_HOSTED_REQUEST_SOURCE;
}

export function licensePassHostedRequestDocument() {
  const script = licensePassHostedRequestScript();
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Request a license</title><style>${EMBED_STYLE}label{display:flex;flex-direction:column;gap:6px;font-size:14px;color:var(--muted)}input[type=email]{font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--text)}</style></head><body><div id="nodehub-license-pass-hosted"></div><script>${script}</script></body></html>`;
  return Object.freeze({ html, script });
}

export async function licensePassHostedRequestContentSecurityPolicy(script) {
  const source = typeof script === "string" ? script : licensePassHostedRequestScript();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  const hash = btoa(binary);
  return `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

/**
 * CSP for the frame document only. `frame-ancestors *` is what lets a partner
 * site frame the dispenser. The operator console keeps `frame-ancestors 'none'`.
 * The inline script is hashed, so the frame does not allow arbitrary scripts.
 */
export async function licensePassEmbedContentSecurityPolicy(script) {
  const source = typeof script === "string" ? script : licensePassEmbedScript();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  const hash = btoa(binary);
  return `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors *`;
}

export function isLicensePassWidgetScriptPath(pathname) {
  return pathname === LICENSE_PASS_WIDGET_SCRIPT_PATH || pathname === LICENSE_PASS_WIDGET_ROOT_PATH;
}

/**
 * The embed a partner pastes. The div is first, then `widget.js`, which is the
 * Udash order. `data-token` is the credential. `data-widget` binds it to one
 * published dispenser. A page that already uses `data-udash-dispenser` can keep
 * that div and only change the script URL plus the token value.
 */
export function buildLicensePassEmbedSnippet({ origin, widgetId, token, theme = "dark" } = {}) {
  const base = normalizeOrigin(origin);
  const id = assertEmbedArgument(widgetId, WIDGET_ID_PATTERN);
  const value = assertEmbedArgument(token, TOKEN_PATTERN);
  if (typeof theme !== "string" || !THEME_PATTERN.test(theme)) throw new Error("LICENSE_PASS_EMBED_ARGUMENT_INVALID");
  const scriptTag = `<script src="${escapeAttributeValue(base + LICENSE_PASS_WIDGET_ROOT_PATH)}" async></script>`;
  const elementTag = `<div ${LICENSE_PASS_WIDGET_ATTRIBUTE} ${LICENSE_PASS_WIDGET_ID_ATTRIBUTE}="${escapeAttributeValue(id)}" ${LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE}="${escapeAttributeValue(value)}" data-theme="${theme}"></div>`;
  return Object.freeze({ scriptTag, elementTag, snippet: `${elementTag}\n${scriptTag}` });
}

/**
 * Response headers for the loader. The script is fetched cross-origin from a
 * partner page, so it stays public, explicitly typed as JavaScript, and
 * marked no-sniff.
 */
export function licensePassWidgetAssetHeaders() {
  return Object.freeze({
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "public, max-age=3600",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "cross-origin",
  });
}

const EMBED_STYLE = `:root{color-scheme:light;--bg:#f4f7f4;--text:#0b120d;--muted:#5c6961;--accent:#0b8f4e;--accent-ink:#ffffff;--line:#dde3dc;--code:#eef1ec}html[data-theme="dark"]{color-scheme:dark;--bg:#101612;--text:#e7f2ea;--muted:#9aada1;--accent:#3fe08a;--accent-ink:#06210f;--line:#243028;--code:#18211b}@media (prefers-color-scheme:dark){html[data-theme="auto"]{color-scheme:dark;--bg:#101612;--text:#e7f2ea;--muted:#9aada1;--accent:#3fe08a;--accent-ink:#06210f;--line:#243028;--code:#18211b}}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 system-ui,sans-serif}#nodehub-license-pass-embed{display:flex;flex-direction:column;gap:12px;padding:16px}label{display:flex;flex-direction:column;gap:6px;font-size:14px;color:var(--muted)}input[type=email]{font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--text)}button{font:inherit;border:0;border-radius:6px;padding:12px 16px;background:var(--accent);color:var(--accent-ink);cursor:pointer}button[disabled]{cursor:default;opacity:0.7}button.copy{background:transparent;color:var(--text);border:1px solid var(--line)}p{margin:0;color:var(--muted)}code{display:block;padding:12px;background:var(--code);border:1px solid var(--line);font-family:ui-monospace,monospace;font-size:18px;word-break:break-all}ol{margin:0;padding-left:1.2em}li+li{margin-top:4px}a{color:var(--accent)}.apps{display:flex;flex-wrap:wrap;gap:12px}`;

/**
 * Emitted loader. Contract notes a reviewer should keep true:
 * - The frame URL is this script's own origin plus the embed path.
 * - The token is delivered with postMessage and never copied into the frame URL.
 * - Both the NodeHub placeholder and the Udash `data-udash-dispenser` placeholder mount.
 * - DOM is built with createElement. There is no HTML parsing helper.
 */
const LICENSE_PASS_WIDGET_SOURCE = `(function () {
  "use strict";
  var EMBED_PATH = __LICENSE_PASS_EMBED_PATH__;
  var WIDGET_ATTRIBUTE = __LICENSE_PASS_ATTRIBUTE__;
  var TOKEN_ATTRIBUTE = __LICENSE_PASS_TOKEN_ATTRIBUTE__;
  var TARGET_ATTRIBUTE = __LICENSE_PASS_TARGET_ATTRIBUTE__;
  var WIDGET_ID_ATTRIBUTE = __LICENSE_PASS_WIDGET_ID_ATTRIBUTE__;
  var UDASH_ATTRIBUTE = __LICENSE_PASS_UDASH_ATTRIBUTE__;
  var UDASH_TOKEN_ATTRIBUTE = __LICENSE_PASS_UDASH_TOKEN_ATTRIBUTE__;
  var READY = __LICENSE_PASS_EMBED_READY__;
  var CONFIG = __LICENSE_PASS_EMBED_CONFIG__;
  var HEIGHT = __LICENSE_PASS_EMBED_HEIGHT__;
  var ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

  var win = typeof window === "undefined" ? null : window;
  if (!win || !win.document || typeof win.document.createElement !== "function") return;
  var doc = win.document;

  var registry = win.__nodehubLicensePassWidget;
  if (!registry || typeof registry !== "object") {
    registry = { mounted: [], frames: [] };
    win.__nodehubLicensePassWidget = registry;
  }

  function originOf(value) {
    if (!value) return "";
    try {
      var parsed = new URL(value, doc.baseURI);
      var origin = parsed && parsed.origin ? String(parsed.origin) : "";
      if (!origin || origin === "null") return "";
      return origin;
    } catch (error) {
      return "";
    }
  }

  function isWidgetSrc(source) {
    if (!source) return false;
    try {
      var path = new URL(source, doc.baseURI).pathname || "";
      return path.length >= 10 && path.lastIndexOf("/widget.js") === path.length - 10;
    } catch (error) {
      return false;
    }
  }

  function findScript() {
    if (!doc.getElementsByTagName) return null;
    var nodes = doc.getElementsByTagName("script");
    for (var index = nodes.length - 1; index >= 0; index--) {
      var source = nodes[index].getAttribute("src") || nodes[index].src || "";
      if (isWidgetSrc(source)) return nodes[index];
    }
    return null;
  }

  function ownScript() {
    var current = doc.currentScript || null;
    if (current && current.src) return current;
    return findScript();
  }

  var owner = ownScript();
  var base = originOf(owner && owner.src ? owner.src : "") || originOf(doc.baseURI);
  if (!base) return;

  function hexAccent(value) {
    if (!value) return "";
    var hex = String(value).replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{6}$/.test(hex)) return hex;
    return "";
  }

  function frameSrc(node) {
    var query = [];
    var theme = node.getAttribute("data-theme") || "";
    var accent = hexAccent(node.getAttribute("data-accent"));
    if (theme === "dark" || theme === "light") query.push("theme=" + encodeURIComponent(theme));
    if (accent) query.push("accent=" + encodeURIComponent(accent));
    if (node.getAttribute("data-steps") === "0") query.push("steps=0");
    if (node.getAttribute("data-apps") === "0") query.push("apps=0");
    return query.length ? base + EMBED_PATH + "?" + query.join("&") : base + EMBED_PATH;
  }

  function widgetIdOf(node) {
    var explicit = node.getAttribute(WIDGET_ID_ATTRIBUTE) || "";
    if (ID_PATTERN.test(explicit)) return explicit;
    var legacy = node.getAttribute(WIDGET_ATTRIBUTE) || "";
    if (ID_PATTERN.test(legacy)) return legacy;
    return "";
  }

  function tokenOf(node) {
    return node.getAttribute(TOKEN_ATTRIBUTE) || node.getAttribute(UDASH_TOKEN_ATTRIBUTE) || "";
  }

  function deliver(frame) {
    var target = frame.iframe && frame.iframe.contentWindow;
    if (!target || typeof target.postMessage !== "function") return;
    var payload = { type: CONFIG, token: frame.token, relay: true };
    if (frame.widgetId) payload.widgetId = frame.widgetId;
    target.postMessage(payload, base);
  }

  function mount(node) {
    if (!node || registry.mounted.indexOf(node) !== -1) return;
    if (node.getAttribute("data-nodehub-mounted") === "1") return;
    var token = tokenOf(node);
    if (!token) return;
    registry.mounted.push(node);
    node.setAttribute("data-nodehub-mounted", "1");

    var host = node;
    var target = node.getAttribute(TARGET_ATTRIBUTE) || "";
    if (target && doc.querySelector) {
      try {
        var resolved = doc.querySelector(target);
        if (resolved) host = resolved;
      } catch (error) {
        host = node;
      }
    }

    var iframe = doc.createElement("iframe");
    iframe.src = frameSrc(node);
    iframe.title = "Get a lease code";
    iframe.loading = "lazy";
    iframe.setAttribute("scrolling", "no");
    if (iframe.style) {
    iframe.style.width = "100%";
    iframe.style.maxWidth = "480px";
    iframe.style.height = "440px";
      iframe.style.border = "0";
      iframe.style.display = "block";
      iframe.style.colorScheme = "normal";
    }
    var frame = { iframe: iframe, token: token, widgetId: widgetIdOf(node) };
    registry.frames.push(frame);
    iframe.addEventListener("load", function () { deliver(frame); });
    host.appendChild(iframe);
  }

  function scan() {
    if (!doc.querySelectorAll) return;
    var nodes = doc.querySelectorAll("[" + WIDGET_ATTRIBUTE + "], [" + UDASH_ATTRIBUTE + "]");
    for (var index = 0; index < nodes.length; index++) {
      try {
        mount(nodes[index]);
      } catch (error) {
        /* an unparsable mount is skipped */
      }
    }
  }

  if (!registry.listening) {
    registry.listening = true;
    win.addEventListener("message", function (event) {
      if (!event || event.origin !== base || !event.data) return;
      var type = event.data.type;
      if (type !== HEIGHT && type !== READY && type !== "nodehub-license-pass-request") return;
      for (var index = 0; index < registry.frames.length; index++) {
        var frame = registry.frames[index];
        if (!frame.iframe || frame.iframe.contentWindow !== event.source) continue;
        if (type === "nodehub-license-pass-request") {
          var key = event.data.requestKey;
          var email = typeof event.data.email === "string" ? event.data.email.trim().toLowerCase() : "";
          if (typeof key !== "string" || !/^[A-Za-z0-9_.:-]{16,128}$/.test(key) || frame.busy) return;
          if (!email || email.length > 320 || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return;
          frame.busy = true;
          var requestPayload = { token: frame.token, requestKey: key, email: email };
          if (frame.widgetId) requestPayload.widgetId = frame.widgetId;
          // Fetch on the partner page: the browser sends its actual Origin.
          // The frame never asserts a parent origin in an untrusted request body.
          (function (activeFrame, activeKey) {
            win.fetch(base + "/api/public/license-pass/request", { method: "POST", credentials: "omit", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(requestPayload) })
              .then(function (response) { return response.json().then(function (body) { return { status: response.status, body: body }; }); })
              .catch(function () { return { status: 0, body: null }; })
              .then(function (result) {
                activeFrame.busy = false;
                activeFrame.iframe.contentWindow.postMessage({ type: "nodehub-license-pass-result", requestKey: activeKey, result: result }, base);
              });
          })(frame, key);
        } else if (type === HEIGHT) {
          var height = parseInt(event.data.height, 10);
          if (height > 0 && height < 4000 && frame.iframe.style) frame.iframe.style.height = height + "px";
        } else {
          deliver(frame);
        }
        break;
      }
    });
  }

  registry.scan = scan;
  scan();
  if (doc.readyState === "loading" && doc.addEventListener) {
    doc.addEventListener("DOMContentLoaded", scan);
  }
})();
`;

/**
 * Emitted frame program. The visitor enters an email, then one click requests
 * one lease code. The idempotency key stays with that normalized email: a
 * lost response or an unconfirmed 502 repeats it, and a different email is a
 * different request.
 */
const LICENSE_PASS_EMBED_SOURCE = `(function () {
  "use strict";
  var REQUEST_ROUTE = "/api/public/license-pass/request";
  var READY = "nodehub-license-pass-ready";
  var CONFIG = "nodehub-license-pass-config";
  var HEIGHT = "nodehub-license-pass-height";
  var EMAIL_PATTERN = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
  var IDLE_LABEL = "Get a lease code";
  var BUSY_LABEL = "Getting a lease code...";
  var DONE_LABEL = "Lease code ready";
  var RETRY_MESSAGE = "Something went wrong. Try again in a moment.";
  var PLAY_URL = "https://play.google.com/store/search?q=unetwork&c=apps";
  var APPLE_URL = "https://apps.apple.com/us/app/unity-network-app/id6755482738";
  var APK_URL = "https://releases.unetwork.io/android/";

  var win = typeof window === "undefined" ? null : window;
  if (!win || !win.document || typeof win.document.createElement !== "function") return;
  var doc = win.document;
  var root = doc.getElementById ? doc.getElementById("nodehub-license-pass-embed") : null;
  if (!root) return;

  var params;
  try {
    params = new URLSearchParams(win.location && win.location.search ? win.location.search : "");
  } catch (error) {
    params = new URLSearchParams();
  }
  var theme = params.get("theme");
  if (doc.documentElement) {
    doc.documentElement.setAttribute("data-theme", theme === "dark" || theme === "light" ? theme : "auto");
    var accent = params.get("accent") || "";
    if ((/^[0-9a-fA-F]{3}$/.test(accent) || /^[0-9a-fA-F]{6}$/.test(accent)) && doc.documentElement.style && typeof doc.documentElement.style.setProperty === "function") {
      doc.documentElement.style.setProperty("--accent", "#" + accent);
    }
  }

  function textNode(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  }

  function opaqueId() {
    var bytes = new Uint8Array(16);
    var filled = false;
    try {
      if (win.crypto && typeof win.crypto.getRandomValues === "function") {
        win.crypto.getRandomValues(bytes);
        filled = true;
      }
    } catch (error) {
      filled = false;
    }
    var out = "";
    if (filled) {
      for (var index = 0; index < bytes.length; index++) out += (bytes[index] + 256).toString(16).slice(1);
    }
    return out.slice(0, 120);
  }

  function reportHeight() {
    var height = 0;
    if (doc.documentElement && doc.documentElement.scrollHeight) height = doc.documentElement.scrollHeight;
    else if (doc.body && doc.body.scrollHeight) height = doc.body.scrollHeight;
    if (!height) return;
    try { win.parent.postMessage({ type: HEIGHT, height: height }, "*"); } catch (error) { /* the host page measures the frame itself */ }
  }

  var emailInput = doc.createElement("input");
  emailInput.type = "email";
  emailInput.name = "email";
  emailInput.autocomplete = "email";
  emailInput.required = true;
  emailInput.placeholder = "you@example.com";
  emailInput.disabled = true;
  var emailLabel = doc.createElement("label");
  emailLabel.textContent = "Email";
  emailLabel.appendChild(emailInput);
  var button = doc.createElement("button");
  button.type = "button";
  button.disabled = true;
  button.textContent = IDLE_LABEL;
  var status = textNode("p", "", "Waiting for this site to connect the dispenser.");
  status.setAttribute("role", "status");
  var code = textNode("code", "", "");
  var copy = doc.createElement("button");
  copy.type = "button";
  copy.className = "copy";
  copy.disabled = true;
  copy.textContent = "Copy code";
  root.appendChild(emailLabel);
  root.appendChild(button);
  root.appendChild(status);
  root.appendChild(code);
  root.appendChild(copy);

  if (params.get("steps") !== "0") {
    var steps = doc.createElement("ol");
    var lines = [
      "Download the official Unetwork app.",
      "Open or create your account in the app.",
      "Redeem this lease code to start earning rewards."
    ];
    for (var step = 0; step < lines.length; step++) steps.appendChild(textNode("li", "", lines[step]));
    root.appendChild(steps);
  }
  if (params.get("apps") !== "0") {
    var apps = textNode("p", "apps", "");
    var links = [["Google Play", PLAY_URL], ["App Store", APPLE_URL], ["Android APK", APK_URL]];
    for (var linkIndex = 0; linkIndex < links.length; linkIndex++) {
      var anchor = doc.createElement("a");
      anchor.textContent = links[linkIndex][0];
      anchor.href = links[linkIndex][1];
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      apps.appendChild(anchor);
    }
    root.appendChild(apps);
  }

  var record = { requestKey: "", email: "", token: "", widgetId: "", configured: false, busy: false, done: false, stopped: false, relay: false, parentOrigin: "", pending: null };
  var keysByEmail = {};

  function setStatus(message) {
    status.textContent = message;
    reportHeight();
  }

  function idle(message) {
    record.busy = false;
    button.disabled = false;
    button.textContent = IDLE_LABEL;
    setStatus(message || "");
  }

  function assigned(data) {
    record.busy = false;
    record.done = true;
    button.disabled = true;
    emailInput.disabled = true;
    button.textContent = DONE_LABEL;
    code.textContent = typeof data.leaseCode === "string" ? data.leaseCode.trim() : "";
    copy.disabled = !code.textContent;
    var until = "";
    if (typeof data.leaseEndsAt === "string" && data.leaseEndsAt) {
      var stamp = new Date(data.leaseEndsAt);
      if (!isNaN(stamp.getTime())) {
        try { until = stamp.toLocaleTimeString(); } catch (error) { until = ""; }
      }
    }
    var detail = ["Enter this code in the Unetwork app."];
    if (until) detail.push("active until " + until);
    if (data.uloSharePercentage !== null && data.uloSharePercentage !== undefined) detail.push("UNO share " + (100 - data.uloSharePercentage) + "% / ULO share " + data.uloSharePercentage + "%");
    setStatus(detail.join(" "));
  }

  function readBody(response) {
    var responseStatus = response && typeof response.status === "number" ? response.status : 0;
    if (!response || typeof response.json !== "function") return Promise.resolve({ status: responseStatus, body: null });
    return response.json().then(function (body) {
      return { status: responseStatus, body: body };
    }, function () {
      return { status: responseStatus, body: null };
    });
  }

  function errorCode(body) {
    if (!body || typeof body !== "object") return "";
    var failure = body.error;
    if (!failure || typeof failure !== "object") return "";
    return typeof failure.code === "string" ? failure.code : "";
  }

  function stop(message) {
    record.busy = false;
    record.stopped = true;
    button.disabled = true;
    emailInput.disabled = true;
    button.textContent = "Lease code unavailable";
    setStatus(message);
  }

  function canMintKey() {
    try { return !!(win.crypto && typeof win.crypto.getRandomValues === "function"); }
    catch (error) { return false; }
  }

  function normalizedEmail() {
    var email = (emailInput.value || "").trim().toLowerCase();
    if (!email || email.length > 320 || !EMAIL_PATTERN.test(email)) return "";
    return email;
  }

  function keyFor(email, fresh) {
    if (!fresh && keysByEmail[email]) return keysByEmail[email];
    var key = opaqueId();
    if (key) keysByEmail[email] = key;
    return key || "";
  }

  function retry(message, freshKey) {
    if (freshKey && record.email) keyFor(record.email, true);
    emailInput.disabled = false;
    idle(message);
  }

  function requestCode() {
    if (record.busy || record.done || record.stopped || !record.configured) return;
    var email = normalizedEmail();
    if (!email) { setStatus("Enter a valid email address."); return; }
    var key = keyFor(email, false);
    if (!key) { button.disabled = true; emailInput.disabled = true; setStatus("This browser cannot securely request a lease code."); return; }
    record.email = email;
    record.requestKey = key;
    record.busy = true;
    button.disabled = true;
    emailInput.disabled = true;
    button.textContent = BUSY_LABEL;
    setStatus("");
    var payload = { token: record.token, requestKey: key, email: email };
    if (record.widgetId) payload.widgetId = record.widgetId;
    var responsePromise;
    if (record.relay) {
      responsePromise = new Promise(function (resolve) {
        record.pending = resolve;
        win.parent.postMessage({ type: "nodehub-license-pass-request", requestKey: key, email: email }, record.parentOrigin);
        win.setTimeout(function () { if (record.pending === resolve) { record.pending = null; resolve({ status: 0, body: null }); } }, 90000);
      });
    } else responsePromise = win.fetch(REQUEST_ROUTE, {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload)
    }).then(readBody);
    responsePromise.then(function (result) {
      var data = result.status === 200 && result.body ? result.body.data : null;
      if (data && typeof data.leaseCode === "string" && data.leaseCode.trim()) {
        assigned(data);
        return;
      }
      // A lost or unconfirmed response keeps this email's key so a second click
      // collects the one code. A confirmed dead attempt replaces only that
      // email's key. A different email keeps its own key.
      var name = errorCode(result.body);
      if (name === "LICENSE_PASS_WRITES_FROZEN") {
        stop("License issuance is temporarily paused. Try again after maintenance finishes.");
        return;
      }
      if (name === "LICENSE_PASS_GENERATION_DISABLED" || (result.status === 503 && !name)) {
        stop("Lease codes are not being issued right now.");
        return;
      }
      if (name === "LICENSE_PASS_LIMIT_REACHED" || name === "LICENSE_PASS_DOMAIN_NOT_ALLOWED" || name === "LICENSE_PASS_PILOT_NOT_ALLOWED" || name === "LICENSE_PASS_POLICY_REQUIRED" || name === "LICENSE_PASS_EXPIRED") {
        stop("This pass is unavailable for this site. Contact the site owner.");
        return;
      }
      if (name === "LICENSE_PASS_POOL_EMPTY") {
        stop("No lease codes are available right now.");
        return;
      }
      if (name === "LICENSE_PASS_WIDGET_CLOSED" || (result.status === 403 && !name)) {
        stop("This dispenser is closed.");
        return;
      }
      if (name === "LICENSE_PASS_EMAIL_INVALID") {
        emailInput.disabled = false;
        retry("Enter a valid email address.", false);
        return;
      }
      if (name === "LICENSE_PASS_TOKEN_INVALID" || result.status === 401) {
        stop("This embed is no longer authorized. Ask the site owner for a new code.");
        return;
      }
      if (name === "LICENSE_PASS_WIDGET_NOT_FOUND" || result.status === 404) {
        stop("This dispenser could not be found.");
        return;
      }
      if (name === "LICENSE_PASS_GENERATION_UNCONFIRMED") {
        retry("Still confirming this lease code. Try again in a moment.", false);
        return;
      }
      if (name === "LICENSE_PASS_RATE_LIMITED" || result.status === 429) {
        retry("Too many requests right now. Try again in a moment.", false);
        return;
      }
      if (name === "LICENSE_PASS_BUSY") {
        retry("Inventory is still publishing. Try again in a moment.", false);
        return;
      }
      if (name === "LICENSE_PASS_PASS_NOT_ACTIVE" || name === "LICENSE_PASS_GENERATION_FAILED" || name === "PROVIDER_SESSION_UNAVAILABLE" || name === "LICENSE_PASS_TARGET_READ_UNAVAILABLE") {
        retry("That request ended before a lease code was issued. Try again.", true);
        return;
      }
      retry(RETRY_MESSAGE, false);
    }).catch(function () {
      retry(RETRY_MESSAGE, false);
    });
  }

  button.addEventListener("click", requestCode);
  copy.addEventListener("click", function () {
    var value = code.textContent || "";
    if (!value || !win.navigator || !win.navigator.clipboard || typeof win.navigator.clipboard.writeText !== "function") return;
    var pending = win.navigator.clipboard.writeText(value);
    if (pending && typeof pending.then === "function") pending.then(function () {}, function () {});
  });

  win.addEventListener("message", function (event) {
    if (!event || event.source !== win.parent || !event.data) return;
    if (record.relay && event.origin === record.parentOrigin && event.data.type === "nodehub-license-pass-result" && event.data.requestKey === record.requestKey && record.pending) {
      var resolve = record.pending;
      record.pending = null;
      resolve(event.data.result);
      return;
    }
    if (record.configured || event.data.type !== CONFIG) return;
    var token = typeof event.data.token === "string" ? event.data.token : "";
    if (!token) return;
    if (event.data.relay === true && (typeof event.origin !== "string" || !(event.origin.indexOf("https://") === 0 || event.origin.indexOf("http://") === 0))) return;
    record.relay = event.data.relay === true;
    record.parentOrigin = event.origin || "";
    record.configured = true;
    record.token = token;
    record.widgetId = typeof event.data.widgetId === "string" ? event.data.widgetId : "";
    if (typeof win.fetch !== "function" || !canMintKey()) {
      button.disabled = true;
      emailInput.disabled = true;
      setStatus("This browser cannot request a lease code.");
      return;
    }
    emailInput.disabled = false;
    idle("");
  });

  try { win.parent.postMessage({ type: READY }, "*"); } catch (error) { /* a direct visit has no host page */ }
  reportHeight();
})();
`;

const LICENSE_PASS_HOSTED_REQUEST_SOURCE = `(function () {
  "use strict";
  var doc = document;
  var win = window;
  var REQUEST_ROUTE = "/api/public/license-pass/request";
  var TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
  var EMAIL_PATTERN = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
  var IDLE_LABEL = "Request license";
  var BUSY_LABEL = "Requesting...";
  var RETRY_MESSAGE = "Something went wrong. Try again in a moment.";
  var root = doc.getElementById("nodehub-license-pass-hosted");
  if (!root) return;
  var segments = (win.location.pathname || "").split("/").filter(Boolean);
  var token = segments.length ? segments[segments.length - 1] : "";
  if (!TOKEN_PATTERN.test(token)) {
    root.appendChild(doc.createElement("p")).textContent = "This request link is invalid.";
    return;
  }
  function opaqueId() {
    var bytes = new Uint8Array(16);
    try { if (win.crypto && win.crypto.getRandomValues) win.crypto.getRandomValues(bytes); } catch (e) { return ""; }
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] + 256).toString(16).slice(1);
    return out.slice(0, 120);
  }
  var requestKey = opaqueId();
  var emailInput = doc.createElement("input");
  emailInput.type = "email";
  emailInput.name = "email";
  emailInput.autocomplete = "email";
  emailInput.required = true;
  emailInput.placeholder = "you@example.com";
  var emailLabel = doc.createElement("label");
  emailLabel.textContent = "Email";
  emailLabel.appendChild(emailInput);
  var button = doc.createElement("button");
  button.type = "button";
  button.textContent = IDLE_LABEL;
  var status = doc.createElement("p");
  status.setAttribute("role", "status");
  var code = doc.createElement("code");
  var copy = doc.createElement("button");
  copy.type = "button";
  copy.className = "copy";
  copy.textContent = "Copy code";
  copy.disabled = true;
  root.appendChild(emailLabel);
  root.appendChild(button);
  root.appendChild(status);
  root.appendChild(code);
  root.appendChild(copy);
  var busy = false;
  var done = false;
  function setStatus(message) { status.textContent = message || ""; }
  function readBody(response) {
    if (!response || typeof response.json !== "function") return Promise.resolve({ status: 0, body: null });
    return response.json().then(function (body) { return { status: response.status, body: body }; }, function () { return { status: response.status, body: null }; });
  }
  function errorCode(body) {
    var failure = body && body.error;
    return failure && typeof failure.code === "string" ? failure.code : "";
  }
  button.addEventListener("click", function () {
    if (busy || done || typeof win.fetch !== "function" || !requestKey) return;
    var email = (emailInput.value || "").trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email)) { setStatus("Enter a valid email address."); return; }
    busy = true;
    button.disabled = true;
    emailInput.disabled = true;
    button.textContent = BUSY_LABEL;
    setStatus("");
    win.fetch(REQUEST_ROUTE, {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: token, requestKey: requestKey, email: email })
    }).then(readBody).then(function (result) {
      var data = result.status === 200 && result.body ? result.body.data : null;
      if (data && typeof data.leaseCode === "string" && data.leaseCode.trim()) {
        done = true;
        code.textContent = data.leaseCode.trim();
        copy.disabled = false;
        button.textContent = "License requested";
        setStatus("Open the Unetwork app, choose License Operator, and enter this lease code.");
        return;
      }
      var name = errorCode(result.body);
      if (name === "LICENSE_PASS_RATE_LIMITED" || result.status === 429) {
        busy = false;
        button.disabled = false;
        emailInput.disabled = false;
        button.textContent = IDLE_LABEL;
        setStatus("Too many requests. Wait a moment and try again.");
        return;
      }
      if (name === "LICENSE_PASS_POOL_EMPTY") { setStatus("No licenses are available right now."); return; }
      if (name === "LICENSE_PASS_BUSY") {
        busy = false;
        button.disabled = false;
        emailInput.disabled = false;
        button.textContent = IDLE_LABEL;
        setStatus("Inventory is still publishing. Try again in a moment.");
        return;
      }
      if (name === "LICENSE_PASS_WIDGET_CLOSED" || name === "LICENSE_PASS_GENERATION_DISABLED") { setStatus("This dispenser is not accepting requests right now."); return; }
      busy = false;
      button.disabled = false;
      emailInput.disabled = false;
      button.textContent = IDLE_LABEL;
      setStatus(RETRY_MESSAGE);
    }).catch(function () {
      busy = false;
      button.disabled = false;
      emailInput.disabled = false;
      button.textContent = IDLE_LABEL;
      setStatus(RETRY_MESSAGE);
    });
  });
  copy.addEventListener("click", function () {
    var value = code.textContent || "";
    if (!value || !win.navigator || !win.navigator.clipboard) return;
    win.navigator.clipboard.writeText(value).catch(function () {});
  });
})();
`;
