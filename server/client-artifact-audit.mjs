import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import ts from "typescript";

const SOURCE_ROOT = "src";
const DIST_ROOT = "dist";

const CLIENT_PATTERNS = Object.freeze([
  { code: "BROWSER_CREDENTIAL_STORAGE", pattern: /\b(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|getItem|removeItem)\s*\(\s*["'`](?:access|refresh|auth|session|jwt|token|signature|wallet)/i },
  { code: "DOCUMENT_COOKIE_ACCESS", pattern: /\bdocument\.cookie\b/i },
  { code: "CLIENT_AUTHORIZATION_HEADER", pattern: /["'](?:authorization|Authorization)["']\s*:/ },
  { code: "CLIENT_BEARER_MATERIAL", pattern: /\bBearer\s+[A-Za-z0-9._~-]{8,}/i },
]);

// Dynamic-key detection is a naming heuristic on top of the literal-key
// pattern above, not complete static credential detection: minified aliases
// and opaque key builders can still evade it. A storage call is reported when
// its key expression or stored value carries credential-bearing text
// (`access`, `refresh`, `auth`, `session`, `jwt`, `token`, `signature`,
// `credential`, `secret`, `privateKey`). One level of local
// `const`/`let`/`var` resolution covers the common
// `const KEY = "access_token"; storage.setItem(KEY, ...)` form. A bare wallet
// address is public namespace context for draft keys
// (`nodehub.message.draft.v1:<wallet>`), so `wallet` alone is not a hint.
const STORAGE_RECEIVERS = new Set(["localStorage", "sessionStorage"]);
const STORAGE_METHODS = new Set(["setItem", "getItem", "removeItem"]);
const CREDENTIAL_HINTS = Object.freeze(["access", "refresh", "auth", "session", "jwt", "token", "signature", "credential", "secret", "privatekey"]);
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function hasCredentialText(value) {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return CREDENTIAL_HINTS.some(hint => normalized.includes(hint));
}

function scriptKindFor(fileName) {
  const extension = extname(fileName);
  if (extension === ".tsx") return ts.ScriptKind.TSX;
  if (extension === ".ts") return ts.ScriptKind.TS;
  if (extension === ".jsx") return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function collectExpressionText(node, parts) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) { parts.push(node.text); return; }
  if (ts.isTemplateExpression(node)) {
    parts.push(node.head.text);
    for (const span of node.templateSpans) { parts.push(span.literal.text); collectExpressionText(span.expression, parts); }
    return;
  }
  if (ts.isIdentifier(node)) { parts.push(node.text); return; }
  ts.forEachChild(node, child => collectExpressionText(child, parts));
}

function expressionHasCredentialText(node, initializers, depth = 0) {
  if (ts.isIdentifier(node)) {
    if (hasCredentialText(node.text)) return true;
    const initializer = depth === 0 ? initializers.get(node.text) : null;
    return initializer ? expressionHasCredentialText(initializer, initializers, depth + 1) : false;
  }
  const parts = [];
  collectExpressionText(node, parts);
  return parts.some(hasCredentialText);
}

function storageReceiver(call) {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !STORAGE_METHODS.has(callee.name.text)) return null;
  const target = callee.expression;
  if (ts.isIdentifier(target)) return STORAGE_RECEIVERS.has(target.text) ? target.text : null;
  if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.name)) return STORAGE_RECEIVERS.has(target.name.text) ? target.name.text : null;
  return null;
}

export function hasCredentialStorage(source, fileName = "module.ts") {
  if (!CODE_EXTENSIONS.has(extname(fileName))) return false;
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKindFor(fileName));
  const initializers = new Map();
  const collectInitializers = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !initializers.has(node.name.text)) initializers.set(node.name.text, node.initializer);
    ts.forEachChild(node, collectInitializers);
  };
  collectInitializers(sourceFile);
  let found = false;
  const visit = node => {
    if (found) return;
    if (ts.isCallExpression(node) && storageReceiver(node)) {
      const [key, value] = node.arguments;
      if (key && expressionHasCredentialText(key, initializers)) { found = true; return; }
      if (value && expressionHasCredentialText(value, initializers)) { found = true; return; }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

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

function clientMatches(file, content, patterns) {
  const codes = [];
  for (const { code, pattern } of patterns) {
    if (pattern.test(content)) codes.push(code);
  }
  if (hasCredentialStorage(content, file)) codes.push("BROWSER_CREDENTIAL_STORAGE");
  return [...new Set(codes)].map(code => ({ file, code }));
}

export function scanClientArtifacts({ sourceRoot = SOURCE_ROOT, distRoot = DIST_ROOT } = {}) {
  if (!statSync(distRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("CLIENT_ARTIFACT_BUILD_MISSING");
  }

  const matches = [];
  for (const file of filesUnder(sourceRoot)) {
    const content = readFileSync(file, "utf8");
    matches.push(...clientMatches(file, content, CLIENT_PATTERNS));
  }
  for (const file of filesUnder(distRoot)) {
    const content = readFileSync(file, "utf8");
    matches.push(...clientMatches(file, content, [...CLIENT_PATTERNS, ...BUNDLE_NETWORK_PATTERNS]));
  }
  return matches;
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) {
  try {
    const matches = [
      ...scanClientArtifacts(),
      ...scanClientArtifacts({ sourceRoot: "app", distRoot: ".next/static" }),
    ];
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
