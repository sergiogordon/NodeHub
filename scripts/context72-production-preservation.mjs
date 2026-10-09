import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { createHash } from 'node:crypto';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function localGraph(root, entry) {
  const graph = new Map();
  const visit = file => {
    const path = resolve(root, file);
    if (graph.has(relative(root, path))) return;
    const bytes = readFileSync(path), source = bytes.toString();
    graph.set(relative(root, path), sha(bytes));
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])(\.[^'"\n]+)\1/g)) {
      const dependency = resolve(dirname(path), match[2]);
      if (existsSync(dependency)) visit(relative(root, dependency));
    }
  };
  visit(entry);
  return Object.fromEntries([...graph].sort());
}
export function assertPublicGraphPreserved(baseline, candidate) {
  const expected = localGraph(baseline, 'server/cloudflare-worker.mjs');
  const actual = localGraph(candidate, 'server/cloudflare-worker.mjs');
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('PUBLIC_PRODUCTION_GRAPH_CHANGED');
  return expected;
}
