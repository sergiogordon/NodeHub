#!/usr/bin/env node
/**
 * Point the local OCR CLI at the OpenCode Go subscription.
 *
 * `npm run ocr:ci` writes its own throwaway HOME config and never touches this
 * file. This is the local half: the CLI resolves its config from
 * `$HOME/.opencodereview/config.json`, so that is where the provider has to be
 * registered for `npm run ocr:review` to use the subscription.
 *
 * The key is read from the file the Codex router already keeps it in, or from
 * `OPENCODE_GO_API_KEY` when that file is absent. Either way the config only
 * references the key through `api_key_cmd`, so the value is never written into
 * the user-level config and never printed: the summary reports where the key
 * came from and nothing about the key itself.
 *
 *   node scripts/ocr-provider.mjs
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { restrictPrivatePathSync, writePrivateFileSync } from "../server/private-file.mjs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { OCR_PROVIDER, OCR_SESSION_HEADER, openCodeGoProvider } from "./ocr-ci-config.mjs";

export const ROUTER_KEY_PATH = "~/.codex/codex-router/opencode-go-api-key.secret";
export const OCR_CONFIG_PATH = "~/.opencodereview/config.json";

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function windowsCommand(script) {
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`;
}

function readKeyFile(fs, path) {
  try {
    return fs.readFileSync(path, "utf8").trim();
  } catch (error) {
    // An unreadable key file is not "no key": say which problem it is.
    throw new Error(`could not read ${path}: ${error.code ?? error.message}`);
  }
}

/**
 * Prefer the credential that is already on disk over one in the environment.
 *
 * Either way the credential is referenced by `api_key_cmd` rather than copied:
 * the CLI runs the command and keeps the value in memory, so no key is ever
 * written into the OCR config. An environment-only key is read with `printenv`
 * at review time, which means it has to still be exported then — the summary
 * says so.
 */
export function resolveCredential({ env = process.env, home = homedir(), fs = { existsSync, readFileSync } } = {}) {
  const path = expandHome(ROUTER_KEY_PATH, home);
  if (fs.existsSync(path)) {
    if (readKeyFile(fs, path)) return { apiKeyCmd: process.platform === "win32"
      ? windowsCommand(`[Console]::Out.Write([System.IO.File]::ReadAllText('${path.replaceAll("'", "''")}'))`)
      : `cat ${shellQuote(path)}`, source: ROUTER_KEY_PATH };
  }
  const fromEnv = typeof env.OPENCODE_GO_API_KEY === "string" ? env.OPENCODE_GO_API_KEY.trim() : "";
  if (fromEnv) return { apiKeyCmd: process.platform === "win32" ? windowsCommand("[Console]::Out.Write($env:OPENCODE_GO_API_KEY)") : "printenv OPENCODE_GO_API_KEY", source: "OPENCODE_GO_API_KEY" };
  throw new Error(
    `No OpenCode Go API key found. Set OPENCODE_GO_API_KEY, or write the key to ${ROUTER_KEY_PATH}.`,
  );
}

export function expandHome(path, home = homedir()) {
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/**
 * Merge, never replace. The operator's config may hold other providers or
 * settings this script has no business dropping, and switching back to one of
 * them should stay a one-line change. Only the OpenCode Go entry itself is
 * rewritten, so its session can be carried forward from the previous run
 * rather than re-rolled on every invocation.
 */
export function withOpenCodeGo(config, { apiKey, apiKeyCmd, sessionId } = {}) {
  const existing = config && typeof config === "object" ? config : {};
  const custom = existing.custom_providers && typeof existing.custom_providers === "object" ? existing.custom_providers : {};
  const provider = openCodeGoProvider({
    apiKey,
    apiKeyCmd,
    // `openCodeGoProvider` re-rolls a blank session, so a carried-forward
    // empty string cannot become an empty header.
    sessionId: sessionId ?? custom[OCR_PROVIDER]?.extra_headers?.[OCR_SESSION_HEADER],
  });
  return {
    ...existing,
    provider: OCR_PROVIDER,
    custom_providers: {
      ...custom,
      [OCR_PROVIDER]: provider,
    },
  };
}

function readConfig(path, label) {
  if (!existsSync(path)) return {};
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // A permissions or directory problem is not a malformed config, and saying
    // so would send the operator looking in the wrong place.
    throw new Error(`could not read ${label}: ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} is not valid JSON; fix or remove it, then run this again.`);
  }
}

export function configure({ env = process.env, home = homedir() } = {}) {
  const credential = resolveCredential({ env, home });
  const path = expandHome(OCR_CONFIG_PATH, home);
  const previous = readConfig(path, displayPath(path, home));
  const next = withOpenCodeGo(previous, credential);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  restrictPrivatePathSync(dirname(path), { directory: true });
  // Write beside the target and rename. The staged file is created 0600 and a
  // umask can only remove bits from that, so the config is never readable by
  // anyone else at any point; the rename then publishes it whole, so a failed
  // write cannot truncate a working config. The chmod is for the case a
  // pre-existing file was looser than the new one.
  const staged = `${path}.tmp-${process.pid}`;
  try {
    writePrivateFileSync(staged, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(staged, path);
  } catch (error) {
    try { unlinkSync(staged); } catch { /* preserve the write failure */ }
    throw error;
  }
  return {
    path,
    source: credential.source,
    model: next.custom_providers[OCR_PROVIDER].model,
    replacedProvider: typeof previous.provider === "string" ? previous.provider : null,
  };
}

function displayPath(path, home) {
  const prefix = home.endsWith("/") ? home : `${home}/`;
  return path.startsWith(prefix) ? `~/${path.slice(prefix.length)}` : path;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    const { path, source, model, replacedProvider } = configure();
    console.log(`OpenCode Go is now the OCR provider in ${displayPath(path, homedir())}`);
    console.log(`key source: ${source} (value never printed)`);
    console.log(`model: ${model}`);
    if (replacedProvider && replacedProvider !== OCR_PROVIDER) {
      console.log(`note: the default provider was ${replacedProvider}; its settings were kept and can be restored with "ocr config set provider ${replacedProvider}"`);
    }
    if (source === "OPENCODE_GO_API_KEY") {
      console.log("note: that command reads the variable at review time, so keep it exported in the shell that runs ocr:review");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
