import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { restrictPrivatePathSync, writePrivateFileSync } from "../server/private-file.mjs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * OpenCode Go is the reviewer's provider for both lanes.
 *
 * The subscription gate is an OpenAI-compatible endpoint, so the CLI reaches it
 * as a custom provider rather than through a built-in. `deepseek-flash` is the
 * model the DeepSeek API lane used before this change, so switching providers
 * does not also switch the reviewer.
 */
export const OCR_PROVIDER = "opencode-go";
export const OCR_PROVIDER_URL = "https://opencode.ai/zen/go/v1";
export const OCR_PROVIDER_PROTOCOL = "openai";
export const OCR_CI_MODEL = "deepseek-flash";

/**
 * The endpoint refuses a request that does not name a session: it routes by
 * that header and answers `MissingSessionID` without it. A fresh id per run
 * keeps one run's requests together without pinning every run to one session.
 */
export const OCR_SESSION_HEADER = "x-opencode-session";

/**
 * The provider block both lanes write.
 *
 * Both fields are load-bearing: without the key the gate rejects the request,
 * and without a session it answers `MissingSessionID`. A blank value of either
 * is therefore treated as absent rather than passed through, because an empty
 * session id fails at review time with an error that names the header instead
 * of the caller that dropped it.
 */
export function openCodeGoProvider({ apiKey, apiKeyCmd, sessionId } = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  const cmd = typeof apiKeyCmd === "string" ? apiKeyCmd.trim() : "";
  if (!key && !cmd) throw new Error("an OpenCode Go API key is required for OCR");
  if (key && cmd) throw new Error("an OpenCode Go provider cannot carry both an inline key and a key command");
  const session = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : randomUUID();
  return {
    url: OCR_PROVIDER_URL,
    protocol: OCR_PROVIDER_PROTOCOL,
    ...(cmd ? { api_key_cmd: cmd } : { api_key: key }),
    model: OCR_CI_MODEL,
    extra_headers: { [OCR_SESSION_HEADER]: session },
    // The reviewer reads diffs, where a reasoning preamble buys nothing and
    // costs completion budget; this is the same setting the previous provider
    // carried.
    extra_body: { thinking: { type: "disabled" } },
  };
}

/**
 * Run-scoped HOME for the OCR CLI.
 *
 * The CLI resolves its config from $HOME/.opencodereview/config.json, so CI
 * points HOME at a throwaway directory instead of writing the API key into
 * (and over) the operator's machine config.
 */
export function createIsolatedHome(prefix = "ocr-ci-home-") {
  const home = mkdtempSync(join(tmpdir(), prefix));
  restrictPrivatePathSync(home, { directory: true });
  return home;
}

export function configPathFor(home) {
  return join(home, ".opencodereview", "config.json");
}

export function writeOcrCiConfig(apiKey, home, { sessionId } = {}) {
  if (!(typeof apiKey === "string" && apiKey.trim())) throw new Error("OPENCODE_GO_API_KEY is required for OCR CI");
  if (!home) throw new Error("writeOcrCiConfig requires an isolated HOME directory");
  const dir = join(home, ".opencodereview");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  restrictPrivatePathSync(dir, { directory: true });
  const path = configPathFor(home);
  const staged = `${path}.tmp-${randomUUID()}`;
  writePrivateFileSync(
    staged,
    `${JSON.stringify(
      {
        provider: OCR_PROVIDER,
        custom_providers: { [OCR_PROVIDER]: openCodeGoProvider({ apiKey, sessionId }) },
        llm: {},
        language: "English",
      },
      null,
      2,
    )}\n`,
  );
  renameSync(staged, path);
  return path;
}

export function removeIsolatedHome(home) {
  if (home) rmSync(home, { recursive: true, force: true });
}
