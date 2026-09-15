import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { acceptanceBaseUrl, acceptanceStateFile } from "./acceptance-target.mjs";

const PRODUCTION = "https://nodehub.nodehub-uno.workers.dev";
const STAGING = "https://nodehub-staging.nodehub-uno.workers.dev";
const SCRIPT = fileURLToPath(new URL("./cloudflare-acceptance.mjs", import.meta.url));
const SOURCE = readFileSync(new URL("./cloudflare-acceptance.mjs", import.meta.url), "utf8");

// The harness prints `=== <target> (resume) ===` before it reads a state file
// or reaches the network, and the state file below does not exist, so this
// reads back the target the script actually resolved without signing in
// anywhere (a misresolved target would provision a real tenant).
function printedTarget(argv, env = {}) {
  const childEnv = {
    ...process.env,
    ACCEPT_RESUME: "1",
    ACCEPT_STATE_FILE: "/tmp/nodehub-acceptance-test-missing-state.json",
    ...env,
  };
  if (env.ACCEPT_BASE_URL === undefined) delete childEnv.ACCEPT_BASE_URL;
  const child = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: "utf8", env: childEnv });
  const header = /^=== (\S+)(?: \(resume\))? ===$/m.exec(child.stdout);
  assert.ok(header, `the harness printed no target header\nstdout: ${child.stdout}\nstderr: ${child.stderr}`);
  return header[1];
}

test("a positional argument is honoured when ACCEPT_BASE_URL is unset", () => {
  assert.equal(acceptanceBaseUrl(undefined, STAGING), STAGING);
  assert.equal(printedTarget([STAGING]), STAGING);
});

test("ACCEPT_BASE_URL wins over a positional argument", () => {
  assert.equal(acceptanceBaseUrl(PRODUCTION, STAGING), PRODUCTION);
  assert.equal(printedTarget([STAGING], { ACCEPT_BASE_URL: PRODUCTION }), PRODUCTION);
});

test("the production origin is the last resort", () => {
  assert.equal(acceptanceBaseUrl(undefined, undefined), PRODUCTION);
  assert.equal(printedTarget([]), PRODUCTION);
});

test("a trailing slash is stripped in every case", () => {
  assert.equal(acceptanceBaseUrl(undefined, `${STAGING}/`), STAGING);
  assert.equal(acceptanceBaseUrl(`${PRODUCTION}/`, undefined), PRODUCTION);
  assert.equal(acceptanceBaseUrl(undefined, undefined), PRODUCTION);
  // Exactly one slash, which is what the original `.replace(/\/$/, "")` did.
  assert.equal(acceptanceBaseUrl(undefined, `${STAGING}//`), `${STAGING}/`);
  assert.equal(printedTarget([`${STAGING}/`]), STAGING);
});

test("the state file follows the resolved target, not the environment", () => {
  const staged = acceptanceBaseUrl(undefined, `${STAGING}/`);
  assert.equal(staged, STAGING);
  assert.equal(
    acceptanceStateFile(staged),
    "/tmp/nodehub-acceptance-nodehub-staging.nodehub-uno.workers.dev.json",
  );
  assert.notEqual(
    acceptanceStateFile(acceptanceBaseUrl(undefined, STAGING)),
    acceptanceStateFile(acceptanceBaseUrl(undefined, undefined)),
  );
});

test("the resume state file is named for the target's hostname", () => {
  assert.equal(
    acceptanceStateFile(PRODUCTION),
    "/tmp/nodehub-acceptance-nodehub.nodehub-uno.workers.dev.json",
  );
  assert.equal(
    acceptanceStateFile(STAGING),
    "/tmp/nodehub-acceptance-nodehub-staging.nodehub-uno.workers.dev.json",
  );
});

test("a staging run cannot write the file production resumes from", () => {
  assert.notEqual(acceptanceStateFile(STAGING), acceptanceStateFile(PRODUCTION));
});

test("ACCEPT_STATE_FILE overrides the derived default", () => {
  assert.equal(acceptanceStateFile(STAGING, "/tmp/state.json"), "/tmp/state.json");
  assert.equal(acceptanceStateFile(PRODUCTION, "/tmp/state.json"), "/tmp/state.json");
});

test("a trailing slash or a port does not change the derived name", () => {
  assert.equal(acceptanceStateFile(`${STAGING}/`), acceptanceStateFile(STAGING));
  assert.equal(acceptanceStateFile("http://localhost:5173"), "/tmp/nodehub-acceptance-localhost.json");
});

test("the acceptance script resolves its target through this helper", () => {
  assert.match(SOURCE, /import \{ acceptanceBaseUrl, acceptanceStateFile \} from "\.\/acceptance-target\.mjs"/);
  assert.match(SOURCE, /const BASE = acceptanceBaseUrl\(process\.env\.ACCEPT_BASE_URL, process\.argv\.slice\(2\)\[0\]\)/);
});

test("the acceptance script derives its state path through this helper", () => {
  assert.match(SOURCE, /const STATE_FILE = acceptanceStateFile\(BASE, process\.env\.ACCEPT_STATE_FILE\)/);
});
