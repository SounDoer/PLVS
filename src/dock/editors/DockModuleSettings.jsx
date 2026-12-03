import { LevelMeterSettings } from "../../components/panel-settings/LevelMeterSettings.jsx";
import { DockTimeRangeSettings } from "./DockTimeRangeSettings.jsx";
import { PanelInstanceProvider } from "../../workspace/AudioDataContext.jsx";
import { dockFrequencyViewport } from "../dockFrequencyViewport.js";
import { useState } from "react";
import { LoudnessLayersControl } from "../../components/panel-settings/LoudnessSettings.jsx";
import { ControlRows } from "../../components/panel-settings/PanelControlRows.jsx";
import {
  getSelectedOption,
  spectrumKeyFromSelection,
  spectrumSelectionLabel,
  storedChannelLabel,
  toggleId,
} from "../../components/panel-settings/selectionKeys.js";
import { SpectrumViewChipLabel } from "../../components/panel-settings/SpectrumSettings.jsx";
import { formatVectorscopePairLabel } from "../../math/vectorscopePairMath.js";
import { StatsMetricsSettingsRow } from "../../components/panel-settings/StatsSettings.jsx";
import { WaveformSplitRows } from "../../components/panel-settings/WaveformSettings.jsx";
import { SettingsGroup, SettingsSelect } from "../../components/panel-settings/SettingsWidgets.jsx";
import { DockEditorShell } from "./DockEditorShell.jsx";
import { dockModuleIdForPanelModuleId } from "../dockLayout.js";
import { DOCK_MODULE_REGISTRY } from "../registry.jsx";
import {
  normalizeDockModuleControls,
  dockSettingsRows,
  dockSettingsTab,
  isDefaultDockModuleControls,
} from "../dockModuleControls.js";
import {
  SPECTRUM_VIEW_OPTIONS,
  spectrumViewApplies,
  spectrumViewLegend,
} from "../../math/spectrumChannelViewOptions.js";

