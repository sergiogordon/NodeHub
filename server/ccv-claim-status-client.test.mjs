import assert from "node:assert/strict";
import test from "node:test";
import {
  CCV_CLAIM_STATUS_DEFAULT_BASE_URL,
  CCV_CLAIM_STATUS_PATH,
  CCV_CLAIM_STATUS_TIMEOUT_MS,
  createCcvClaimStatusResolver,
  signCcvClaimStatusRequest,
} from "./ccv-claim-status-client.mjs";

// Synthetic values only. The vector is pinned identically in the CCV repo
// (tests/nodehub-claim-status.test.ts).
const SECRET = "nodehub-claim-status-test-vector-secret-0001";
const NOW = 1763467200000;
const ENV = { CCV_NODEHUB_CLAIM_STATUS_SECRET: SECRET };

function fetchReturning(body, { status = 200, calls = [] } = {}) {
  return async (url, init) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
}

test("request signature matches CCV's verifier on the shared vector (catches format drift between the two Workers)", async () => {
  const body = JSON.stringify({ license_ids: ["LicA_01", "lic-b-02"] });
  assert.equal(signCcvClaimStatusRequest(SECRET, String(NOW), "POST", CCV_CLAIM_STATUS_PATH, body),
    "51c9bd64f55b131ce7fd6bdeec7a630d12f484a472b6f179d3052c5c1a2282aa");
  const calls = [];
  const resolver = createCcvClaimStatusResolver({ env: ENV, now: () => NOW,
    fetchImpl: fetchReturning({ version: 1, as_of: new Date(NOW).toISOString(), results: [] }, { calls }) });
  await resolver.read({ licenseIds: ["LicA_01", "lic-b-02"] });
  assert.equal(calls[0].url, `${CCV_CLAIM_STATUS_DEFAULT_BASE_URL}${CCV_CLAIM_STATUS_PATH}`);
  assert.equal(calls[0].init.body, body);
  assert.equal(calls[0].init.headers["x-ccv-claim-status-timestamp"], String(NOW));
  assert.equal(calls[0].init.headers["x-ccv-claim-status-signature"], "51c9bd64f55b131ce7fd6bdeec7a630d12f484a472b6f179d3052c5c1a2282aa");
  assert.equal(calls[0].init.redirect, "manual");
});

test("valid answers pass through; every failure leaves the license without an answer, i.e. claim_status_unknown (catches a failure releasing a lease)", async () => {
  const ok = { version: 1, as_of: new Date(NOW).toISOString(), results: [
    { license_id: "a", claim_status: "none", claim_count: 0 },
    { license_id: "b", claim_status: "paid_or_qualified", claim_count: 1 },
    { license_id: "c", claim_status: "approved", claim_count: 1 },
    { license_id: "zz", claim_status: "none", claim_count: 0 },
  ] };
  const read = async (options, ids = ["a", "b", "c"]) => [...(await createCcvClaimStatusResolver({ env: ENV, now: () => NOW, ...options }).read({ licenseIds: ids })).entries()];

  // Unrecognized value → unknown; an id that was not asked about is ignored.
  assert.deepEqual(await read({ fetchImpl: fetchReturning(ok) }), [["a", "none"], ["b", "paid_or_qualified"], ["c", "unknown"]]);
  // No secret: no request at all.
  let called = false;
  const none = createCcvClaimStatusResolver({ env: {}, fetchImpl: async () => { called = true; } });
  assert.equal(none.source, "unavailable");
  assert.deepEqual([...(await none.read({ licenseIds: ["a"] })).entries()], []);
  assert.equal(called, false);
  // Non-200, network error, malformed JSON, stale as_of, a non-https base URL.
  assert.deepEqual(await read({ fetchImpl: fetchReturning(ok, { status: 503 }) }), []);
  assert.deepEqual(await read({ fetchImpl: async () => { throw new Error("timeout"); } }), []);
  assert.deepEqual(await read({ fetchImpl: fetchReturning("{not json") }), []);
  assert.deepEqual(await read({ fetchImpl: fetchReturning({ ...ok, as_of: new Date(NOW - 6 * 60_000).toISOString() }) }), []);
  assert.equal(createCcvClaimStatusResolver({ env: { ...ENV, CCV_CLAIM_STATUS_BASE_URL: "http://ccv.example.test" }, fetchImpl: fetchReturning(ok) }).source, "unavailable");
});

test("batches of at most 10 ids per signed request (catches the CCV 400 on 11+ ids)", async () => {
  const calls = [];
  const ids = Array.from({ length: 12 }, (_, i) => `lic${i}`);
  const resolver = createCcvClaimStatusResolver({ env: ENV, now: () => NOW,
    fetchImpl: fetchReturning({ version: 1, as_of: new Date(NOW).toISOString(), results: [] }, { calls }) });
  await resolver.read({ licenseIds: ids });
  assert.deepEqual(calls.map(call => JSON.parse(call.init.body).license_ids.length), [10, 2]);
});

test("the default timeout outlasts CCV's measured batch latency (catches the 3 s timeout that aborted most production batches and held their leases as claim_status_unknown)", () => {
  // Production 10-id batches measured p90 3.8 s, max 5.7 s on Nov 18, 2026.
  assert.ok(CCV_CLAIM_STATUS_TIMEOUT_MS >= 8_000);
  assert.ok(CCV_CLAIM_STATUS_TIMEOUT_MS <= 15_000);
});
