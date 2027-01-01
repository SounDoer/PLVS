import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import { DialogNotice } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ResetAction } from "@/components/ResetAction.jsx";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { HoverTip } from "@/components/HoverTip.jsx";
import { ShortcutCapture } from "./ShortcutCapture.jsx";
import {
  DEFAULT_KEYBOARD_SHORTCUTS,
  KEYBOARD_SHORTCUT_ACTIONS,
  configuredShortcutConflict,
} from "@/data/keyboardShortcutActions.js";
import {
  crossesHistoryOff,
  INTERFACE_SIZE_OPTIONS,
  DEFAULT_HISTORY_RETENTION_SEC,
  HISTORY_RETENTION_OPTIONS_SEC,
} from "@/settings/defaults.js";
import { ThemePicker } from "./ThemePicker.jsx";
import { SharesetsBrowseButton } from "./SharesetsBrowseButton.jsx";
import { DOCS_URL, RELEASES_INDEX_URL, SHARESETS_URL } from "../ipc/openExternal.js";
import { RemoteDisplaySharing } from "./RemoteDisplaySharing.jsx";
import { WebDisplaySharing } from "./WebDisplaySharing.jsx";
import { ROW_CLASS, SettingsLabelWithTip, SettingsRow } from "./settings/SettingsRow.jsx";
import { CopyTextButton } from "./CopyTextButton.jsx";
import { McpUsageStatus } from "./McpUsageStatus.jsx";
import { UpdatePreferencesSettings } from "./UpdatePreferencesControls.jsx";
import {
  DIALOGUE_VAD_ENGINE_OPTIONS,
  dialogueVadEngineOption,
  DEFAULT_DIALOGUE_VAD_ENGINE,
} from "@/lib/dialogueVadEngines.js";
import { LinkButton } from "@/components/ui/link-button";
import { useUiNavigationTarget, useUiSurface } from "@/uiNavigation/UiNavigationContext.jsx";
import { UI_SETTINGS_SECTIONS, createUiNavigationError } from "@/uiNavigation/uiNavigationModel.js";
import { useDropdownNavigation } from "@/uiNavigation/useDropdownNavigation.js";
import { IconAction } from "@/components/ui/icon-action";
import { MCP_SETUP_COPY_TARGET } from "../agentControl/settingsSurfaceCatalog.js";
import { AGENT_CONTROL_PROMPT_STARTER } from "../agentControl/promptStarter.js";
import { writeClipboardText } from "../ipc/clipboard.js";
import { requestScreenPower } from "../hardwareDisplay/connection/screenPower.js";
import { firmwareInstallBusy } from "../ipc/hardwareDisplay.js";
import { isTauri } from "../ipc/env.js";
import { failureDetail, issueInstanceCommand } from "../runtime/coordination.js";
import {
  firmwareLabel,
  hardwareDisplayAvailable,
  hardwareDisplayChoices,
  hardwareViewRecord,
  hardwareDisplayWorkbenchChoices,
} from "../hardwareDisplay/hardwareDisplay.js";
import {
  mainWorkspaceId,
  ownWorkspaceId,
  readHardwareDisplay,
  startHardwareDisplayTrial,
} from "../hardwareDisplay/hardwareDisplayStore.js";
import { usesTransactionalPersistence } from "../persistence/index.js";
import {
  useHardwareDisplayCandidates,
  useHardwareDisplayOverview,
  useHardwareDisplaySetting,
  useOwnHardwareDisplayStatus,
  useRuntimeInstances,
} from "../hardwareDisplay/useHardwareDisplay.js";
import { randomUuid } from "../lib/randomUuid.js";

const MCP_SETUP_PROMPT = `Please connect to the PLVS app running on this computer.
Use your current AI client's own method for registering a local stdio MCP server. The connection details below apply to any client that supports local stdio. Use the JSON as-is only if your client accepts that format.
Reuse a matching server if its command, arguments, and any supplied environment variables match. Ask me before changing a same-name registration that differs. Preserve all other servers.
If I need to finish setup myself, give me the client's settings location or registration command, the exact values to enter, and any restart or new-chat step. If local stdio is unsupported, say so. If you cannot verify the exact location, say which part is uncertain.
Call plvs_capabilities to verify live access and report the result. If the server is registered but PLVS is closed or Agent Control is disabled, tell me which action is needed. Report success only after the tool reaches the running app.`;

/** @param {string} configuration */
function mcpSetupPrompt(configuration) {
  const json = `\`\`\`json\n${configuration}\n\`\`\``;
  const { mcpServers } = JSON.parse(configuration);
  const registration = Object.entries(mcpServers ?? {})[0];
  if (!registration) return `${MCP_SETUP_PROMPT}\n\n${json}`;

  const [name, server] = registration;
  const { command, args, env } = /** @type {{
    command: string,
    args: string[],
    env?: Record<string, string>,
  }} */ (server);
  const environment = env ? `\nEnvironment variables: ${JSON.stringify(env)}` : "";
  return `${MCP_SETUP_PROMPT}

Server name: ${name}
Transport: stdio
Command: ${command}
Arguments: ${JSON.stringify(args)}${environment}

For clients that accept the mcpServers JSON format:
${json}`;
}

// Serves terminal agents (plvs-cli) and chat apps (the PLVS MCP tools) alike.

// Both Settings frames own the horizontal inset, including for messages and footer links.
const BODY_CLASS = "flex flex-col gap-2 text-[length:var(--ui-font-m)]";

const SECTION_CLASS = "flex flex-col gap-1";

const FOOTER_LINK_CLASS =
  "inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--ui-font-m)] cursor-pointer outline-none disabled:cursor-default disabled:opacity-50";

function SettingsBody({ children }) {
  return (
    <div data-settings-body className={BODY_CLASS}>
      {children}
    </div>
  );
}

/** @param {{ children: import("react").ReactNode, className?: string, sectionId: string, sectionRef?: import("react").Ref<HTMLDivElement> }} props */
function SettingsSection({ children, className, sectionId, sectionRef }) {
  return (
    <div
      ref={sectionRef}
      tabIndex={-1}
      data-settings-section
      data-settings-section-id={sectionId}
      data-ui-target={`settings-section:${sectionId}`}
      className={cn(SECTION_CLASS, className)}
    >
      {children}
    </div>
  );
}

function SettingsUpdateRow({ version, message, alert = false, tip = undefined, children }) {
  return (
    <>
      <SettingsRow
        className="flex-nowrap"
        labelNode={
          <HoverTip
            tip={tip}
            side="top"
            className="min-w-0"
            tipClassName="max-w-[min(18rem,calc(100vw-1rem))] whitespace-normal"
          >
            <div className="flex min-w-0 items-baseline gap-1 text-muted-foreground">
              <span className="shrink-0">{version}</span>
              <span aria-hidden="true">·</span>
              <span
                role={alert ? "alert" : "status"}
                className={cn("min-w-0 break-words", alert && "text-destructive")}
              >
                {message}
              </span>
            </div>
          </HoverTip>
        }
      >
        {children}
      </SettingsRow>
      {tip && (
        <details className="min-w-0 text-[length:var(--ui-font-m)]">
          <summary className="cursor-pointer">Download Error Details</summary>
          <p className="select-text whitespace-pre-wrap [overflow-wrap:anywhere]">{tip}</p>
        </details>
      )}
    </>
  );
}

function SettingsDivider() {
  return <div className="border-t border-border" />;
}

const HARDWARE_DISPLAY_TIP =
  "Choose a USB display under Device. The display follows the Main Workbench by default. Choose another under Workbench.";