function SelectField({ label, value, options, displayLabel = undefined, uiTarget, onChange }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) ?? options[0];
  return (
    <SettingsSelect
      label={displayLabel ?? selected?.label ?? ""}
      ariaLabel={label}
      options={options.map((option) => ({
        key: option.value,
        label: option.label,
        group: option.group,
      }))}
      value={value}
      uiTarget={uiTarget}
      onChange={onChange}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

const CHANNEL_OPTIONS = [
  { key: "p-0-1", label: "Channels 1 + 2", sel: { type: "pair", x: 0, y: 1 } },
  { key: "p-2-3", label: "Channels 3 + 4", sel: { type: "pair", x: 2, y: 3 } },
  ...Array.from({ length: 8 }, (_, channel) => ({
    key: `s-${channel}`,
    label: `Channel ${channel + 1}`,
    sel: { type: "single", ch: channel },
  })),
];

/** The channel-pair select the Vectorscope and the Stereo Map share, over one stored key each. */
function PairField({
  label,
  pairKey,
  controls,
  vectorscopeOptions,
  channelCount,
  uiTarget,
  onChange,
}) {
  const pairOptions =
    vectorscopeOptions?.length > 0
      ? vectorscopeOptions.map((option) => ({
          value: option.key,
          label: option.label,
          group: option.group,
        }))
      : [{ value: "0-1", label: "L/R" }];
  const pair = controls[pairKey];
  const value = `${pair?.x ?? 0}-${pair?.y ?? 1}`;
  const displayLabel = pairOptions.some((option) => option.value === value)
    ? undefined
    : storedChannelLabel(formatVectorscopePairLabel({ ...pair, channelLabels: [] }), channelCount);
  return (
    <SelectField
      label={label}
      value={value}
      options={pairOptions}
      displayLabel={displayLabel}
      uiTarget={uiTarget}
      onChange={(value) => {
        const selected = vectorscopeOptions?.find((option) => option.key === value);
        if (selected) onChange({ [pairKey]: { x: selected.x, y: selected.y } });
      }}
    />
  );
}

/**
 * The controls the table gives a place but cannot draw: their options come from the device, the
 * meter mode or the active Loudness Profile. Keyed by the control they edit.
 */
function dockSlots({
  moduleId,
  controls,
  vectorscopeOptions,
  spectrumOptions,
  channelCount,
  channelLabels,
  targetFor,
  patch,
}) {
  if (moduleId === "loudness") {
    return {
      loudnessHistoryVisibleLayerIds: (
        <LoudnessLayersControl
          visibleLayerIds={controls.loudnessHistoryVisibleLayerIds}
          onVisibleLayerIdsChange={(loudnessHistoryVisibleLayerIds) =>
            patch({ loudnessHistoryVisibleLayerIds })
          }
        />
      ),
    };
  }
  if (moduleId === "spectrum" || moduleId === "spectrogram") {
    const channelOptions = spectrumOptions ?? CHANNEL_OPTIONS;
    const stored = controls.spectrumChannel;
    const { matchedOption, selectedOption } = getSelectedOption(
      channelOptions,
      spectrumKeyFromSelection(stored)
    );
    const requestUnavailable = !matchedOption && channelCount > 0 && Boolean(selectedOption);
    const showChannel =
      selectedOption && (channelCount == null || channelCount > 2 || requestUnavailable);
    const showView = spectrumViewApplies(selectedOption?.sel ?? null);
    return {
      spectrumChannel: showChannel ? (
        <SelectField
          label={`${moduleId} channel`}
          value={spectrumKeyFromSelection(stored)}
          options={channelOptions.map(({ key, label }) => ({ value: key, label }))}
          displayLabel={
            requestUnavailable
              ? storedChannelLabel(spectrumSelectionLabel(stored), channelCount)
              : undefined
          }
          uiTarget={targetFor("spectrumChannel")}
          onChange={(key) => {
            const option = channelOptions.find((entry) => entry.key === key);
            if (option) patch({ spectrumChannel: option.sel });
          }}
        />
      ) : null,
      // Only the Spectrum has a View row; the Spectrogram's rows have no place for this slot.
      spectrumView: showView ? (
        <SelectField
          label="spectrum view"
          value={controls.spectrumView}
          options={SPECTRUM_VIEW_OPTIONS.map(({ key, label }) => ({ value: key, label }))}
          displayLabel={
            <SpectrumViewChipLabel
              fallbackLabel={
                SPECTRUM_VIEW_OPTIONS.find(({ key }) => key === controls.spectrumView)?.label
              }
              legend={spectrumViewLegend(controls.spectrumView, selectedOption.sel, channelLabels)}
            />
          }
          uiTarget={targetFor("spectrumView")}
          onChange={(spectrumView) => patch({ spectrumView })}
        />
      ) : null,
    };
  }
  if (moduleId === "correlation") {
    return {
      vectorscopePair:
        vectorscopeOptions?.length === 0 ? null : (
          <PairField
            label="vectorscope channel"
            pairKey="vectorscopePair"
            controls={controls}
            vectorscopeOptions={vectorscopeOptions}
            channelCount={channelCount}
            uiTarget={targetFor("vectorscopePair")}
            onChange={patch}
          />
        ),
    };
  }
  if (moduleId === "stereoMap") {
    return {
      stereoMapPair:
        vectorscopeOptions?.length === 0 ? null : (
          <PairField
            label="stereo map channel"
            pairKey="stereoMapPair"
            controls={controls}
            vectorscopeOptions={vectorscopeOptions}
            channelCount={channelCount}
            uiTarget={targetFor("stereoMapPair")}
            onChange={patch}
          />
        ),
    };
  }
  if (moduleId === "stats") {
    return {
      statsVisibleIds: (
        <StatsMetricsSettingsRow
          visibleIds={controls.statsVisibleIds}
          orderedIds={controls.statsOrder}
          onToggle={(id) => patch({ statsVisibleIds: toggleId(controls.statsVisibleIds, id) })}
          onReorder={(statsOrder) => patch({ statsOrder })}
        />
      ),
    };
  }
  if (moduleId === "waveform") {
    return {
      waveformLowMidSplitHz: (
        <WaveformSplitRows
          lowMidSplitHz={controls.waveformLowMidSplitHz}
          midHighSplitHz={controls.waveformMidHighSplitHz}
          onLowMidSplitChange={(waveformLowMidSplitHz) => patch({ waveformLowMidSplitHz })}
          onMidHighSplitChange={(waveformMidHighSplitHz) => patch({ waveformMidHighSplitHz })}
        />
      ),
    };
  }
  return {};
}

/**
 * @param {{
 *   moduleId: string,
 *   title: string,
 *   panelId?: string,
 *   controls: any,
 *   vectorscopeOptions: any[],
 *   spectrumOptions: any[],
 *   channelCount: number,
 *   channelLabels?: string[],
 *   onChange: (...args: any[]) => any,
 *   sharedTimeViewport?: any,
 *   sharedFrequencyViewport?: { min: number, max: number },
 *   onSharedFrequencyChange?: (...args: any[]) => any,
 *   onSharedTimeChange?: (...args: any[]) => any,
 *   onReset: (...args: any[]) => any,
 *   onBack: (...args: any[]) => any,
 * }} props
 */
export function DockModuleSettings({
  moduleId,
  title,
  panelId,
  controls,
  vectorscopeOptions,
  spectrumOptions,
  channelCount,
  channelLabels = [],
  onChange,
  sharedFrequencyViewport,
  onSharedFrequencyChange,
  sharedTimeViewport,
  onSharedTimeChange,
  onReset,
  onBack,
}) {
  const dockModuleId = dockModuleIdForPanelModuleId(moduleId) ?? moduleId;
  const entry = DOCK_MODULE_REGISTRY[dockModuleId];
  if (!entry?.settingsFamily || !controls) return null;
  // The rows report the keys they touch; the Dock's record is the module's own, so the patch is
  // merged here and repaired where the Dock stores it. A new meter mode starts on the live
  // readout: the two other readouts each exist for one mode only.
  const patch = (changes) =>
    onChange({
      ...controls,
      ...changes,
      ...("levelMeterMode" in changes ? { readout: "live" } : null),
    });
  const targetFor = (key) => (panelId ? `panel-control:${panelId}:${key}` : undefined);
  return (
    <DockEditorShell
      title={title ?? entry.label}
      onBack={onBack}
      onReset={onReset}
      resetIsDefault={isDefaultDockModuleControls(dockModuleId, controls)}
    >
      <div>
        {dockModuleId === "level" ? (
          <PanelInstanceProvider value={{ panelId }}>
            <LevelMeterSettings
              panelControls={controls}
              onPanelControlsChange={(next) => onChange(normalizeDockModuleControls("level", next))}
            />
          </PanelInstanceProvider>
        ) : (
          <PanelInstanceProvider
            value={{
              panelId,
              ...dockFrequencyViewport(
                dockSettingsTab(dockModuleId),
                controls,
                sharedFrequencyViewport,
                onSharedFrequencyChange,
                onChange
              ),
            }}
          >
            <SettingsGroup>
              <ControlRows
                rows={dockSettingsRows(dockModuleId)}
                tab={dockSettingsTab(dockModuleId)}
                controls={controls}
                onChange={patch}
                slots={dockSlots({
                  moduleId: dockModuleId,
                  controls,
                  vectorscopeOptions,
                  spectrumOptions,
                  channelCount,
                  channelLabels,
                  targetFor,
                  patch,
                })}
              />
            </SettingsGroup>
          </PanelInstanceProvider>
        )}
        {["loudness", "waveform", "spectrogram"].includes(dockModuleId) && (
          <DockTimeRangeSettings
            controls={controls}
            sharedTimeViewport={sharedTimeViewport}
            onSharedTimeChange={onSharedTimeChange}
            onChange={onChange}
          />
        )}
      </div>
    </DockEditorShell>
  );
}
