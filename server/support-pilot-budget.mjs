// Fixed, cumulative pilot envelope. Raising it requires a reviewed code change;
// an environment flag, new day, failed call or isolate restart cannot reset it.
export const SUPPORT_PILOT = Object.freeze({
  version: "luna-pilot-v1", maxRuns: 10, reservedMicroUsdPerRun: 100_000,
  maxModelCallsPerRun: 2, maxInputTokensPerCall: 128_000,
  maxOutputTokensPerCall: 2200, maxRequestBytes: 96_000,
});

export function pilotReservation() {
  return { ...SUPPORT_PILOT, reservationMicroUsd: SUPPORT_PILOT.reservedMicroUsdPerRun, settlement: "reserved_no_refund" };
}
