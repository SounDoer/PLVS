import { useEffect, useMemo, useRef, useState } from "react";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { observeRemoteProbe, publishRemoteProbe } from "../ipc/remoteProbe.js";
import { startDisplayPublisher } from "../ipc/webDisplayHost.js";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import { useFileDisplay } from "../runtime/DisplaySnapshotContext.jsx";
import { useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import { displayReaderSettings, selectDisplayPreset } from "../runtime/displayPreset.js";
import { displayReaderInputs, fileDisplayInputs } from "../runtime/displayReaderInputs.js";
import { useDisplayReader } from "../runtime/useDisplayReader.js";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDisplayData } from "../workspace/useDisplayData.js";

// The isolated Mac chooses one saved Preset. Both paths share this reader.
// A missing or ambiguous name must never silently mirror the desktop.
export default function RemoteProbe({ presets }) {
  const [name, setName] = useState(null);
  useEffect(() => observeRemoteProbe(setName), []);
  const { profiles } = useLoudnessProfile();
  const { list, blocked } = presets;
  const selected = useMemo(() => {
    if (!name || blocked) return null;
    const matches = list.filter((item) => item.name === name);
    if (matches.length !== 1) return null;
    try {
      return selectDisplayPreset(matches[0].id, { list, profiles });
    } catch (error) {
      console.error(error);
      return null;
    }
  }, [name, list, profiles, blocked]);
  return selected ? <Reader selected={selected} profiles={profiles} /> : null;
}

function Reader({ selected, profiles }) {
  const { historyRetentionSec, channelLabelOverrides, resolvedThemeId, interfaceSize } =
    useAppSettings();
  const analysis = useAnalysisSession();
  const overrides = analysis.channelLayoutLocked ? undefined : channelLabelOverrides;
  const settings = useMemo(
    () =>
      displayReaderSettings(
        { historyRetentionSec, channelLabelOverrides: overrides },
        selected,
        profiles
      ),
    [selected, profiles, historyRetentionSec, overrides]
  );
  const { view } = useDisplayReader(selected.presetId, settings);
  const { sourceMode, running } = useMeterRuntime();
  const { displayDialogueDetection, measurementResetEpoch } = useSourceActions();
  const file = useFileDisplay();
  if (!view) return null;
  const context = { ...settings, running, resolvedThemeId, displayDialogueDetection };
  const inputs =
    sourceMode === "file"
      ? fileDisplayInputs(view.display, context, file, analysis, measurementResetEpoch)
      : view.displayAudio && displayReaderInputs(view, context);
  return inputs ? <Publisher inputs={inputs} interfaceSize={interfaceSize} /> : null;
}

function Publisher({ inputs, interfaceSize }) {
  const { data } = useDisplayData(inputs);
  const host = useRef(null);
  useEffect(() => {
    const publisher = startDisplayPublisher(publishRemoteProbe);
    host.current = publisher;
    return () => publisher.close();
  }, []);
  useEffect(() => {
    host.current.update({ data, workspace: inputs.workspaceState, interfaceSize, extent: null });
  });
  return null;
}
