import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authenticateOperatorRevoke, strictRevokeAttribution, strictRevokeListProof } from './license-pass-revoke.mjs';

test('operator capability authentication requires configured SHA-256 and a well-formed matching bearer', async () => {
  const fakeCredential = 'synthetic-only-operator-credential-0001';
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fakeCredential)));
  const hash = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  assert.equal(await authenticateOperatorRevoke(`Bearer ${fakeCredential}`, ''), 'disabled');
  assert.equal(await authenticateOperatorRevoke(`Bearer ${fakeCredential}`, 'bad'), 'disabled');
  assert.equal(await authenticateOperatorRevoke('', hash), 'unauthorized');
  assert.equal(await authenticateOperatorRevoke('Bearer short', hash), 'unauthorized');
  assert.equal(await authenticateOperatorRevoke('Bearer synthetic-only-operator-credential-0002', hash), 'unauthorized');
  assert.equal(await authenticateOperatorRevoke(`Bearer ${fakeCredential}`, hash), 'authorized');
});

test('strict list proof rejects incomplete or contradictory observations', () => {
  const complete = { isLeased: false, isBound: false, leaseState: 'not_leased', leaseTo: '2026-01-01T00:00:00.000Z' };
  assert.equal(strictRevokeListProof(complete), true);
  for (const leaseTo of [undefined, null, '', ' ']) {
    assert.equal(strictRevokeListProof({ ...complete, leaseTo, isLeased: false }), true);
    assert.equal(strictRevokeListProof({ ...complete, leaseTo, isLeased: null }), false);
  }
  assert.equal(strictRevokeListProof({ ...complete, isBound: null }), false);
  assert.equal(strictRevokeListProof({ ...complete, leaseState: 'awaiting_claim' }), false);
  assert.equal(strictRevokeListProof({ ...complete, leaseState: null }), false);
  const { leaseState: _ignored, ...withoutState } = complete;
  assert.equal(strictRevokeListProof(withoutState), true);
});

test('strict attribution uses code before the end-window fallback', async () => {
  const endAt = '2026-01-01T00:00:00.000Z';
  const allocation = { leaseEndAt: endAt };
  const reservation = { leaseCode: 'SYNTHETIC-CODE-A' };
  assert.equal(await strictRevokeAttribution({ leaseCode: 'SYNTHETIC-CODE-A', endAt }, reservation, allocation), true);
  assert.equal(await strictRevokeAttribution({ leaseCode: 'SYNTHETIC-CODE-B', endAt }, reservation, allocation), false);
  assert.equal(await strictRevokeAttribution({ endAt }, reservation, allocation), true);
  assert.equal(await strictRevokeAttribution({}, reservation, allocation), false);
});
