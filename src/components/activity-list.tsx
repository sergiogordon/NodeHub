import { formatDate, formatRewardsUsd, parseMicros, utcDay } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";

export type ActivityDay = {
  date: string;
  amountMicros?: string | number | bigint | null;
  uptime?: number | null;
  buckets?: string[] | null;
};

function weekday(date: string) {
  const day = utcDay(date);
  if (day === null) return "";
  return new Date(day).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
}

export function ActivityList({ days, empty }: { days: ActivityDay[]; empty: string }) {
  if (!days.length) return <p className="py-8 text-sm text-[var(--text-muted)]">{empty}</p>;
  return <ol className="activity-list" aria-label="License daily activity">
    {days.map(day => {
      const amount = parseMicros(day.amountMicros ?? null);
      const earned = amount !== null && amount > 0n;
      const none = amount !== null && amount === 0n;
      const tasks = [...new Set(day.buckets ?? [])].filter(Boolean);
      return <li key={day.date} className={"activity-row" + (earned ? " activity-row-earned" : "")}>
        <span aria-hidden="true" className={"status-dot " + (earned ? "status-dot-live" : none ? "" : "status-dot-warning")} />
        <div className="min-w-0 flex-1">
          <p className="activity-day"><span className="activity-weekday">{weekday(day.date)}</span> {formatDate(day.date)} <span className="activity-utc">UTC</span></p>
          <p className="activity-meta">{earned ? (tasks[0] ?? "Earnings recorded") : none ? "No earnings" : "Rewards unavailable"}</p>
        </div>
        <p className={"activity-uptime" + (typeof day.uptime === "number" && day.uptime < 0.6 ? " is-low" : "")}>{formatUptime(day.uptime)} <span>uptime</span></p>
        <p className={"activity-reward" + (earned ? " is-earned" : "")}>{amount === null || none ? "—" : formatRewardsUsd(amount)}</p>
      </li>;
    })}
  </ol>;
}
