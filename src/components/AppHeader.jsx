import { DeviceSelectionContent } from "./DeviceSelectionContent.jsx";
import {
  Bookmark,
  Focus,
  Gauge,
  LayoutGrid,
  MessageCircleOff,
  MessageCircleText,
  Settings,
  Trash2,
  Volume2,
} from "lucide-react";
import { useRef } from "react";
import { HoverTip } from "./HoverTip.jsx";
import { IconButton } from "./IconButton.jsx";
import { SourceTransportCluster } from "./SourceTransportCluster.jsx";
import { PresetsPopoverContent } from "./PresetsPopover.jsx";
import { LoudnessProfilePopoverContent } from "./LoudnessProfilePopover.jsx";
import { FocusViewPopoverContent } from "./FocusViewPopover.jsx";
import { ModulesPopoverContent } from "../workspace/WorkspaceToolbar.jsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { POPOVER_HEADER_CLASS, POPOVER_TITLE_CLASS } from "@/components/ui/surfaceStyles.js";
import { SHELL_HEADER, SHELL_HEADER_ACTIONS, SHELL_HEADER_OVERLAY } from "@/lib/shellLayout";
import { cn } from "@/lib/utils";
import { AppStatusPopover } from "./AppStatus.jsx";

const TOOLBAR_POPOVER_CLASS =
  "w-max min-w-[12em] max-w-[min(var(--ui-width-s),calc(100vw-16px))] p-1 text-[length:var(--ui-font-m)]";
const SOURCES_POPOVER_CLASS =
  "flex max-h-[var(--radix-popover-content-available-height)] w-max min-w-[calc(10em+2rem)] max-w-[min(var(--ui-width-s),calc(100vw-16px))] flex-col overflow-hidden p-1 text-[length:var(--ui-font-m)]";
// Matches DockHeader's pressed-while-open treatment for its editor triggers: the trigger's `span`
// wrapper picks up Radix's `data-state` via `asChild`, so `group` + `group-data-` needs no state of
// its own and stays true to Popover's actual open/closed status.
const TOOLBAR_TRIGGER_OPEN_CLASS =
  "group-data-[state=open]:bg-ui-hover group-data-[state=open]:text-foreground";

/**
 * @param {{
 *   loudnessProfile: import("../hooks/LoudnessProfileContext.jsx").LoudnessProfileApi,
 *   loudnessProfileStats: { visibleIds: string[], onShowMissing: (...args: any[]) => any } | null,
 *   autoHideControls: boolean,
 *   onPointerEnter: (...args: any[]) => any,
 *   onPointerLeave: (...args: any[]) => any,
 *   onPointerDown: (...args: any[]) => any,
 *   onPointerUp: (...args: any[]) => any,
 *   onPointerCancel: (...args: any[]) => any,
 *   sourceTransportState: ReturnType<typeof import("../lib/sourceTransportState.js").deriveSourceTransportState>,
 *   notice: { kind?: string, text: string, details?: string } | null,
 *   statusItems?: import("../lib/appStatus.js").AppStatusItem[],
 *   statusOpen?: boolean,
 *   onStatusAction?: (action: string) => void,
 *   onStatusHelp?: (topic: string) => void,
 *   onStatusDismiss?: (id: string, key: string) => void,
 *   onStatusClear?: (key: string) => void,
 *   statusClearDisabled?: boolean,
 *   sourceMode: string,
 *   fileDialogueDetection?: boolean,
 *   onToggleFileDialogueDetection?: () => void,
 *   onSourceModeChange: (...args: any[]) => any,
 *   onSourceTransportAction: (...args: any[]) => any,
 *   onClear: (...args: any[]) => any,
 *   clearDisabled: boolean,
 *   isTauriApp: boolean,
 *   audioDevices: any[],
 *   audioOutputs: any[],
 *   defaultOutputReference?: { label: string, referenceRoles?: string[] },
 *   audioInputs: any[],
 *   captureApplications?: any[],
 *   sourceMixes?: ReturnType<typeof import("../hooks/useSourceMixes.js").useSourceMixes>,
 *   sourceChannels?: import("react").ComponentProps<typeof import("./SourceChannels.jsx").SourceChannels>,
 *   safeAudioDeviceId: string,
 *   setCaptureDeviceId: (...args: any[]) => any,
 *   onSourceSelectorOpenChange?: (open: boolean) => void,
 *   openMenu?: string | null,
 *   onMenuOpenChange?: (menu: string, open: boolean) => void,
 *   panelsReset?: { armed: boolean, setArmed: (armed: boolean) => void },
 *   viewsReset?: { armed: boolean, setArmed: (armed: boolean) => void },
 *   panelPresentation?: import("../lib/panelPresentation.js").PanelPresentation,
 *   setPanelPresentation?: (value: import("../lib/panelPresentation.js").PanelPresentation) => void,
 *   focusView: import("../lib/focusView.js").FocusView,
 *   canResetWindowView?: boolean,
 *   resetWindowView?: () => Promise<void>,
 *   pinned: boolean,
 *   setPinned: (...args: any[]) => any,
 *   setAutoHideControls: (...args: any[]) => any,
 *   setCompactPanels: (...args: any[]) => any,
 *   setBorderless: (...args: any[]) => any,
 *   surfaceOpacity: number,
 *   setSurfaceOpacity: (...args: any[]) => any,
 *   glassEnabled: boolean,
 *   setGlassEnabled: (...args: any[]) => any,
 *   showDock: boolean,
 *   dockEdge: string,
 *   onDockChange: (...args: any[]) => any,
 *   dockDisabled: boolean,
 *   presets: import("../hooks/usePresets.js").PresetsEditor,
 *   onExportLibraryItem?: (...args: any[]) => any,
 *   setSettingsOpen: (...args: any[]) => any,
 * }} props
 */
