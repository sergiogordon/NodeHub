import { Moon, Sun } from "lucide-react";
import { useTheme } from "../lib/theme";
import { Button } from "./ui/button";

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === "dark";
  const nextLabel = dark ? "Switch to light theme" : "Switch to dark theme";
  return <Button
    variant="ghost"
    size="icon"
    onClick={toggle}
    aria-label={nextLabel}
    aria-pressed={dark}
    title={nextLabel}
    data-theme-toggle="true"
  >
    {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    <span className="sr-only">{nextLabel}</span>
  </Button>;
}
