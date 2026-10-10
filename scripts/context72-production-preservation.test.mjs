import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {localGraph} from './context72-production-preservation.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('../docs/context72-production/legacy-source-graphs.json',import.meta.url)));
const delta=JSON.parse(readFileSync(new URL('../docs/context72-production/license-pass-reviewed-delta.json',import.meta.url)));
for (const [entry,graph] of Object.entries(manifest.graphs)) {
 test('preserves legacy source graph except the pinned License Pass delta '+entry,()=>{
  const expected={...graph};
  for(const [path,change] of Object.entries(delta.graphs[entry])) {
   assert.equal(graph[path]??null,change.before,'delta must bind the unchanged deployed baseline');
   if(change.after===null) delete expected[path]; else expected[path]=change.after;
  }
  assert.deepEqual(localGraph(root,entry),expected);
 });
}
