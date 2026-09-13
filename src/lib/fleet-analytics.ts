export type FleetAnalyticsRow = {
  ups24hMicros: number;
  ups7dMicros: number;
  ups30dMicros: number;
  upsAllMicros: number;
};

export type FleetAnalyticsWindow = {
  key: "24H" | "7D" | "30D" | "All";
  label: string;
  earningLicenses: number | null;
  totalRewardsMicros: bigint | null;
};

const WINDOWS = [
  ["24H", "24H", "ups24hMicros"],
  ["7D", "7D", "ups7dMicros"],
  ["30D", "30D", "ups30dMicros"],
  ["All", "Lifetime", "upsAllMicros"],
] as const;

export function buildFleetAnalytics(rows: FleetAnalyticsRow[]): FleetAnalyticsWindow[] {
  return WINDOWS.map(([key, label, field]) => {
    let total = 0n;
    let complete = true;
    let earningLicenses = 0;
    for (const row of rows) {
      const value = row[field];
      if (!Number.isSafeInteger(value)) {
        complete = false;
        continue;
      }
      if (value > 0) earningLicenses += 1;
      total += BigInt(value);
    }
    return { key, label, earningLicenses: complete ? earningLicenses : null, totalRewardsMicros: complete ? total : null };
  });
}
