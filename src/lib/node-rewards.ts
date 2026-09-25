import type { FleetPerformanceScan } from "./bff-client";

export type NodeRewardLicense = {
  licenseId: string;
  alias: string | null;
  rewards7dMicros: number | null;
};

export type NodeRewardGroup = {
  nodeId: string;
  licenses: NodeRewardLicense[];
  licenseCount: number;
  /** Null when any assigned license omitted a usable 7-day reward value. */
  earningLicenseCount: number | null;
  /** Null when any assigned license omitted a usable 7-day reward value. */
  rewards7dMicros: bigint | null;
  unreportedRewardCount: number;
};

export type NodeRewardSummary = {
  nodes: NodeRewardGroup[];
  licensesWithoutNodeId: number;
};

function usableMicros(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Aggregate an ownership-checked complete scan by the node ID returned for
 * each license. Missing node IDs stay outside node totals, and incomplete
 * reward coverage withholds that node's aggregate instead of understating it.
 */
export function summarizeNodeRewards(scan: FleetPerformanceScan): NodeRewardSummary {
  const groups = new Map<string, { licenses: NodeRewardLicense[]; rewards: bigint; earning: number; unreported: number }>();
  let licensesWithoutNodeId = 0;

  for (const row of scan.rows) {
    const nodeId = typeof row.nodeId === "string" && row.nodeId.trim() ? row.nodeId : null;
    if (!nodeId) {
      licensesWithoutNodeId += 1;
      continue;
    }

    let group = groups.get(nodeId);
    if (!group) {
      group = { licenses: [], rewards: 0n, earning: 0, unreported: 0 };
      groups.set(nodeId, group);
    }

    const rewards7dMicros = usableMicros(row.ups7dMicros);
    group.licenses.push({ licenseId: row.licenseId ?? "", alias: row.alias ?? null, rewards7dMicros });
    if (rewards7dMicros === null) {
      group.unreported += 1;
    } else {
      group.rewards += BigInt(rewards7dMicros);
      if (rewards7dMicros > 0) group.earning += 1;
    }
  }

  const nodes = [...groups.entries()].map(([nodeId, group]): NodeRewardGroup => {
    group.licenses.sort((left, right) => {
      if (left.rewards7dMicros === null || right.rewards7dMicros === null) {
        if (left.rewards7dMicros !== right.rewards7dMicros) return left.rewards7dMicros === null ? 1 : -1;
      } else if (left.rewards7dMicros !== right.rewards7dMicros) {
        return right.rewards7dMicros - left.rewards7dMicros;
      }
      return left.licenseId.localeCompare(right.licenseId);
    });
    const rewardsComplete = group.unreported === 0;
    return {
      nodeId,
      licenses: group.licenses,
      licenseCount: group.licenses.length,
      earningLicenseCount: rewardsComplete ? group.earning : null,
      rewards7dMicros: rewardsComplete ? group.rewards : null,
      unreportedRewardCount: group.unreported,
    };
  });

  return { nodes, licensesWithoutNodeId };
}
