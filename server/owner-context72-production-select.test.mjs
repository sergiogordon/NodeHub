import test from 'node:test';
import assert from 'node:assert/strict';
import { selectOwnerContextFactory } from './owner-context72-production-select.mjs';
test('only exact string 1 chooses the wider private graph, without invoking either factory', () => {
  let invoked = 0;
  const old = () => { invoked++; }, current = () => { invoked++; };
  for (const flag of [undefined, null, '0', '', true, 1, 'true', ' 1', '1 ']) {
    assert.equal(selectOwnerContextFactory({ OWNER_BETA_CONTEXT_72H_ENABLED: flag }, old, current), old);
  }
  assert.equal(selectOwnerContextFactory(undefined, old, current), old);
  assert.equal(selectOwnerContextFactory({ OWNER_BETA_CONTEXT_72H_ENABLED: '1' }, old, current), current);
  assert.equal(invoked, 0);
});
