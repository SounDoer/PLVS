import { IntensityGradient } from "./IntensityGradient.jsx";

import { useEffect, useRef, useState } from "react";

import { ColorControl } from "../ColorControl.jsx";

import { ResetAction } from "../ResetAction.jsx";
import { LABEL_TEXT_CLASS } from "../ui/controlStyles.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.jsx";
import { findMatchingPalettePresetId, listPalettePresets } from "../../theme/palettePresets.js";

const STATUS_COLORS = [
  ["safe", "Safe"],
  ["warning", "Warning"],
  ["critical", "Critical"],
];

const INTERFACE_COLORS = [
  ["success", "Success"],
  ["warning", "Warning"],
  ["danger", "Danger"],
];

const FREQUENCY_COLORS = [
  ["low", "Low"],
  ["mid", "Mid"],
  ["high", "High"],
];

/**
 * @param {{
 *   kind: string,
 *   palette: any,
 *   onApplyPreset: (...args: any[]) => any,
 *   customAvailable?: boolean,
 *   onSelectCustom?: (...args: any[]) => any,
 * }} props
 */
function PalettePresetSelect({
  kind,
  palette,
  onApplyPreset,
  customAvailable = false,
  onSelectCustom,
}) {
  const value = findMatchingPalettePresetId(kind, palette);
  return (
    <Select
      value={value ?? "custom"}
      onValueChange={(next) => {
        if (next === "custom") onSelectCustom?.();
        else onApplyPreset(kind, next);
      }}
    >
      <SelectTrigger aria-label={`${kind} palette preset`} variant="field">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" variant="field">
        {value == null || customAvailable ? (
          <SelectItem value="custom" disabled={!customAvailable}>
            Custom
          </SelectItem>
        ) : null}
        {listPalettePresets(kind).map((preset) => (
          <SelectItem key={preset.id} value={preset.id}>
            {preset.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function PalettePresetControl({ kind, palette, onApplyPreset }) {
  const presets = listPalettePresets(kind);
  if (presets.length === 0) return null;
  if (presets.length > 1) {
    return <PalettePresetSelect kind={kind} palette={palette} onApplyPreset={onApplyPreset} />;
  }

  const [preset] = presets;
  const matchesPreset = findMatchingPalettePresetId(kind, palette) === preset.id;
  return (
    <ResetAction
      data-palette-preset-action={kind}
      label={`Reset ${kind} palette to ${preset.label}`}
      tip={`Reset to ${preset.label}`}
      defaultTip={`Using ${preset.label}`}
      isDefault={matchesPreset}
      onReset={() => onApplyPreset(kind, preset.id)}
      confirmLabel={`Confirm reset ${kind} palette to ${preset.label}`}
      cancelLabel={`Cancel reset ${kind} palette to ${preset.label}`}
    />
  );
}

function PaletteStrip({ colors }) {
  return (
    <div
      aria-hidden="true"
      className="h-3 rounded-xs border border-border"
      style={{ background: `linear-gradient(to right, ${colors.join(", ")})` }}
    />
  );
}

function SimplePalette({ title, description, kind, palette, colors, onColor, onApplyPreset }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className={LABEL_TEXT_CLASS}>{title}</h3>
        <PalettePresetControl kind={kind} palette={palette} onApplyPreset={onApplyPreset} />
      </div>
      <p className="text-[length:var(--ui-font-m)] text-muted-foreground">{description}</p>
      <PaletteStrip colors={colors.map(([key]) => palette[key])} />
      <div className="grid grid-cols-3 gap-2">
        {colors.map(([key, label]) => (
          <div key={key} data-theme-target={`palette.${kind}.${key}`}>
            <ColorControl
              label={label}
              value={palette[key]}
              onChange={(color) => onColor(kind, key, color)}
              allowAlpha={false}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function cloneCustomIntensity(palette) {
  return {
    presetId: null,
    stops: palette.stops.map((stop) => ({ ...stop })),
  };
}

function IntensityPalette({ memory, palette, onStop, onStops, onApplyPreset }) {
  const matchingPresetId = findMatchingPalettePresetId("intensity", palette);
  const customRef = useRef(
    matchingPresetId == null ? cloneCustomIntensity(palette) : memory.custom
  );
  const lastPresetIdRef = useRef(matchingPresetId ?? memory.lastPreset ?? "intensity-inferno");
  const [customAvailable, setCustomAvailable] = useState(
    matchingPresetId == null || !!memory.custom
  );
  const [resetArmed, setResetArmed] = useState(false);

  useEffect(() => {
    if (matchingPresetId) {
      memory.lastPreset = lastPresetIdRef.current = matchingPresetId;
      return;
    }
    memory.custom = customRef.current = cloneCustomIntensity(palette);
    setCustomAvailable(true);
  }, [matchingPresetId, palette, memory]);

  const resetCustom = () => {
    memory.custom = customRef.current = null;
    setCustomAvailable(false);
    if (!matchingPresetId) onApplyPreset("intensity", lastPresetIdRef.current);
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className={LABEL_TEXT_CLASS}>Intensity</h3>
        <div className="flex items-center gap-1">
          <div className={resetArmed ? "invisible" : undefined}>
            <PalettePresetSelect
              kind="intensity"
              palette={palette}
              onApplyPreset={(kind, presetId) => {
                lastPresetIdRef.current = presetId;
                onApplyPreset(kind, presetId);
              }}
              customAvailable={customAvailable}
              onSelectCustom={() => {
                if (customRef.current) onStops(customRef.current.stops);
              }}
            />
          </div>
          <ResetAction
            label="Reset Custom intensity palette"
            tip="Reset Custom"
            defaultTip="No Custom Palette"
            compact
            isDefault={!customAvailable}
            onReset={resetCustom}
            onArmedChange={setResetArmed}
            confirmLabel="Confirm reset Custom intensity palette"
            cancelLabel="Cancel reset Custom intensity palette"
          />
        </div>
      </div>
      <p className="text-[length:var(--ui-font-m)] text-muted-foreground">
        Maps quiet-to-strong Spectrogram energy. Positions between stops blend automatically.
      </p>
      <IntensityGradient stops={palette.stops} onStop={onStop} onStops={onStops} memory={memory} />
    </section>
  );
}

export function PalettesPage({ memory = {}, draft, onColor, onStop, onStops, onApplyPreset }) {
  return (
    <div className="flex flex-col gap-5">
      <SimplePalette
        title="Status"
        description="Safe, warning, and critical measurement meaning across meters and rules."
        kind="status"
        palette={draft.palettes.status}
        colors={STATUS_COLORS}
        onColor={onColor}
        onApplyPreset={onApplyPreset}
      />
      <IntensityPalette
        memory={memory}
        palette={draft.palettes.intensity}
        onStop={onStop}
        onStops={onStops}
        onApplyPreset={onApplyPreset}
      />
      <SimplePalette
        title="Frequency"
        description="Low, mid, and high spectral regions. Split frequencies stay in panel settings."
        kind="frequency"
        palette={draft.palettes.frequency}
        colors={FREQUENCY_COLORS}
        onColor={onColor}
        onApplyPreset={onApplyPreset}
      />
      <SimplePalette
        title="Interface"
        description="Application success, warning, and danger. Independent from measurement Status."
        kind="interface"
        palette={draft.palettes.interface}
        colors={INTERFACE_COLORS}
        onColor={onColor}
        onApplyPreset={onApplyPreset}
      />
    </div>
  );
}
