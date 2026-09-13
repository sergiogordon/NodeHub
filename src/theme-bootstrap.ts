import { THEME_STORAGE_KEY } from "./lib/theme-constants";

let stored: string | null = null;
try { stored = localStorage.getItem(THEME_STORAGE_KEY); } catch { /* system preference still works without storage */ }
try {
  const theme = stored === "dark" || stored === "light"
    ? stored
    : (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#09090b" : "#f4f4f5");
} catch {
  // The CSS variables provide the light fallback if storage or media queries
  // are unavailable during the very first paint.
}
