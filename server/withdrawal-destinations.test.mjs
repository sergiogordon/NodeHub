import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createBffServer } from "./bff.mjs";
import { createWithdrawalDestinations, createUnavailableWithdrawalProvider } from "./withdrawal-destinations.mjs";
import { createD1DestinationRepository, createEncryptedDestinationStore, createMemoryDestinationRepository } from "./storage/withdrawal-destination-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";

const key = "7b".repeat(32); // Synthetic test key only.
const origin = "http://localhost:5173";
const bookPath = "/api/withdrawals/destinations";
const destination = { methodId: "synthetic-crypto", asset: "FIXTURE", network: "synthetic-chain", address: "fixture-public-alpha", memo: "fixture-tag" };
const provider = {
  capabilities: () => ({ source: "synthetic-fixture", state: "fixture", methods: [{ id: "synthetic-crypto", asset: "FIXTURE", network: "synthetic-chain" }] }),
  validateDestination: value => value.methodId === destination.methodId && value.asset === destination.asset && value.network === destination.network && /^fixture-public-[a-z]+$/.test(value.address) && value.memo === "fixture-tag",
};
const consent = { action: "opt-in", expectedRevision: 0, mutationId: "fixture-consent", consent: true };
const add = { action: "add", expectedRevision: 1, mutationId: "fixture-add-alpha", label: "My synthetic wallet", destination };
const makeStore = repository => createEncryptedDestinationStore({ repository, storageKey: key });
async function save(store, scope, command) {
  const ticket = store.stage(scope, command, async () => {});
  await store.flush(); if (ticket.error) throw ticket.error; return ticket.result;
}
function sqlFixture(t) {
  const db = createSqliteD1();
  t.after(() => db.close());
  db.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('tenant-a'), ('tenant-b')");
  db.exec(readFileSync(new URL("../docs/withdrawal-destination-schema.sql", import.meta.url), "utf8"));
  return { db, repository: createD1DestinationRepository({ db }) };
}

