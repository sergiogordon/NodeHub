// Accent preferences are a per-browser, per-identity choice. They stay
// client-side because the upstream `wallet.settings` write route is not
// authorized or read back, so there is no verified place to persist them.
export const ACCENT_STORAGE_PREFIX = "nodehub.accent.v1:";
export const ACCENT_EFFECTIVE_KEY = "nodehub.accent.effective.v1";
export const ACCENT_ATTRIBUTE = "data-user-accent";
export const DEFAULT_ACCENT = "#0b8f4e";

export type AccentPreset = { id: string; label: string; hex: string };

export const ACCENT_PALETTE: readonly AccentPreset[] = Object.freeze([
  Object.freeze({ id: "green", label: "Green", hex: "#0b8f4e" }),
  Object.freeze({ id: "teal", label: "Teal", hex: "#0f9c8b" }),
  Object.freeze({ id: "cyan", label: "Cyan", hex: "#0d8ecf" }),
  Object.freeze({ id: "blue", label: "Blue", hex: "#2563eb" }),
  Object.freeze({ id: "indigo", label: "Indigo", hex: "#4f46e5" }),
  Object.freeze({ id: "violet", label: "Violet", hex: "#7c3aed" }),
  Object.freeze({ id: "magenta", label: "Magenta", hex: "#c026d3" }),
  Object.freeze({ id: "rose", label: "Rose", hex: "#e11d48" }),
  Object.freeze({ id: "red", label: "Red", hex: "#d23b3b" }),
  Object.freeze({ id: "orange", label: "Orange", hex: "#e2680f" }),
  Object.freeze({ id: "amber", label: "Amber", hex: "#c98a08" }),
  Object.freeze({ id: "lime", label: "Lime", hex: "#4f9d0a" }),
]);

export function findAccentPreset(value: string): AccentPreset | null {
  return ACCENT_PALETTE.find(preset => preset.id === value) ?? null;
}
