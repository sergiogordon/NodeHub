export function supportBrainEvidenceForTarget(target) {
  const status = target?.status ?? {};
  const eligibility = target?.eligibility ?? {};
  return {
    leaseState: status.isLeased === true ? "leased" : status.isLeased === false ? "not_leased" : undefined,
    boundState: status.isBound === true ? "bound" : status.isBound === false ? "unbound" : undefined,
    attestationState: status.attested === true ? "attested" : status.attested === false ? "not_attested" : undefined,
    deviceState: status.deviceName ?? undefined,
      // The current inventory projection supplies no uptime period. Do not
      // turn that unwindowed value into a customer-facing measurement.
      uptime: typeof status.uptime === "number" && target?.uptimeWindow ? status.uptime : undefined,
      uptimeWindow: target?.uptimeWindow ?? undefined,
      observedAt: target?.sourceObservedAt ?? null,
      readAt: target?.readObservedAt ?? null,
    lastCheckIn: status.lastCheckIn ?? undefined,
    rewardWindows: target?.rewardWindows ?? undefined,
    pendingRewards: target?.pendingRewards ?? undefined,
    taskState: target?.taskState ?? undefined,
    withdrawalStatus: target?.withdrawalStatus ?? undefined,
    withdrawalReference: target?.withdrawalReference ?? undefined,
    offerEligibility: target?.offerEligibility ?? undefined,
      accountState: eligibility.isEligible === true ? "messaging_eligible" : eligibility.reason ?? "unknown",
      onlineState: typeof status.isOnline === "boolean" ? status.isOnline : undefined,
      providerFlag: typeof status.flagged === "boolean" ? status.flagged : undefined,
      leaseWindow: target?.leaseStartAt && target?.leaseEndAt ? { startAt: target.leaseStartAt, endAt: target.leaseEndAt } : undefined,
    leaseEndAt: target?.leaseEndAt ?? undefined,
  };
}

