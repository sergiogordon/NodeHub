import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** DeepSeek V4.1 Flash - official API model id (see api-docs.deepseek.com). */
export const OCR_CI_MODEL = "deepseek-flash";

/**
 * Run-scoped HOME for the OCR CLI.
 *
 * The CLI resolves its config from $HOME/.opencodereview/config.json, so CI
 * points HOME at a throwaway directory instead of writing the API key into
 * (and over) the operator's machine config.
 */
export function createIsolatedHome(prefix = "ocr-ci-home-") {
  const home = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(home, 0o700);
  return home;
}

export function configPathFor(home) {
  return join(home, ".opencodereview", "config.json");
}

export function writeOcrCiConfig(apiKey, home) {
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY is required for OCR CI");
  if (!home) throw new Error("writeOcrCiConfig requires an isolated HOME directory");
  const dir = join(home, ".opencodereview");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = configPathFor(home);
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        provider: "deepseek",
        providers: {
          deepseek: {
            api_key: apiKey,
            model: OCR_CI_MODEL,
            extra_body: { thinking: { type: "disabled" } },
          },
        },
        language: "English",
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  chmodSync(path, 0o600);
  return path;
}

export function removeIsolatedHome(home) {
  if (home) rmSync(home, { recursive: true, force: true });
}
