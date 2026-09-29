import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";

const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
const origin = "http://localhost:5173";
const subject = "ccv-integration-owner";
const accessToken = "server-held-provider-token-never-returned";
const serviceToken = "test-only-service-credential-with-48-characters";
const licenseId = "ccv-owned-license";
const secondLicenseId = "ccv-other-license";
const claimId = "00000000-0000-4000-8000-000000000001";
const licenseRows = [licenseId, secondLicenseId].map((id, index) => ({
  id,
  alias: index === 0 ? "Owned test license" : "Second owned test license",
  isBound: true,
  isLeased: true,
  ownerWalletAddress: account.address.toLowerCase(),
  nodeId: `owned-node-${index + 1}`,
  leaseUserId: `current-ulo-user-${index + 1}`,
  leaseSharePercentage: 45,
  totalCount: 2,
}));

function upstream(url, options) {
  const parsed = new URL(url);
  if (parsed.pathname.endsWith("/token")) return Response.json({ access_token: accessToken, refresh_token: "server-held-refresh-token", expires_in: 3600, token_type: "bearer", user: { id: subject } });
  if (parsed.pathname.endsWith("/user")) return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${account.address.toLowerCase()}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${account.address.toLowerCase()}` } }] });
  if (options.headers?.authorization !== `Bearer ${accessToken}`) throw new Error("unexpected provider authorization");
  if (parsed.pathname.endsWith("/rpc/licenses_get_all_ids")) return Response.json(licenseRows.map(row => ({ id: row.id, alias: row.alias, isBound: true, attested: true, isLeased: true, attestationTier: "test" })));
  if (parsed.pathname.endsWith("/functions/v1/license_groups_get_all")) return Response.json([]);
  if (parsed.pathname.endsWith("/functions/v1/licenses_get_licenses")) {
    const body = JSON.parse(options.body ?? "{}");
    return Response.json(body.licenseId ? licenseRows.filter(row => row.id === body.licenseId) : licenseRows);
  }
  if (parsed.pathname.endsWith("/rpc/statistics_license_performance")) return Response.json(licenseRows.map((row, index) => ({
    licenseId: row.id,
    alias: row.alias,
    nodeId: row.nodeId,
    groups: [],
    leased: true,
    bound: true,
    flagged: false,
    uptime7d: 0.99,
    ups24hMicros: 1_000_000,
    ups7dMicros: 3_000_000,
    ups30dMicros: 4_000_000,
    upsAllMicros: 5_500_000 + index,
    totalCount: 2,
  })));
  if (parsed.pathname.endsWith("/rpc/licenses_get_license_settings")) {
    const body = JSON.parse(options.body ?? "{}");
    return Response.json([{ licenseId: body.p_license_id ?? body.licenseId, leaseDefaultSharePercentage: 45, leaseDefaultDurationMonths: 12, leaseDefaultMinUptimePercentage: 60, marketplaceOn: true }]);
  }
  if (parsed.pathname.endsWith("/rpc/get_lease_id_by_license")) return Response.json({ startAt: "2026-09-01T00:00:00.000Z", endAt: "2027-09-01T00:00:00.000Z", leaseCode: "private-lease-code", sharePercentage: 45, minUptimePercentage: 60 });
  throw new Error(`unexpected upstream route: ${parsed.pathname}`);
}

describe("CCV early match integration route", () => {
  const env = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: origin,
    CCV_EARLY_MATCH_SERVICE_TOKEN: serviceToken,
    CCV_EARLY_MATCH_TENANT_IDS: `acct_${"a".repeat(32)}`,
  };
  const handler = createBffRequestHandler({ env, upstreamFetch: upstream });
  const call = (pathname, init = {}) => runNodeHandler(handler, new Request(`${origin}${pathname}`, init));

  it("requires the backend token and rejects browser-originated integration calls", async () => {
    const missing = await call("/api/integrations/ccv/early-match/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 2, accountId: `acct_${"a".repeat(32)}`, claims: [{ claimId, licenseId }] }),
    });
    assert.equal(missing.status, 401);
    assert.equal((await missing.json()).error.code, "CCV_EARLY_MATCH_AUTH_REQUIRED");

    const browser = await call("/api/integrations/ccv/early-match/verify", {
      method: "POST",
      headers: { origin, authorization: `Bearer ${serviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ version: 2, accountId: `acct_${"a".repeat(32)}`, claims: [{ claimId, licenseId }] }),
    });
    assert.equal(browser.status, 403);
    assert.equal((await browser.json()).error.code, "CCV_EARLY_MATCH_ORIGIN_INVALID");
  });

  it("refuses an expired or unconnected account instead of returning zero earnings", async () => {
    const accountId = `acct_${"b".repeat(32)}`;
    env.CCV_EARLY_MATCH_TENANT_IDS = accountId;
    const response = await call("/api/integrations/ccv/early-match/verify", {
      method: "POST",
      headers: { authorization: `Bearer ${serviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ version: 2, accountId, claims: [{ claimId, licenseId }] }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "CCV_EARLY_MATCH_CONNECTION_REQUIRED");
  });

  it("uses the owner-authorized account session and keeps unsupported semantics unknown", async () => {
    const challenge = await call("/api/auth/challenge", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ address: account.address, chainId: 1 }),
    });
    assert.equal(challenge.status, 200);
    const challengeBody = await challenge.json();
    const verified = await call("/api/auth/verify", {
      method: "POST",
      headers: { origin, "content-type": "application/json", cookie: challenge.headers.getSetCookie()[0].split(";")[0] },
      body: JSON.stringify({ message: challengeBody.message, signature: await account.signMessage({ message: challengeBody.message }) }),
    });
    assert.equal(verified.status, 200);
    const verifiedBody = await verified.json();
    assert.equal(typeof verifiedBody.accountId, "string");
    env.CCV_EARLY_MATCH_TENANT_IDS = verifiedBody.accountId;

    const response = await call("/api/integrations/ccv/early-match/verify", {
      method: "POST",
      headers: { authorization: `Bearer ${serviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ version: 2, accountId: verifiedBody.accountId, claims: [
        { claimId, licenseId },
        { claimId: `${claimId.slice(0, -1)}2`, visibleIdentifier: "ccv-ow…license" },
      ] }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json();
    assert.equal(body.contractVersion, 2);
    assert.equal(body.claims[0].outcome, "review_required");
    assert.equal(body.claims[0].license.ownershipCheck, "verified");
    assert.equal(body.claims[0].amount.valueMicros, "5500000");
    assert.equal(body.claims[0].amount.perspective, "unknown");
    assert.equal(body.claims[0].thresholdComparison, "unknown");
    assert.equal(body.claims[0].derivedUloMicros, null);
    assert.equal(body.claims[0].source.providerCapturedAt, null);
    assert.equal(body.claims[0].source.earningsThroughAt, null);
    assert.doesNotMatch(JSON.stringify(body), /server-held-provider-token|server-held-refresh-token|private-lease-code|accessToken|refreshToken/i);
    assert.equal(body.claims.length, 2);
    assert.equal(body.claims[1].outcome, "review_required");
    assert.equal(body.claims[1].license.canonicalId, licenseId);
    assert.equal(body.claims[1].license.matchMethod, "prefix_suffix_unique");
    assert.equal(body.claims[1].license.candidateCount, 1);
    assert.equal(body.claims[1].license.inventoryCoverage, "complete");
    assert.equal(body.claims[1].source.snapshotId, body.claims[0].source.snapshotId);
    assert.equal(body.claims[1].thresholdComparison, "unknown");

    const ambiguous = await call("/api/integrations/ccv/early-match/verify", {
      method: "POST",
      headers: { authorization: `Bearer ${serviceToken}`, "content-type": "application/json" },
      body: JSON.stringify({ version: 2, accountId: verifiedBody.accountId, claims: [{ claimId: `${claimId.slice(0, -1)}3`, visibleIdentifier: "ccv…-license" }] }),
    });
    assert.equal(ambiguous.status, 200, await ambiguous.clone().text());
    const ambiguousBody = await ambiguous.json();
    assert.equal(ambiguousBody.claims[0].outcome, "review_required");
    assert.equal(ambiguousBody.claims[0].license.canonicalId, null);
    assert.equal(ambiguousBody.claims[0].license.matchMethod, "unresolved");
    assert.equal(ambiguousBody.claims[0].license.candidateCount, 2);
    assert.equal(ambiguousBody.claims[0].amount, null);
    assert.equal(ambiguousBody.claims[0].thresholdComparison, "unknown");
  });
});
