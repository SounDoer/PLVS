import { useState } from "react";
import { usePanelInstanceData } from "@/workspace/AudioDataContext.jsx";
import {
  LEVEL_METER_CHOICE_FIELDS,
  levelMeterChoiceOptions,
  readLevelMeterChoices,
} from "@/lib/levelMeterReadouts.js";
import { normalizePanelControls } from "@/lib/panelControls.js";

import { PanelControlRows } from "./PanelControlRows.jsx";
import {
  SettingsChoiceSelect,
  SettingsGroup,
  SettingsRangeInput,
  SettingsRow,
} from "./SettingsWidgets.jsx";

/** @param {import("./types.js").PanelSettingsProps} props */
export function LevelMeterSettings({ panelControls, onPanelControlsChange }) {
  const [openChoice, setOpenChoice] = useState(null);
  const { panelId } = usePanelInstanceData() ?? {};
  if (!panelControls || typeof onPanelControlsChange !== "function") return null;

  const normalizedPanelControls = normalizePanelControls(panelControls);
  const mode = normalizedPanelControls.levelMeterMode;
  const choices = readLevelMeterChoices(normalizedPanelControls);
  const choiceSlots = Object.fromEntries(
    LEVEL_METER_CHOICE_FIELDS.map(([publicKey, key, options]) => {
      const isReadout = publicKey === "readoutByMode";
      const label = isReadout ? "Readout" : "Axis Marker";
      return [
        key,
        <SettingsRow
          key={key}
          label={label}
          tooltip={
            isReadout
              ? "Choose what the numbers show while the bars stay live."
              : "Mark the selected readout on the scale. In Peak mode you can also mark TP Max."
          }
        >
          <SettingsChoiceSelect
            ariaLabel={label.toLowerCase()}
            options={levelMeterChoiceOptions(options, mode).map((option) =>
              option.id === "peakHold" && normalizedPanelControls.levelMeterPeakHold === "off"
                ? { ...option, disabled: true }
                : option
            )}
            value={isReadout ? choices.readout : choices.axisMarker}
            open={openChoice === key}
            onOpenChange={(open) => setOpenChoice(open ? key : null)}
            uiTarget={panelId ? `panel-control:${panelId}:${key}` : undefined}
            onChange={(id) =>
              onPanelControlsChange(
                normalizePanelControls({
                  ...normalizedPanelControls,
                  [key]: { ...normalizedPanelControls[key], [mode]: id },
                })
              )
            }
          />
        </SettingsRow>,
      ];
    })
  );
  // Peak and RMS both measure level and share one stored range; Momentary and Short-term
  // measure loudness and share the other. Which pair the row reads and which pair it writes
  // must be the same question, and it is the same question LevelMeterPanel asks.
  const isPeakFamilyMode =
    normalizedPanelControls.levelMeterMode === "peak" ||
    normalizedPanelControls.levelMeterMode === "rms";
  const levelMeterYMinDb = isPeakFamilyMode
    ? normalizedPanelControls.levelMeterYMinDb
    : normalizedPanelControls.loudnessYMinDb;
  const levelMeterYMaxDb = isPeakFamilyMode
    ? normalizedPanelControls.levelMeterYMaxDb
    : normalizedPanelControls.loudnessYMaxDb;

  return (
    <SettingsGroup>
      <PanelControlRows
        tab="levelMeter"
        controls={normalizedPanelControls}
        onChange={onPanelControlsChange}
        slots={{
          ...choiceSlots,
          // A whole row rather than a control: it names one of two stored ranges depending on
          // the mode, so a single table row would have to carry two pairs of keys.
          levelMeterYMinDb: (
            <SettingsRow label="Level Range">
              <SettingsRangeInput
                minAriaLabel="level meter range min"
                maxAriaLabel="level meter range max"
                minValue={levelMeterYMinDb}
                maxValue={levelMeterYMaxDb}
                onCommit={(newMin, newMax) => {
                  onPanelControlsChange(
                    normalizePanelControls({
                      ...normalizedPanelControls,
                      ...(isPeakFamilyMode
                        ? { levelMeterYMinDb: newMin, levelMeterYMaxDb: newMax }
                        : { loudnessYMinDb: newMin, loudnessYMaxDb: newMax }),
                    })
                  );
                }}
              />
            </SettingsRow>
          ),
        }}
      />
    </SettingsGroup>
  );
}
