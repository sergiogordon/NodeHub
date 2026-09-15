import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { createProductionRequestHandler, createProductionServer } from "./production.mjs";

function fakeResponse() {
  const state = { status: null, headers: {}, chunks: [], ended: false, destroyed: false, headersSent: false };
  return {
    state,
    get headersSent() { return state.headersSent; },
    setHeader(name, value) { state.headers[name] = value; },
    writeHead(status, headers) { state.status = status; if (headers) Object.assign(state.headers, headers); state.headersSent = true; },
    write(chunk) { state.chunks.push(String(chunk)); },
    end(chunk) { if (chunk !== undefined) state.chunks.push(String(chunk)); state.ended = true; },
    destroy() { state.destroyed = true; },
  };
}

test("hosted server destroys a partial response instead of appending a JSON error", async () => {
  const failures = [];
  const handler = createProductionRequestHandler({
    host: "nodehub.example",
    log: line => failures.push(line),
    site: async () => { throw new Error("unexpected site call"); },
    api: async (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"partial":true');
      throw new Error("failed after headers were sent");
    },
  });
  const response = fakeResponse();
  handler({ url: "/api/session", headers: { host: "nodehub.example" } }, response);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(response.state.status, 200);
  assert.equal(response.state.destroyed, true);
  assert.equal(response.state.ended, false);
  assert.deepEqual(response.state.chunks, ['{"partial":true']);
  assert.deepEqual(failures, ['{"event":"request_failed"}']);
});

test("hosted server answers a failure before headers with a JSON error", async () => {
  const failures = [];
  const handler = createProductionRequestHandler({
    host: "nodehub.example",
    log: line => failures.push(line),
    site: async () => { throw new Error("unexpected site call"); },
    api: async () => { throw new Error("failed before headers were sent"); },
  });
  const response = fakeResponse();
  handler({ url: "/api/session", headers: { host: "nodehub.example" } }, response);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(response.state.status, 500);
  assert.equal(response.state.destroyed, false);
  assert.equal(response.state.ended, true);
  assert.deepEqual(response.state.chunks, ['{"error":{"code":"INTERNAL_SERVER_ERROR"}}']);
  assert.equal(response.state.headers["content-type"], "application/json");
  assert.equal(response.state.headers["cache-control"], "no-store");
  assert.equal(response.state.headers["strict-transport-security"], "max-age=31536000");
  assert.deepEqual(failures, ['{"event":"request_failed"}']);
});

test("hosted server enforces canonical host and secure challenge cookies without exposing files", async t => {
  const dir = mkdtempSync(join(tmpdir(), "nodehub-hosted-"));
  writeFileSync(join(dir, "index.html"), "<html>NodeHub</html>");
  const env = { NODE_ENV: "production", BFF_MODE: "live", NODEHUB_DEPLOYMENT: "single-process", UNETWORK_ALLOWED_ORIGINS: "https://nodehub.example", NODEHUB_SESSION_STORE_PATH: join(dir, "sessions.enc"), NODEHUB_SESSION_STORE_KEY: "c".repeat(64), NODEHUB_EARNING_HISTORY_PATH: join(dir, "history.enc"), NODEHUB_EARNING_HISTORY_KEY: "d".repeat(64), NODEHUB_TENANT_STORE_PATH: join(dir, "tenants.enc"), NODEHUB_TENANT_STORE_KEY: "e".repeat(64) };
  const server = createProductionServer({ env, directory: dir, upstreamFetch: async () => { throw new Error("unexpected upstream call"); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const call = (path, { host = "nodehub.example", origin, body } = {}) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: server.address().port, path, method: body ? "POST" : "GET", headers: { host, ...(origin ? { origin } : {}), ...(body ? { "content-type": "application/json" } : {}) } }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject); req.end(body ? JSON.stringify(body) : undefined);
  });
  assert.equal((await call("/", { host: "foreign.example" })).status, 421);
  assert.equal((await call("/sessions.enc")).status, 404);
  assert.equal((await call("/api/session")).status, 200);
  assert.equal((await call("/api/licenses")).status, 401);
  const body = { address: "0x" + "a".repeat(40), chainId: 1 };
  assert.equal((await call("/api/auth/challenge", { body })).status, 403);
  const challenge = await call("/api/auth/challenge", { origin: env.UNETWORK_ALLOWED_ORIGINS, body });
  assert.equal(challenge.status, 200);
  assert.match(challenge.headers["set-cookie"][0], /^__Host-nodehub_challenge=.*; Secure$/);
  assert.equal(challenge.headers["cache-control"], "no-store");
  assert.equal(challenge.headers["strict-transport-security"], "max-age=31536000");
});
