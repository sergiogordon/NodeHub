/**
 * Runs the existing real-SQL suites a second time against libSQL.
 *
 * Every suite that builds its database through `createSqliteD1()` (the D1
 * store suites, `d1-sqlite-integration`, `d1-cross-isolate`, and the BFF suites
 * that use the shim or its fixtures) is re-run in a child process with
 * `NODEHUB_TEST_D1_BACKEND=libsql`, so the shim hands them the production
 * Vercel adapter (`libsql-d1.mjs`) over a local libSQL database. The tests are
 * not duplicated; the same files exercise the same SQL on the other engine.
 *
 * Two tests are excluded because they depend on the node:sqlite shim's
 * synchronous internals rather than on the database:
 *   - "0053 preserves populated legacy operations ..." asserts that `exec()`
 *     throws synchronously (`assert.throws`); a real libSQL `exec()` rejects.
 *   - "... refreshes one past it behind the answer" counts on a background
 *     refresh marking its row dirty within the few microtask turns the shim
 *     takes; any asynchronous database (D1 included) takes more.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import test from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SELF = relative(ROOT, fileURLToPath(import.meta.url));
const SHIM_USERS = /d1-sqlite-shim|knowledge-harness|license-pass-burst/;
const EXCLUDED = [
  "0053 preserves populated legacy operations and adds only nullable batch evidence",
  "refreshes one past it behind the answer",
];

function suites() {
  const storage = readdirSync(join(ROOT, "server/storage"))
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => `server/storage/${name}`);
  const bff = readdirSync(join(ROOT, "server"))
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => `server/${name}`)
    .filter((path) => SHIM_USERS.test(readFileSync(join(ROOT, path), "utf8")));
  return [...storage, ...bff].filter((path) => path !== SELF).sort();
}

function childEnv() {
  const env = { ...process.env, NODEHUB_TEST_D1_BACKEND: "libsql" };
  // Inside `node --test`, this marks the process as a runner child; the nested
  // run must be a runner of its own or it reports nothing.
  delete env.NODE_TEST_CONTEXT;
  return env;
}

test("the real-SQL suites pass against the libSQL adapter", { skip: process.env.NODEHUB_TEST_D1_BACKEND === "libsql" ? "already inside the libSQL run" : false, timeout: 600_000 }, () => {
  const files = suites();
  assert.ok(files.includes("server/storage/d1-sqlite-integration.test.mjs"));
  assert.ok(files.length > 20);
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--test", "--test-concurrency=4", "--test-reporter=tap",
    ...EXCLUDED.flatMap((name) => ["--test-skip-pattern", name]),
    ...files,
  ], { cwd: ROOT, env: childEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0 || result.error) assert.fail(`libSQL run failed (exit ${result.status}):\n${output.slice(-12_000)}`);
  // A nested run that silently executed nothing must not pass.
  const passed = Number(/^# pass (\d+)$/m.exec(result.stdout)?.[1] ?? 0);
  assert.ok(passed > 500, `libSQL run reported only ${passed} passing tests`);
  assert.match(result.stdout, /^# fail 0$/m);
});
