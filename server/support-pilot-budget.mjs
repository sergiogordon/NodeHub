// Fixed, cumulative pilot envelope. Raising it requires a reviewed code change;
// an environment flag, new day, failed call or isolate restart cannot reset it.
export const SUPPORT_PILOT = Object.freeze({
  version: "luna-pilot-v1", maxRuns: 10, reservedMicroUsdPerRun: 100_000,
  maxModelCallsPerRun: 2, maxInputTokensPerCall: 128_000,
  maxOutputTokensPerCall: 2200, maxRequestBytes: 96_000,
});

// Reviewed CCV-only lifetime increase: original reservations remain counted.
const CCV_TENANT = "acct_0a61587b405e4210b9fce96dbf3b498b";
const CCV_REPLY_ALLOWANCE = Object.freeze({ ...SUPPORT_PILOT, version: "luna-ccv-reply-2026-10-08-v1", maxRuns: 50 });
export function supportPilotForTenant(tenantId) {
  return tenantId === CCV_TENANT ? CCV_REPLY_ALLOWANCE : SUPPORT_PILOT;
}

export function pilotReservation(tenantId) {
  const policy = supportPilotForTenant(tenantId);
  return { ...policy, reservationMicroUsd: policy.reservedMicroUsdPerRun, settlement: "reserved_no_refund" };
}
