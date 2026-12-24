import { useCallback, useEffect, useState } from "react";
import { useThemeSettings } from "./useThemeSettings.js";
import { useCustomThemeSettings } from "./useCustomThemeSettings.js";
import { useAutostart } from "./useAutostart.js";
import { useCloseActionSetting } from "./useCloseActionSetting.js";
import { useDialogueVadEngineSetting } from "./useDialogueVadEngineSetting.js";
import { useHistoryRetentionSetting } from "./useHistoryRetentionSetting.js";
import { useInterfaceSizeSetting } from "./useInterfaceSizeSetting.js";
import { useMeterSettings } from "./useMeterSettings.js";
import { useViewSettings } from "./useViewSettings.js";
import { useWindowPinnedSetting } from "./useWindowPinnedSetting.js";
import { useUpdatePreferences } from "./useUpdatePreferences.js";
import { useFileSummaryMetrics } from "./useFileSummaryMetrics.js";
import { settingsStore } from "../persistence/index.js";
import { useHardwareDisplaySetting } from "../hardwareDisplay/useHardwareDisplay.js";

const readLiveDialogueDetection = () => settingsStore.read().liveDialogueDetection !== false;
const readFileDialogueDetection = () => settingsStore.read().fileDialogueDetection === true;

function useDialogueDetectionSetting(field, read) {
  const [enabled, setEnabled] = useState(read);
  useEffect(() => settingsStore.subscribe(() => setEnabled(read())), [read]);
  const update = useCallback(
    (next) => {
      settingsStore.patch({ [field]: next });
      setEnabled(next);
    },
    [field]
  );
  return [enabled, update];
}

export function useSettings() {
  const [settingsOpen, setOpen] = useState(false);
  const [settingsOpenEpoch, setOpenEpoch] = useState(0);
  const setSettingsOpen = useCallback((open) => {
    setOpen(open);
    if (open === true) setOpenEpoch((value) => value + 1);
  }, []);
  const [settingsSectionRequest, setSettingsSectionRequest] = useState(
    /** @type {{ section: string } | null} */ (null)
  );
  const {
    autostartEnabled,
    setAutostartEnabled,
    setAutostartEnabledForControl,
    autostartReady,
    autostartError,
    retryAutostart,
  } = useAutostart();
  const themeSettings = useThemeSettings();
  const customThemeSettings = useCustomThemeSettings({ themeSettings, setSettingsOpen });
  const closeActionSetting = useCloseActionSetting();
  const dialogueVadEngineSetting = useDialogueVadEngineSetting();
  const historyRetentionSetting = useHistoryRetentionSetting();
  const interfaceSizeSetting = useInterfaceSizeSetting();
  const meterSettings = useMeterSettings();
  const viewSettings = useViewSettings();
  const windowPinnedSetting = useWindowPinnedSetting();
  const updatePreferences = useUpdatePreferences();
  const fileSummary = useFileSummaryMetrics();
  const hardwareDisplaySetting = useHardwareDisplaySetting();
  const [liveDialogueDetection, setLiveDialogueDetection] = useDialogueDetectionSetting(
    "liveDialogueDetection",
    readLiveDialogueDetection
  );
  const [fileDialogueDetection, setFileDialogueDetection] = useDialogueDetectionSetting(
    "fileDialogueDetection",
    readFileDialogueDetection
  );

  return {
    settingsOpen,
    settingsOpenEpoch,
    setSettingsOpen,
    settingsSectionRequest,
    setSettingsSectionRequest,
    appearance: themeSettings.appearance,
    setAppearance: themeSettings.setAppearance,
    themeId: themeSettings.themeId,
    setThemeId: themeSettings.setThemeId,
    resolvedThemeId: themeSettings.resolvedThemeId,
    resolvedTheme: themeSettings.resolvedTheme,
    setAppearanceMode: customThemeSettings.setAppearanceMode,
    setFixedThemeIdFromPicker: customThemeSettings.selectThemeId,
    fixedThemeSelectValue: themeSettings.fixedThemeSelectValue,
    customThemes: themeSettings.customThemes,
    ...meterSettings,
    ...closeActionSetting,
    ...dialogueVadEngineSetting,
    ...historyRetentionSetting,
    ...interfaceSizeSetting,
    ...viewSettings,
    ...windowPinnedSetting,
    ...updatePreferences,
    ...fileSummary,
    ...hardwareDisplaySetting,
    liveDialogueDetection,
    setLiveDialogueDetection,
    fileDialogueDetection,
    setFileDialogueDetection,
    autostartEnabled,
    setAutostartEnabled,
    setAutostartEnabledForControl,
    autostartReady,
    autostartError,
    retryAutostart,
    ...customThemeSettings,
  };
}
