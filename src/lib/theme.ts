import { useEffect, useState } from "react";
import { THEME_STORAGE_KEY } from "./theme-constants";

export { THEME_STORAGE_KEY } from "./theme-constants";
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

export function useTheme() {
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
