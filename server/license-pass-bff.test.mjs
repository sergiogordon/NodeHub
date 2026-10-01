import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBffRequestHandler, licensePassIssuingEnabledFromEnv } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { LICENSE_PASS_CLAIM_HEADER, LICENSE_PASS_CLAIM_ROUTE, LICENSE_PASS_CONFIG_ROUTE, LICENSE_PASS_PASS_ROUTE_PREFIX, LICENSE_PASS_WIDGET_ROUTE_PREFIX } from "./license-pass.mjs";
import { LICENSE_PASS_EMBED_PATH, LICENSE_PASS_WIDGET_ROOT_PATH, LICENSE_PASS_WIDGET_SCRIPT_PATH } from "./license-pass-widget.mjs";

const ORIGIN = "http://localhost:5173";
const PARTNER_ORIGIN = "https://partner.example";

function fixtureHandler() {
  return createBffRequestHandler({
    env: {
      NODE_ENV: "development",
      BFF_MODE: "fixture",
      BFF_DEMO_SESSION: "1",
      UNETWORK_ALLOWED_ORIGINS: ORIGIN,
    },
    upstreamFetch: async () => { throw new Error("provider must not be reached"); },
  });
}

function call(handler, pathname, { method = "GET", origin = ORIGIN, body, headers = {} } = {}) {
  return runNodeHandler(handler, new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: { host: "localhost:5173", ...(origin ? { origin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}

describe("License Pass BFF boundary", () => {
  it("does not let deployment flags bypass the source-controlled issuing approval", () => {
    assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1" }), false);
    assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1" }), false);
    assert.equal(licensePassIssuingEnabledFromEnv({ UNETWORK_LIVE_MUTATIONS: "1" }), false);
  });

  it("serves the token-only widget contract cross-origin and keeps live generation gated", async () => {
    const handler = fixtureHandler();
    const published = await call(handler, LICENSE_PASS_CONFIG_ROUTE, { method: "POST", body: { action: "publish", name: "Fixture pass" } });
    assert.equal(published.status, 200, await published.clone().text());
    const publishedBody = await published.json();
    const widgetId = publishedBody.data.widget.widgetId;
    const token = publishedBody.data.token;
    assert.equal(typeof token, "string");

    const added = await call(handler, LICENSE_PASS_CONFIG_ROUTE, { method: "POST", body: { action: "add-pool", licenseIds: ["fixture-pass-license-1"] } });
    assert.equal(added.status, 200, await added.clone().text());

    const script = await call(handler, LICENSE_PASS_WIDGET_SCRIPT_PATH, { origin: PARTNER_ORIGIN });
    assert.equal(script.status, 200);
    assert.equal(script.headers.get("access-control-allow-origin"), "*");
    assert.equal(script.headers.get("cross-origin-resource-policy"), "cross-origin");
    const scriptText = await script.text();
    assert.match(scriptText, /data-nodehub-license-pass/);
    assert.match(scriptText, /data-udash-dispenser/);
    const rootScript = await call(handler, LICENSE_PASS_WIDGET_ROOT_PATH, { origin: PARTNER_ORIGIN });
    assert.equal(rootScript.status, 200);
    assert.equal(await rootScript.text(), scriptText);
    const embed = await call(handler, LICENSE_PASS_EMBED_PATH, { origin: PARTNER_ORIGIN });
    assert.equal(embed.status, 200);
    assert.match(embed.headers.get("content-type"), /text\/html/);
    assert.match(embed.headers.get("content-security-policy"), /frame-ancestors \*/);
    assert.equal(embed.headers.get("x-frame-options"), null);
    const embedHtml = await embed.text();
    assert.match(embedHtml, /Get a lease code/);
    assert.equal(embedHtml.includes(token), false);

    const descriptor = await call(handler, `${LICENSE_PASS_WIDGET_ROUTE_PREFIX}${widgetId}`, { origin: PARTNER_ORIGIN });
    assert.equal(descriptor.status, 200);
    assert.equal(descriptor.headers.get("access-control-allow-origin"), "*");
    const descriptorBody = await descriptor.json();
    assert.equal(descriptorBody.data.available, true);
    assert.equal(JSON.stringify(descriptorBody).includes("fixture-pass-license-1"), false);

    const claim = await call(handler, LICENSE_PASS_CLAIM_ROUTE, {
      method: "POST",
      origin: PARTNER_ORIGIN,
      body: { widgetId, token, requestKey: "request-key-bff-aaaaaaaa" },
    });
    assert.equal(claim.status, 200, await claim.clone().text());
    assert.equal(claim.headers.get("access-control-allow-origin"), "*");
    const claimBody = await claim.json();
    assert.equal(claimBody.data.state, "reserved");
    assert.equal(Object.hasOwn(claimBody.data, "license"), false);
    assert.equal(claimBody.data.licenseLabel, "Fixture pass license");

    const read = await call(handler, `${LICENSE_PASS_PASS_ROUTE_PREFIX}${claimBody.data.passId}`, {
      origin: PARTNER_ORIGIN,
      headers: { [LICENSE_PASS_CLAIM_HEADER]: "request-key-bff-aaaaaaaa" },
    });
    assert.equal(read.status, 200);
    const readBody = await read.json();
    assert.equal(readBody.data.state, "reserved");
    assert.equal(Object.hasOwn(readBody.data, "license"), false);

    const activate = await call(handler, "/api/license-pass/activate", {
      method: "POST",
      body: { reservationId: claimBody.data.passId },
    });
    assert.equal(activate.status, 503);
    assert.equal((await activate.json()).error.code, "LICENSE_PASS_GENERATION_DISABLED");
  });
});