export function AppHeader({
  loudnessProfile,
  loudnessProfileStats,
  autoHideControls,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  sourceTransportState,
  notice,
  statusItems = [],
  statusOpen = false,
  onStatusAction,
  onStatusHelp,
  onStatusDismiss,
  onStatusClear,
  statusClearDisabled,
  sourceMode,
  fileDialogueDetection = false,
  onToggleFileDialogueDetection,
  onSourceModeChange,
  onSourceTransportAction,
  onClear,
  clearDisabled,
  isTauriApp,
  audioDevices,
  audioOutputs,
  defaultOutputReference,
  audioInputs,
  captureApplications = [],
  sourceMixes,
  sourceChannels,
  safeAudioDeviceId,
  setCaptureDeviceId,
  onSourceSelectorOpenChange,
  openMenu = null,
  onMenuOpenChange = () => {},
  panelsReset,
  viewsReset,
  panelPresentation,
  setPanelPresentation,
  focusView,
  canResetWindowView,
  resetWindowView,
  pinned,
  setPinned,
  setAutoHideControls,
  setCompactPanels,
  setBorderless,
  surfaceOpacity,
  setSurfaceOpacity,
  glassEnabled,
  setGlassEnabled,
  showDock,
  dockEdge,
  onDockChange,
  dockDisabled,
  presets,
  onExportLibraryItem = () => {},
  setSettingsOpen,
}) {
  const focusChannelsOnOpen = useRef(false);
  const sourcesAvailable =
    audioDevices.length > 0 || captureApplications.length > 0 || sourceMixes?.supported;
  const menuProps = (/** @type {string} */ menu) => ({
    open: openMenu === menu,
    onOpenChange: (/** @type {boolean} */ open) => onMenuOpenChange(menu, open),
  });
  const handleSourceSelect = (/** @type {string} */ id) => {
    setCaptureDeviceId(id);
    onMenuOpenChange("sources", false);
  };

  const DialogueIcon = fileDialogueDetection ? MessageCircleText : MessageCircleOff;

  const handlePrimaryAction = (actionKind) => {
    onSourceTransportAction(actionKind);
  };

  return (
    <header
      className={autoHideControls ? SHELL_HEADER_OVERLAY : SHELL_HEADER}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={(event) => {
        // Native window dragging can consume the click Radix waits for to dismiss a popover.
        if (event.target === event.currentTarget && event.button === 0 && openMenu) {
          onMenuOpenChange(openMenu, false);
        }
        onPointerDown?.(event);
      }}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <SourceTransportCluster
        state={sourceTransportState}
        sourceMode={sourceMode}
        onSourceModeChange={onSourceModeChange}
        onOpenChange={onSourceSelectorOpenChange}
        onPrimaryAction={handlePrimaryAction}
      />
      <div className="pointer-events-none flex-1" />
      <AppStatusPopover
        requestedOpen={statusOpen || openMenu === "status"}
        items={statusItems}
        onAction={(action) => {
          focusChannelsOnOpen.current =
            action === "channels" &&
            !!onStatusAction &&
            isTauriApp &&
            sourceMode === "live" &&
            !!sourcesAvailable;
          onStatusAction?.(action);
        }}
        onHelp={onStatusHelp}
        onDismiss={onStatusDismiss}
        onClear={onStatusClear}
        clearDisabled={statusClearDisabled}
        onOpenChange={(open) => onMenuOpenChange("status", open)}
      />
      {notice && statusItems.length === 0 ? (
        <HoverTip
          tip={notice.details ?? notice.text}
          align="end"
          className="min-w-0 max-w-[min(30rem,34vw)]"
          tipClassName="whitespace-normal max-w-[min(28rem,90vw)]"
        >
          <div
            className={cn(
              "truncate text-[length:var(--ui-font-s)] font-normal",
              notice.kind === "error"
                ? "text-[color:var(--ui-feedback-danger)]"
                : "text-muted-foreground"
            )}
          >
            {notice.text}
          </div>
        </HoverTip>
      ) : null}
      <div className={SHELL_HEADER_ACTIONS}>
        <IconButton
          icon={<Trash2 className="size-[length:var(--ui-icon)]" />}
          tip="Clear"
          data-tour-target="clear"
          data-ui-target="toolbar:clear"
          disabled={clearDisabled}
          onClick={onClear}
        />
        {isTauriApp &&
          (sourceMode === "file" ? (
            <IconButton
              icon={<DialogueIcon className="size-[length:var(--ui-icon)]" aria-hidden="true" />}
              tip={fileDialogueDetection ? "Dialogue Detection On" : "Dialogue Detection Off"}
              aria-label="dialogue detection"
              aria-pressed={fileDialogueDetection}
              data-ui-target="toolbar:dialogue-detection"
              onClick={onToggleFileDialogueDetection}
              className={fileDialogueDetection ? "bg-ui-hover text-foreground" : undefined}
            />
          ) : (
            <Popover
              open={openMenu === "sources"}
              onOpenChange={(open) => {
                if (open && !sourcesAvailable) return;
                onMenuOpenChange("sources", open);
              }}
            >
              <PopoverTrigger asChild>
                <span className="group">
                  <IconButton
                    icon={<Volume2 className="size-[length:var(--ui-icon)] shrink-0" />}
                    tip="Sources"
                    data-tour-target="sources"
                    data-ui-target="toolbar:sources"
                    disabled={!sourcesAvailable}
                    className={TOOLBAR_TRIGGER_OPEN_CLASS}
                  />
                </span>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                sideOffset={6}
                className={SOURCES_POPOVER_CLASS}
                onOpenAutoFocus={(event) => {
                  // Open Channels hands keyboard focus to the first control in Sources.
                  if (!focusChannelsOnOpen.current) event.preventDefault();
                  focusChannelsOnOpen.current = false;
                }}
                onCloseAutoFocus={(event) => {
                  if (sourceMixes?.draft) event.preventDefault();
                }}
              >
                <p className={`${POPOVER_HEADER_CLASS} ${POPOVER_TITLE_CLASS}`}>Sources</p>
                <DeviceSelectionContent
                  audioOutputs={audioOutputs}
                  defaultOutputReference={defaultOutputReference}
                  audioInputs={audioInputs}
                  captureApplications={captureApplications}
                  sourceMixes={
                    sourceMixes && {
                      ...sourceMixes,
                      open: (mix) => {
                        sourceMixes.open(mix);
                        onMenuOpenChange("sources", false);
                      },
                    }
                  }
                  safeAudioDeviceId={safeAudioDeviceId}
                  sourceChannels={sourceChannels}
                  onSelect={handleSourceSelect}
                />
              </PopoverContent>
            </Popover>
          ))}
        <Popover {...menuProps("loudness-profile")}>
          <PopoverTrigger asChild>
            <span className="group">
              <IconButton
                icon={<Gauge className="size-[length:var(--ui-icon)]" />}
                tip="Loudness Profile"
                data-tour-target="profile"
                data-ui-target="toolbar:loudness-profile"
                className={TOOLBAR_TRIGGER_OPEN_CLASS}
              />
            </span>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={6} className={TOOLBAR_POPOVER_CLASS}>
            <LoudnessProfilePopoverContent
              profile={loudnessProfile}
              stats={loudnessProfileStats}
              onExport={(id) => onExportLibraryItem("loudness", id)}
            />
          </PopoverContent>
        </Popover>
        <Popover {...menuProps("panels")}>
          <PopoverTrigger asChild>
            <span className="group">
              <IconButton
                icon={<LayoutGrid className="size-[length:var(--ui-icon)]" />}
                tip="Panels"
                data-tour-target="modules"
                data-ui-target="toolbar:panels"
                className={TOOLBAR_TRIGGER_OPEN_CLASS}
              />
            </span>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={6}
            className={TOOLBAR_POPOVER_CLASS}
            onInteractOutside={(event) => {
              // The reset confirmation is portaled outside this menu but still belongs to it.
              if (event.target instanceof Element && event.target.closest('[role="alertdialog"]')) {
                event.preventDefault();
              }
            }}
          >
            <ModulesPopoverContent
              resetConfirmation={panelsReset}
              onClose={() => onMenuOpenChange("panels", false)}
            />
          </PopoverContent>
        </Popover>
        <Popover {...menuProps("views")}>
          <PopoverTrigger asChild>
            <span className="group">
              <IconButton
                icon={<Focus className="size-[length:var(--ui-icon)]" />}
                tip="Views"
                data-tour-target="views"
                data-ui-target="toolbar:views"
                className={TOOLBAR_TRIGGER_OPEN_CLASS}
              />
            </span>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={6} className={TOOLBAR_POPOVER_CLASS}>
            <FocusViewPopoverContent
              canResetWindowView={canResetWindowView}
              resetWindowView={resetWindowView}
              resetConfirmation={viewsReset}
              pinned={pinned}
              setPinned={setPinned}
              panelPresentation={panelPresentation}
              setPanelPresentation={setPanelPresentation}
              focusView={focusView}
              setAutoHideControls={setAutoHideControls}
              setCompactPanels={setCompactPanels}
              setBorderless={setBorderless}
              surfaceOpacity={surfaceOpacity}
              setSurfaceOpacity={setSurfaceOpacity}
              glassEnabled={glassEnabled}
              setGlassEnabled={setGlassEnabled}
              showDock={showDock}
              dockEdge={dockEdge}
              onDockChange={onDockChange}
              dockDisabled={dockDisabled}
            />
          </PopoverContent>
        </Popover>
        <Popover {...menuProps("presets")}>
          <PopoverTrigger asChild>
            <span className="group">
              <IconButton
                icon={<Bookmark className="size-[length:var(--ui-icon)]" />}
                tip="Presets"
                data-tour-target="presets"
                data-ui-target="toolbar:presets"
                className={TOOLBAR_TRIGGER_OPEN_CLASS}
              />
            </span>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={6}
            className={cn(TOOLBAR_POPOVER_CLASS, "flex flex-col overflow-hidden")}
          >
            <PresetsPopoverContent
              presets={presets}
              onExport={(id) => onExportLibraryItem("presets", id)}
            />
          </PopoverContent>
        </Popover>
        <IconButton
          icon={<Settings className="size-[length:var(--ui-icon)]" />}
          tip="Settings"
          data-tour-target="settings"
          data-ui-target="toolbar:settings"
          onClick={() => setSettingsOpen(true)}
        />
      </div>
    </header>
  );
}
