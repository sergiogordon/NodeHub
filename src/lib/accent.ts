import {
  ACCENT_ATTRIBUTE,
  ACCENT_EFFECTIVE_KEY,
  ACCENT_STORAGE_PREFIX,
  DEFAULT_ACCENT,
  findAccentPreset,
} from "./accent-constants";

// Every accent-derived token in `index.css` is listed here. A chosen color
// produces one value per slot per theme, and the stylesheet resolves the live
// tokens from whichever bundle matches `data-theme`.
export const ACCENT_SLOTS = Object.freeze([
  "accent",
  "accent-hover",
  "accent-strong",
  "accent-soft",
  "accent-ink",
  "button-bg",
  "blue",
  "blue-soft",
  "focus",
  "status-online",
  "status-online-ink",
  "status-online-soft",
  "nav-selected",
  "nav-selected-ink",
  "chart-line",
  "chart-fill",
  "chart-secondary",
  "chart-bar-top",
  "chart-bar-bottom",
] as const);

export type AccentSlot = (typeof ACCENT_SLOTS)[number];
export type AccentTheme = "light" | "dark";
export type AccentTokens = { light: Record<AccentSlot, string>; dark: Record<AccentSlot, string> };
export type AccentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type Rgb = { r: number; g: number; b: number };

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const LIGHT_SURFACE: Rgb = { r: 255, g: 255, b: 255 };
// Mix targets match the neutral operator canvas. A green-cast surface here
// tints every derived soft and nav color even after the accent changes.
const DARK_SURFACE: Rgb = { r: 6, g: 6, b: 6 };
const DARK_INK: Rgb = { r: 17, g: 17, b: 17 };

