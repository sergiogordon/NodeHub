import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { hasCredentialStorage, scanClientArtifacts } from "../server/client-artifact-audit.mjs";

describe("client artifact boundary", () => {
  it("keeps browser credential primitives and direct upstream calls out of source and dist", () => {
    assert.deepEqual(scanClientArtifacts(), []);
  });

  it("detects credential storage behind variable, template, concatenated, and property keys", () => {
    const sources = [
      'localStorage.setItem(keyName, sessionToken);',
      'localStorage.setItem("access_token", value);',
      'const CREDENTIAL_KEY = "auth.token"; window.sessionStorage.setItem(CREDENTIAL_KEY, value);',
      "localStorage.setItem(`${prefix}_session`, value);",
      "localStorage.setItem(dynamicKey, walletSignature);",
      "localStorage.setItem(storageKeys.refreshToken, value);",
    ];
    for (const source of sources) assert.equal(hasCredentialStorage(source), true, source);
  });

  it("does not flag legitimate draft, template, or theme storage, including wallet-scoped draft keys", () => {
    const sources = [
      'localStorage.setItem("nodehub.message.draft.v1:" + encodeURIComponent(identity), body);',
      "const draftKey = (walletAddress) => `nodehub.message.draft.v1:${walletAddress}`; localStorage.setItem(draftKey(walletAddress), body);",
      "localStorage.setItem(draftStorageKey(walletAddress, licenseId), draftBody);",
      'const THEME_STORAGE_KEY = "nodehub-theme"; localStorage.setItem(THEME_STORAGE_KEY, theme);',
      "const storage = window.localStorage; storage.setItem(storageKey(DRAFT_STORAGE_PREFIX, identity), body);",
      "localStorage.setItem(`nodehub.message.templates.v1:${identity}`, JSON.stringify(templates));",
      "window.localStorage.getItem(THEME_STORAGE_KEY);",
    ];
    for (const source of sources) assert.equal(hasCredentialStorage(source), false, source);
  });

  it("reports credential storage in source and minified bundle roots with the offending file path", () => {
    const root = mkdtempSync(join(tmpdir(), "nodehub-client-audit-"));
    try {
      const sourceRoot = join(root, "src");
      const distRoot = join(root, "dist");
      mkdirSync(sourceRoot);
      mkdirSync(distRoot);
      writeFileSync(join(sourceRoot, "draft.ts"), "const key = (walletAddress) => `nodehub.message.draft.v1:${walletAddress}`; localStorage.setItem(key(walletAddress), body);\n");
      writeFileSync(join(sourceRoot, "leak.ts"), 'const key = "access_token"; localStorage.setItem(key, sessionValue);\n');
      writeFileSync(join(distRoot, "bundle.min.js"), "!function(){const e=`${id}_session`;localStorage.setItem(e,o)}();\n");
      const matches = scanClientArtifacts({ sourceRoot, distRoot }).sort((left, right) => left.file.localeCompare(right.file));
      assert.deepEqual(matches, [
        { file: join(distRoot, "bundle.min.js"), code: "BROWSER_CREDENTIAL_STORAGE" },
        { file: join(sourceRoot, "leak.ts"), code: "BROWSER_CREDENTIAL_STORAGE" },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