// Keep the focus request in the originating window. Another Workbench
// may host the dialog while this Settings window remains interactive.
function useFirmwareOpener(active) {
  const button = useRef(null);
  const pending = useRef(null);
  const { displayId, connectionId, id, failed, checking } = active ?? {};
  const cancel = useCallback(() => {
    pending.current?.events.abort();
    pending.current = null;
  }, []);
  useLayoutEffect(() => cancel, [displayId, connectionId, cancel]);

  useLayoutEffect(() => {
    const opener = pending.current;
    if (!opener) return;
    if (!opener.waiting && id === opener.id && !checking) {
      opener.failed = failed;
      return;
    }
    // A local lookup unmounts the failed manual offer, but only disables
    // the background offer. Both need to wait for a usable action.
    if (opener.failed && checking && (!id || (failed && id === opener.id))) {
      opener.waiting = true;
      return;
    }
    cancel();
    if (opener.waiting && id && document.activeElement === document.body) {
      button.current?.focus({ preventScroll: true });
    }
  }, [id, failed, checking, cancel]);

  function remember() {
    cancel();
    if (document.activeElement !== button.current) return;
    const events = new AbortController();
    pending.current = { id, failed, events };
    const onInput = (event) => {
      // Desktop and firmware offers can take turns in the same open dialog.
      if (event.target.closest?.("[data-update-dialog]")) return;
      // Disabling Install can leave Escape targeted at the document body
      // while this window still owns the modal.
      if (
        event.type === "keydown" &&
        event.target === document.body &&
        document.querySelector("[data-update-dialog]")
      )
        return;
      cancel();
    };
    for (const name of ["pointerdown", "focusin", "keydown", "wheel"]) {
      document.addEventListener(name, onInput, { capture: true, signal: events.signal });
    }
    return () => {
      if (pending.current?.events === events) cancel();
    };
  }

  return { button, remember };
}

export function DisplayFirmwareSettings({ status, summary = null, onRequest = null }) {
  const { display } = status;
  const connectionId = status.firmwareUpdate?.connectionId;
  const active =
    connectionId && summary?.connectionId === connectionId && summary.displayId === display?.id
      ? summary
      : null;
  const opener = useFirmwareOpener(active);
  const [failure, setFailure] = useState(null);
  const request = async (action) => {
    const cancelReturn = action === "details" ? opener.remember() : null;
    setFailure(null);
    try {
      const accepted = await onRequest({
        action,
        displayId: display.id,
        connectionId,
        ...(action === "details" ? { id: active.id } : {}),
      });
      if (accepted === false) throw new Error("The display connection changed. Try again.");
    } catch (error) {
      cancelReturn?.();
      setFailure({ connectionId, message: failureDetail(error) });
    }
  };
  const failed = failure && failure.connectionId === connectionId;
  return (
    <SettingsUpdateRow
      version={display?.firmware ? firmwareLabel(display) : "Firmware"}
      message={
        failed
          ? failure.message
          : (active?.message ?? (connectionId ? "Not Checked" : "Updates Unavailable"))
      }
      alert={Boolean(failed || active?.failed)}
    >
      <Button
        variant="ghost"
        className="px-1"
        disabled={
          !onRequest || !connectionId || active?.busy || active?.checking || active?.downloading
        }
        onClick={() => request("check")}
      >
        {failed || active?.failed ? "Try Again" : "Check"}
      </Button>
      {active?.id && (
        <Button
          variant="ghost"
          className="px-1"
          disabled={!onRequest || active.busy || active.checking}
          ref={opener.button}
          onClick={() => request("details")}
        >
          View Update
        </Button>
      )}
    </SettingsUpdateRow>
  );
}

const HARDWARE_DISPLAY_DEVICE_TARGET = "setting:hardwareDisplay.display";

