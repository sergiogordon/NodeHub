import test from "node:test";
import assert from "node:assert/strict";
import { ALIAS_COMMAND_CONTRACT, createAliasCommands, normalizeAlias } from "./license-alias.mjs";
import { createLiveData } from "./live-data.mjs";
import { createBffServer } from "./bff.mjs";
import { request as httpRequest } from "node:http";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { previewAlias, confirmAlias, checkAlias } from "../src/lib/license-alias.ts";

const previewPath = "/api/licenses/alias/preview", confirmPath = "/api/licenses/alias/confirm";
const selection = { licenseId: "owned-license", page: 1, alias: "New alias" };
function harness({ liveAccepted = true } = {}) {
  const session = { walletAddress: "owned-wallet", subjectId: "owner", accessToken: "unit-token" };
  const state = { session, alias: "Old alias", writes: 0, reads: 0, clock: 0, readError: null, writeMode: "ok" };
  const commands = createAliasCommands({ now: () => state.clock, sessions: { requireSession: async () => {
    if (!state.session) throw Object.assign(new Error("Sign in"), { status: 401 });
    return state.session;
  } }, readOwnedLicense: async (_, target) => {
    state.reads++;
    if (state.readError) throw state.readError;
    assert.equal(target.licenseId, selection.licenseId);
    return { id: selection.licenseId, alias: state.alias };
  }, request: async (path, options) => {
    state.writes++;
    assert.equal(path, "/rest/v1/rpc/licenses_update_license_alias");
    assert.equal(options.accessToken, "unit-token");
    assert.deepEqual(options.body, { licenseId: selection.licenseId, alias: selection.alias });
    if (state.writeMode !== "no-change") state.alias = options.body.alias;
    if (state.writeMode === "lost-response") throw Error("network lost after commit");
    if (state.writeMode === "lost-session") state.session = null;
    return null;
  }, commandContract: { ...ALIAS_COMMAND_CONTRACT, liveAccepted } });
  return { state, run: (path, body) => commands.run(path, {}, body), preview: () => commands.run(previewPath, {}, selection) };
}
test("alias formatting reproduces the portal's 24-character trim behavior", () => {
  assert.equal(normalizeAlias("  Phone  "), "Phone"); assert.equal(normalizeAlias("  "), "");
  assert.equal(normalizeAlias("a".repeat(24)).length, 24);
  for (const value of ["a".repeat(25), null, 123, "a\nb", "a\u0000b"]) assert.throws(() => normalizeAlias(value));
});
test("alias changes require a separate preview and one-use confirmation with verified readback", async () => {
  const h = harness(); const preview = await h.preview();
  assert.equal(h.state.writes, 0); assert.equal(preview.before, "Old alias"); assert.equal(preview.after, "New alias");
  assert.doesNotMatch(JSON.stringify(preview), /unit-token|owned-wallet|subjectId/);
  const saved = await h.run(confirmPath, { confirmationId: preview.confirmationId });
  assert.equal(saved.state, "verified"); assert.equal(saved.alias, "New alias"); assert.equal(h.state.writes, 1); assert.equal(h.state.reads, 3);
  await assert.rejects(h.run(confirmPath, { confirmationId: preview.confirmationId }), { code: "ALIAS_CONFIRMATION_INVALID" });
  assert.equal(h.state.writes, 1);
});
test("live alias confirmation stays fail-closed until the command contract is accepted", async () => {
  const h = harness({ liveAccepted: false }); const preview = await h.preview();
  await assert.rejects(h.run(confirmPath, { confirmationId: preview.confirmationId }), { code: "LIVE_MUTATION_NOT_ACCEPTED" });
  assert.equal(h.state.writes, 0);
});
test("expired, cross-session, replaced and changed-record confirmations never write", async () => {
  for (const kind of ["expired", "session", "replaced", "record", "owner"]) {
    const h = harness(); const p = await h.preview();
    if (kind === "expired") h.state.clock = 120001;
    if (kind === "session") h.state.session = { ...h.state.session };
    if (kind === "replaced") await h.preview();
    if (kind === "record") h.state.alias = "Changed elsewhere";
    if (kind === "owner") h.state.readError = Object.assign(Error("Owner changed"), { status: 403 });
    await assert.rejects(h.run(confirmPath, { confirmationId: p.confirmationId }));
    assert.equal(h.state.writes, 0, kind);
  }
});
test("alias commands reject malformed requests, subject injection and missing sessions", async () => {
  const h = harness();
  for (const body of [{ ...selection, owner: "foreign" }, { ...selection, page: 0 }, { ...selection, page: 5002 }, { ...selection, alias: null }, { ...selection, licenseId: "../other" }]) await assert.rejects(h.run(previewPath, body));
  assert.equal(h.state.reads, 0); assert.equal(h.state.writes, 0);
  h.state.session = null;
  await assert.rejects(h.preview(), { status: 401 });
});
test("readback distinguishes committed-but-lost responses from no-op successes", async () => {
  for (const [mode, expected] of [["lost-response", "verified"], ["no-change", "unconfirmed"], ["lost-session", "unconfirmed"]]) {
    const h = harness(); h.state.writeMode = mode;
    const preview = await h.preview();
    const result = await h.run(confirmPath, { confirmationId: preview.confirmationId });
    assert.equal(result.state, expected, mode); assert.equal(h.state.writes, 1);
  }
});
test("alias previews are bounded and unchanged names never become writes", async () => {
  const h = harness(); h.state.alias = selection.alias;
  await assert.rejects(h.preview(), { code: "ALIAS_UNCHANGED" });
  h.state.alias = "Before";
  for (let i = 0; i < 14; i++) await h.preview();
  await assert.rejects(h.preview(), { code: "ALIAS_RATE_LIMITED" });
  assert.equal(h.state.writes, 0);
});
test("owned-license reader rejects missing owners, moved rows, and foreign wallets", async () => {
  const session = { walletAddress: "owned-wallet", accessToken: "unit-token" };
  const member = { id: selection.licenseId, alias: "Before", isBound: true, isLeased: false, attested: null };
  let rows = [{ id: member.id, alias: "Before", ownerWalletAddress: session.walletAddress }];
  const data = createLiveData({ sessions: {}, request: async (path, options) => {
    assert.equal(options.accessToken, session.accessToken);
    if (path.endsWith("licenses_get_all_ids")) return [member];
    assert.ok(path.endsWith("licenses_get_licenses"));
    assert.equal(options.body.role, "uno"); return rows;
  } });
  assert.deepEqual(await data.readOwnedLicense(session, selection), { id: member.id, alias: "Before" });
  for (const list of [[{ id: member.id }], [{ id: "other", ownerWalletAddress: session.walletAddress }], [{ id: member.id, ownerWalletAddress: "other-wallet" }], [rows[0], rows[0]]]) {
    rows = list; await assert.rejects(data.readOwnedLicense(session, selection));
  }
});
test("browser alias client only posts same-origin commands and never retries confirmation", async () => {
  const calls = [];
  const fetcher = async (path, init) => {
    calls.push({ path, init });
    const data = path.endsWith("preview") ? { confirmationId: "a".repeat(43), licenseId: "id", before: "Before", after: "Alias", expiresAt: new Date().toISOString(), liveAccepted: true } : { state: path.endsWith("status") ? "current" : "verified", licenseId: "id", alias: "Alias", checkedAt: new Date().toISOString() };
    return Response.json({ version: 1, ok: true, ...data });
  };
  await previewAlias("id", 2, "Alias", undefined, fetcher);
  await confirmAlias("one-use", undefined, fetcher);
  await checkAlias("id", 2, undefined, fetcher);
  assert.deepEqual(calls.map(c => c.path), [previewPath, confirmPath, "/api/licenses/alias/status"]);
  assert.deepEqual(JSON.parse(calls[1].init.body), { confirmationId: "one-use" });
  for (const call of calls) { assert.equal(call.init.credentials, "same-origin"); assert.equal(call.init.method, "POST"); assert.equal(call.init.headers.authorization, undefined); }
  let tries = 0;
  await assert.rejects(confirmAlias("id", undefined, async () => { tries++; throw Error("network"); })); assert.equal(tries, 1);
  await assert.rejects(previewAlias("id", 1, "Alias", undefined, async () => Response.json({ version: 1, ok: true, licenseId: "other" })));
  await assert.rejects(confirmAlias("id", undefined, async () => Response.json({ version: 1, ok: true, state: "verified" })));
});

