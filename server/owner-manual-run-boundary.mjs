export const OWNER_MANUAL_MARKER = 'owner-manual-in-place-v1';
export const OWNER_MANUAL_KEY_PREFIX = 'owner-manual-v1:';

// Private results share canonical quota rows but must not enter production's
// normal read/recovery/feedback cache or be replayed by its idempotency path.
export function isOwnerManualRun(value) {
  return value?.ownerBetaCapability === OWNER_MANUAL_MARKER
    || value?.ownerManualBetaAccountId !== undefined
    || typeof value?.idempotencyKey === 'string' && value.idempotencyKey.startsWith(OWNER_MANUAL_KEY_PREFIX);
}
export function assertProductionRun(value) {
  if (isOwnerManualRun(value)) {
    throw Object.assign(new Error('SUPPORT_RUN_NOT_FOUND'), { code: 'SUPPORT_RUN_NOT_FOUND', status: 404 });
  }
  return value;
}
