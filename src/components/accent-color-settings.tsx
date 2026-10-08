import { Check, Paintbrush, RotateCcw } from "lucide-react";
import { ACCENT_PALETTE, DEFAULT_ACCENT } from "../lib/theme";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type AccentColorSettingsProps = {
  value: string;
  onChange: (value: string) => void;
  onReset: () => void;
};

export function AccentColorSettings({ value, onChange, onReset }: AccentColorSettingsProps) {
  const selectedPreset = ACCENT_PALETTE.find(preset => preset.hex === value);
  const selectedLabel = selectedPreset?.label ?? "Custom";
  const defaultLabel = ACCENT_PALETTE.find(preset => preset.hex === DEFAULT_ACCENT)?.label ?? "default";

  return <Card className="accent-settings-panel">
    <CardHeader className="accent-settings-header">
      <div className="accent-settings-heading">
        <span className="accent-settings-icon" aria-hidden="true"><Paintbrush size={17} /></span>
        <div>
          <CardTitle>Accent color</CardTitle>
          <p className="panel-note mt-1">Personalize highlights, links, controls, and charts for this account.</p>
        </div>
      </div>
      <span className="accent-preview" style={{ backgroundColor: value }} aria-hidden="true" />
    </CardHeader>
    <CardContent>
      <div className="accent-settings-layout">
        <div>
          <p className="metric-label">Choose a color</p>
          <p className="panel-note mt-1">Saved locally for this wallet on this browser. Light and dark themes adapt the contrast automatically.</p>
          <div className="accent-palette" role="radiogroup" aria-label="Accent color presets">
            {ACCENT_PALETTE.map((preset, index) => {
              const selected = preset.hex === value;
              return <button
                key={preset.id}
                type="button"
                className={"accent-swatch" + (selected ? " is-selected" : "")}
                style={{ backgroundColor: preset.hex }}
                role="radio"
                aria-checked={selected}
                tabIndex={selected || (!selectedPreset && index === 0) ? 0 : -1}
                aria-label={`${preset.label} accent${selected ? " (selected)" : ""}`}
                title={preset.label}
                onClick={() => onChange(preset.hex)}
                onKeyDown={event => {
                  const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
                  if (!direction && event.key !== "Home" && event.key !== "End") return;
                  event.preventDefault();
                  const next = event.key === "Home" ? 0 : event.key === "End" ? ACCENT_PALETTE.length - 1 : (index + direction + ACCENT_PALETTE.length) % ACCENT_PALETTE.length;
                  onChange(ACCENT_PALETTE[next].hex);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
                }}
              >{selected && <Check size={15} strokeWidth={2.5} aria-hidden="true" />}</button>;
            })}
          </div>
        </div>
        <div className="accent-custom-control">
          <label className="accent-color-input-label" htmlFor="custom-accent-color"><span>Custom color</span><strong>{value.toUpperCase()}</strong></label>
          <input id="custom-accent-color" className="accent-color-input" aria-label="Choose a custom accent color" type="color" value={value} onChange={event => onChange(event.target.value)} />
          <p className="accent-selected-copy" aria-live="polite">{selectedLabel} accent selected</p>
          <Button variant="ghost" size="sm" onClick={onReset} disabled={value === DEFAULT_ACCENT}><RotateCcw size={14} aria-hidden="true" />Reset to {defaultLabel}</Button>
        </div>
      </div>
    </CardContent>
  </Card>;
}
