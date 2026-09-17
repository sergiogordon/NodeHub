import { useCallback, useEffect, useState } from "react";
import { THEME_STORAGE_KEY } from "./theme-constants";
import { ACCENT_PALETTE, DEFAULT_ACCENT } from "./accent-constants";
import { accentStorageKey, applyAccent, parseAccentInput, readAccentColor, writeAccentColor, writeEffectiveAccent } from "./accent";

export { THEME_STORAGE_KEY } from "./theme-constants";
export { ACCENT_PALETTE, DEFAULT_ACCENT } from "./accent-constants";
export type { AccentPreset } from "./accent-constants";
export type Theme = "light" | "dark";

function isTheme(value: string | null): value is Theme {
  return value === "light" || value === "dark";
}

function readStoredTheme(): Theme | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

export function getInitialTheme(): Theme {
  if (typeof document !== "undefined" && isTheme(document.documentElement.dataset.theme ?? null)) {
    return document.documentElement.dataset.theme as Theme;
  }
  const stored = readStoredTheme();
  if (stored) return stored;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: Theme) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#060606" : "#fcfcfc");
}

function storeTheme(theme: Theme) {
  try { window.localStorage.setItem(THEME_STORAGE_KEY, theme); } catch { /* storage may be disabled */ }
}

function useThemeState() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key && event.key !== THEME_STORAGE_KEY) return;
      setTheme(isTheme(event.newValue) ? event.newValue : window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onSystemChange = () => {
      if (!readStoredTheme()) setTheme(media.matches ? "dark" : "light");
    };
    media.addEventListener?.("change", onSystemChange);
    return () => media.removeEventListener?.("change", onSystemChange);
  }, []);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    storeTheme(next);
    applyTheme(next);
    setTheme(next);
  };

  return { theme, toggle };
}

export type AccentControls = {
  accent: string;
  setAccentColor: (value: string) => void;
  resetAccent: () => void;
};

// The accent is scoped to the signed-in identity, so the hook needs the same
// `walletAddress ?? "signed-out"` value the rest of the app uses. Without an
// identity the accent stays inert: `ThemeToggle` calls `useTheme()` and must
// never write or apply a preference it does not own.
function useAccentState(identity?: string): AccentControls {
  const scoped = typeof identity === "string";
  const [accent, setAccent] = useState<string>(() => (scoped ? readAccentColor(identity!) ?? DEFAULT_ACCENT : DEFAULT_ACCENT));

  useEffect(() => {
    if (!scoped) return;
    const next = readAccentColor(identity!) ?? DEFAULT_ACCENT;
    setAccent(next);
    applyAccent(next);
    writeEffectiveAccent(next);
  }, [identity, scoped]);

  useEffect(() => {
    if (!scoped) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key && event.key !== accentStorageKey(identity!)) return;
      const next = readAccentColor(identity!) ?? DEFAULT_ACCENT;
      setAccent(next);
      applyAccent(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [identity, scoped]);

  const setAccentColor = useCallback((value: string) => {
    if (!scoped) return;
    const next = parseAccentInput(value);
    if (!next) return;
    writeAccentColor(identity!, next);
    setAccent(next);
    applyAccent(next);
    writeEffectiveAccent(next);
  }, [identity, scoped]);

  const resetAccent = useCallback(() => {
    if (!scoped) return;
    writeAccentColor(identity!, null);
    setAccent(DEFAULT_ACCENT);
    applyAccent(DEFAULT_ACCENT);
    writeEffectiveAccent(DEFAULT_ACCENT);
  }, [identity, scoped]);

  return { accent, setAccentColor, resetAccent };
}

export function useTheme(): { theme: Theme; toggle: () => void };
export function useTheme(identity: string): { theme: Theme; toggle: () => void } & AccentControls;
export function useTheme(identity?: string) {
  const { theme, toggle } = useThemeState();
  const { accent, setAccentColor, resetAccent } = useAccentState(identity);
  return { theme, toggle, accent, setAccentColor, resetAccent };
}
