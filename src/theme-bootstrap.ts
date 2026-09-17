import { THEME_STORAGE_KEY } from "./lib/theme-constants";
import { ACCENT_EFFECTIVE_KEY } from "./lib/accent-constants";
import { applyAccent } from "./lib/accent";

let stored: string | null = null;
try { stored = localStorage.getItem(THEME_STORAGE_KEY); } catch { /* system preference still works without storage */ }
try {
  const theme = stored === "dark" || stored === "light"
    ? stored
    : (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#060606" : "#fcfcfc");
} catch {
  // The CSS variables provide the light fallback if storage or media queries
  // are unavailable during the very first paint.
}
try {
  // The per-identity accent is re-resolved once the account session loads; this
  // only keeps the very first paint from flashing the default green.
  applyAccent(localStorage.getItem(ACCENT_EFFECTIVE_KEY));
} catch {
  // Same fallback: the token defaults are already correct without an override.
}
