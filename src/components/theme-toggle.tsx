import { Moon, Sun } from "lucide-react";
import { useTheme, type Theme } from "../lib/theme";
import { Button } from "./ui/button";

type ThemeToggleProps = { theme?: Theme; onToggle?: () => void };

function ThemeToggleButton({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const dark = theme === "dark";
  const nextLabel = dark ? "Switch to light theme" : "Switch to dark theme";
  return <Button
    variant="ghost"
    size="icon"
    onClick={onToggle}
    aria-label={nextLabel}
    aria-pressed={dark}
    title={nextLabel}
    data-theme-toggle="true"
  >
    {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    <span className="sr-only">{nextLabel}</span>
  </Button>;
}

function UncontrolledThemeToggle() {
  const { theme, toggle } = useTheme();
  return <ThemeToggleButton theme={theme} onToggle={toggle} />;
}

export function ThemeToggle({ theme, onToggle }: ThemeToggleProps = {}) {
  return theme && onToggle ? <ThemeToggleButton theme={theme} onToggle={onToggle} /> : <UncontrolledThemeToggle />;
}
