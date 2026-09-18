/**
 * License Pass Widget: the public embed script a partner pastes into their own
 * site so a visitor can reserve one license pass anonymously.
 *
 * WHY this lives in its own module: the snippet executes on a third-party page,
 * so it has to be a dependency-free IIFE with no bundler and no imports, and it
 * has to derive its API base from its own `src` origin instead of a hardcoded
 * host. This module owns the exact bytes served at
 * LICENSE_PASS_WIDGET_SCRIPT_PATH, the attribute names the snippet reads, and
 * the cache/CORS headers the asset route must return. The runtime lane owns the
 * three endpoints the snippet calls; keep both sides in step.
 *
 * The only global the emitted script creates is the namespaced idempotency
 * guard `window.__nodehubLicensePassWidget`, which is what keeps a re-run of
 * the script from mounting a second button.
 *
 * This module only builds a string, so the server lint config needs no browser
 * globals: every window/document reference lives inside the emitted source.
 */

export const LICENSE_PASS_WIDGET_SCRIPT_PATH = "/api/public/license-pass/widget.js";
export const LICENSE_PASS_WIDGET_ATTRIBUTE = "data-nodehub-license-pass";
export const LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE = "data-nodehub-license-pass-token";
export const LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE = "data-nodehub-license-pass-target";
export const LICENSE_PASS_WIDGET_CLAIM_HEADER = "x-license-pass-claim";

/** Widget ids and tokens are opaque, URL-safe, and bounded in length. */
const WIDGET_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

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

/**
 * Returns the script source as a string. Placeholders are substituted rather
 * than interpolated so the contract constants stay the single source of truth
 * while the emitted code itself stays free of template literals.
 */
export function licensePassWidgetScript() {
  return LICENSE_PASS_WIDGET_SOURCE
    .split("__LICENSE_PASS_SCRIPT_PATH__").join(JSON.stringify(LICENSE_PASS_WIDGET_SCRIPT_PATH))
    .split("__LICENSE_PASS_ATTRIBUTE__").join(JSON.stringify(LICENSE_PASS_WIDGET_ATTRIBUTE))
    .split("__LICENSE_PASS_TOKEN_ATTRIBUTE__").join(JSON.stringify(LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE))
    .split("__LICENSE_PASS_TARGET_ATTRIBUTE__").join(JSON.stringify(LICENSE_PASS_WIDGET_TARGET_ATTRIBUTE))
    .split("__LICENSE_PASS_CLAIM_HEADER__").join(JSON.stringify(LICENSE_PASS_WIDGET_CLAIM_HEADER));
}

/**
 * The embed a partner pastes: a script tag plus the mount point. The widget id
 * and token ride on the mount element only, because the script discovers its
 * mounts by attribute and a second copy would be a second source of truth.
 */
export function buildLicensePassEmbedSnippet({ origin, widgetId, token } = {}) {
  const base = normalizeOrigin(origin);
  const id = assertEmbedArgument(widgetId, WIDGET_ID_PATTERN);
  const value = assertEmbedArgument(token, TOKEN_PATTERN);
  const scriptTag = `<script src="${escapeAttributeValue(base + LICENSE_PASS_WIDGET_SCRIPT_PATH)}" defer></script>`;
  const elementTag = `<div ${LICENSE_PASS_WIDGET_ATTRIBUTE}="${escapeAttributeValue(id)}" ${LICENSE_PASS_WIDGET_TOKEN_ATTRIBUTE}="${escapeAttributeValue(value)}"></div>`;
  return Object.freeze({ scriptTag, elementTag, snippet: `${scriptTag}\n${elementTag}` });
}

/**
 * Response headers for the asset route. The script is fetched cross-origin from
 * a partner page, so it stays public, explicitly typed as JavaScript, and
 * marked no-sniff; the document referrer never leaves the page.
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

/**
 * Emitted widget source. Contract notes a reviewer should keep true:
 * - The API base comes from this script's own `src` origin, with the page origin
 *   as the only fallback, so no host is ever baked into a partner page.
 * - The idempotency key is a client-generated opaque value held for the mounted
 *   widget, so a second click in the same request cannot spend a second license.
 * - DOM is built with createElement plus textContent; no HTML parsing helpers.
 * - Every request is anonymous: credentials are omitted and the widget token is
 *   never rendered back into the page.
 */
