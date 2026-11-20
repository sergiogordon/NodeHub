// GET-only parity check between the current Worker front door and the Vercel one.
//   node scripts/vercel-parity-check.mjs <old-base-url> <new-base-url>
// Exits 1 when status or any compared header differs. No auth, no mutations.
import { fileURLToPath } from "node:url";

export const COMPARED_HEADERS = Object.freeze([
  "content-type",
  "cache-control",
  "content-security-policy",
  "strict-transport-security",
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
  "permissions-policy",
]);

const STATIC_PATHS = ["/", "/robots.txt", "/sitemap.xml", "/llms.txt", "/api/health", "/does-not-exist"];

async function get(base, path) {
  const res = await fetch(new URL(path, base), { method: "GET", redirect: "manual", headers: { accept: "*/*" } });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

export function findHashedAsset(html) {
  return html.match(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/)?.[1] ?? null;
}

export function diffResponses(path, a, b) {
  const rows = [];
  if (a.status !== b.status) rows.push({ path, field: "status", old: String(a.status), new: String(b.status) });
  for (const name of COMPARED_HEADERS) {
    const x = a.headers.get(name) ?? "(none)";
    const y = b.headers.get(name) ?? "(none)";
    if (x !== y) rows.push({ path, field: name, old: x, new: y });
  }
  return rows;
}

export async function runParity(oldBase, newBase, write = console.log) {
  const paths = [...STATIC_PATHS];
  const home = await get(oldBase, "/");
  const asset = findHashedAsset(home.text);
  if (asset) paths.splice(1, 0, asset);
  else write("warning: no hashed asset found in the old index; skipping the /assets check");
  const diffs = [];
  for (const path of paths) {
    const [a, b] = await Promise.all([get(oldBase, path), get(newBase, path)]);
    const rows = diffResponses(path, a, b);
    diffs.push(...rows);
    write(`${rows.length ? "DIFF" : "ok  "} ${path}  old=${a.status} new=${b.status}`);
  }
  if (diffs.length) {
    write("\npath | field | old | new");
    for (const d of diffs) write(`${d.path} | ${d.field} | ${d.old} | ${d.new}`);
  }
  return diffs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [oldBase, newBase] = process.argv.slice(2);
  if (!oldBase || !newBase) {
    console.error("usage: node scripts/vercel-parity-check.mjs <old-base-url> <new-base-url>");
    process.exit(2);
  }
  const diffs = await runParity(oldBase, newBase);
  process.exit(diffs.length ? 1 : 0);
}
