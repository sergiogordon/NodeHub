import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { createProductionServer } from "./production.mjs";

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
