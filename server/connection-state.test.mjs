import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionPresentation } from "../src/lib/connection-state.ts";

const input = { authenticated: false, walletReady: false, checking: false, busy: false };

test("wallet readiness never presents itself as authenticated account access", () => {
  const disconnected = connectionPresentation(input);
  assert.equal(disconnected.label, "Wallet not connected");
  const ready = connectionPresentation({ ...input, walletReady: true });
  assert.equal(ready.phase, "ready");
  assert.equal(ready.label, "Sign-in required");
  assert.equal(ready.walletReady, true);
  assert.notEqual(ready.dotClass, "bg-emerald-500");
});

test("one connection state covers checking, pending, verified and revoked access", () => {
  assert.equal(connectionPresentation({ ...input, checking: true }).label, "Checking connection…");
  assert.equal(connectionPresentation({ ...input, checking: true, busy: true }).label, "Signing in…");
  const verified = connectionPresentation({ ...input, authenticated: true });
  assert.equal(verified.label, "Signed in to Unetwork");
  assert.equal(verified.dotClass, "bg-emerald-500");
  assert.equal(connectionPresentation({ ...input, authenticated: true, demo: true }).label, "Demo session");
  assert.equal(connectionPresentation({ ...input, authenticated: true, busy: true }).label, "Signing out…");
  assert.equal(connectionPresentation({ ...input, authenticated: false, walletReady: true }).label, "Sign-in required");
});

test("a provider URL rejection becomes a blocked sign-in, not a wallet connection failure", () => {
  const state = connectionPresentation({ ...input, walletReady: true, errorCode: "UNETWORK_ORIGIN_NOT_ALLOWED" });
  assert.equal(state.label, "Sign-in blocked");
  assert.equal(state.walletReady, true);
  assert.equal(state.busy, false);
  assert.equal(connectionPresentation({ ...input, walletReady: true, errorCode: "PROVIDER_TIMEOUT" }).phase, "ready");
});

test("wallet provider failures remain distinct from a disconnected wallet", () => {
  const state = connectionPresentation({ ...input, walletError: true });
  assert.equal(state.phase, "wallet-error");
  assert.equal(state.label, "Wallet connection issue");
  assert.equal(state.dotClass, "bg-rose-500");
  assert.equal(connectionPresentation({ ...input, walletError: true, errorCode: "UNETWORK_ORIGIN_NOT_ALLOWED" }).phase, "blocked");
});
