import { useEffect, useMemo } from "react";
import { createDisplayHoldMemory } from "../../runtime/displayHoldMemory.js";
import { displayReaderSettings } from "../../runtime/displayPreset.js";
import { useDisplayReader } from "../../runtime/useDisplayReader.js";
import { hardwareViewRecord } from "../hardwareDisplay.js";
import { rememberHardwarePreset, resolveHardwarePreset } from "../layout/preset.js";

const EMPTY = [];

// The Workbench owns the remembered peaks. The USB connection owns only the
// registration. Moving the device to a different Workbench retires both.
export function useHardwareReader({
  connection,
  setting,
  enabled,
  desktop,
  presets,
  profiles = EMPTY,
  onPublication,
}) {
  const record = enabled ? hardwareViewRecord(setting) : null;
  const { list = EMPTY, blocked = false } = presets ?? {};
  const selected = useMemo(
    () => resolveHardwarePreset(record, list, profiles, blocked),
    [record, list, profiles, blocked]
  );
  const { displayId, workbenchId } = setting;
  // Turning the link off releases the reader just like unplugging USB.
  // Only a different device or Workbench should retire its saved peaks.
  const memory = useMemo(
    () => (displayId ? createDisplayHoldMemory() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- routing scopes the checkpoint.
    [displayId, workbenchId]
  );
  // A Desktop drag or Profile preview should not even reconfigure an
  // independent reader. History retention and channel overrides remain shared.
  const { historyRetentionSec, channelLabelOverrides } = desktop;
  const follow = selected ? null : desktop;
  const settings = useMemo(
    () =>
      displayReaderSettings(
        follow ?? { historyRetentionSec, channelLabelOverrides },
        selected,
        profiles
      ),
    [follow, selected, profiles, historyRetentionSec, channelLabelOverrides]
  );
  // A new selection can arrive before React tears down the previous sender.
  const active = enabled && (!displayId || connection?.displayId === displayId) ? connection : null;
  const { view } = useDisplayReader(active, settings, memory, onPublication);
  const accepted = view?.display?.requestedWorkspace;
  useEffect(() => {
    if (
      !enabled ||
      !selected ||
      blocked ||
      !record ||
      (selected.current === record.current && selected.presetId === record.presetId)
    )
      return;
    if (active && accepted !== selected.current.workspace) return;
    rememberHardwarePreset(setting, selected);
  }, [accepted, active, blocked, enabled, record, selected, setting]);
  return view;
}
