import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  issueLeaseCode,
  LICENSE_PASS_CREATE_LEASE_COMMAND,
  LICENSE_PASS_LEASE_READ_COMMAND,
  LICENSE_PASS_SETTINGS_COMMAND,
} from "./license-pass-provider.mjs";
import { ProviderError } from "./provider-http.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/license-code-provider.redacted.json", import.meta.url), "utf8"));
const NOW = () => Date.parse("2026-09-17T22:00:00.000Z");
const OWNER = "0xFixtureOwner";
const ROW = Object.freeze({
  id: "fixture-license-001",
  ownerWalletAddress: OWNER,
  isLeased: false,
  isBound: false,
});
const SELECTION = Object.freeze({
  licenseId: ROW.id,
  sharePercentage: 50,
  durationMonths: 12,
  minUptimePercentage: 55,
  marketplaceOn: true,
});
const ENABLED_SETTINGS = Object.freeze({ ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true });
const ENABLED_CREATE = Object.freeze({ ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true });

function options(overrides = {}) {
  return {
    enabled: true,
    session: { accessToken: "test-access-token", walletAddress: OWNER },
    ownerWalletAddress: OWNER,
    row: ROW,
    selection: SELECTION,
    settingsCommand: ENABLED_SETTINGS,
    command: ENABLED_CREATE,
    now: NOW,
    ...overrides,
  };
}

test("the redacted fixture keeps the real request order and a fake code only", () => {
  assert.deepEqual(fixture.requests.map(request => request.path), [
    LICENSE_PASS_SETTINGS_COMMAND.path,
    LICENSE_PASS_CREATE_LEASE_COMMAND.path,
  ]);
  assert.equal(fixture.readback.path, LICENSE_PASS_LEASE_READ_COMMAND.path);
  assert.equal(fixture.readback.requestBody.licenseid, ROW.id);
  assert.equal(fixture.readback.responseBody.leaseCode, "TEST-LEASE-CODE-001");
  assert.doesNotMatch(JSON.stringify(fixture), /sb_publishable|Bearer |cookie|signature/i);
});

test("the adapter fails closed before a provider call until both gates are open", async () => {
  const calls = [];
  await assert.rejects(
    issueLeaseCode({ ...options({ enabled: false }), request: async () => calls.push("request"), readback: async () => calls.push("readback") }),
    { code: "LIVE_MUTATION_NOT_ACCEPTED", status: 503 },
  );
  assert.deepEqual(calls, []);
});

test("the adapter rejects missing ownership and ineligible state before settings", async () => {
  const calls = [];
  const request = async () => calls.push("request");
  const readback = async () => calls.push("readback");
  await assert.rejects(issueLeaseCode(options({ row: { ...ROW, ownerWalletAddress: undefined }, request, readback })), { code: "LICENSE_PASS_OWNER_UNVERIFIED" });
  await assert.rejects(issueLeaseCode(options({ row: { ...ROW, isLeased: true }, request, readback })), { code: "LICENSE_PASS_TARGET_NOT_ELIGIBLE" });
  await assert.rejects(issueLeaseCode(options({ row: { ...ROW, isLeased: undefined }, request, readback })), { code: "LICENSE_PASS_TARGET_NOT_ELIGIBLE" });
  await assert.rejects(issueLeaseCode(options({ row: { ...ROW, flagged: true }, request, readback })), { code: "LICENSE_PASS_TARGET_NOT_ELIGIBLE" });
  assert.deepEqual(calls, []);
});

