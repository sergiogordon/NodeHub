import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBffRequestHandler, licensePassIssuingEnabledFromEnv } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { LICENSE_PASS_CLAIM_HEADER, LICENSE_PASS_CLAIM_ROUTE, LICENSE_PASS_CONFIG_ROUTE, LICENSE_PASS_PASS_ROUTE_PREFIX, LICENSE_PASS_REQUEST_ROUTE, LICENSE_PASS_WIDGET_ROUTE_PREFIX } from "./license-pass.mjs";
import { LICENSE_PASS_EMBED_PATH, LICENSE_PASS_WIDGET_ROOT_PATH, LICENSE_PASS_WIDGET_SCRIPT_PATH } from "./license-pass-widget.mjs";

const ORIGIN = "http://localhost:5173";
const PARTNER_ORIGIN = "https://partner.example";

function fixtureHandler() {
  return createBffRequestHandler({
    env: {
      NODE_ENV: "development",
      BFF_MODE: "fixture",
      BFF_DEMO_SESSION: "1",
      NODEHUB_LICENSE_PASS_PILOT_TENANT: "acct_fixture_license_pass_widget_00000000",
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
  it("protects the account-scoped pass list and every setting action with session and origin checks", async () => {
    const handler = fixtureHandler();
    const route = "/api/license-pass/passes";
    for (const action of ["create", "save", "publish", "open", "close", "add-pool", "remove-pool"]) {
      for (const origin of [PARTNER_ORIGIN, null]) {
        const response = await call(handler, route, { method: "POST", origin, body: { action } });
        assert.equal(response.status, 403, `${action} must reject ${origin}`);
      }
    }
    assert.equal((await call(handler, route, { origin: PARTNER_ORIGIN })).status, 403);
    const anonymous = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: ORIGIN }, upstreamFetch: async () => { throw new Error("no provider"); } });
    assert.equal((await call(anonymous, route)).status, 401);
    assert.equal((await call(anonymous, route, { method: "POST", body: { action: "create" } })).status, 401);
    const created = await call(handler, route, { method: "POST", body: { action: "create", name: "Scoped pass", leaseTerms: { sharePercentage: 35 } } });
    assert.equal(created.status, 200, await created.clone().text());
    const data = (await created.json()).data;
    assert.equal(data.widget.state, "closed");
    assert.equal(data.terms.unoSharePercentage, 35);
    assert.equal(data.terms.uloSharePercentage, 65);
    assert.equal(data.terms.sharePercentage, 35);
    assert.equal((await call(handler, `${route}?widgetId=${data.widget.widgetId}`)).status, 200);
    assert.equal((await call(handler, `${route}?widgetId=widget_other_account_1`)).status, 404);
    assert.equal((await call(handler, route, { method: "POST", body: { action: "close", widgetId: "widget_other_account_1", expectedRevision: 1 } })).status, 404);
  });
  it("enables wallet-inventory issuing only when source approval and every deployment flag agree", () => {
    assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0" }), true);
    assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1", UNETWORK_LIVE_MUTATIONS: "1", NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1" }), false);
    assert.equal(licensePassIssuingEnabledFromEnv({ NODEHUB_LICENSE_PASS_ISSUING: "1" }), false);
    assert.equal(licensePassIssuingEnabledFromEnv({ UNETWORK_LIVE_MUTATIONS: "1" }), false);
  });

  it("keeps legacy config reads compatible but refuses public reservations without the v2 policy", async () => {
    const handler = fixtureHandler();
    const saved = await call(handler, LICENSE_PASS_CONFIG_ROUTE, { method: "POST", body: { action: "publish", name: "Legacy fixture pass" } });
    assert.equal(saved.status, 200);
    const { widget, token } = (await saved.json()).data;
    assert.equal((await call(handler, LICENSE_PASS_CONFIG_ROUTE)).status, 200);
    const response = await call(handler, LICENSE_PASS_CLAIM_ROUTE, { method: "POST", origin: PARTNER_ORIGIN, body: { widgetId: widget.widgetId, token, requestKey: "synthetic-legacy-request-key" } });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "LICENSE_PASS_GENERATION_DISABLED");
  });

  it("serves the token-only widget contract cross-origin and keeps live generation gated", async () => {
    const handler = fixtureHandler();
    const route = "/api/license-pass/passes";
    let config = (await (await call(handler, route, { method: "POST", body: { action: "create", name: "Fixture pass", policy: { hardLimit: 10, allowedOrigins: [PARTNER_ORIGIN] } } })).json()).data;
    const published = await call(handler, route, { method: "POST", body: { action: "publish", widgetId: config.widget.widgetId, expectedRevision: config.widget.revision } });
    assert.equal(published.status, 200, await published.clone().text());
    const publishedBody = await published.json();
    const widgetId = publishedBody.data.widget.widgetId;
    const token = publishedBody.data.token;
    assert.equal(typeof token, "string");

    config = publishedBody.data;
    config = (await (await call(handler, route, { method: "POST", body: { action: "open", widgetId, expectedRevision: config.widget.revision } })).json()).data;
    const added = await call(handler, route, { method: "POST", body: { action: "add-pool", widgetId, expectedRevision: config.widget.revision, licenseIds: ["fixture-pass-license-1"] } });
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
    assert.equal(descriptorBody.data.available, false, "disabled real issuance must not advertise an actionable request");
    assert.equal(descriptorBody.data.availableCount, 1, "the prepared pass retains its eligible capacity");
    assert.equal(JSON.stringify(descriptorBody).includes("fixture-pass-license-1"), false);
    for (const origin of [null, "https://foreign.example", "https://partner.example:8443"]) {
      const deniedDescriptor = await call(handler, `${LICENSE_PASS_WIDGET_ROUTE_PREFIX}${widgetId}`, { origin });
      assert.equal(deniedDescriptor.status, 200);
      const deniedData = (await deniedDescriptor.json()).data;
      assert.equal(deniedData.name, descriptorBody.data.name);
      assert.deepEqual([deniedData.available, deniedData.availableCount], [false, 0]);
    }

    for (const route of [LICENSE_PASS_CLAIM_ROUTE, LICENSE_PASS_REQUEST_ROUTE]) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const denied = await call(handler, route, { method: "POST", origin: PARTNER_ORIGIN, body: { widgetId, token, requestKey: `request-key-bff-disabled-${attempt}` } });
        assert.equal(denied.status, 503, await denied.clone().text());
        assert.equal(denied.headers.get("access-control-allow-origin"), "*");
        assert.equal((await denied.json()).error.code, "LICENSE_PASS_GENERATION_DISABLED");
      }
    }
    const unchanged = (await (await call(handler, `/api/license-pass/passes?widgetId=${widgetId}`)).json()).data;
    assert.equal(unchanged.admissions, 0);
    assert.equal(unchanged.pool.available, 1);
    assert.equal(unchanged.pool.reserved, 0);
    const absent = await call(handler, `${LICENSE_PASS_PASS_ROUTE_PREFIX}reservation_not_created`, { origin: PARTNER_ORIGIN, headers: { [LICENSE_PASS_CLAIM_HEADER]: "request-key-bff-disabled-0" } });
    assert.equal(absent.status, 404);
  });
});
