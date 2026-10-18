import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createWalletSessions } from "./wallet-session.mjs";
import { createEncryptedFileWalletSessionStore } from "./wallet-session-store.mjs";
import { createEncryptedFileTenantDirectory } from "./tenant-directory.mjs";

test("a failed exchange cannot resurrect a consumed challenge after restart", async t => {
  const dir = mkdtempSync(join(tmpdir(), "nodehub-auth-restart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { filePath: join(dir, "sessions.enc"), encryptionKey: Buffer.alloc(32, 3) };
  const tenantOptions = { filePath: join(dir, "tenants.enc"), encryptionKey: Buffer.alloc(32, 5) };
  const origin = "https://nodehub.example";
  const wallet = privateKeyToAccount(generatePrivateKey());
  let calls = 0;
  const request = async () => { calls++; throw new Error("provider unavailable"); };
  const broker = () => createWalletSessions({ origins: [origin], request, store: createEncryptedFileWalletSessionStore(options), tenantDirectory: createEncryptedFileTenantDirectory(tenantOptions) });
  const first = broker();
  const challenge = await first.challenge({ origin, address: wallet.address, chainId: 1 });
  const input = { origin, message: challenge.message, signature: await wallet.signMessage({ message: challenge.message }), cookieHeader: challenge.setCookie.split(";")[0] };
  await assert.rejects(first.verify(input), /provider unavailable/);
  await assert.rejects(broker().verify(input), { code: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" });
  assert.equal(calls, 1);
  assert.match(challenge.setCookie, /^__Host-nodehub_challenge=/);
  assert.match(challenge.setCookie, /; Secure$/);
});

test("failed identity verification after token rotation stays revoked after restart", async t => {
  const dir = mkdtempSync(join(tmpdir(), "nodehub-refresh-restart-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { filePath: join(dir, "sessions.enc"), encryptionKey: Buffer.alloc(32, 4) };
  const tenantOptions = { filePath: join(dir, "tenants.enc"), encryptionKey: Buffer.alloc(32, 6) };
  const origin = "https://nodehub.example";
  const wallet = privateKeyToAccount(generatePrivateKey());
  let now = Date.now();
  let mismatch = false;
  const request = async path => {
    if (path.includes("grant_type")) return { access_token: "test-access", refresh_token: "test-refresh", token_type: "bearer", expires_in: 3600, user: { id: "owner" } };
    if (path.includes("logout")) return null;
    const sub = `web3:ethereum:${wallet.address.toLowerCase()}`;
    return { id: mismatch ? "foreign" : "owner", identities: [{ id: sub, provider: "web3", user_id: "owner", identity_data: { sub } }] };
  };
  const broker = () => createWalletSessions({ origins: [origin], request, now: () => now, store: createEncryptedFileWalletSessionStore(options), tenantDirectory: createEncryptedFileTenantDirectory({ ...tenantOptions, now: () => now }) });
  const first = broker();
  const challenge = await first.challenge({ origin, address: wallet.address, chainId: 1 });
  const verified = await first.verify({ origin, message: challenge.message, signature: await wallet.signMessage({ message: challenge.message }), cookieHeader: challenge.setCookie.split(";")[0] });
  const context = { origin, cookieHeader: verified.setCookies[0].split(";")[0] };
  now += 3550000;
  mismatch = true;
  await assert.rejects(first.requireSession(context), { code: "UPSTREAM_SUBJECT_MISMATCH" });
  assert.equal((await broker().session(context)).authenticated, false);
});