const LICENSE_PASS_WIDGET_SOURCE = `(function () {
  "use strict";
  var SCRIPT_PATH = __LICENSE_PASS_SCRIPT_PATH__;
  var WIDGET_ATTRIBUTE = __LICENSE_PASS_ATTRIBUTE__;
  var TOKEN_ATTRIBUTE = __LICENSE_PASS_TOKEN_ATTRIBUTE__;
  var TARGET_ATTRIBUTE = __LICENSE_PASS_TARGET_ATTRIBUTE__;
  var WIDGET_ROUTE = "/api/public/license-pass/widget/";
  var REQUEST_ROUTE = "/api/public/license-pass/request";
  var IDLE_LABEL = "Get a license pass";
  var BUSY_LABEL = "Reserving a license pass...";
  var DONE_LABEL = "License pass ready";
  var BLOCKED_LABEL = "License pass unavailable";
  var RETRY_MESSAGE = "Something went wrong. Try again in a moment.";

  var win = typeof window === "undefined" ? null : window;
  if (!win || !win.document || typeof win.document.createElement !== "function") return;
  var doc = win.document;

  // Idempotency guard: this namespace plus the mounted list is what makes a
  // second run of the script a no-op instead of a second button.
  var registry = win.__nodehubLicensePassWidget;
  if (!registry || typeof registry !== "object") {
    registry = { mounted: [] };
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

  function findScript() {
    if (!doc.getElementsByTagName) return null;
    var nodes = doc.getElementsByTagName("script");
    for (var index = nodes.length - 1; index >= 0; index--) {
      var source = nodes[index].getAttribute("src") || "";
      if (source.indexOf(SCRIPT_PATH) !== -1) return nodes[index];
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
    } else {
      out = String(Math.random()).slice(2) + String(Date.now());
    }
    return out.slice(0, 120);
  }

  function countOf(value) {
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function expiryText(value) {
    if (typeof value !== "string" || value === "") return "";
    var stamp = new Date(value);
    if (Number.isNaN(stamp.getTime())) return "";
    try {
      return stamp.toLocaleTimeString();
    } catch (error) {
      return "";
    }
  }

  function readBody(response) {
    var status = response && typeof response.status === "number" ? response.status : 0;
    if (!response || typeof response.json !== "function") return Promise.resolve({ status: status, body: null });
    return response.json().then(function (body) {
      return { status: status, body: body };
    }, function () {
      return { status: status, body: null };
    });
  }

  function errorCode(body) {
    if (!body || typeof body !== "object") return "";
    var failure = body.error;
    if (!failure || typeof failure !== "object") return "";
    return typeof failure.code === "string" ? failure.code : "";
  }

  function mount(node) {
    if (!node || registry.mounted.indexOf(node) !== -1) return;
    registry.mounted.push(node);

    var widgetId = node.getAttribute(WIDGET_ATTRIBUTE) || "";
    if (!widgetId) return;
    var token = node.getAttribute(TOKEN_ATTRIBUTE) || "";

    var host = node;
    var target = node.getAttribute(TARGET_ATTRIBUTE) || "";
    if (target && doc.querySelector) {
      try {
        var resolved = doc.querySelector(target);
        if (resolved) host = resolved;
      } catch (error) {
        // An unusable selector keeps the widget where it was declared.
      }
    }

    var shell = doc.createElement("div");
    shell.className = "nodehub-license-pass";
    var button = doc.createElement("button");
    button.type = "button";
    button.disabled = true;
    button.textContent = BUSY_LABEL;
    var status = textNode("p", "nodehub-license-pass-status", "");
    status.setAttribute("role", "status");
    var code = textNode("code", "nodehub-license-pass-code", "");
    var terms = textNode("p", "nodehub-license-pass-terms", "");
    shell.appendChild(button);
    shell.appendChild(status);
    shell.appendChild(code);
    shell.appendChild(terms);
    // The mounted list above is what prevents a second control; partner content
    // inside a target container is never cleared to make room.
    host.appendChild(shell);

    var record = { requestKey: opaqueId(), blocked: false, busy: false };

    function setStatus(message) {
      status.textContent = message;
    }

    function idle(message) {
      record.blocked = false;
      record.busy = false;
      button.disabled = false;
      button.textContent = IDLE_LABEL;
      setStatus(message || "");
    }

    function blocked(message) {
      record.blocked = true;
      record.busy = false;
      button.disabled = true;
      button.textContent = BLOCKED_LABEL;
      setStatus(message || "");
    }

    function assigned(data) {
      record.busy = false;
      button.disabled = true;
      button.textContent = DONE_LABEL;
      code.textContent = typeof data.leaseCode === "string" ? data.leaseCode.trim() : "";
      var until = expiryText(data.leaseEndsAt);
      var detail = [];
      if (until) detail.push("active until " + until);
      if (data.uloSharePercentage !== null && data.uloSharePercentage !== undefined) detail.push("ULO share " + data.uloSharePercentage + "%");
      setStatus(detail.join(", "));
    }

    function describe() {
      win.fetch(base + WIDGET_ROUTE + encodeURIComponent(widgetId), { method: "GET", credentials: "omit", headers: { accept: "application/json" } })
        .then(readBody)
        .then(function (result) {
          if (result.status === 403 || result.status === 404) {
            blocked("This license pass is not available.");
            return;
          }
          var data = result.status === 200 && result.body ? result.body.data : null;
          if (!data || typeof data !== "object") {
            blocked("This license pass is unavailable right now.");
            return;
          }
          var remaining = countOf(data.availableCount);
          var hasRoom = remaining === null ? data.available !== false : remaining > 0;
          terms.textContent = typeof data.terms === "string" ? data.terms.trim() : "";
          if (data.state !== "open" || data.available === false || !hasRoom) {
            blocked("No license passes are available right now.");
            return;
          }
          idle("");
        })
        .catch(function () {
          blocked("This license pass is unavailable right now.");
        });
    }

    function requestPass() {
      if (record.busy || record.blocked) return;
      record.busy = true;
      button.disabled = true;
      button.textContent = BUSY_LABEL;
      setStatus("");
      win.fetch(base + REQUEST_ROUTE, {
        method: "POST",
        credentials: "omit",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ widgetId: widgetId, token: token, requestKey: record.requestKey }),
      })
        .then(readBody)
        .then(function (result) {
          var data = result.status === 200 && result.body ? result.body.data : null;
          if (data && typeof data.leaseCode === "string" && data.leaseCode.trim()) {
            assigned(data);
            return;
          }
          var name = errorCode(result.body);
          if (result.status === 409 || name === "LICENSE_PASS_POOL_EMPTY") {
            blocked("No license passes are available right now.");
            return;
          }
          if (result.status === 403) {
            blocked("This license pass is closed.");
            return;
          }
          if (result.status === 404) {
            blocked("This license pass is no longer available.");
            return;
          }
          if (result.status === 401) {
            idle("This embed is no longer authorized. Ask the site owner for a new code.");
            return;
          }
          if (result.status === 429) {
            idle("Too many requests right now. Try again in a moment.");
            return;
          }
          idle(RETRY_MESSAGE);
        })
        .catch(function () {
          idle(RETRY_MESSAGE);
        });
    }

    button.addEventListener("click", requestPass);

    if (typeof win.fetch !== "function") {
      blocked("This browser cannot reserve a license pass.");
      return;
    }
    describe();
  }

  function scan() {
    if (!doc.querySelectorAll) return;
    var nodes = doc.querySelectorAll("[" + WIDGET_ATTRIBUTE + "]");
    for (var index = 0; index < nodes.length; index++) {
      // One malformed mount must not stop the other widgets on the page.
      try {
        mount(nodes[index]);
      } catch (error) {
        /* an unparsable mount is skipped */
      }
    }
  }

  registry.scan = scan;
  scan();
  if (doc.readyState === "loading" && !registry.listening) {
    registry.listening = true;
    doc.addEventListener("DOMContentLoaded", scan);
  }
})();
`;
