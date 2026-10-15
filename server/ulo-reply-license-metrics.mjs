import { supportBrainEvidenceForTarget } from "./support-target-evidence.mjs";

export function formatUptimePercent(fraction) {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  return `${Math.round(fraction * 100)}%`;
}

export function formatRewardMicros(micros) {
  if (!Number.isSafeInteger(micros) || micros < 0) return null;
  const dollars = micros / 1_000_000;
  if (dollars >= 1) return `$${dollars.toFixed(2)}`;
  if (dollars >= 0.01) return `$${dollars.toFixed(2)}`;
  if (micros > 0) return "under $0.01";
  return "$0";
}

/** Upbeat operator tip when 7d uptime is low; never shaming. */
export function uloReplyUptimeNudge(uptime7d) {
  if (typeof uptime7d !== "number" || !Number.isFinite(uptime7d)) return null;
  if (uptime7d < 0.2) {
    return "If uptime is under 20%, follow with a upbeat troubleshoot tip: keep the app open in the background, turn off battery optimization, use stable Wi-Fi, and confirm the license is still bound on this device.";
  }
  if (uptime7d < 0.5) {
    return "If uptime is under 50%, follow with a upbeat encouragement tip: leave the app running in the background, check battery saver settings, and stay on stable Wi-Fi so uptime can climb.";
  }
  return null;
}

export function buildUloReplyEvidenceFromTarget(target, metrics) {
  const base = supportBrainEvidenceForTarget(target);
  if (!metrics || metrics.licenseId !== target?.licenseId) return base;
  const readAt = metrics.readAt ?? target.readObservedAt ?? null;
  const out = {
    ...base,
    readAt,
    observedAt: readAt,
    sourceObservedAt: readAt,
  };
  if (typeof metrics.uptime7d === "number" && Number.isFinite(metrics.uptime7d)) {
    out.uptime = metrics.uptime7d;
    out.uptimeWindow = "7d";
  }
  const rewardWindows = {};
  if (Number.isSafeInteger(metrics.ups24hMicros)) rewardWindows.todayMicros = String(metrics.ups24hMicros);
  if (Number.isSafeInteger(metrics.ups7dMicros)) rewardWindows.last7DaysMicros = String(metrics.ups7dMicros);
  if (Object.keys(rewardWindows).length) out.rewardWindows = rewardWindows;
  return out;
}

export function uloReplyMetricsOperatorGuidance(metrics) {
  if (!metrics || metrics.licenseId == null) return "";
  const parts = [];
  if (typeof metrics.uptime7d === "number") {
    const pct = formatUptimePercent(metrics.uptime7d);
    parts.push(
      `Verified 7-day uptime for this license only is ${pct} (statistics.license-performance, read ${metrics.readAt}).`,
      "For earnings or uptime questions, mention that figure naturally in your own words (for example 'Looks like you've been at about 35% uptime this past week' and that uptime is a big driver of rewards). Never say 'The verified uptime reading for your license was…'. Vary the wording every time. Never quote 30-day uptime or any window other than the past week for uptime.",
    );
    const nudge = uloReplyUptimeNudge(metrics.uptime7d);
    if (nudge) parts.push(nudge);
  }
  if (Number.isSafeInteger(metrics.ups7dMicros)) {
    parts.push(`7-day rewards on this license are about ${formatRewardMicros(metrics.ups7dMicros)} when earnings are relevant.`);
  }
  if (!parts.length) {
    parts.push("No verified 7-day uptime or reward figures are available for this license. Do not invent percentages or dollar amounts.");
  } else {
    parts.push("Only cite numbers for this license. Never reference other users or licenses.");
  }
  return parts.join(" ");
}
