import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SOURCE_ROOT = "src";
const DIST_ROOT = "dist";

const CLIENT_PATTERNS = Object.freeze([
  { code: "BROWSER_CREDENTIAL_STORAGE", pattern: /\b(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|getItem|removeItem)\s*\(\s*["'`](?:access|refresh|auth|session|jwt|token|signature|wallet)/i },
  { code: "DOCUMENT_COOKIE_ACCESS", pattern: /\bdocument\.cookie\b/i },
  { code: "CLIENT_AUTHORIZATION_HEADER", pattern: /["'](?:authorization|Authorization)["']\s*:/ },
  { code: "CLIENT_BEARER_MATERIAL", pattern: /\bBearer\s+[A-Za-z0-9._~-]{8,}/i },
]);

const BUNDLE_NETWORK_PATTERNS = Object.freeze([
  { code: "DIRECT_UNETWORK_API_CALL", pattern: /https:\/\/(?:api\.unityedge\.io|unityedge\.io\/api\/v1)/i },
  { code: "DIRECT_UNETWORK_REALTIME_CALL", pattern: /wss:\/\/api\.unityedge\.io/i },
]);

function filesUnder(root) {
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) files.push(...filesUnder(path));
    else if (stat.isFile()) files.push(path);
  }
  return files;
}

export function scanClientArtifacts({ sourceRoot = SOURCE_ROOT, distRoot = DIST_ROOT } = {}) {
  if (!statSync(distRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("CLIENT_ARTIFACT_BUILD_MISSING");
  }

  const matches = [];
  for (const file of filesUnder(sourceRoot)) {
    const content = readFileSync(file, "utf8");
    for (const { code, pattern } of CLIENT_PATTERNS) {
      if (pattern.test(content)) matches.push({ file, code });
    }
  }
  for (const file of filesUnder(distRoot)) {
    const content = readFileSync(file, "utf8");
    for (const { code, pattern } of [...CLIENT_PATTERNS, ...BUNDLE_NETWORK_PATTERNS]) {
      if (pattern.test(content)) matches.push({ file, code });
    }
  }
  return matches;
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) {
  try {
    const matches = scanClientArtifacts();
    if (matches.length > 0) {
      console.error(`Client artifact audit failed: ${matches.length} forbidden client pattern(s) found.`);
      for (const match of matches) console.error(`- ${match.code}: ${match.file}`);
      process.exitCode = 1;
    } else {
      console.log("Client artifact audit passed: no browser credential primitives or direct upstream calls found.");
    }
  } catch (error) {
    console.error(`Client artifact audit failed: ${error.message}`);
    process.exitCode = 1;
  }
}
