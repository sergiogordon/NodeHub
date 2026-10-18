import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let vite;
let CheckoutUnavailableNotice;

before(async () => {
  vite = await createServer({ root, configFile: resolve(root, "vite.config.ts"), server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  ({ CheckoutUnavailableNotice } = await vite.ssrLoadModule("/src/components/billing-workspace.tsx"));
});

after(async () => {
  await vite?.close();
});

test("billing checkout shows the unavailable reason as safe status text", () => {
  const markup = renderToStaticMarkup(createElement(CheckoutUnavailableNotice, {
    checkoutAvailable: false,
    reason: "Checkout storage is not ready. Apply the billing database migration.",
  }));
  assert.match(markup, /role="status"/);
  assert.match(markup, /Apply the billing database migration/);
});

test("billing checkout hides absent or stale unavailable reasons", () => {
  assert.equal(renderToStaticMarkup(createElement(CheckoutUnavailableNotice, { checkoutAvailable: false, reason: null })), "");
  assert.equal(renderToStaticMarkup(createElement(CheckoutUnavailableNotice, { checkoutAvailable: true, reason: "stale reason" })), "");
});
