// The workspace pages read per-visitor data from the in-process BFF
// (app/(workspace)/origin-read.ts). The BFF calls Date.now(), which Next.js
// refuses during a prerender or runtime prefetch, so the reads must wait for a
// request (app/(workspace)/server-reads.tsx). This serves the last `next build`
// with an unreachable database and dummy keys: every read fails closed, which
// is enough to see whether it ran and whether Next.js complained.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("..", import.meta.url).pathname;
const built = existsSync(join(root, ".next", "BUILD_ID"));
const HOST = "manage.example.test";

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

// node:http rather than fetch(), which cannot set Host.
const get = (port, path, headers) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host: HOST, ...headers } }, (res) => {
    res.resume();
    // Next.js redirects a bare RSC request once, to its `?_rsc=` cache key.
    res.on("end", () => {
      if (res.statusCode !== 307 || path.includes("_rsc=")) return resolve(res.statusCode);
      const location = new URL(res.headers.location, `http://${HOST}`);
      get(port, location.pathname + location.search, headers).then(resolve, reject);
    });
    res.on("error", reject);
  });
  req.once("error", reject);
  req.end();
});

test("server reads run at request time and never inside a prerender", { skip: !built && ".next not built; run npm run build:next", timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
    BFF_MODE: "live", NODEHUB_DEPLOYMENT: "vercel-functions", UNETWORK_ALLOWED_ORIGINS: `https://${HOST}`,
    TURSO_DATABASE_URL: "https://db.invalid", TURSO_AUTH_TOKEN: "unused",
    CRON_SECRET: randomBytes(32).toString("hex"), NODEHUB_STORAGE_KEY_NEXT: randomBytes(32).toString("hex"),
  };
  const child = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk; });
  child.stderr.on("data", (chunk) => { log += chunk; });
  for (let attempt = 0; ; attempt += 1) {
    try { await get(port, "/", {}); break; } catch (error) {
      if (attempt >= 100 || child.exitCode !== null) throw new Error(`next start did not answer: ${log}`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  const cookie = "nodehub_test=1";
  const readsRun = () => log.split('"event":"request_failed"').length - 1;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

  // One read on /licenses, two on /overview, each for a load and a navigation.
  for (const path of ["/licenses", "/overview"]) {
    assert.equal(await get(port, path, { cookie }), 200, path);
    assert.equal(await get(port, path, { cookie, rsc: "1" }), 200, `${path} navigation`);
  }
  await settle();
  const requested = readsRun();
  assert.equal(requested, 6, `each read runs exactly once per request: ${log}`);

  for (const path of ["/licenses", "/overview"]) assert.equal(await get(port, path, { cookie, rsc: "1", "next-router-prefetch": "2" }), 200, `${path} prefetch`);
  await settle();
  assert.equal(readsRun(), requested, "a prefetch must not run the reads");
  assert.doesNotMatch(log, /unstable value/);
});
