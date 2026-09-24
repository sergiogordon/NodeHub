/**
 * Provider task families.
 *
 * The provider reports one `taskKey` per reward allocation, and the first-party
 * client resolves the family from that key alone: an allocation with no key is
 * the baseline Extended Telemetry family, and any other key is a named family
 * with a humanised label. NodeHub mirrors that resolver so the two surfaces
 * cannot disagree about which family an allocation belongs to.
 *
 * Only the two families the provider pays on today carry a reviewed label. Any
 * other key is still listed, but marked unverified, so an unfamiliar family is
 * never presented as a known one.
 */
export const CLI_TASK_KEY = "cli_task";
export const TELEMETRY_TASK_KEY = "__telemetry__";

type KnownFamily = { label: string; blurb: string };

const KNOWN_FAMILIES: Record<string, KnownFamily> = {
  [CLI_TASK_KEY]: {
    label: "Caller ID Testing",
    blurb: "CLI calls routed to your nodes for verification.",
  },
  [TELEMETRY_TASK_KEY]: {
    label: "Extended Telemetry",
    blurb: "Baseline always-on rewards for keeping your nodes online.",
  },
};

const UNKNOWN_BLURB = "A task family newly seen in your reward history.";

export type TaskFamily = {
  key: string;
  label: string;
  blurb: string;
  /** False when the key is one NodeHub has no reviewed label for. */
  known: boolean;
  isTelemetry: boolean;
};

/**
 * Provider keys reach labels, CSV cells, and DOM text, so an unknown key is
 * normalised into a readable name rather than passed through raw.
 */
function humanize(key: string) {
  const spaced = key.replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
  if (!spaced) return key;
  return spaced
    .split(/\s+/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function labelText(label: string) {
  return label.replace(/\bsnr\b/gi, "S&R");
}

/**
 * The provider's own discriminator. A missing, empty, or whitespace-only key is
 * the Extended Telemetry family, which is why a null key groups a row instead
 * of dropping it.
 */
export function resolveTaskFamilyKey(taskKey: string | null | undefined): string {
  const trimmed = taskKey?.trim();
  return trimmed ? trimmed : TELEMETRY_TASK_KEY;
}

export function taskFamily(taskKey: string | null | undefined): TaskFamily {
  const key = resolveTaskFamilyKey(taskKey);
  const known = KNOWN_FAMILIES[key];
  const isTelemetry = key === TELEMETRY_TASK_KEY;
  if (known) return { key, label: labelText(known.label), blurb: known.blurb, known: true, isTelemetry };
  return { key, label: labelText(humanize(key)), blurb: UNKNOWN_BLURB, known: false, isTelemetry };
}