function HardwareDisplayPicker({ choices, displayId, statusId, title, selectedValue, onSelect }) {
  const dropdown = useDropdownNavigation(HARDWARE_DISPLAY_DEVICE_TARGET);
  return (
    <Select value={displayId ?? ""} onValueChange={onSelect} {...dropdown.rootProps}>
      <SelectTrigger
        aria-label="Device"
        aria-describedby={statusId}
        title={title}
        variant="flush"
        className="min-w-0 max-w-full shrink"
        {...dropdown.triggerProps}
      >
        <SelectValue placeholder="Choose a Display">{selectedValue}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" variant="flush">
        {choices.map((choice) => (
          <SelectItem key={choice.id} value={choice.id} title={choice.id}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function HardwareDisplayDeviceRow({ setting, candidates, status, onSelect }) {
  const { displayId } = setting;
  const choices = hardwareDisplayChoices(
    status.display?.model && status.display.id === displayId
      ? { ...setting, displayModel: status.display.model }
      : setting,
    candidates
  );
  const availableChoices = choices.filter(({ present }) => present);
  const soleChoice = availableChoices.length === 1 ? availableChoices[0] : null;
  const statusId = useId();
  const selected = choices.find((choice) => choice.id === displayId);
  const deviceStatus = status.id === "notFound" ? "Disconnected" : status.label;
  const detail = status.id === "connected" ? null : status.detail;
  const title = [selected?.name, displayId, detail].filter(Boolean).join(" · ") || undefined;
  const selectedValue = selected ? (
    <span className="flex min-w-0 items-center gap-1">
      <span className="truncate">{selected.name}</span>
      {selected.suffix && <span className="shrink-0">{selected.suffix}</span>}
      {status.id !== "connected" ? (
        <span aria-hidden="true" className="max-w-[75%] shrink-0 truncate text-muted-foreground">
          · {deviceStatus}
        </span>
      ) : null}
    </span>
  ) : null;

  let control;
  if (availableChoices.length > 1) {
    control = (
      <HardwareDisplayPicker
        choices={choices}
        displayId={displayId}
        statusId={statusId}
        title={title}
        selectedValue={selectedValue}
        onSelect={onSelect}
      />
    );
  } else if (soleChoice && displayId === null && status.id === "connecting") {
    control = <span className="text-muted-foreground">{deviceStatus}</span>;
  } else if (soleChoice && soleChoice.id !== displayId) {
    const label = `Use ${soleChoice.label}`;
    control = (
      <Button
        variant="ghost"
        className="min-w-0 max-w-full px-1"
        aria-label={label}
        aria-describedby={statusId}
        data-ui-target={HARDWARE_DISPLAY_DEVICE_TARGET}
        title={`${soleChoice.name} · ${soleChoice.id}`}
        onClick={() => onSelect(soleChoice.id)}
      >
        <span className="min-w-0 truncate">Use {soleChoice.name}</span>
        {soleChoice.suffix && <span className="shrink-0">{soleChoice.suffix}</span>}
        {displayId === null && ["unavailable", "inUse"].includes(status.id) ? (
          <span aria-hidden="true" className="shrink-0 text-muted-foreground">
            · {deviceStatus}
          </span>
        ) : null}
      </Button>
    );
  } else {
    control = (
      <HoverTip tip={title} side="top" align="end" className="min-w-0">
        <span
          data-ui-target={HARDWARE_DISPLAY_DEVICE_TARGET}
          className={cn("block min-w-0", !selectedValue && "text-muted-foreground")}
        >
          {selectedValue ?? "None Connected"}
        </span>
      </HoverTip>
    );
  }

  return (
    <SettingsRow
      label="Device"
      className="flex-nowrap"
      data-ui-target="setting:hardwareDisplay.status"
    >
      {control}
      <span id={statusId} role="status" className="sr-only">
        {deviceStatus}
        {detail ? ` · ${detail}` : null}
      </span>
    </SettingsRow>
  );
}

/**
 * Hardware Display: the switch, the Workbench shown, the display to use and the connection's status.
 * Reads and writes the app-wide setting directly, so the Dock's Settings window shows the same.
 */
function HardwareDisplaySection({
  bindSection,
  settingsOpen,
  hardwarePresets,
  hardwarePresetBlocked,
  onHardwarePreset,
  firmwareSummary,
  onDisplayFirmware,
}) {
  const { hardwareDisplay, setHardwareDisplay } = useHardwareDisplaySetting();
  const ownStatus = useOwnHardwareDisplayStatus();
  const overview = useHardwareDisplayOverview(hardwareDisplay);
  // Listed while Settings is open, so turning the display on can name this Workbench.
  const runtimeInstances = useRuntimeInstances(settingsOpen);
  const instances = overview.instances ?? runtimeInstances;
  const candidates = useHardwareDisplayCandidates(hardwareDisplay.enabled && settingsOpen);
  const presetDropdown = useDropdownNavigation("setting:hardwareDisplay.preset");
  const view = hardwareViewRecord(hardwareDisplay);
  const saved = view && hardwarePresets.find(({ id }) => id === view.presetId);
  const presetValue = !view ? "follow" : saved ? "preset:" + saved.id : "detached";
  const workbenchDropdown = useDropdownNavigation("setting:hardwareDisplay.workbench");
  // This Workbench's own status is current; another's arrives with its published state.
  const status = ownStatus ?? overview.status;
  const screen = status.screen;
  const driverInstanceId = instances?.find(
    ({ workspaceId }) => workspaceId === overview.drivingWorkbench?.workspaceId
  )?.instanceId;
  const summary = ownStatus ? firmwareSummary : status.firmwareSummary;
  const installing = Boolean(summary?.busy);
  const [operationError, setOperationError] = useState(null);
  const changeRouting = async (change) => {
    try {
      setOperationError(null);
      if (installing || (isTauri() && (await firmwareInstallBusy()))) {
        setOperationError("Wait for the firmware installation to finish.");
        return;
      }
      change();
    } catch (error) {
      setOperationError(failureDetail(error));
    }
  };
  const [screenRequest, setScreenRequest] = useState(null);
  const [screenFailure, setScreenFailure] = useState(null);
  const onScreenPress = async () => {
    if (!screen || !status.display?.id || screenRequest === screen.connectionId) return;
    const { connectionId, on } = screen;
    const request = { displayId: status.display.id, connectionId, on: !on };
    setScreenRequest(connectionId);
    setScreenFailure(null);
    try {
      await requestScreenPower(request, ownStatus ? null : driverInstanceId);
    } catch (error) {
      setScreenFailure({ connectionId, detail: failureDetail(error) });
    } finally {
      setScreenRequest((current) => (current === connectionId ? null : current));
    }
  };
  const workbenches = hardwareDisplayWorkbenchChoices(hardwareDisplay, instances);
  const nameOf = (workspaceId) =>
    instances?.find((instance) => instance.workspaceId === workspaceId)?.displayName ?? null;
  const showWorkbench = workbenches.length > 1 || workbenches.some(({ running }) => !running);
  const waiting =
    hardwareDisplay.workbenchId !== null && overview.instances !== null && !overview.chosenRunning;
  return (
    <SettingsSection sectionId="hardware-display" sectionRef={bindSection("hardware-display")}>
      <SettingsRow
        labelNode={<SettingsLabelWithTip label="Hardware Display" tip={HARDWARE_DISPLAY_TIP} />}
      >
        <Switch
          aria-label="hardware display"
          data-ui-target="setting:hardwareDisplay.enabled"
          disabled={installing}
          checked={hardwareDisplay.enabled}
          onCheckedChange={(enabled) =>
            changeRouting(() => {
              const current = readHardwareDisplay();
              const workbenchId = current.workbenchId ?? mainWorkspaceId(instances);
              const trialId =
                enabled &&
                !current.enabled &&
                current.displayId === null &&
                workbenchId === ownWorkspaceId() &&
                usesTransactionalPersistence
                  ? randomUuid()
                  : undefined;
              setHardwareDisplay(
                enabled && !current.workbenchId
                  ? { enabled, workbenchId, workbenchName: nameOf(workbenchId) }
                  : { enabled },
                trialId
              );
              if (trialId) void startHardwareDisplayTrial(trialId).catch(() => {});
            })
          }
        />
      </SettingsRow>
      {operationError && (
        <p role="alert" className="text-destructive">
          {operationError}
        </p>
      )}
      {hardwareDisplay.enabled ? (
        <>
          <HardwareDisplayDeviceRow
            setting={hardwareDisplay}
            candidates={installing ? [] : candidates}
            status={status}
            onSelect={(displayId) => changeRouting(() => setHardwareDisplay({ displayId }))}
          />
          {showWorkbench ? (
            <SettingsRow label="Workbench">
              <Select
                disabled={installing}
                value={hardwareDisplay.workbenchId ?? ""}
                onValueChange={(workbenchId) =>
                  changeRouting(() =>
                    setHardwareDisplay({ workbenchId, workbenchName: nameOf(workbenchId) })
                  )
                }
                {...workbenchDropdown.rootProps}
              >
                <SelectTrigger
                  aria-label="Workbench"
                  variant="flush"
                  {...workbenchDropdown.triggerProps}
                >
                  <SelectValue placeholder="Main Workbench" />
                </SelectTrigger>
                <SelectContent position="popper" variant="flush">
                  {workbenches.map((choice) => (
                    <SelectItem key={choice.id} value={choice.id} disabled={!choice.running}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsRow>
          ) : null}
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Preset"
                tip="Follow Desktop mirrors this Workbench. Choose a saved Preset to keep a separate layout and Loudness Profile on this device."
              />
            }
          >
            <Select
              disabled={installing || !hardwareDisplay.displayId || hardwarePresetBlocked}
              value={presetValue}
              onValueChange={(value) =>
                onHardwarePreset(
                  hardwareDisplay.displayId,
                  value === "follow" ? null : value.slice("preset:".length)
                )
              }
              {...presetDropdown.rootProps}
            >
              <SelectTrigger
                aria-label="hardware display preset"
                variant="flush"
                {...presetDropdown.triggerProps}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" variant="flush">
                <SelectItem value="follow">Follow Desktop</SelectItem>
                {presetValue === "detached" ? (
                  <SelectItem disabled value="detached">
                    Unsaved Layout
                  </SelectItem>
                ) : null}
                {hardwarePresets.map(({ id, name }) => (
                  <SelectItem key={id} value={"preset:" + id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
          {screen && (ownStatus || driverInstanceId) ? (
            <>
              <SettingsRow label="Display">
                <Button
                  variant="ghost"
                  disabled={installing || screenRequest === screen.connectionId}
                  onClick={onScreenPress}
                >
                  {screen.on ? "Turn Display Off" : "Wake Display"}
                </Button>
              </SettingsRow>
              {screenFailure?.connectionId === screen.connectionId ? (
                <div
                  role="alert"
                  className="text-right text-[length:var(--ui-font-m)] text-destructive"
                >
                  {screenFailure.detail}
                </div>
              ) : null}
            </>
          ) : null}
          <DisplayFirmwareSettings
            status={status}
            summary={summary}
            onRequest={
              ownStatus
                ? onDisplayFirmware
                : driverInstanceId
                  ? (request) =>
                      issueInstanceCommand(
                        driverInstanceId,
                        "displayFirmware",
                        JSON.stringify(request)
                      )
                  : null
            }
          />
          {waiting ? (
            <div className="text-right text-[length:var(--ui-font-m)] text-muted-foreground">
              The selected Workbench is closed. Choose a running Workbench.
            </div>
          ) : null}
        </>
      ) : null}
    </SettingsSection>
  );
}

const SETTINGS_FIRST_SECTION = UI_SETTINGS_SECTIONS[0];

/**
 * The Settings section on screen: the last one whose top has reached the top of the scroll area,
 * or, at the end of the scroll range, the last one whose top is visible.
 *
 * @param {Element} scroller
 * @param {Map<string, Element>} nodes
 */
export function visibleSettingsSection(scroller, nodes) {
  const view = scroller.getBoundingClientRect();
  const atEnd =
    scroller.scrollTop > 0 &&
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
  let current = nodes.has(SETTINGS_FIRST_SECTION) ? SETTINGS_FIRST_SECTION : null;
  let currentTop = -Infinity;
  for (const [section, node] of nodes) {
    const top = node.getBoundingClientRect().top;
    if (top >= currentTop && (top <= view.top + 8 || (atEnd && top < view.bottom))) {
      current = section;
      currentTop = top;
    }
  }
  return current;
}

/**
 * @param {number} current
 * @param {number | null} backup
 */
function mixImportNotice(current, backup) {
  if (backup === null) {
    return <DialogNotice>This older backup leaves your saved Mixes unchanged.</DialogNotice>;
  }
  if (current > 0 && backup === 0) {
    return <DialogNotice warning>Importing this backup will delete all saved Mixes.</DialogNotice>;
  }
  return null;
}

/**
 * @param {{
 *   Frame: import("react").ComponentType<any>,
 *   settingsOpen: boolean,
 *   sectionRequest?: { section: string } | null,
 *   setSettingsOpen: (...args: any[]) => any,
 *   appearance: string,
 *   setAppearanceMode: (...args: any[]) => any,
 *   interfaceSize?: string,
 *   setInterfaceSize?: (...args: any[]) => any,
 *   fixedThemeSelectValue: string,
 *   setFixedThemeIdFromPicker: (...args: any[]) => any,
 *   appVersion: string,
 *   latestVersion: string,
 *   releaseUrl: string,
 *   hasUpdate?: boolean,
 *   updateStatus?: string,
 *   updateActivity?: any,
 *   updateInstallationUnavailableReason?: string | null,
 *   updatePreferences?: any,
 *   setUpdatePreferences?: (...args: any[]) => any,
 *   updateInstallationSupported?: boolean,
 *   onCheckForUpdate?: (...args: any[]) => any,
 *   onInstallUpdate?: (...args: any[]) => any,
 *   openExternalUrl?: (...args: any[]) => any,
 *   autostartEnabled?: boolean,
 *   setAutostartEnabled?: (...args: any[]) => any,
 *   autostartReady?: boolean,
 *   autostartError?: string,
 *   retryAutostart?: () => void,
 *   closeAction?: string,
 *   setCloseAction?: (...args: any[]) => any,
 *   tourMode?: string,
 *   tourInterruptsFile?: boolean,
 *   hasLiveMeasurement?: boolean,
 *   historyRetentionSec?: number,
 *   setHistoryRetentionSec?: (...args: any[]) => any,
 *   liveDialogueDetection?: boolean,
 *   setLiveDialogueDetection?: (enabled: boolean) => any,
 *   dialogueVadEngine?: string,
 *   setDialogueVadEngine?: (...args: any[]) => any,
 *   keyboardShortcuts?: ReturnType<typeof import("../hooks/useKeyboardShortcuts.js").useKeyboardShortcuts>["keyboardShortcuts"],
 *   setShortcutAccelerator?: (...args: any[]) => any,
 *   setShortcutGlobal?: (...args: any[]) => any,
 *   resetShortcut?: (actionId: string) => any,
 *   setShortcutCapturing?: (...args: any[]) => any,
 *   shortcutsReady?: boolean,
 *   shortcutRegistrationErrors?: Record<string, string>,
 *   shortcutSaveErrors?: Record<string, string>,
 *   customThemeOptions?: any[],
 *   createCustomTheme?: (...args: any[]) => any,
 *   editCustomTheme?: (...args: any[]) => any,
 *   customizeBuiltinTheme?: (...args: any[]) => any,
 *   duplicateCustomTheme?: (...args: any[]) => any,
 *   deleteCustomTheme?: (...args: any[]) => any,
 *   onExportTheme?: (...args: any[]) => any,
 *   themeControlsDisabled?: boolean,
 *   onExportConfiguration?: (...args: any[]) => any,
 *   configurationReview?: {id:number,current:Record<string,number>,backup:Record<string,number|null>} | null,
 *   onDecideConfigurationImport?: (id:number, confirmed:boolean)=>void,
 *   onImportConfiguration?: (...args: any[]) => any,
 *   onResetConfiguration?: (...args: any[]) => any,
 *   configurationBusy?: boolean,
 *   configurationStatus?: string,
 *   onLibraryExport?: (...args: any[]) => any,
 *   onSharedPackImport?: (...args: any[]) => any,
 *   packBusy?: boolean,
 *   packStatus?: string,
 *   agentControlStatus?: ReturnType<typeof import("../hooks/useAgentControlSettings.js").useAgentControlSettings>["agentControlStatus"],
 *   agentControlBusy?: boolean,
 *   onSetAgentControlEnabled?: (...args: any[]) => any,
 *   askToSendCrashReports?: boolean,
 *   crashReportSettingBusy?: boolean,
 *   crashReportSettingError?: string,
 *   onAskToSendCrashReports?: (...args: any[]) => any,
 *   onOpenFeedback?: (...args: any[]) => any,
 *   hardwarePresets?: Array<{id:string, name:string}>,
 *   hardwarePresetBlocked?: boolean,
 *   firmwareSummary?: any,
 *   onDisplayFirmware?: (request:any) => any,
 *   onHardwarePreset?: (displayId:string, presetId:string | null) => any,
 *   onOpenQuickTour?: () => void,
 * }} props
 */

export function SettingsContent({
  Frame,
  settingsOpen,
  sectionRequest = null,
  hardwarePresets = [],
  hardwarePresetBlocked = false,
  onHardwarePreset = () => {},
  firmwareSummary = null,
  onDisplayFirmware = null,
  setSettingsOpen,
  appearance,
  setAppearanceMode,
  interfaceSize = "default",
  setInterfaceSize = () => {},
  fixedThemeSelectValue,
  setFixedThemeIdFromPicker,
  appVersion,
  latestVersion,
  releaseUrl,
  hasUpdate = false,
  updateStatus = latestVersion ? "ok" : "checking",
  updateActivity = null,
  updateInstallationUnavailableReason = null,
  updatePreferences = null,
  setUpdatePreferences = () => {},
  updateInstallationSupported = false,
  onCheckForUpdate = () => {},
  onInstallUpdate = () => {},
  openExternalUrl = () => {},
  autostartEnabled = false,
  setAutostartEnabled = () => {},
  autostartReady = false,
  autostartError = "",
  retryAutostart = null,
  closeAction = "ask",
  setCloseAction = () => {},
  tourMode = "live",
  tourInterruptsFile = false,
  hasLiveMeasurement = false,
  historyRetentionSec = DEFAULT_HISTORY_RETENTION_SEC,
  setHistoryRetentionSec = () => {},
  liveDialogueDetection = true,
  setLiveDialogueDetection = () => {},
  dialogueVadEngine = DEFAULT_DIALOGUE_VAD_ENGINE,
  setDialogueVadEngine = () => {},
  keyboardShortcuts = DEFAULT_KEYBOARD_SHORTCUTS,
  setShortcutAccelerator = () => {},
  setShortcutGlobal = () => {},
  resetShortcut = () => {},
  setShortcutCapturing = () => {},
  shortcutsReady = false,
  shortcutRegistrationErrors = {},
  shortcutSaveErrors = {},
  customThemeOptions = [],
  createCustomTheme = () => {},
  editCustomTheme = () => {},
  customizeBuiltinTheme = () => {},
  duplicateCustomTheme = () => {},
  deleteCustomTheme = () => {},
  onExportTheme = () => {},
  themeControlsDisabled = false,
  onExportConfiguration = () => {},
  configurationReview = null,
  onDecideConfigurationImport = () => {},
  onImportConfiguration = () => {},
  onResetConfiguration = () => {},
  configurationBusy = false,
  configurationStatus = "",
  onLibraryExport = () => {},
  onSharedPackImport = () => {},
  packBusy = false,
  packStatus = "",
  agentControlStatus = undefined,
  agentControlBusy = false,
  onSetAgentControlEnabled = () => {},
  askToSendCrashReports = true,
  crashReportSettingBusy = false,
  crashReportSettingError = "",
  onAskToSendCrashReports = () => {},
  onOpenFeedback = () => {},
  onOpenQuickTour,
}) {
  const isMac =
    typeof navigator !== "undefined" &&
    /Mac/i.test(navigator.platform || navigator.userAgent || "");
  const [sheetBodyVisible, setSheetBodyVisible] = useState(settingsOpen);
  // Reset wipes every library and relaunches, so it gets a modal that can say so. Per-setting
  // resets use the compact inline confirmation shared with the rest of the app.
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [tourConfirm, setTourConfirm] = useState(false);
  const [pendingReset, setPendingReset] = useState(null);
  const changeMeasurement = (resets, label, commit) => {
    if (!resets || !hasLiveMeasurement) return commit();
    setPendingReset({ label, commit });
  };
  useEffect(() => {
    if (!settingsOpen) {
      setPendingReset(null);
      setTourConfirm(false);
    }
  }, [settingsOpen]);
  const closingIntentRef = useRef(false);
  const sectionNodesRef = useRef(new Map());
  const pendingSectionRef = useRef(null);
  const [openRemote, setOpenRemote] = useState(null);
  const [activeSection, setActiveSection] = useState(SETTINGS_FIRST_SECTION);
  // Single-choice controls the pointer can reach and `ui show dropdown` can open.
  const closeBehaviorDropdown = useDropdownNavigation("setting:behavior.closeBehavior");
  const interfaceSizeDropdown = useDropdownNavigation("setting:appearance.interfaceSize");
  const appearanceDropdown = useDropdownNavigation("setting:appearance.mode");
  const historyDropdown = useDropdownNavigation("setting:analysis.historyRetention");
  const dialogueDropdown = useDropdownNavigation("setting:analysis.dialogueVadEngine");
  const effectiveReleaseUrl = releaseUrl || RELEASES_INDEX_URL;
  const updateCheckDisabled = ["checking", "disabled", "managed"].includes(updateStatus);
  const updateCheckFailed = updateStatus === "unavailable";
  let updateStatusText = "Checking…";
  if (updateStatus === "idle") updateStatusText = "Not Checked";
  if (updateStatus === "disabled") updateStatusText = "Updates Unavailable";
  if (updateStatus === "managed") updateStatusText = "Managed by Main Workbench";
  if (updateCheckFailed) {
    updateStatusText = "Check failed";
  } else if (updateStatus === "ok") {
    updateStatusText = hasUpdate && latestVersion ? `v${latestVersion} Available` : "Up to date";
  }
  if (updateActivity?.downloading) {
    const progress = updateActivity.progress;
    updateStatusText =
      typeof progress === "number" && Number.isFinite(progress)
        ? `Downloading ${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`
        : "Downloading…";
  } else if (updateActivity?.downloadError) {
    updateStatusText = updateActivity.readyVersion
      ? "Update Ready · Download Failed"
      : "Download Failed";
  } else if (updateActivity?.readyVersion) {
    updateStatusText = `v${updateActivity.readyVersion} Ready`;
  }
  const showAgentControl = agentControlStatus !== undefined;
  const agentControlSupported = !!agentControlStatus?.supported;
  const agentControlInstalled = !!agentControlStatus?.cliInstalled;
  const agentControlEnabled = !!agentControlStatus?.enabled;
  const agentControlDisabled = agentControlBusy || !agentControlSupported || !agentControlInstalled;
  const agentControlMessage = agentControlStatus?.message ?? "Checking Agent Control...";
  // The switch shows the permission the user granted; the endpoint can fail to open after it.
  // Without this line the two disagree in silence.
  const agentControlSilent = agentControlEnabled && !agentControlStatus?.listening;
  const agentControlStartError = agentControlStatus?.startError ?? "";
  const agentControlMcpSetup = agentControlStatus?.mcpSetup ?? "";
  const selectedDialogueVadEngine = dialogueVadEngineOption(dialogueVadEngine);
  const bindSection = useCallback(
    (section) => (node) => {
      if (node) sectionNodesRef.current.set(section, node);
      else sectionNodesRef.current.delete(section);
    },
    []
  );
  const releaseSectionAnchorRef = useRef(() => {});
  // Rows above a requested section can still change height just after Settings opens (the Agent
  // Control status loads on open), which would leave the section short of the top. Keep it there
  // while the content settles, and stop at the user's first scroll, key or pointer input.
  const anchorSection = useCallback((node) => {
    releaseSectionAnchorRef.current();
    const scroller = node.closest("[data-settings-scroll]");
    const content = scroller?.firstElementChild;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => node.scrollIntoView({ block: "start" }));
    const inputs = ["wheel", "pointerdown", "keydown", "touchstart", "plvs-scroll-start"];
    const release = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const input of inputs) scroller.removeEventListener(input, release);
      releaseSectionAnchorRef.current = () => {};
    };
    const timer = setTimeout(release, 1000);
    for (const input of inputs) scroller.addEventListener(input, release, { passive: true });
    observer.observe(content);
    releaseSectionAnchorRef.current = release;
  }, []);
  useEffect(() => () => releaseSectionAnchorRef.current(), []);
  // `ui inspect` reports the section on screen. A requested section is reported as requested even
  // where the scroll range ends before it reaches the top; after the user scrolls, the report
  // follows what they see. Content remounts at the top whenever Settings opens again.
  const userScrolledRef = useRef(false);
  const focusSection = useCallback(
    (section) => {
      const node = sectionNodesRef.current.get(section);
      if (!node) return false;
      userScrolledRef.current = false;
      node.scrollIntoView({ block: "start" });
      node.focus({ preventScroll: true });
      anchorSection(node);
      return true;
    },
    [anchorSection]
  );

  const settlePendingSection = useCallback(() => {
    const pending = pendingSectionRef.current;
    if (!pending) return;
    const node = sectionNodesRef.current.get(pending.section);
    // The Settings sheet can already be mounted while its CSS entrance animation still puts
    // the control targets outside the WebView viewport.
    const sheet = node?.closest('[data-slot="sheet-content"]');
    const animations = (sheet?.getAnimations?.() ?? []).filter(
      (animation) => animation.pending || animation.playState === "running"
    );
    // A covered WebView can stop its animation clock. Finish the sheet's entrance locally so
    // semantic navigation can settle without raising or activating the window.
    if (sheet?.ownerDocument.hidden) {
      for (const animation of animations) animation.finish();
    }
    if (
      node &&
      animations.every((animation) => animation.playState === "finished") &&
      focusSection(pending.section)
    ) {
      pendingSectionRef.current = null;
      queueMicrotask(pending.resolve);
      return;
    }
    if (Date.now() >= pending.deadline) {
      pendingSectionRef.current = null;
      pending.reject(
        createUiNavigationError("uiNotSettled", {
          kind: "settings",
          section: pending.section,
          documentHidden: node?.ownerDocument.hidden,
          animationStates: animations.map((animation) => animation.playState),
        })
      );
      return;
    }
    if (pending.retryScheduled) return;
    pending.retryScheduled = true;
    setTimeout(() => {
      if (pendingSectionRef.current === pending) pending.retryScheduled = false;
      settlePendingSection();
    }, 16);
  }, [focusSection]);

  useLayoutEffect(() => {
    if (settingsOpen) {
      closingIntentRef.current = false;
      setSheetBodyVisible(true);
      return;
    }
    if (!closingIntentRef.current) {
      setSheetBodyVisible(false);
    }
  }, [settingsOpen]);

  useEffect(() => {
    if (!settingsOpen || !sheetBodyVisible) {
      userScrolledRef.current = false;
      if (!settingsOpen) setActiveSection(SETTINGS_FIRST_SECTION);
      return undefined;
    }
    // Listen on the document: the scroll area mounts with the Sheet or window body, after this
    // effect may already have run.
    const scrollerOf = (target) =>
      target instanceof Element ? target.closest("[data-settings-scroll]") : null;
    const inputs = ["wheel", "pointerdown", "keydown", "touchstart", "plvs-scroll-start"];
    const markUserScroll = (event) => {
      if (scrollerOf(event.target)) userScrolledRef.current = true;
    };
    let frame = 0;
    const follow = (event) => {
      const scroller = scrollerOf(event.target);
      if (!scroller || scroller !== event.target || !userScrolledRef.current || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const section = visibleSettingsSection(scroller, sectionNodesRef.current);
        if (section) setActiveSection(section);
      });
    };
    for (const input of inputs) document.addEventListener(input, markUserScroll, true);
    document.addEventListener("scroll", follow, true);
    return () => {
      cancelAnimationFrame(frame);
      for (const input of inputs) document.removeEventListener(input, markUserScroll, true);
      document.removeEventListener("scroll", follow, true);
    };
  }, [settingsOpen, sheetBodyVisible]);

  useLayoutEffect(() => {
    if (settingsOpen && sheetBodyVisible) settlePendingSection();
  }, [activeSection, settingsOpen, settlePendingSection, sheetBodyVisible]);

  const handleOpenChange = (open) => {
    if (open) {
      closingIntentRef.current = false;
      setSettingsOpen(true);
      setSheetBodyVisible(true);
      return;
    }
    closingIntentRef.current = true;
    setSheetBodyVisible(false);
  };

  const showSection = useCallback(
    ({ section }) => {
      if (!UI_SETTINGS_SECTIONS.includes(section)) {
        throw createUiNavigationError("uiTargetNotFound", { kind: "settings", section });
      }
      if (
        (section === "agent-control" && !showAgentControl) ||
        (section === "hardware-display" && !hardwareDisplayAvailable()) ||
        (section === "about" && !appVersion)
      ) {
        throw createUiNavigationError("surfaceUnavailable", { kind: "settings", section });
      }
      setActiveSection(section);
      setSettingsOpen(true);
      return new Promise((resolve, reject) => {
        pendingSectionRef.current = {
          section,
          resolve,
          reject,
          deadline: Date.now() + 2500,
          retryScheduled: false,
        };
        queueMicrotask(settlePendingSection);
      });
    },
    [appVersion, setSettingsOpen, settlePendingSection, showAgentControl]
  );
  useUiNavigationTarget("settings", { show: showSection });
  const handledSectionRequestRef = useRef(null);
  useEffect(() => {
    if (!settingsOpen || !sectionRequest || handledSectionRequestRef.current === sectionRequest)
      return;
    if (sectionRequest.section === "about" && !appVersion) return;
    handledSectionRequestRef.current = sectionRequest;
    void showSection(sectionRequest).catch((error) =>
      console.warn("Unable to show the requested Settings section", error)
    );
  }, [appVersion, sectionRequest, settingsOpen, showSection]);
  const askResetConfiguration = () => setResetConfirmOpen(true);
  useUiSurface({
    active: settingsOpen,
    kind: "settings",
    origin: "navigable",
    blocking: false,
    dismissible: true,
    supportedActions: ["close"],
    target: { section: activeSection },
    choices: [
      ...(openRemote ? [{ id: "remote-display", label: "Remote Display", run: openRemote }] : []),
      ...(activeSection === "transfer"
        ? [
            {
              id: "reset-configuration",
              label: "Reset PLVS to Default",
              disabled: configurationBusy,
              run: askResetConfiguration,
            },
          ]
        : []),
    ],
    onClose: () => handleOpenChange(false),
  });

  return (
    <Frame
      open={settingsOpen}
      bodyVisible={sheetBodyVisible}
      onOpenChange={handleOpenChange}
      onExitComplete={() => {
        if (closingIntentRef.current) {
          closingIntentRef.current = false;
          setSettingsOpen(false);
        }
      }}
      confirmation={
        configurationReview ? (
          <ConfirmDialog
            open
            title="Import Complete Setup?"
            description="PLVS will replace your settings and saved items with this backup, then restart."
            notice={mixImportNotice(
              configurationReview.current.Mixes,
              configurationReview.backup.Mixes
            )}
            confirmLabel="Import and Restart"
            onCancel={() => onDecideConfigurationImport(configurationReview.id, false)}
            onConfirm={() => onDecideConfigurationImport(configurationReview.id, true)}
          >
            <table
              aria-label="library comparison"
              className="w-full text-right text-[length:var(--ui-font-m)] leading-normal tabular-nums [&_th]:font-normal [&_tr]:h-[var(--ui-height-m)] [&_tr>*]:py-1 [&_tr>*+*]:pl-2"
            >
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th scope="col" className="text-left">
                    Library
                  </th>
                  <th scope="col" className="w-1/4">
                    Current
                  </th>
                  <th scope="col" className="w-[30%]">
                    Backup
                  </th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(configurationReview.current).map(([label, count]) => (
                  <tr key={label}>
                    <th scope="row" className="text-left">
                      {label}
                    </th>
                    <td>{count}</td>
                    <td>{configurationReview.backup[label] ?? "Keep Current"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ConfirmDialog>
        ) : tourConfirm ? (
          <ConfirmDialog
            open
            onOpenChange={setTourConfirm}
            destructive={tourMode !== "dock" && tourInterruptsFile}
            title={tourMode === "dock" ? "Exit Dock Mode?" : "Switch to Live Mode?"}
            description={
              tourMode === "dock"
                ? "Quick Tour opens in the normal window. Your measurement will continue."
                : tourInterruptsFile
                  ? "Quick Tour requires Live mode. Switching will interrupt file analysis. Completed results will be kept."
                  : "Quick Tour requires Live mode. Completed file analysis results will be kept."
            }
            confirmLabel={tourMode === "dock" ? "Exit Dock" : "Switch to Live"}
            onConfirm={onOpenQuickTour}
          />
        ) : pendingReset ? (
          <ConfirmDialog
            open
            onOpenChange={(open) => {
              if (!open) setPendingReset(null);
            }}
            title="Clear Live Measurement?"
            description={`Changing ${pendingReset.label} will clear the current Live measurement and history, including when you return from File mode.`}
            confirmLabel="Continue"
            onConfirm={pendingReset.commit}
          />
        ) : (
          <ConfirmDialog
            open={resetConfirmOpen}
            onOpenChange={setResetConfirmOpen}
            title="Reset PLVS to Default?"
            description="PLVS will erase all settings, Presets, Themes, Loudness Profiles and Mixes, then restart."
            notice={<p className="mt-2">This cannot be undone.</p>}
            confirmLabel="Reset PLVS"
            onConfirm={onResetConfiguration}
          />
        )
      }
    >
      <SettingsBody>
        {/* Behavior */}
        <SettingsSection sectionId="behavior" sectionRef={bindSection("behavior")}>
          <SettingsRow label="Open at Login" uiTarget="setting:behavior.openAtLogin">
            <Switch
              aria-label="Open at Login"
              checked={autostartEnabled}
              onCheckedChange={setAutostartEnabled}
              disabled={!autostartReady}
            />
          </SettingsRow>
          {autostartError ? (
            <div className="flex items-center justify-end gap-2 text-right text-[length:var(--ui-font-m)]">
              <span role="status" className="text-destructive">
                {autostartError}
              </span>
              {!autostartReady && retryAutostart ? (
                <LinkButton aria-label="retry open at login" onClick={() => retryAutostart()}>
                  Retry
                </LinkButton>
              ) : null}
            </div>
          ) : null}
          <SettingsRow label="Close Behavior">
            <Select
              value={closeAction}
              onValueChange={setCloseAction}
              {...closeBehaviorDropdown.rootProps}
            >
              <SelectTrigger
                aria-label="Close Behavior"
                variant="flush"
                {...closeBehaviorDropdown.triggerProps}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" variant="flush">
                <SelectItem value="ask">Ask Each Time</SelectItem>
                <SelectItem value="tray">Minimize to Tray</SelectItem>
                <SelectItem value="quit">Quit</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Ask to Send Crash Reports"
                tip="Saves crash reports locally either way. When enabled, PLVS asks before sending one after a crash."
              />
            }
          >
            <Switch
              aria-label="ask to send crash reports"
              data-ui-target="setting:updates.askToSendCrashReports"
              checked={askToSendCrashReports}
              disabled={crashReportSettingBusy}
              onCheckedChange={(next) => {
                void Promise.resolve(onAskToSendCrashReports(next)).catch(() => {});
              }}
            />
          </SettingsRow>
          {crashReportSettingError ? (
            <span className="text-right text-[length:var(--ui-font-m)] text-destructive">
              Could not update crash-report settings.
            </span>
          ) : null}
        </SettingsSection>

        <SettingsDivider />

        {/* Appearance */}
        <SettingsSection sectionId="appearance" sectionRef={bindSection("appearance")}>
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Interface Size"
                tip="Adjusts text and related interface icons. Dock is unaffected."
              />
            }
          >
            <Select
              value={interfaceSize}
              onValueChange={setInterfaceSize}
              {...interfaceSizeDropdown.rootProps}
            >
              <SelectTrigger
                aria-label="Interface Size"
                variant="flush"
                {...interfaceSizeDropdown.triggerProps}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" variant="flush">
                {INTERFACE_SIZE_OPTIONS.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
          {themeControlsDisabled ? (
            <span className="text-[length:var(--ui-font-m)] text-muted-foreground">
              Finish editing the current theme before changing theme settings.
            </span>
          ) : null}
          <SettingsRow label="Appearance">
            <Select
              value={appearance}
              onValueChange={setAppearanceMode}
              disabled={themeControlsDisabled}
              {...appearanceDropdown.rootProps}
            >
              <SelectTrigger
                aria-label="Appearance"
                variant="flush"
                disabled={themeControlsDisabled}
                {...appearanceDropdown.triggerProps}
              >
                <SelectValue placeholder="Appearance" />
              </SelectTrigger>
              <SelectContent position="popper" variant="flush">
                <SelectItem value="system">Follow System</SelectItem>
                <SelectItem value="fixed">Fixed Theme</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>
          {appearance === "fixed" ? (
            <>
              <SettingsRow role="group" aria-label="Theme picker" label="Theme">
                <ThemePicker
                  value={fixedThemeSelectValue}
                  onSelect={setFixedThemeIdFromPicker}
                  customThemes={customThemeOptions.map((option) => option.theme).filter(Boolean)}
                  onCustomize={customizeBuiltinTheme}
                  onEdit={editCustomTheme}
                  onDuplicate={duplicateCustomTheme}
                  onExport={onExportTheme}
                  onDelete={deleteCustomTheme}
                  onCreate={createCustomTheme}
                  disabled={themeControlsDisabled}
                  uiTarget="setting:appearance.theme"
                />
              </SettingsRow>
              <SettingsRow>
                <SharesetsBrowseButton
                  category="themes"
                  onOpen={openExternalUrl}
                  uiTarget="setting:appearance.browseThemes"
                >
                  Browse Themes
                </SharesetsBrowseButton>
              </SettingsRow>
            </>
          ) : null}
        </SettingsSection>

        <SettingsDivider />

        {/* Keyboard shortcuts */}
        <SettingsSection sectionId="shortcuts" sectionRef={bindSection("shortcuts")}>
          {KEYBOARD_SHORTCUT_ACTIONS.map((action) => {
            const defaultBinding = DEFAULT_KEYBOARD_SHORTCUTS[action.id];
            const binding = keyboardShortcuts[action.id] ?? defaultBinding;
            const registrationError = shortcutRegistrationErrors[action.id];
            const saveError = shortcutSaveErrors[action.id];
            const isDefault =
              binding.accelerator === defaultBinding.accelerator &&
              binding.global === defaultBinding.global;
            return (
              <SettingsRow
                key={action.id}
                label={action.label}
                uiTarget={`setting:shortcuts.${action.id}`}
              >
                <div className="flex min-w-0 flex-col items-end gap-0">
                  <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                    <ShortcutCapture
                      label={`${action.label} shortcut`}
                      value={binding.accelerator}
                      onChange={(accelerator) => setShortcutAccelerator(action.id, accelerator)}
                      conflictForAccelerator={(accelerator) =>
                        configuredShortcutConflict(keyboardShortcuts, action.id, accelerator)
                      }
                      onRecordingChange={setShortcutCapturing}
                      isMac={isMac}
                      disabled={!shortcutsReady}
                    />
                    <HoverTip tip="Works Outside PLVS" side="top" className="inline-flex shrink-0">
                      <Switch
                        aria-label={`${action.label} works outside PLVS`}
                        checked={binding.global}
                        onCheckedChange={(global) => setShortcutGlobal(action.id, global)}
                        disabled={!shortcutsReady || binding.accelerator === null}
                        className={cn(registrationError && "border-destructive")}
                      />
                    </HoverTip>
                    <ResetAction
                      compact
                      label={`Reset ${action.label} shortcut settings`}
                      tip={`Reset ${action.label} Shortcut Settings`}
                      isDefault={!shortcutsReady || isDefault}
                      onReset={() => resetShortcut(action.id)}
                      confirmLabel={`Confirm reset ${action.label} shortcut settings`}
                      cancelLabel={`Cancel reset ${action.label} shortcut settings`}
                    />
                  </div>
                  {binding.global && !registrationError && (
                    <span className="text-[length:var(--ui-font-s)] text-muted-foreground">
                      Active in Other Apps
                    </span>
                  )}
                  {saveError || registrationError ? (
                    <span role="status" className="text-[length:var(--ui-font-m)] text-destructive">
                      {saveError || "Combo unavailable, try another"}
                    </span>
                  ) : null}
                </div>
              </SettingsRow>
            );
          })}
        </SettingsSection>

        <SettingsDivider />

        {/* History retention */}
        <SettingsSection sectionId="analysis" sectionRef={bindSection("analysis")}>
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="History Length"
                tip="Switching to or from Off clears the Live measurement and exits Snapshot. Switching between time limits preserves both. File analysis is unaffected."
              />
            }
          >
            <Select
              value={String(historyRetentionSec)}
              onValueChange={(value) =>
                changeMeasurement(
                  crossesHistoryOff(historyRetentionSec, Number(value)),
                  "History Length",
                  () => setHistoryRetentionSec(value)
                )
              }
              {...historyDropdown.rootProps}
            >
              <SelectTrigger
                aria-label="History Length"
                variant="flush"
                {...historyDropdown.triggerProps}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" variant="flush">
                {HISTORY_RETENTION_OPTIONS_SEC.map((seconds) => (
                  <SelectItem key={seconds} value={String(seconds)}>
                    {seconds === 0 ? "Off" : String(seconds / 60) + " min"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Live Dialogue Detection"
                tip="Detects speech in Live. Turning this on or off resets the Live measurement. File has its own switch in the toolbar."
              />
            }
          >
            <Switch
              aria-label="live dialogue detection"
              data-ui-target="setting:analysis.liveDialogueDetection"
              checked={liveDialogueDetection}
              onCheckedChange={(value) =>
                changeMeasurement(value !== liveDialogueDetection, "Live Dialogue Detection", () =>
                  setLiveDialogueDetection(value)
                )
              }
            />
          </SettingsRow>
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Dialogue Detector"
                tip="Used by Live and File. Changing the detector resets the Live measurement only when Live Dialogue Detection is on. Existing File results keep their original detector."
              />
            }
          >
            <Select
              value={dialogueVadEngine}
              onValueChange={(value) =>
                changeMeasurement(
                  liveDialogueDetection && value !== dialogueVadEngine,
                  "Dialogue Detector",
                  () => setDialogueVadEngine(value)
                )
              }
              {...dialogueDropdown.rootProps}
            >
              <div
                data-integrated-select-action
                className="group relative rounded-xs hover:bg-ui-hover has-[[data-state=open]]:bg-ui-hover"
              >
                <SelectTrigger
                  aria-label="dialogue detector"
                  variant="flush"
                  {...dialogueDropdown.triggerProps}
                  className="!gap-1 !pl-2 hover:bg-transparent"
                >
                  <SelectValue />
                  <span aria-hidden className="size-[1em] shrink-0" />
                </SelectTrigger>
                <IconAction
                  aria-label={`Open ${selectedDialogueVadEngine.label} official link`}
                  tip={`Open ${selectedDialogueVadEngine.label} Official Site`}
                  className="absolute top-1/2 right-[calc(1em+0.25rem)] -translate-y-1/2 p-1"
                  onClick={() => openExternalUrl(selectedDialogueVadEngine.url)}
                >
                  <ExternalLink className="size-[1em]" />
                </IconAction>
              </div>
              <SelectContent position="popper" variant="flush">
                {DIALOGUE_VAD_ENGINE_OPTIONS.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsSection>

        {showAgentControl ? (
          <>
            <SettingsDivider />

            {/* Agent control */}
            <SettingsSection sectionId="agent-control" sectionRef={bindSection("agent-control")}>
              <SettingsRow
                labelNode={<SettingsLabelWithTip label="Agent Control" tip={agentControlMessage} />}
              >
                <Switch
                  aria-label="Agent Control"
                  data-ui-target="setting:agentControl.enabled"
                  checked={agentControlEnabled}
                  disabled={agentControlDisabled}
                  onCheckedChange={(next) => onSetAgentControlEnabled(next)}
                />
              </SettingsRow>
              {agentControlSilent ? (
                <div className="text-right text-[length:var(--ui-font-m)] text-destructive">
                  {agentControlStartError
                    ? `Enabled, but not listening: ${agentControlStartError}`
                    : "Enabled, but not listening."}
                </div>
              ) : null}
              {agentControlEnabled && agentControlMcpSetup ? (
                <div>
                  <SettingsRow
                    labelNode={
                      <SettingsLabelWithTip
                        label="MCP Setup"
                        tip="Copy and paste into your AI client to connect it to PLVS through MCP."
                      />
                    }
                  >
                    <CopyTextButton
                      value={mcpSetupPrompt(agentControlMcpSetup)}
                      ariaLabel="copy mcp setup"
                      uiTarget={MCP_SETUP_COPY_TARGET}
                      writeText={writeClipboardText}
                    />
                  </SettingsRow>
                  <McpUsageStatus />
                </div>
              ) : null}
              {agentControlEnabled ? (
                <SettingsRow
                  labelNode={
                    <SettingsLabelWithTip
                      label="Prompt Starter"
                      tip="Paste this into your AI chat and add your request. It tells the agent to inspect PLVS first using MCP or the CLI."
                    />
                  }
                >
                  <CopyTextButton
                    value={AGENT_CONTROL_PROMPT_STARTER}
                    ariaLabel="copy agent control prompt starter"
                    writeText={writeClipboardText}
                  />
                </SettingsRow>
              ) : null}
            </SettingsSection>
          </>
        ) : null}

        <div className={cn(SECTION_CLASS, "border-t border-border pt-2 empty:hidden")}>
          {settingsOpen ? <RemoteDisplaySharing registerOpen={setOpenRemote} /> : null}
          {settingsOpen ? <WebDisplaySharing /> : null}
          {hardwareDisplayAvailable() ? (
            <HardwareDisplaySection
              bindSection={bindSection}
              settingsOpen={settingsOpen}
              hardwarePresets={hardwarePresets}
              hardwarePresetBlocked={hardwarePresetBlocked}
              onHardwarePreset={onHardwarePreset}
              firmwareSummary={firmwareSummary}
              onDisplayFirmware={onDisplayFirmware}
            />
          ) : null}
        </div>

        <SettingsDivider />

        {/* Import, export and reset */}
        <SettingsSection sectionId="transfer" sectionRef={bindSection("transfer")}>
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Saved Items"
                tip="Loudness Profiles, Presets and Themes. Export lets you choose saved items; Import adds them without replacing your current setup."
              />
            }
          >
            <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <Button
                variant="ghost"
                onClick={onLibraryExport}
                disabled={packBusy}
                aria-label="Export saved items"
                data-ui-target="setting:transfer.libraryExport"
              >
                Export…
              </Button>
              <Button
                variant="ghost"
                onClick={onSharedPackImport}
                disabled={packBusy}
                aria-label="Import saved items"
                data-ui-target="setting:transfer.libraryImport"
              >
                Import…
              </Button>
            </div>
          </SettingsRow>
          {packStatus ? (
            <div className="text-right text-[length:var(--ui-font-m)] text-muted-foreground">
              {packStatus}
            </div>
          ) : null}
          <SettingsRow
            labelNode={
              <SettingsLabelWithTip
                label="Complete Setup"
                tip="Includes saved Mixes with device and application names and identifiers. Import replaces your current setup and restarts PLVS."
              />
            }
          >
            <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <Button
                variant="ghost"
                onClick={onExportConfiguration}
                disabled={configurationBusy}
                aria-label="Export complete setup"
                data-ui-target="setting:transfer.configurationExport"
              >
                Export…
              </Button>
              <Button
                variant="ghost"
                onClick={onImportConfiguration}
                disabled={configurationBusy}
                aria-label="Import complete setup"
                data-ui-target="setting:transfer.configurationImport"
              >
                Import…
              </Button>
            </div>
          </SettingsRow>
          <div className={ROW_CLASS}>
            <Button
              variant="ghost"
              onClick={askResetConfiguration}
              disabled={configurationBusy}
              aria-label="Reset PLVS to default"
              data-ui-target="setting:transfer.configurationReset"
              className="-ml-2 text-muted-foreground hover:text-destructive focus-visible:text-destructive active:text-destructive"
            >
              Reset PLVS to Default
            </Button>
          </div>
          {configurationStatus ? (
            <div
              role="status"
              className="text-right text-[length:var(--ui-font-m)] text-muted-foreground"
            >
              {configurationStatus}
            </div>
          ) : null}
        </SettingsSection>

        {/* Updates */}
        {appVersion || updatePreferences ? (
          <>
            <SettingsDivider />
            <SettingsSection sectionId="about" sectionRef={bindSection("about")}>
              {updatePreferences ? (
                <UpdatePreferencesSettings
                  preferences={updatePreferences}
                  onChange={setUpdatePreferences}
                  installationSupported={updateInstallationSupported}
                  installationUnavailableReason={updateInstallationUnavailableReason}
                  uiTargets
                />
              ) : null}
              {appVersion ? (
                <SettingsUpdateRow
                  version={`v${appVersion}`}
                  message={updateStatusText}
                  tip={updateActivity?.downloadError}
                >
                  {hasUpdate ? (
                    <Button
                      variant="ghost"
                      className="px-1"
                      data-ui-target="setting:about.installUpdate"
                      onClick={onInstallUpdate}
                    >
                      View Update
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      className="px-1"
                      aria-label={updateCheckFailed ? undefined : "check for updates"}
                      disabled={updateCheckDisabled}
                      data-ui-target="setting:about.checkForUpdates"
                      onClick={onCheckForUpdate}
                    >
                      {updateCheckFailed ? "Try Again" : "Check"}
                    </Button>
                  )}
                </SettingsUpdateRow>
              ) : null}
            </SettingsSection>
          </>
        ) : null}

        {/* Footer */}
        {appVersion ? (
          <>
            <SettingsDivider />
            <div data-settings-footer-links className="flex flex-col gap-1">
              <div className="settings-footer-link-row">
                {onOpenQuickTour ? (
                  <LinkButton
                    className={FOOTER_LINK_CLASS}
                    onClick={() => (tourMode === "live" ? onOpenQuickTour() : setTourConfirm(true))}
                  >
                    Quick Tour
                  </LinkButton>
                ) : null}
                <LinkButton
                  className={FOOTER_LINK_CLASS}
                  data-ui-target="setting:about.feedback"
                  onClick={onOpenFeedback}
                >
                  Feedback
                </LinkButton>
              </div>
              <div className="settings-footer-link-row">
                <LinkButton
                  className={FOOTER_LINK_CLASS}
                  data-ui-target="setting:about.documentation"
                  onClick={() => openExternalUrl(DOCS_URL)}
                >
                  Docs
                  <ExternalLink className="size-[1em]" />
                </LinkButton>
                <LinkButton
                  className={FOOTER_LINK_CLASS}
                  data-ui-target="setting:about.sharesets"
                  onClick={() => openExternalUrl(SHARESETS_URL)}
                >
                  Sharesets
                  <ExternalLink className="size-[1em]" />
                </LinkButton>
                <LinkButton
                  className={FOOTER_LINK_CLASS}
                  data-ui-target="setting:about.releases"
                  onClick={() => openExternalUrl(effectiveReleaseUrl)}
                >
                  Releases
                  <ExternalLink className="size-[1em]" />
                </LinkButton>
              </div>
            </div>
          </>
        ) : null}
      </SettingsBody>
    </Frame>
  );
}
