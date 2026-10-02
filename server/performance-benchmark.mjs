import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const BASE_URL = String(process.env.NODEHUB_PERF_BASE_URL ?? "http://localhost:5176").replace(/\/$/, "");
const RUNS = Number.parseInt(process.env.NODEHUB_PERF_RUNS ?? "5", 10);
const ROUTES = String(process.env.NODEHUB_PERF_ROUTES ?? "/api/session,/api/dashboard/summary,/api/statistics?page=1")
  .split(",")
  .map((path) => path.trim())
  .filter(Boolean);

if (!Number.isSafeInteger(RUNS) || RUNS < 1 || RUNS > 20) throw new Error("NODEHUB_PERF_RUNS must be an integer from 1 to 20");
if (!existsSync(join(DIST, "index.html"))) throw new Error("PERF_BUILD_MISSING: run npm run build first");

function filesUnder(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

function sizeOf(path) {
  const bytes = readFileSync(path);
  return { bytes: bytes.length, gzipBytes: gzipSync(bytes).length };
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return Math.round(sorted[index] * 100) / 100;
}

function distribution(values) {
  return {
    runs: values.length,
    minMs: percentile(values, 0.01),
    medianMs: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
    maxMs: percentile(values, 1),
  };
}

async function measureRoute(path) {
  const started = performance.now();
  const response = await fetch(BASE_URL + path, { headers: { accept: "application/json" }, cache: "no-store" });
  const body = await response.arrayBuffer();
  return { durationMs: performance.now() - started, status: response.status, bytes: body.byteLength };
}

const html = readFileSync(join(DIST, "index.html"), "utf8");
const assetPaths = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?]+)"/g)].map((match) => match[1]);
const assetFiles = filesUnder(join(DIST, "assets"));
const allJavaScript = assetFiles.filter((path) => path.endsWith(".js"));
const allStyles = assetFiles.filter((path) => path.endsWith(".css"));
const initialJavaScript = assetPaths.filter((path) => path.endsWith(".js")).map((path) => join(DIST, path.replace(/^\/assets\//, "assets/")));

const routeSamples = Object.fromEntries(ROUTES.map((path) => [path, []]));
const routeStatuses = Object.fromEntries(ROUTES.map((path) => [path, []]));
for (let run = 0; run < RUNS; run += 1) {
  const results = await Promise.all(ROUTES.map((path) => measureRoute(path)));
  results.forEach((result, index) => {
    const path = ROUTES[index];
    routeSamples[path].push(result.durationMs);
    routeStatuses[path].push({ status: result.status, bytes: result.bytes });
  });
}

const routeMetrics = Object.fromEntries(ROUTES.map((path) => [path, {
  timing: distribution(routeSamples[path]),
  statuses: routeStatuses[path],
}]));

const assetMetric = (paths) => {
  const result = paths.reduce((sum, path) => {
    const size = sizeOf(path);
    return { bytes: sum.bytes + size.bytes, gzipBytes: sum.gzipBytes + size.gzipBytes };
  }, { bytes: 0, gzipBytes: 0 });
  return { ...result, files: paths.map((path) => ({ path: relative(ROOT, path), ...sizeOf(path) })) };
};

console.log(JSON.stringify({
  baseUrl: BASE_URL,
  runs: RUNS,
  routes: routeMetrics,
  assets: {
    initialJavaScript: assetMetric(initialJavaScript),
    allJavaScript: assetMetric(allJavaScript),
    lazyJavaScript: assetMetric(allJavaScript.filter((path) => !initialJavaScript.includes(path))),
    styles: assetMetric(allStyles),
  },
}, null, 2));
