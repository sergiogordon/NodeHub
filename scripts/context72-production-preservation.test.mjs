import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {localGraph} from './context72-production-preservation.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('../docs/context72-production/legacy-source-graphs.json',import.meta.url)));
for (const [entry,graph] of Object.entries(manifest.graphs)) {
 test('preserves legacy source graph '+entry,()=>assert.deepEqual(localGraph(root,entry),graph));
}