test("the verified sequence saves settings, creates once, then reads the selected license", async () => {
  const calls = [];
  const result = await issueLeaseCode(options({
    request: async (path, request) => calls.push({ kind: "write", path, body: request.body }),
    readback: async (args) => {
      calls.push({ kind: "readback", path: args.command.path, body: args.body });
      return fixture.readback.responseBody;
    },
  }));

  assert.deepEqual(result, {
    licenseId: ROW.id,
    code: "TEST-LEASE-CODE-001",
    startAt: "2026-09-17T00:00:00.000Z",
    endAt: "2027-09-17T00:00:00.000Z",
    sharePercentage: 50,
    minUptimePercentage: 55,
    issuedAt: "2026-09-17T22:00:00.000Z",
  });
  assert.deepEqual(calls, [
    {
      kind: "write",
      path: LICENSE_PASS_SETTINGS_COMMAND.path,
      body: fixture.requests[0].body,
    },
    {
      kind: "write",
      path: LICENSE_PASS_CREATE_LEASE_COMMAND.path,
      body: fixture.requests[1].body,
    },
    {
      kind: "readback",
      path: LICENSE_PASS_LEASE_READ_COMMAND.path,
      body: { licenseid: ROW.id },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(calls), /TEST-LEASE-CODE-001/);
});

test('issued provider timestamps are canonical before reaching durable storage', async () => {
  const result = await issueLeaseCode(options({ request: async () => {}, readback: async () => ({ ...fixture.readback.responseBody, startAt: '2026-09-17T02:00:00+02:00', endAt: '2027-09-17T00:00:00Z' }) }));
  assert.equal(result.startAt, '2026-09-17T00:00:00.000Z');
  assert.equal(result.endAt, '2027-09-17T00:00:00.000Z');
});

test("propagateCreateClientErrors surfaces provider HTTP 400 without a readback retry", async () => {
  const calls = [];
  await assert.rejects(issueLeaseCode(options({
    propagateCreateClientErrors: true,
    request: async (path) => {
      calls.push(path);
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) throw new ProviderError("PROVIDER_HTTP_400", 502);
    },
    readback: async () => {
      calls.push("readback");
      return fixture.readback.responseBody;
    },
  })), { code: "PROVIDER_HTTP_400" });
  assert.deepEqual(calls, [LICENSE_PASS_SETTINGS_COMMAND.path, LICENSE_PASS_CREATE_LEASE_COMMAND.path]);
});

test("a lost create response is resolved by one readback and never retried", async () => {
  const calls = [];
  const result = await issueLeaseCode(options({
    request: async (path) => {
      calls.push(path);
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) throw new Error("ambiguous transport");
    },
    readback: async () => {
      calls.push("readback");
      return fixture.readback.responseBody;
    },
  }));
  assert.equal(result.code, "TEST-LEASE-CODE-001");
  assert.deepEqual(calls, [
    LICENSE_PASS_SETTINGS_COMMAND.path,
    LICENSE_PASS_CREATE_LEASE_COMMAND.path,
    "readback",
  ]);
});

test("a settings failure aborts before create and never exposes provider text", async () => {
  const calls = [];
  await assert.rejects(issueLeaseCode(options({
    request: async path => {
      calls.push(path);
      throw new Error("provider returned TEST-LEASE-CODE-001");
    },
    readback: async () => {
      calls.push("readback");
      return fixture.readback.responseBody;
    },
  })), error => {
    assert.equal(error.code, "LEASE_CODE_SETTINGS_WRITE_FAILED");
    assert.doesNotMatch(error.message, /TEST-LEASE-CODE-001/);
    return true;
  });
  assert.deepEqual(calls, [LICENSE_PASS_SETTINGS_COMMAND.path]);
});

test("an unavailable readback is an unconfirmed failure with no retry", async () => {
  const calls = [];
  await assert.rejects(issueLeaseCode(options({
    request: async path => calls.push(path),
    readback: async () => {
      calls.push("readback");
      throw new Error("provider body contained TEST-LEASE-CODE-001");
    },
  })), error => {
    assert.equal(error.code, "LEASE_CODE_READBACK_FAILED");
    assert.doesNotMatch(error.message, /TEST-LEASE-CODE-001/);
    return true;
  });
  assert.deepEqual(calls, [
    LICENSE_PASS_SETTINGS_COMMAND.path,
    LICENSE_PASS_CREATE_LEASE_COMMAND.path,
    "readback",
  ]);
});

test("issuance writes and the code read use the longer issuance timeout", async () => {
  const timeouts = [];
  await issueLeaseCode(options({
    request: async (_path, request) => timeouts.push(request.timeoutMs),
    readback: async (args) => {
      timeouts.push(args.timeoutMs);
      return fixture.readback.responseBody;
    },
  }));
  assert.deepEqual(timeouts, [20_000, 20_000, 20_000]);
});

test("a null lease read is a confirmed absence and a thrown read keeps the provider code", async () => {
  await assert.rejects(issueLeaseCode(options({
    request: async () => {},
    readback: async () => null,
  })), { code: "LEASE_CODE_NOT_PRESENT", status: 409 });

  await assert.rejects(issueLeaseCode(options({
    request: async (path) => {
      if (path === LICENSE_PASS_CREATE_LEASE_COMMAND.path) throw Object.assign(new Error("secret-lease-body"), { code: "PROVIDER_TIMEOUT" });
    },
    readback: async () => { throw Object.assign(new Error("secret-lease-body"), { code: "PROVIDER_TIMEOUT" }); },
  })), (error) => {
    assert.equal(error.code, "LEASE_CODE_GENERATION_UNCONFIRMED");
    assert.equal(error.providerCode, "PROVIDER_TIMEOUT");
    assert.equal(String(error.message).includes("secret-lease-body"), false);
    return true;
  });
});

