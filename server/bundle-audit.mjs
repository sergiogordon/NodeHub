import { OBSERVED_UPSTREAM_ROUTES } from "./route-registry.mjs";

const PORTAL_ORIGIN = "https://manage.unetwork.io";
const DEFAULT_ENTRY_PAGE = `${PORTAL_ORIGIN}/settings`;
const MAX_ASSETS = 200;
const MAX_ASSET_BYTES = 12 * 1024 * 1024;

function unique(values) {
  return [...new Set(values)];
}

export function assertPinnedEntryPage(entryPage) {
  let url;
  try {
    url = new URL(entryPage);
  } catch {
    throw new Error("BUNDLE_ENTRY_ORIGIN_INVALID");
  }
  if (url.origin !== PORTAL_ORIGIN || url.username || url.password) throw new Error("BUNDLE_ENTRY_ORIGIN_INVALID");
  return url.href;
}

function resolveAsset(candidate, baseUrl) {
  try {
    const url = new URL(candidate, baseUrl);
    if (url.origin !== PORTAL_ORIGIN || !url.pathname.startsWith("/assets/")) return null;
    return url.href;
  } catch {
    return null;
  }
}

function discoverAssetUrls(source, baseUrl) {
  const candidates = [
    ...[...source.matchAll(/(?:src|href)=["']([^"']+\.js(?:\?[^"']*)?)["']/g)].map((match) => match[1]),
    // A string membership check (e.g. message.includes("Node.js")) is
    // not an asset reference. Keep imports and chunk tables discoverable.
    ...[...source.matchAll(/(?<!\.includes\(\s*)["'`]((?:\.\/)?[A-Za-z0-9_.-]+\.js)["'`]/g)].map((match) => match[1]),
  ];
  return unique(candidates.map((candidate) => resolveAsset(candidate, baseUrl)).filter(Boolean));
}

// The portal's build stopped being many small chunks and became one multi-
// megabyte entry bundle, so a 20s budget is no longer enough on a slow path:
// the same fetch measured 3.5s to 41s from one workstation, which turned this
// audit into a coin flip rather than a contract check. The budget is now sized
// for the response instead of the median case; it still fails closed, because
// a timeout is a failure and the body ceiling is unchanged.
async function fetchText(url, { timeoutMs = 90_000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Manual redirects keep every fetch pinned to the audited portal origin:
    // a redirect is an integrity failure, not a license to follow it elsewhere.
    const response = await fetch(url, { signal: controller.signal, redirect: "manual" });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) throw new Error("BUNDLE_REDIRECT_BLOCKED");
    if (!response.ok) throw new Error(`BUNDLE_FETCH_${response.status}`);
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_ASSET_BYTES) throw new Error("BUNDLE_RESPONSE_TOO_LARGE");

    if (!response.body) return response.text();
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ASSET_BYTES) {
        await reader.cancel();
        throw new Error("BUNDLE_RESPONSE_TOO_LARGE");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export function extractSourceCalls(source) {
  return {
    rpcNames: unique([...source.matchAll(/\brpc\((['"`])([A-Za-z0-9_]+)\1/g)].map((match) => match[2])),
    functionNames: unique([...source.matchAll(/functions\.invoke\((['"`])([A-Za-z0-9_]+)\1/g)].map((match) => match[2])),
  };
}

export async function runBundleAudit({ entryPage = process.env.UNETWORK_ENTRY_PAGE ?? DEFAULT_ENTRY_PAGE } = {}) {
  const pinnedEntryPage = assertPinnedEntryPage(entryPage);
  const entrySource = await fetchText(pinnedEntryPage);
  const queue = discoverAssetUrls(entrySource, pinnedEntryPage);
  const assets = new Map();
  const assetFetchFailures = [];

  while (queue.length > 0 && assets.size < MAX_ASSETS) {
    const url = queue.shift();
    if (assets.has(url)) continue;
    try {
      const source = await fetchText(url);
      assets.set(url, source);
      queue.push(...discoverAssetUrls(source, url));
    } catch (error) {
      assetFetchFailures.push({ url, reason: error.message ?? "BUNDLE_FETCH_FAILED" });
    }
  }

  const calls = [...assets.values()].map(extractSourceCalls);
  const rpcNames = unique(calls.flatMap((call) => call.rpcNames));
  const functionNames = unique(calls.flatMap((call) => call.functionNames));
  const registeredPaths = new Set(
    Object.values(OBSERVED_UPSTREAM_ROUTES).map((route) => route.path.split("?")[0]),
  );
  const missingRpc = rpcNames.filter((name) => !registeredPaths.has(`/rest/v1/rpc/${name}`));
  const missingFunctions = functionNames.filter((name) => !registeredPaths.has(`/functions/v1/${name}`));

  const complete = assetFetchFailures.length === 0 && queue.length === 0 && assets.size > 0;
  return {
    entryPage: pinnedEntryPage,
    assetsScanned: assets.size,
    complete,
    assetFetchFailures: assetFetchFailures.length,
    rpcLiteralCount: rpcNames.length,
    functionLiteralCount: functionNames.length,
    missingRpc,
    missingFunctions,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = await runBundleAudit();
    console.log(JSON.stringify(result));
    if (!result.complete || result.missingRpc.length > 0 || result.missingFunctions.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Bundle audit failed: ${error.message}`);
    process.exitCode = 1;
  }
}
