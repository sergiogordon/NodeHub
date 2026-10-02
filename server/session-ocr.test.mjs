import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const bundle = await build({ entryPoints: [fileURLToPath(new URL("../src/lib/session.ts", import.meta.url))], bundle: true, write: false, platform: "node", format: "cjs" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { signIn, SignInError } = compiled.exports;

const ORIGIN = "http://localhost:3000";
const ORIGINAL_WALLET = `0x${"a".repeat(40)}`;
const OTHER_WALLET = `0x${"b".repeat(40)}`;
const WALLET = { status: "connected", address: ORIGINAL_WALLET, chainId: 1, message: null };

function siweMessage(address) {
  return [
    "unitynodes.io wants you to sign in with your Ethereum account:",
    address,
    "",
    "URI: https://unitynodes.io",
    "Version: 1",
    "Chain ID: 1",
    "Nonce: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "Issued At: 2026-09-14T00:00:00.000Z",
    `Sign in to NodeHub at ${ORIGIN} to view my Unetwork account.`,
    "",
    "Resources:",
    `- ${ORIGIN}/`,
  ].join("\n");
}

function installWallet({ accounts, chainIds }) {
  const calls = [];
  const provider = {
    request: async ({ method }) => {
      calls.push(method);
      if (method === "personal_sign") return `0x${"1".repeat(130)}`;
      if (method === "eth_accounts") return [accounts.shift()];
      if (method === "eth_chainId") return chainIds.shift() ?? "0x1";
      throw new Error(`unexpected wallet method ${method}`);
    },
  };
  globalThis.window = { ethereum: provider, location: { origin: ORIGIN } };
  return calls;
}

function installFetch(routes) {
  const calls = [];
  globalThis.fetch = async (path, init) => {
    calls.push(path);
    const handler = routes[path];
    if (!handler) throw new Error(`unexpected fetch ${path}`);
    return handler();
  };
  return calls;
}

const authRoutes = (logout) => ({
  "/api/auth/challenge": () => Response.json({ ok: true, message: siweMessage(ORIGINAL_WALLET) }),
  "/api/auth/verify": () => Response.json({ ok: true }),
  "/api/session": () => Response.json({ data: { authenticated: true, source: "unetwork", walletAddress: ORIGINAL_WALLET, chainId: 1 } }),
  "/api/auth/logout": logout,
});

test("wallet change fails closed when the live server session cannot be revoked", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  try {
    installWallet({ accounts: [ORIGINAL_WALLET, OTHER_WALLET], chainIds: ["0x1", "0x1"] });
    const fetches = installFetch(authRoutes(() => { throw new TypeError("fetch failed"); }));
    await assert.rejects(signIn(WALLET), error => error instanceof SignInError
      && error.code === "SESSION_REVOCATION_FAILED"
      && /could not confirm that the previous session ended/.test(error.message));
    assert.equal(fetches.filter(path => path === "/api/auth/logout").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test("wallet change reports the wallet error once revocation is confirmed", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  try {
    installWallet({ accounts: [ORIGINAL_WALLET, OTHER_WALLET], chainIds: ["0x1", "0x1"] });
    const fetches = installFetch(authRoutes(() => Response.json({ ok: true })));
    await assert.rejects(signIn(WALLET), error => error instanceof SignInError && error.code === "WALLET_CHANGED");
    assert.equal(fetches.filter(path => path === "/api/auth/logout").length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test("an unchanged wallet completes sign-in without attempting revocation", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  try {
    installWallet({ accounts: [ORIGINAL_WALLET, ORIGINAL_WALLET], chainIds: ["0x1", "0x1"] });
    const fetches = installFetch(authRoutes(() => Response.json({ ok: true })));
    const session = await signIn(WALLET);
    assert.equal(session.authenticated, true);
    assert.equal(session.walletAddress, ORIGINAL_WALLET);
    assert.deepEqual(fetches.filter(path => path === "/api/auth/logout"), []);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});
