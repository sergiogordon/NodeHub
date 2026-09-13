import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { configFromEnv, createBffServer } from "./bff.mjs";
import {
  LOCAL_AUTH_CHALLENGE_TTL_MS,
  LOCAL_AUTH_CLOCK_SKEW_MS,
  createLocalAuthBroker,
} from "./local-auth.mjs";

const ORIGIN = "http://localhost:5173";
const ACCOUNT = privateKeyToAccount(`0x${"11".repeat(32)}`);
const OTHER_ACCOUNT = privateKeyToAccount(`0x${"22".repeat(32)}`);

describe("local wallet authentication smoke test", () => {
  it("binds a one-time SIWE-shaped challenge to the local origin and signer", async () => {
    let currentTime = Date.parse("2026-09-12T12:00:00.000Z");
    const broker = createLocalAuthBroker({ allowedOrigins: [ORIGIN], now: () => currentTime });
    const challenge = broker.challenge({ origin: ORIGIN, address: ACCOUNT.address, chainId: 1 });

    assert.equal(challenge.domain, "localhost:5173");
    assert.equal(challenge.uri, ORIGIN);
    assert.match(challenge.message, /Nonce: [a-f0-9]{32}/);
    const signature = await ACCOUNT.signMessage({ message: challenge.message });
    const verified = await broker.verify({ origin: ORIGIN, message: challenge.message, signature });

    assert.equal(verified.authenticated, true);
    assert.equal(verified.subjectBound, true);
    assert.equal(verified.chainId, 1);
    const cookie = verified.setCookie.split(";", 1)[0];
    assert.deepEqual(broker.session({ origin: ORIGIN, cookieHeader: cookie }), {
      authenticated: true,
      chainId: 1,
      expiresAt: "2026-09-12T13:00:00.000Z",
      subjectBound: true,
    });

    await assert.rejects(
      () => broker.verify({ origin: ORIGIN, message: challenge.message, signature }),
      { code: "LOCAL_AUTH_NONCE_USED" },
    );
  });

  it("rejects a domain or URI substitution before signature recovery", async () => {
    const broker = createLocalAuthBroker({ allowedOrigins: [ORIGIN] });
    const challenge = broker.challenge({ origin: ORIGIN, address: ACCOUNT.address, chainId: 1 });
    const tamperedMessage = challenge.message.replace(`URI: ${ORIGIN}`, "URI: http://127.0.0.1:5173");
    const signature = await ACCOUNT.signMessage({ message: tamperedMessage });

    await assert.rejects(
      () => broker.verify({ origin: ORIGIN, message: tamperedMessage, signature }),
      { code: "LOCAL_AUTH_DOMAIN_URI_MISMATCH" },
    );
  });

  it("rejects a signature from a different wallet and an expired challenge", async () => {
    let currentTime = Date.parse("2026-09-12T12:00:00.000Z");
    const broker = createLocalAuthBroker({ allowedOrigins: [ORIGIN], now: () => currentTime });
    const challenge = broker.challenge({ origin: ORIGIN, address: ACCOUNT.address, chainId: 1 });
    const wrongSignature = await OTHER_ACCOUNT.signMessage({ message: challenge.message });

    await assert.rejects(
      () => broker.verify({ origin: ORIGIN, message: challenge.message, signature: wrongSignature }),
      { code: "LOCAL_AUTH_SUBJECT_MISMATCH" },
    );

    const expiredChallenge = broker.challenge({ origin: ORIGIN, address: ACCOUNT.address, chainId: 1 });
    currentTime += LOCAL_AUTH_CHALLENGE_TTL_MS + LOCAL_AUTH_CLOCK_SKEW_MS + 1;
    const expiredSignature = await ACCOUNT.signMessage({ message: expiredChallenge.message });
    await assert.rejects(
      () => broker.verify({ origin: ORIGIN, message: expiredChallenge.message, signature: expiredSignature }),
      { code: "LOCAL_AUTH_NONCE_INVALID" },
    );
  });
});

describe("local auth BFF route", () => {
  let server;
  let baseUrl;

  before(async () => {
    server = createBffServer({
      config: { mode: "disabled", localAuthEnabled: true, allowedOrigins: [ORIGIN] },
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("issues and verifies a local challenge without enabling upstream reads", async () => {
    const challengeResponse = await fetch(`${baseUrl}/api/dev-auth/challenge`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ address: ACCOUNT.address, chainId: 1 }),
    });
    const challengeBody = await challengeResponse.json();
    assert.equal(challengeResponse.status, 200);
    assert.equal(challengeBody.ok, true);

    const signature = await ACCOUNT.signMessage({ message: challengeBody.challenge.message });
    const verifyResponse = await fetch(`${baseUrl}/api/dev-auth/verify`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ message: challengeBody.challenge.message, signature }),
    });
    const verifyBody = await verifyResponse.json();
    assert.equal(verifyResponse.status, 200);
    assert.equal(verifyBody.authenticated, true);
    assert.equal(verifyBody.subjectBound, true);
    const setCookie = verifyResponse.headers.get("set-cookie");
    assert.match(setCookie, /^uno_local_session=/);

    const sessionResponse = await fetch(`${baseUrl}/api/dev-auth/session`, {
      headers: { origin: ORIGIN, cookie: setCookie.split(";", 1)[0] },
    });
    const sessionBody = await sessionResponse.json();
    assert.equal(sessionResponse.status, 200);
    assert.equal(sessionBody.authenticated, true);
    assert.equal(sessionBody.subjectBound, true);
  });

  it("keeps the route disabled unless the explicit local-auth flag is enabled", async () => {
    const config = configFromEnv({ NODE_ENV: "development", BFF_LOCAL_AUTH: "1", UNETWORK_ALLOWED_ORIGINS: ORIGIN });
    assert.equal(config.localAuthEnabled, true);
    const productionConfig = configFromEnv({ NODE_ENV: "production", BFF_LOCAL_AUTH: "1", UNETWORK_ALLOWED_ORIGINS: ORIGIN });
    assert.equal(productionConfig.localAuthEnabled, false);
  });
});
