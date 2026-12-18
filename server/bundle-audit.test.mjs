import assert from "node:assert/strict";
import test from "node:test";
import { assertPinnedEntryPage, extractSourceCalls, runBundleAudit } from "./bundle-audit.mjs";

const PORTAL_ENTRY_PAGE = "https://manage.unetwork.io/settings";

function withFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => { globalThis.fetch = original; };
}

test("bundle audit extracts and deduplicates literal upstream calls", () => {
  const result = extractSourceCalls(`
    client.rpc("rewards_get_balance");
    client.rpc('rewards_get_balance');
    client.rpc(\`statistics_incentives_daily\`);
    supabase.functions.invoke("kyc_countries");
    supabase.functions.invoke('kyc_countries');
  `);

  assert.deepEqual(result, {
    rpcNames: ["rewards_get_balance", "statistics_incentives_daily"],
    functionNames: ["kyc_countries"],
  });
});

test("bundle audit pins the entry page to the portal origin", () => {
  assert.equal(assertPinnedEntryPage(PORTAL_ENTRY_PAGE), PORTAL_ENTRY_PAGE);
  for (const entryPage of [
    "https://evil.example/settings",
    "http://manage.unetwork.io/settings",
    "https://manage.unetwork.io.evil.example/settings",
    "https://manage.unetwork.io@evil.example/settings",
    "https://user:secret@manage.unetwork.io/settings",
    "not a url",
  ]) {
    assert.throws(() => assertPinnedEntryPage(entryPage), /BUNDLE_ENTRY_ORIGIN_INVALID/);
  }
});

test("bundle audit refuses a foreign entry page without fetching it", async () => {
  const calls = [];
  const restore = withFetch(async url => { calls.push(String(url)); throw new Error("network disabled"); });
  try {
    await assert.rejects(runBundleAudit({ entryPage: "https://evil.example/settings" }), /BUNDLE_ENTRY_ORIGIN_INVALID/);
    await assert.rejects(runBundleAudit({ entryPage: "http://manage.unetwork.io/settings" }), /BUNDLE_ENTRY_ORIGIN_INVALID/);
    assert.deepEqual(calls, []);
  } finally {
    restore();
  }
});

test("bundle audit blocks entry-page redirects instead of following them off origin", async () => {
  const calls = [];
  const restore = withFetch(async url => {
    calls.push(String(url));
    return new Response(null, { status: 302, headers: { location: "https://evil.example/app.js" } });
  });
  try {
    await assert.rejects(runBundleAudit({ entryPage: PORTAL_ENTRY_PAGE }), /BUNDLE_REDIRECT_BLOCKED/);
    assert.deepEqual(calls, [PORTAL_ENTRY_PAGE]);
  } finally {
    restore();
  }
});

test("bundle audit ignores foreign asset candidates and scans pinned assets only", async () => {
  const calls = [];
  const restore = withFetch(async url => {
    const href = String(url);
    calls.push(href);
    if (href === PORTAL_ENTRY_PAGE) {
      return new Response('<script src="https://evil.example/steal.js"></script><script src="/assets/app.js"></script>', { status: 200, headers: { "content-type": "text/html" } });
    }
    if (href === "https://manage.unetwork.io/assets/app.js") {
      return new Response('client.rpc("rewards_get_balance");', { status: 200 });
    }
    throw new Error(`unexpected fetch ${href}`);
  });
  try {
    const result = await runBundleAudit({ entryPage: PORTAL_ENTRY_PAGE });
    assert.equal(result.entryPage, PORTAL_ENTRY_PAGE);
    assert.equal(result.assetsScanned, 1);
    assert.equal(result.complete, true);
    assert.deepEqual(calls, [PORTAL_ENTRY_PAGE, "https://manage.unetwork.io/assets/app.js"]);
    assert.deepEqual(result.missingRpc, []);
    assert.equal(result.assetFetchFailures, 0);
  } finally {
    restore();
  }
});

test("bundle audit reports a redirected asset as incomplete without following it", async () => {
  const calls = [];
  const restore = withFetch(async url => {
    const href = String(url);
    calls.push(href);
    if (href === PORTAL_ENTRY_PAGE) return new Response('<script src="/assets/app.js"></script>', { status: 200 });
    if (href === "https://manage.unetwork.io/assets/app.js") return new Response(null, { status: 302, headers: { location: "https://evil.example/app.js" } });
    throw new Error(`unexpected fetch ${href}`);
  });
  try {
    const result = await runBundleAudit({ entryPage: PORTAL_ENTRY_PAGE });
    assert.equal(result.complete, false);
    assert.equal(result.assetFetchFailures, 1);
    assert.deepEqual(calls, [PORTAL_ENTRY_PAGE, "https://manage.unetwork.io/assets/app.js"]);
  } finally {
    restore();
  }
});

test("bundle audit accepts the protocol_forwarding names as registered source-only inventory", async () => {
  const names = ["get_state", "opt_in", "pause", "resume", "get_current", "accept", "decline"];
  const fns = ["offer_share", "report"];
  const restore = withFetch(async url => {
    const href = String(url);
    if (href === PORTAL_ENTRY_PAGE) return new Response('<script src="/assets/app.js"></script>', { status: 200 });
    if (href === "https://manage.unetwork.io/assets/app.js") {
      return new Response([...names.map(n => `c.rpc("protocol_forwarding_${n}");`), ...fns.map(n => `c.functions.invoke("protocol_forwarding_${n}");`)].join("\n"), { status: 200 });
    }
    throw new Error(`unexpected fetch ${href}`);
  });
  try {
    const result = await runBundleAudit({ entryPage: PORTAL_ENTRY_PAGE });
    assert.equal(result.rpcLiteralCount, 7);
    assert.equal(result.functionLiteralCount, 2);
    assert.deepEqual(result.missingRpc, []);
    assert.deepEqual(result.missingFunctions, []);
    assert.equal(result.complete, true);
  } finally {
    restore();
  }
});

test("bundle audit distinguishes message text from chunks and tracks new disabled calls", async () => {
  const calls = [];
  const restore = withFetch(async url => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/settings") return new Response('<script src="/assets/app.js"></script>');
    if (path === "/assets/app.js") return new Response('message.includes("Node.js"); import("./chunk.js");');
    if (path === "/assets/chunk.js") return new Response('c.rpc("license_group_members_move"); c.rpc("statistics_license_uptime_7d");');
    throw new Error("unexpected asset");
  });
  try {
    const result = await runBundleAudit();
    assert.deepEqual(calls, ["/settings", "/assets/app.js", "/assets/chunk.js"]);
    assert.equal(result.complete, true);
    assert.equal(result.rpcLiteralCount, 2);
    assert.deepEqual(result.missingRpc, []);
  } finally {
    restore();
  }
});
