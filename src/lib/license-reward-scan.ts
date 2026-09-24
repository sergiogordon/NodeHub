type InventoryScanReadiness = {
  owner?: string | null;
  coverage?: { state?: string | null; detailsComplete?: boolean } | null;
  phase?: string | null;
  partial?: boolean;
  refreshing?: boolean;
  scanLoading?: boolean;
};

export function shouldAutoStartLicenseRewardScan({ owner, coverage, phase, partial, refreshing, scanLoading }: InventoryScanReadiness) {
  return Boolean(
    owner
    && owner !== "anonymous"
    && owner !== "signed-out"
    && coverage?.state === "complete"
    && coverage.detailsComplete !== false
    && phase === "ready"
    && partial !== true
    && refreshing !== true
    && scanLoading !== true,
  );
}
