import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { operatorRevoke } from './operator-revoke.mjs';

test('operator client defaults to dry run and explicitly requests execution', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-revoke-'));
  const file = join(dir, 'token');
  try {
    await writeFile(file, 'obviously-fake-token\n', { mode: 0o600 });
    const requests = [];
    const fetchImpl = async (url, options) => {
      requests.push({ url: String(url), ...options });
      return { ok: true, json: async () => ({ status: 'dry_run' }) };
    };
    const config = { env: { NODEHUB_OPERATOR_TOKEN_FILE: file }, fetchImpl };
    await operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN'], config);
    await operatorRevoke(['--license', 'fake-license', '--reason', 'REFUND', '--execute', '--idempotency-key', 'fake-key-value-12345'], config);
    assert.deepEqual(JSON.parse(requests[0].body), { leadId: 'fake-lead', reason: 'ADMIN', dryRun: true });
    assert.deepEqual(JSON.parse(requests[1].body), { licenseId: 'fake-license', reason: 'REFUND', dryRun: false, execute: true, idempotencyKey: 'fake-key-value-12345' });
    await assert.rejects(operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN', '--idempotency-key', 'short'], config));
    assert.equal(requests[0].redirect, 'manual');
    assert.equal(requests[0].url, 'https://manage.unetworknodes.io/api/operator/license-pass/revoke');
    await chmod(file, 0o644);
    await assert.rejects(operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN'], config), /permissions/);
    assert.equal(requests.length, 2);
    await assert.rejects(operatorRevoke(['--lead', 'a', '--license', 'b', '--reason', 'ADMIN'], config));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