function clamp255(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function rgbFromHex(hex: string): Rgb {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function toHex(color: Rgb): string {
  return "#" + [color.r, color.g, color.b].map(value => clamp255(value).toString(16).padStart(2, "0")).join("");
}

function mix(from: Rgb, to: Rgb, weight: number): Rgb {
  const w = Math.max(0, Math.min(1, weight));
  return { r: from.r + (to.r - from.r) * w, g: from.g + (to.g - from.g) * w, b: from.b + (to.b - from.b) * w };
}

function channelLuminance(value: number): number {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: Rgb): number {
  return 0.2126 * channelLuminance(color.r) + 0.7152 * channelLuminance(color.g) + 0.0722 * channelLuminance(color.b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function ensureContrast(color: Rgb, background: Rgb, target: number, extreme: Rgb): Rgb {
  if (contrastRatio(color, background) >= target) return color;
  let best = color;
  for (let step = 1; step <= 100; step += 1) {
    const candidate = mix(color, extreme, step / 100);
    if (contrastRatio(candidate, background) >= target) return candidate;
    best = candidate;
  }
  return best;
}

// A near-white or near-black choice would produce invisible tints, so the
// source color is first pulled into a band where a tint and an ink both read.
function clampLuminance(color: Rgb, min: number, max: number): Rgb {
  const luminance = relativeLuminance(color);
  if (luminance > max) {
    for (let step = 1; step <= 100; step += 1) {
      const candidate = mix(color, BLACK, step / 100);
      if (relativeLuminance(candidate) <= max) return candidate;
    }
    return BLACK;
  }
  if (luminance < min) {
    for (let step = 1; step <= 100; step += 1) {
      const candidate = mix(color, WHITE, step / 100);
      if (relativeLuminance(candidate) >= min) return candidate;
    }
    return WHITE;
  }
  return color;
}

// Prefer the ink with the most headroom so a saturated mid-tone can still get
// a legible label instead of a fixed white or black.
function inkFor(background: Rgb): Rgb {
  return contrastRatio(background, WHITE) >= contrastRatio(background, DARK_INK) ? WHITE : DARK_INK;
}

export function normalizeAccentHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const raw = match[1].toLowerCase();
  const full = raw.length === 3 ? raw.split("").map(character => character + character).join("") : raw;
  return `#${full}`;
}

// Accepts a preset id ("violet"), a hex string ("#7C3AED"), or a bare hex
// ("7c3aed"). Returns null for anything else so callers can ignore bad input
// instead of persisting it.
export function parseAccentInput(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const preset = findAccentPreset(value.trim().toLowerCase());
  return preset?.hex ?? normalizeAccentHex(value);
}

export function resolveAccentColor(value: unknown): string {
  return parseAccentInput(value) ?? DEFAULT_ACCENT;
}

export function isDefaultAccent(value: string): boolean {
  return normalizeAccentHex(value) === DEFAULT_ACCENT;
}

export function accentTokenName(theme: AccentTheme, slot: AccentSlot): string {
  return `--accent-${theme}-${slot}`;
}

export function accentTokens(value: unknown): AccentTokens {
  const base = clampLuminance(rgbFromHex(resolveAccentColor(value)), 0.045, 0.6);

  const lightAccent = ensureContrast(base, LIGHT_SURFACE, 4.5, BLACK);
  const lightStrong = ensureContrast(lightAccent, LIGHT_SURFACE, 6, BLACK);
  const lightHover = mix(lightAccent, BLACK, 0.1);
  const lightSoft = mix(base, WHITE, 0.88);
  const lightNav = mix(base, BLACK, 0.86);
  const lightNavInk = mix(base, WHITE, 0.78);

  const darkAccent = ensureContrast(base, DARK_SURFACE, 8, WHITE);
  const darkStrong = ensureContrast(darkAccent, DARK_SURFACE, 10, WHITE);
  const darkHover = mix(darkAccent, WHITE, 0.08);
  const darkSoft = mix(base, DARK_SURFACE, 0.88);
  const darkNav = mix(base, DARK_SURFACE, 0.8);
  const darkNavInk = ensureContrast(mix(base, WHITE, 0.35), darkNav, 4.5, WHITE);

  return {
    light: {
      accent: toHex(lightAccent),
      "accent-hover": toHex(lightHover),
      "accent-strong": toHex(lightStrong),
      "accent-soft": toHex(lightSoft),
      "accent-ink": toHex(inkFor(lightStrong)),
      "button-bg": toHex(lightStrong),
      blue: toHex(lightAccent),
      "blue-soft": toHex(lightSoft),
      focus: toHex(lightAccent),
      "status-online": toHex(lightAccent),
      "status-online-ink": toHex(lightStrong),
      "status-online-soft": toHex(lightSoft),
      "nav-selected": toHex(lightNav),
      "nav-selected-ink": toHex(lightNavInk),
      "chart-line": toHex(lightAccent),
      "chart-fill": toHex(mix(base, WHITE, 0.78)),
      "chart-secondary": toHex(lightHover),
      "chart-bar-top": toHex(mix(base, WHITE, 0.45)),
      "chart-bar-bottom": toHex(lightAccent),
    },
    dark: {
      accent: toHex(darkAccent),
      "accent-hover": toHex(darkHover),
      "accent-strong": toHex(darkStrong),
      "accent-soft": toHex(darkSoft),
      "accent-ink": toHex(inkFor(darkAccent)),
      "button-bg": toHex(darkAccent),
      blue: toHex(darkAccent),
      "blue-soft": toHex(darkSoft),
      focus: toHex(darkAccent),
      "status-online": toHex(darkAccent),
      "status-online-ink": toHex(darkStrong),
      "status-online-soft": toHex(darkSoft),
      "nav-selected": toHex(darkNav),
      "nav-selected-ink": toHex(darkNavInk),
      "chart-line": toHex(darkAccent),
      "chart-fill": toHex(darkSoft),
      "chart-secondary": toHex(darkHover),
      "chart-bar-top": toHex(mix(darkAccent, WHITE, 0.1)),
      "chart-bar-bottom": toHex(mix(darkAccent, BLACK, 0.2)),
    },
  };
}

function storageFor(storage?: AccentStorage): AccentStorage | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try { return window.localStorage; } catch { return null; }
}

export function accentStorageKey(identity: string): string {
  return `${ACCENT_STORAGE_PREFIX}${encodeURIComponent(identity.trim().toLowerCase())}`;
}

export function readAccentColor(identity: string, storage?: AccentStorage): string | null {
  const store = storageFor(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(accentStorageKey(identity));
    return raw === null ? null : normalizeAccentHex(raw);
  } catch {
    return null;
  }
}

export function writeAccentColor(identity: string, value: string | null, storage?: AccentStorage): void {
  const store = storageFor(storage);
  if (!store) return;
  const key = accentStorageKey(identity);
  const normalized = value === null ? null : normalizeAccentHex(value);
  if (value !== null && !normalized) return;
  try {
    if (normalized === null) store.removeItem(key);
    else store.setItem(key, normalized);
  } catch {
    // Storage can be disabled; the in-memory value still applies for this session.
  }
}

// The last applied accent is mirrored under one key so the first paint can
// resolve it before the account identity is known.
export function readEffectiveAccent(storage?: AccentStorage): string | null {
  const store = storageFor(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(ACCENT_EFFECTIVE_KEY);
    return raw === null ? null : normalizeAccentHex(raw);
  } catch {
    return null;
  }
}

export function writeEffectiveAccent(value: string | null, storage?: AccentStorage): void {
  const store = storageFor(storage);
  if (!store) return;
  try {
    if (value === null) store.removeItem(ACCENT_EFFECTIVE_KEY);
    else store.setItem(ACCENT_EFFECTIVE_KEY, value);
  } catch {
    // Same as above: a blocked store must not break the preference.
  }
}

// Applying the default clears the override entirely so the hand-tuned token
// defaults stay byte-for-byte what the design system declares.
export function applyAccent(value: unknown, root?: HTMLElement): void {
  const element = root ?? (typeof document === "undefined" ? null : document.documentElement);
  if (!element) return;
  const normalized = parseAccentInput(value);
  for (const theme of ["light", "dark"] as const) {
    for (const slot of ACCENT_SLOTS) element.style.removeProperty(accentTokenName(theme, slot));
  }
  if (!normalized || isDefaultAccent(normalized)) {
    element.removeAttribute(ACCENT_ATTRIBUTE);
    return;
  }
  const tokens = accentTokens(normalized);
  for (const theme of ["light", "dark"] as const) {
    for (const slot of ACCENT_SLOTS) element.style.setProperty(accentTokenName(theme, slot), tokens[theme][slot]);
  }
  element.setAttribute(ACCENT_ATTRIBUTE, normalized);
}