test("withdrawal HTTP fixture supports opt-in/add/rename/reuse and enforces auth, origin and disabled payouts", async t => {
  const store = makeStore(createMemoryDestinationRepository());
  let upstreamCalls = 0;
  const server = createBffServer({ env: {}, config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [origin] },
    withdrawalFixture: { store, provider }, upstreamFetch: async () => { upstreamCalls++; throw new Error("No provider access allowed"); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const http = (path, body, headers = {}, target = server) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port: target.address().port, path, method: body === undefined ? "GET" : "POST",
      headers: { host: "localhost:5173", origin, "content-type": "application/json", ...headers } }, res => {
      const chunks = []; res.on("data", chunk => chunks.push(chunk)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    }); req.on("error", reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const capabilities = await http("/api/withdrawals/capabilities");
  assert.equal(capabilities.body.data.source, "synthetic-fixture");
  assert.equal(capabilities.body.data.submitSupported, false); assert.equal(capabilities.body.data.quoteSupported, false);
  assert.equal((await http(bookPath, { ...add, expectedRevision: 0 })).body.error.code, "DESTINATION_OPT_IN_REQUIRED");
  assert.equal((await http(bookPath, consent)).body.data.optedIn, true);
  const saved = (await http(bookPath, add)).body.data;
  assert.equal(saved.entries.length, 1); assert.equal(saved.revision, 2);
  const rename = { action: "rename", expectedRevision: 2, mutationId: "fixture-rename-alpha", destinationId: saved.entries[0].id, label: "Reusable synthetic destination" };
  const renamed = (await http(bookPath, rename)).body.data;
  assert.deepEqual(renamed.entries[0].destination, destination);
  assert.equal(renamed.entries[0].label, rename.label);
  const reused = await http(bookPath);
  assert.deepEqual(reused.body.data, renamed); assert.match(reused.headers["cache-control"], /no-store/);
  assert.equal((await http(bookPath, { ...rename, tenantId: "foreign" })).body.error.code, "DESTINATION_REQUEST_INVALID");
  assert.equal((await http(bookPath, rename, { origin: "https://foreign.example" })).status, 403);
  assert.equal((await http(bookPath, rename, { origin: "" })).status, 403);
  assert.equal((await http(bookPath + "?subjectId=foreign")).status, 400);
  assert.equal((await http(bookPath, { ...add, expectedRevision: 3, mutationId: "fixture-wrong-network", destination: { ...destination, network: "unknown-network" } })).status, 400);
  assert.equal((await http("/api/withdrawals/submit", {})).body.error.code, "PAYOUT_MUTATIONS_DISABLED");
  assert.equal((await http("/api/withdrawals/quote", {})).body.error.code, "PAYOUT_MUTATIONS_DISABLED");
  const unavailable = createUnavailableWithdrawalProvider();
  assert.deepEqual(unavailable.capabilities().methods, []);
  assert.throws(() => unavailable.validateDestination(destination), { code: "PAYOUT_METHOD_UNVERIFIED" });
  const unsigned = createBffServer({ env: {}, config: { mode: "fixture", allowedOrigins: [origin] }, withdrawalFixture: { store, provider } });
  await new Promise(resolve => unsigned.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => unsigned.close(resolve)));
  assert.equal((await http(bookPath, undefined, {}, unsigned)).status, 401);
  assert.equal(upstreamCalls, 0);
});

test("destination SQL persistence encrypts labels/addresses and binds ciphertext to user, tenant and revision", async t => {
  const { db, repository } = sqlFixture(t);
  const owner = { tenantId: "tenant-a", subjectId: "subject-a" };
  const otherUser = { tenantId: "tenant-a", subjectId: "subject-b" };
  const otherTenant = { tenantId: "tenant-b", subjectId: "subject-a" };
  const store = makeStore(repository);
  await save(store, owner, consent); await save(store, owner, add);
  const fresh = makeStore(repository);
  assert.deepEqual((await fresh.load(owner)).entries[0].destination, destination);
  assert.equal((await fresh.load(otherUser)).entries.length, 0); assert.equal((await fresh.load(otherTenant)).entries.length, 0);
  const rows = await db.prepare("SELECT * FROM withdrawal_destination_books").all();
  assert.doesNotMatch(JSON.stringify(rows), /fixture-public-alpha|My synthetic wallet|fixture-tag/);
  const row = await repository.read(owner);
  await db.prepare("INSERT INTO withdrawal_destination_books VALUES (?, ?, ?, ?)").bind(otherUser.tenantId, otherUser.subjectId, row.revision, row.envelope).run();
  await assert.rejects(fresh.load(otherUser), { code: "DESTINATION_STORAGE_INVALID" });
  await db.prepare("INSERT INTO withdrawal_destination_books VALUES (?, ?, ?, ?)").bind(otherTenant.tenantId, otherTenant.subjectId, row.revision, row.envelope).run();
  await assert.rejects(fresh.load(otherTenant), { code: "DESTINATION_STORAGE_INVALID" });
  await db.prepare("UPDATE withdrawal_destination_books SET revision = revision + 1 WHERE tenant_id = ? AND subject_id = ?").bind(owner.tenantId, owner.subjectId).run();
  await assert.rejects(fresh.load(owner), { code: "DESTINATION_STORAGE_INVALID" });
});

test("destination writes reject stale owners/writers and reconcile same-command uncertain saves without overwriting", async t => {
  const { repository } = sqlFixture(t);
  const scope = { tenantId: "tenant-a", subjectId: "subject-a" };
  const first = makeStore(repository), second = makeStore(repository);
  await save(first, scope, consent); const book = await save(first, scope, add);
  const command = { action: "rename", expectedRevision: 2, mutationId: "fixture-concurrent-rename", destinationId: book.entries[0].id, label: "Winning name" };
  const a = first.stage(scope, command, async () => {});
  const b = second.stage(scope, { ...command, mutationId: "fixture-stale-rename", label: "Stale name" }, async () => {});
  await first.flush(); await second.flush(); assert.ok(a.result); assert.equal(b.error.code, "DESTINATION_REVISION_CONFLICT");
  const replay = await save(second, scope, command); assert.equal(replay.revision, 3); assert.equal(replay.entries[0].label, "Winning name");
  await assert.rejects(save(second, scope, { ...command, label: "Reused ID with different data" }), { code: "DESTINATION_MUTATION_REUSED" });
  let responseLost = true;
  const uncertain = makeStore({ read: repository.read, async compareAndSwap(...args) {
    const result = await repository.compareAndSwap(...args);
    if (responseLost) { responseLost = false; throw new Error("Synthetic lost response after durable commit"); } return result;
  } });
  const nextCommand = { ...command, expectedRevision: 3, mutationId: "fixture-uncertain-rename", label: "Committed once" };
  await assert.rejects(save(uncertain, scope, nextCommand), { code: "DESTINATION_SAVE_UNCONFIRMED" });
  assert.equal((await save(uncertain, scope, nextCommand)).revision, 4);
  const failed = makeStore({ read: repository.read, async compareAndSwap() { throw new Error("Synthetic write unavailable"); } });
  await assert.rejects(save(failed, scope, { ...nextCommand, expectedRevision: 4, mutationId: "fixture-failed-rename", label: "Never saved" }), { code: "DESTINATION_SAVE_UNCONFIRMED" });
  assert.equal((await first.load(scope)).entries[0].label, "Committed once");
  const session = { ...scope }; let active = session;
  const revoked = makeStore({ async read(owner) { const row = await repository.read(owner); active = null; return row; }, compareAndSwap: repository.compareAndSwap });
  const service = createWithdrawalDestinations({ sessions: { async requireSession() { return active; } }, store: revoked, provider });
  await assert.rejects(service.run({}, { ...nextCommand, expectedRevision: 4, mutationId: "fixture-revoked-rename", label: "Revoked session name" }), { code: "SIGN_IN_REQUIRED" });
  assert.equal((await first.load(scope)).revision, 4);
});
