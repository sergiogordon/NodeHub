#!/usr/bin/env node
/**
 * Run NodeHub and its agent together on synthetic data.
 *
 *   node scripts/agent-local.mjs            # http://localhost:3100
 *
 * - NodeHub: `next dev` with the Vercel Functions runtime in fixture mode, on a
 *   local libSQL file. No uNetwork account, no real message is ever sent.
 *   Inactive-license reviews and revokes are on, against a synthetic fleet that ends
 *   nothing outside this process. NODEHUB_AGENT_LEASE_REVIEW=0 or NODEHUB_AGENT_LEASE_REVOKE=0 turns one off.
 * - Agent: `eve dev` from agents/nodehub, calling the models you are signed in
 *   to AI Gateway for (VERCEL_OIDC_TOKEN or AI_GATEWAY_API_KEY). Model calls cost money.
 *   AGENT_LOCAL_MODEL=<id> picks the model for this run.
 * - The two trust each other through a random token made for this run. A
 *   deployment ignores it: it needs EVE_DEV and fixture demo mode.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { AGENT_DEMO_PRINCIPAL } from "../server/agent/config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.AGENT_LOCAL_PORT ?? 3100), agentPort = Number(process.env.AGENT_LOCAL_AGENT_PORT ?? 2100);
const data = resolve(root, ".data/agent-local");
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
const database = `file:${data}/nodehub.db`;

// Only these two names are ever taken from a local env file.
const credentials = {};
for (const file of [resolve(root, ".env.local"), process.env.AGENT_LOCAL_ENV_FILE].filter(Boolean)) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^(VERCEL_OIDC_TOKEN|AI_GATEWAY_API_KEY)=(.*)$/.exec(line.trim());
    if (match) credentials[match[1]] ??= match[2].replace(/^"|"$/g, "");
  }
}
for (const name of ["VERCEL_OIDC_TOKEN", "AI_GATEWAY_API_KEY"]) if (process.env[name]) credentials[name] = process.env[name];

const migrated = spawnSync(process.execPath, ["scripts/libsql-migrate.mjs", "--url", database, "--apply"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
if (migrated.status !== 0) process.exit(migrated.status ?? 1);
const client = createClient({ url: database });
const at = new Date().toISOString(), wallet = `0x${createHash("sha1").update("agent-local").digest("hex")}`, organization = `org_${"demo".repeat(9)}`;
const { accountId, subjectId } = AGENT_DEMO_PRINCIPAL;
await client.batch([
  { sql: "INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'free', ?, ?)", args: [accountId, subjectId, wallet, at, at] },
  { sql: "INSERT INTO organizations (id, account_id, name, created_at) VALUES (?, ?, 'Demo', ?)", args: [organization, accountId, at] },
  { sql: "INSERT INTO organization_members (organization_id, account_id, subject_id, wallet_address, role, created_at) VALUES (?, ?, ?, ?, 'owner', ?)", args: [organization, accountId, subjectId, wallet, at] },
  { sql: "INSERT INTO subscriptions (account_id, plan_id, status, updated_at) VALUES (?, 'free', 'active', ?)", args: [accountId, at] },
], "write");
client.close();

const token = randomBytes(24).toString("hex"), origin = `http://localhost:${port}`;
const base = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, FORCE_COLOR: "0", NEXT_TELEMETRY_DISABLED: "1" };
const children = [
  spawn("npx", ["next", "dev", "-p", String(port)], { cwd: root, stdio: "inherit", env: { ...base, NODEHUB_DEPLOYMENT: "vercel-functions", BFF_MODE: "fixture", BFF_DEMO_SESSION: "1", UNETWORK_ALLOWED_ORIGINS: origin, TURSO_DATABASE_URL: database, NODEHUB_STORAGE_KEY_NEXT: randomBytes(32).toString("hex"), NODEHUB_AGENT_ENABLED: "1", NODEHUB_AGENT_WRITES: process.env.NODEHUB_AGENT_WRITES ?? "1", NODEHUB_AGENT_LEASE_REVIEW: process.env.NODEHUB_AGENT_LEASE_REVIEW ?? "1", NODEHUB_AGENT_LEASE_REVOKE: process.env.NODEHUB_AGENT_LEASE_REVOKE ?? "1", NODEHUB_AGENT_URL: `http://127.0.0.1:${agentPort}`, NODEHUB_AGENT_DEV_TOKEN: token } }),
  spawn("npx", ["eve", "dev", "--no-ui", "--port", String(agentPort), "--host", "127.0.0.1"], { cwd: resolve(root, "agents/nodehub"), stdio: "inherit", env: { ...base, ...credentials, NODEHUB_URL: origin, NODEHUB_AGENT_DEV_TOKEN: token, ...(process.env.AGENT_LOCAL_MODEL ? { NODEHUB_AGENT_DEV_MODEL: process.env.AGENT_LOCAL_MODEL } : {}) } }),
];
const stop = () => { for (const child of children) child.kill("SIGTERM"); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
for (const child of children) child.on("exit", code => { stop(); process.exitCode = code ?? 0; });
