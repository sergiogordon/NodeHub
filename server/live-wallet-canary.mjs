// Explicit opt-in: creates an unfunded, memory-only wallet and a real upstream
// auth account. Never logs or persists the key, signature, tokens or cookies.
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

if (process.env.NODEHUB_LIVE_WALLET_TEST !== "1") throw Error("Set NODEHUB_LIVE_WALLET_TEST=1 to authorize the live test-wallet canary.");
const origin = "http://localhost:5173";
const wallet = privateKeyToAccount(generatePrivateKey());
let cookies = "";
const request = async (path, payload) => {
  const response = await fetch(origin + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { origin, "content-type": "application/json", ...(cookies ? { cookie: cookies } : {}) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: "error", signal: AbortSignal.timeout(30000),
  });
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length) cookies = setCookies.map(c => c.split(";")[0]).join("; ");
  return { status: response.status, body: await response.json() };
};
const emit = value => console.log(JSON.stringify(value));
try {
  const challenge = await request("/api/auth/challenge", { address: wallet.address, chainId: 1 });
  assert.equal(challenge.status, 200, "challenge failed");
  const signature = await wallet.signMessage({ message: challenge.body.message });
  const verified = await request("/api/auth/verify", { message: challenge.body.message, signature });
  emit({ check: "sign-in", status: verified.status, authenticated: verified.body.authenticated, error: verified.body.error?.code });
  assert.equal(verified.status, 200, "real provider authentication failed");
  const session = await request("/api/session");
  assert.equal(session.body.data?.authenticated, true);
  assert.equal(session.body.data.walletAddress.toLowerCase(), wallet.address.toLowerCase());
  emit({ check: "session", walletMatched: true, providerTokensInBrowserResponse: /access_token|refresh_token/.test(JSON.stringify(verified.body)) });
  const replay = await request("/api/auth/verify", { message: challenge.body.message, signature });
  assert.equal(replay.status, 400);
  emit({ check: "NodeHub-replay", rejected: true });
  for (const path of ["/api/dashboard/summary", "/api/statistics", "/api/licenses", "/api/bridge", "/api/account/status", "/api/rewards/withdrawals", "/api/rewards/allocations"]) {
    const result = await request(path);
    emit({ check: path, status: result.status, state: result.body.state, sources: result.body.sources, error: result.body.error?.code });
    assert.equal(result.status, 200, path);
    assert.equal(result.body.state, "ok", path + " contains unavailable sources");
    assert.equal(result.body.data?.source, "upstream", path);
  }
  const foreign = await request("/api/licenses/history?licenseId=not-owned&days=30");
  const earning = await request("/api/statistics/earning-licenses");
  assert.equal(earning.status, 200);
  assert.equal(earning.body.data.coverage, "complete");
  assert.equal(earning.body.data.totalLicenses, 0);
  assert.equal(earning.body.data.last24h, 0);
  emit({ check: "earning-license-counts", status: earning.status, emptyAccountVerified: true });
  assert.equal(foreign.status, 404);
  emit({ check: "unowned-license", rejected: true });
  const selector = await request("/api/licenses?owner=another-wallet");
  assert.equal(selector.status, 400);
  emit({ check: "owner-substitution", rejected: true });
} finally {
  const result = await request("/api/auth/logout", {});
  emit({ check: "logout", status: result.status, upstreamRevoked: result.body.upstreamRevoked });
  const session = await request("/api/session");
  assert.equal(session.body.data?.authenticated, false);
}