test("alias HTTP flow enforces origin, auth and fail-closed live mutation gating", async t => {
  const wallet = privateKeyToAccount(generatePrivateKey()), origin = "http://localhost:5173";
  let alias = "Before", writes = 0;
  const member = { id: "owned-license", alias, isBound: true, isLeased: false, attested: null };
  const server = createBffServer({ config: { mode: "live", allowedOrigins: [origin] }, upstreamFetch: async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/token")) return Response.json({ access_token: "unit-access", refresh_token: "unit-refresh", expires_in: 3600, token_type: "bearer", user: { id: "unit-user" } });
    if (path.endsWith("/user")) { const sub = "web3:ethereum:" + wallet.address.toLowerCase(); return Response.json({ id: "unit-user", identities: [{ id: sub, user_id: "unit-user", provider: "web3", identity_data: { sub } }] }); }
    assert.equal(options.headers.authorization, "Bearer unit-access");
    if (path.endsWith("licenses_get_all_ids")) return Response.json([member]);
    if (path.endsWith("licenses_get_licenses")) return Response.json([{ id: member.id, alias, ownerWalletAddress: wallet.address }]);
    assert.ok(path.endsWith("licenses_update_license_alias")); writes++; alias = JSON.parse(options.body).alias; return Response.json(null);
  } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  let cookies = "";
  const http = (path, body, headers = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port: server.address().port, path, method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json", cookie: cookies, ...headers } }, res => {
      const chunks = []; res.on("data", chunk => chunks.push(chunk)); res.on("end", () => {
        if (res.headers["set-cookie"]) cookies = res.headers["set-cookie"].map(c => c.split(";")[0]).join("; ");
        resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
      });
    }); req.on("error", reject); req.end(JSON.stringify(body));
  });
  assert.equal((await http(previewPath, selection)).status, 401);
  assert.equal((await http(previewPath, selection, { origin: "https://foreign.example" })).status, 403);
  assert.equal(writes, 0);
  const c = await http("/api/auth/challenge", { address: wallet.address, chainId: 1 });
  assert.equal((await http("/api/auth/verify", { message: c.body.message, signature: await wallet.signMessage({ message: c.body.message }) })).status, 200);
  const p = await http(previewPath, selection); assert.equal(p.status, 200); assert.equal(writes, 0);
  const saved = await http(confirmPath, { confirmationId: p.body.confirmationId });
  assert.equal(saved.status, 503); assert.equal(saved.body.error.code, "LIVE_MUTATION_NOT_ACCEPTED");
  assert.equal(writes, 0); assert.equal(alias, "Before");
});