test("readback terms and code shape are validated without logging the code", async () => {
  await assert.rejects(issueLeaseCode(options({
    request: async () => {},
    readback: async () => ({ ...fixture.readback.responseBody, sharePercentage: 45 }),
  })), { code: "LEASE_CODE_READBACK_MISMATCH" });
  await assert.rejects(issueLeaseCode(options({
    request: async () => {},
    readback: async () => ({ ...fixture.readback.responseBody, leaseCode: "bad\ncode" }),
  })), { code: "LEASE_CODE_READBACK_INVALID" });
});

test("hardening refuses an existing lease before writes and reports an uncertain null", async () => {
  let writes = 0;
  await assert.rejects(issueLeaseCode(options({
    createHardening: true,
    request: async () => { writes++; },
    readback: async () => ({ leaseCode: "FAKE-EXISTING-CODE" }),
  })), { code: "LICENSE_PASS_PRECREATE_GUARD_FAILED" });
  assert.equal(writes, 0);
  let reads = 0;
  await assert.rejects(issueLeaseCode(options({
    createHardening: true,
    request: async () => { if (++writes === 2) throw new ProviderError("PROVIDER_TIMEOUT", 504); },
    readback: async () => { reads++; return null; },
  })), { code: "LEASE_CODE_UNCONFIRMED_ABSENT", createOutcome: "unknown" });
  assert.equal(writes, 2);
  assert.equal(reads, 2);
});

test("hardening refuses client errors without reading a foreign lease and records the settings write", async () => {
  let reads = 0;
  const messages = [];
  const original = console.error;
  console.error = message => messages.push(message);
  try {
    await assert.rejects(issueLeaseCode(options({ createHardening: true,
      request: async path => { if (path === ENABLED_CREATE.path) throw new ProviderError("PROVIDER_HTTP_409", 502); },
      readback: async () => ++reads === 1 ? null : fixture.readback.responseBody,
    })), { code: "PROVIDER_HTTP_409", createOutcome: "refused" });
  } finally { console.error = original; }
  assert.equal(reads, 1);
  assert.ok(messages.some(message => JSON.parse(message).event === "SETTINGS_WRITTEN_CREATE_REFUSED"));
});

test("hardening attributes a fresh lease, stores only hashed create identity and rejects an old start", async () => {
  const startAt = new Date(NOW()).toISOString();
  const endAt = "2027-09-17T22:00:00.000Z";
  const lease = { ...fixture.readback.responseBody, startAt, endAt };
  let facts;
  const run = readLease => issueLeaseCode(options({ createHardening: true,
    request: async path => path === ENABLED_CREATE.path ? { id: "FAKE-ID", startAt, endAt } : null,
    readback: async () => readLease(), onCreateFacts: async value => { facts = value; },
  }));
  let reads = 0;
  const result = await run(() => ++reads === 1 ? null : lease);
  assert.equal(result.createOutcome, "ok");
  assert.match(facts.createLeaseIdHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(facts).includes("FAKE-ID"), false);
  assert.equal(facts.createStartAt, startAt);
  reads = 0;
  await assert.rejects(run(() => ++reads === 1 ? null : { ...lease, startAt: "2026-09-01T00:00:00.000Z", endAt: "2027-09-01T00:00:00.000Z" }), { code: "LEASE_CODE_READBACK_MISMATCH" });
  await assert.rejects(issueLeaseCode(options({ createHardening: true, row: { ...ROW, leaseState: "awaiting_claim" }, request: async () => {}, readback: async () => null })), { code: "LICENSE_PASS_TARGET_NOT_ELIGIBLE" });
});

test("hardening treats rate limits and non-JSON-null readbacks as uncertain", async () => {
  let reads = 0;
  await assert.rejects(issueLeaseCode(options({ createHardening: true, propagateCreateClientErrors: true,
    request: async path => { if (path === ENABLED_CREATE.path) throw new ProviderError("PROVIDER_HTTP_429", 429); },
    readback: async () => { reads++; return null; },
  })), { code: "LEASE_CODE_UNCONFIRMED_ABSENT", createOutcome: "unknown" });
  assert.equal(reads, 2);
  reads = 0;
  await assert.rejects(issueLeaseCode(options({ createHardening: true,
    request: async () => {}, readback: async () => ++reads === 1 ? null : undefined,
  })), { code: "LEASE_CODE_READBACK_FAILED" });
});
