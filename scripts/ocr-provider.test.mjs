import { assertPrivatePathSync } from "../server/private-file.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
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
  assert.match(fromFile.apiKeyCmd, process.platform === "win32" ? /^powershell\.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/ : /^cat '.+opencode-go-api-key\.secret'$/);
  // `readKeyFile` reads the file to prove it is not empty, but the value never
  // leaves the helper: the credential the caller gets is the command.
  assert.equal(fromFile.apiKey, undefined, "the secret must not be part of the returned credential");
  const empty = tempHome(context);
  const fromEnvironment = resolveCredential({ env: { OPENCODE_GO_API_KEY: "  key-from-env  " }, home: empty });
  assert.equal(fromEnvironment.source, "OPENCODE_GO_API_KEY");
  const execute = command => process.platform === "win32" ? execFileSync("cmd.exe", ["/d", "/s", "/c", command], { encoding: "utf8", env: { ...process.env, OPENCODE_GO_API_KEY: "test-value-from-env" } }).trim()
    : execFileSync("/bin/sh", ["-c", command], { encoding: "utf8", env: { ...process.env, OPENCODE_GO_API_KEY: "test-value-from-env" } }).trim();
  assert.equal(execute(fromEnvironment.apiKeyCmd), "test-value-from-env");
  assert.throws(() => resolveCredential({ env: { OPENCODE_GO_API_KEY: "   " }, home: tempHome(context) }), /No OpenCode Go API key found/);
});

test("the key command survives a home path a shell would otherwise split", { skip: process.platform === "win32" ? "POSIX paths and shell; exercised by Linux CI" : false }, (context) => {
  // A home directory is an operator input, not a constant: spaces, quotes, a
  // dollar sign and a newline are all legal in a path and all have to arrive at
  // `cat` as one argument. The command is run by the shell the CLI uses, so the
  // assertion is made against the real shell rather than against the string.
  const base = mkdtempSync(join(tmpdir(), "ocr-provider-quote-"));
  context.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, process.platform === "win32" ? "home with 'quote' $dollar ; & % symbols" : "home with 'quote' $dollar and\nnewline");
  mkdirSync(join(home, ".codex", "codex-router"), { recursive: true });
  writeFileSync(join(home, ".codex", "codex-router", "opencode-go-api-key.secret"), "key-value-123\n");

  const { apiKeyCmd } = resolveCredential({ env: {}, home });
  const result = process.platform === "win32" ? execFileSync("cmd.exe", ["/d", "/s", "/c", apiKeyCmd], { encoding: "utf8" }) : execFileSync("/bin/sh", ["-c", apiKeyCmd], { encoding: "utf8" });
  assert.equal(result.trim(), "key-value-123");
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
    { mode: 0o600 },
  );

  const { path: written, model, replacedProvider } = configure({ env: {}, home });
  assert.equal(written, path);
  assert.equal(model, "deepseek-flash");
  assert.equal(replacedProvider, "deepseek", "the operator is told which default was displaced");
  const config = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(config.provider, "opencode-go");
  assert.equal(config.custom_providers["opencode-go"].url, "https://opencode.ai/zen/go/v1");
  // The key stays in the file the router owns; the config only points at it.
  assert.equal(config.custom_providers["opencode-go"].api_key, undefined);
  assert.match(config.custom_providers["opencode-go"].api_key_cmd, process.platform === "win32" ? /^powershell\.exe .* -EncodedCommand [A-Za-z0-9+/=]+$/ : /^cat '.+opencode-go-api-key\.secret'$/);
  assert.ok(!readFileSync(path, "utf8").includes("key-from-file"), "the secret must not be copied into the config");
  assert.equal(config.language, "English");
  assert.deepEqual(config.providers, { deepseek: { api_key_cmd: "op read op://x/y", model: "deepseek-flash" } });
  assertPrivatePathSync(path);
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
