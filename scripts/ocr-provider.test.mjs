import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  OCR_CONFIG_PATH,
  ROUTER_KEY_PATH,
  configure,
  expandHome,
  resolveCredential,
  withOpenCodeGo,
} from "./ocr-provider.mjs";
import { OCR_SESSION_HEADER } from "./ocr-ci-config.mjs";

function tempHome(context) {
  const home = mkdtempSync(join(tmpdir(), "ocr-provider-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function writeRouterKey(home, value) {
  const path = expandHome(ROUTER_KEY_PATH, home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${value}\n`);
}

test("the router file is referenced by command, and the environment is the fallback", (context) => {
  const home = tempHome(context);
  writeRouterKey(home, "key-from-file");
  // Nothing secret is read into or out of this path; the config points at the
  // file the router already keeps the key in.
  const fromFile = resolveCredential({ env: {}, home });
  assert.equal(fromFile.source, ROUTER_KEY_PATH);
  assert.match(fromFile.apiKeyCmd, /^cat '.+opencode-go-api-key\.secret'$/);
  assert.equal(fromFile.apiKey, undefined, "the key file must not be read into this process at all");
  const empty = tempHome(context);
  assert.deepEqual(resolveCredential({ env: { OPENCODE_GO_API_KEY: "  key-from-env  " }, home: empty }), {
    apiKey: "key-from-env",
    source: "OPENCODE_GO_API_KEY",
    persistsSecret: true,
  });
  assert.throws(() => resolveCredential({ env: { OPENCODE_GO_API_KEY: "   " }, home: tempHome(context) }), /No OpenCode Go API key found/);
});

test("configuring merges into the operator config instead of replacing it", (context) => {
  const home = tempHome(context);
  writeRouterKey(home, "key-from-file");
  const path = expandHome(OCR_CONFIG_PATH, home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        provider: "deepseek",
        providers: { deepseek: { api_key_cmd: "op read op://x/y", model: "deepseek-flash" } },
        language: "English",
      },
      null,
      2,
    )}\n`,
  );

  const { path: written, model, replacedProvider, persistsSecret } = configure({ env: {}, home });
  assert.equal(written, path);
  assert.equal(model, "deepseek-flash");
  assert.equal(replacedProvider, "deepseek", "the operator is told which default was displaced");
  assert.equal(persistsSecret, false);
  const config = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(config.provider, "opencode-go");
  assert.equal(config.custom_providers["opencode-go"].url, "https://opencode.ai/zen/go/v1");
  // The key stays in the file the router owns; the config only points at it.
  assert.equal(config.custom_providers["opencode-go"].api_key, undefined);
  assert.match(config.custom_providers["opencode-go"].api_key_cmd, /^cat '.+opencode-go-api-key\.secret'$/);
  assert.ok(!readFileSync(path, "utf8").includes("key-from-file"), "the secret must not be copied into the config");
  assert.equal(config.language, "English");
  assert.deepEqual(config.providers, { deepseek: { api_key_cmd: "op read op://x/y", model: "deepseek-flash" } });
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("re-running keeps the routing session, and a bad config file is reported", (context) => {
  const home = tempHome(context);
  const first = withOpenCodeGo({}, { apiKey: "k", sessionId: "session-one" });
  const second = withOpenCodeGo(first, { apiKey: "k" });
  assert.equal(second.custom_providers["opencode-go"].extra_headers[OCR_SESSION_HEADER], "session-one");
  assert.deepEqual(Object.keys(second.custom_providers), ["opencode-go"]);
  assert.throws(() => withOpenCodeGo({}, { apiKey: "" }), /OpenCode Go API key is required/);

  const path = expandHome(OCR_CONFIG_PATH, home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{not json");
  assert.throws(() => configure({ env: { OPENCODE_GO_API_KEY: "k" }, home }), /not valid JSON/);
});

test("a blank session is re-rolled instead of carried as an empty header", (context) => {
  const home = tempHome(context);
  const blank = { custom_providers: { "opencode-go": { extra_headers: { [OCR_SESSION_HEADER]: "  " } } } };
  const rolled = withOpenCodeGo(blank, { apiKey: "k" });
  assert.notEqual(rolled.custom_providers["opencode-go"].extra_headers[OCR_SESSION_HEADER].trim(), "");

  // The key is trimmed too, and a config file that cannot be read is reported
  // as unreadable rather than malformed.
  assert.equal(withOpenCodeGo({}, { apiKey: "  k  " }).custom_providers["opencode-go"].api_key, "k");
  const path = expandHome(OCR_CONFIG_PATH, home);
  mkdirSync(path, { recursive: true });
  assert.throws(() => configure({ env: { OPENCODE_GO_API_KEY: "k" }, home }), /could not read ~?\/?.*config\.json/);
});
