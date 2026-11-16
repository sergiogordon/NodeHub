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
    await operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN', '--reissue'], config);
    assert.deepEqual(JSON.parse(requests[2].body), { action: 'reissue', leadId: 'fake-lead', reason: 'ADMIN', dryRun: true });
    await operatorRevoke(['--license', 'fake-license', '--reason', 'ADMIN', '--reissue', '--execute', '--idempotency-key', 'fake-reissue-key-12345'], config);
    assert.deepEqual(JSON.parse(requests[3].body), { action: 'reissue', licenseId: 'fake-license', reason: 'ADMIN', dryRun: false, execute: true, idempotencyKey: 'fake-reissue-key-12345' });
    await assert.rejects(operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN', '--reissue', '--reissue'], config));
    await operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN', '--base-url', 'http://127.0.0.1:8787'], config);
    assert.equal(requests[4].url, 'http://127.0.0.1:8787/api/operator/license-pass/revoke');
    await assert.rejects(operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN', '--base-url', 'http://external.invalid'], config));
    await chmod(file, 0o644);
    await assert.rejects(operatorRevoke(['--lead', 'fake-lead', '--reason', 'ADMIN'], config), /permissions/);
    assert.equal(requests.length, 5);
    await assert.rejects(operatorRevoke(['--lead', 'a', '--license', 'b', '--reason', 'ADMIN'], config));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('CLI prints JSON and returns a distinct exit code for each outcome', async () => {
  const { runOperatorRevokeCli, OPERATOR_EXIT_CODES } = await import('./operator-revoke.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'operator-revoke-status-'));
  const file = join(dir, 'token');
  try {
    await writeFile(file, 'obviously-fake-token\n', { mode: 0o600 });
    for (const [status, expected] of [['revoked', 0], ['reissued', 0], ['dry_run', 2], ['unknown_retry', 3], ['refused', 4]]) {
      let output = '', errors = '';
      const result = { status, old_code_rejection: 'unverified' };
      const code = await runOperatorRevokeCli(['--lead', 'fake-lead', '--reason', 'ADMIN'], {
        env: { NODEHUB_OPERATOR_TOKEN_FILE: file },
        fetchImpl: async () => ({ ok: status !== 'refused', json: async () => result }),
        stdout: { write: value => { output += value; } }, stderr: { write: value => { errors += value; } },
      });
      assert.equal(code, expected);
      assert.deepEqual(JSON.parse(output), result);
      assert.equal(errors, '');
      assert.ok(!output.includes('obviously-fake-token'));
    }
    let invalidOutput = '';
    const invalidCode = await runOperatorRevokeCli(['--lead', 'fake-lead', '--reason', 'ADMIN', '--reissue'], {
      env: { NODEHUB_OPERATOR_TOKEN_FILE: file }, fetchImpl: async () => ({ ok: false, json: async () => ({ status: 'reissued' }) }),
      stdout: { write: value => { invalidOutput += value; } }, stderr: { write: () => {} },
    });
    assert.equal(invalidCode, OPERATOR_EXIT_CODES.error);
    assert.equal(JSON.parse(invalidOutput).status, 'reissued');
    let output = '', errors = '';
    const io = { env: { NODEHUB_OPERATOR_TOKEN_FILE: file }, stdout: { write: value => { output += value; } }, stderr: { write: value => { errors += value; } } };
    assert.equal(await runOperatorRevokeCli(['--license', 'fake-id', '--reason', 'ADMIN'], { ...io, fetchImpl: async () => { throw new Error('obviously-fake-token'); } }), OPERATOR_EXIT_CODES.error);
    assert.equal(output, '');
    assert.ok(!errors.includes('obviously-fake-token'));
    errors = '';
    assert.equal(await runOperatorRevokeCli(['--license', 'fake-id', '--reason', 'ADMIN'], { ...io, fetchImpl: async () => ({ ok: true, json: async () => ({ status: 'refused', echoed: 'obviously-fake-token' }) }) }), OPERATOR_EXIT_CODES.error);
    assert.equal(output, '');
    assert.ok(!errors.includes('obviously-fake-token'));
    await chmod(file, 0o644);
    assert.equal(await runOperatorRevokeCli(['--license', 'fake-id', '--reason', 'ADMIN'], { ...io, fetchImpl: async () => { throw new Error('unexpected fetch'); } }), OPERATOR_EXIT_CODES.error);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
