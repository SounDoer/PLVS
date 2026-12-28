import { Bookmark } from "lucide-react";
import { dismissOnHeaderPress } from "../lib/popoverDismissal.js";
import { SourceTransportCluster } from "./SourceTransportCluster.jsx";
import { TruncatingLabel } from "./TruncatingLabel.jsx";
import { MiddleTruncatedText } from "./MiddleTruncatedText.jsx";
import { IconButton } from "./IconButton.jsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.jsx";
import { cn } from "@/lib/utils";
import {
  SHELL_HEADER,
  SHELL_HEADER_ACTIONS,
  SHELL_HEADER_OVERLAY,
  FOOTER_DIVIDER,
  FOOTER_LABEL,
  FOOTER_VALUE,
  SHELL_FOOTER,
  SHELL_FOOTER_OVERLAY,
} from "@/lib/shellLayout";

export const TOOLBAR_POPOVER_CLASS =
  "w-max min-w-[12em] max-w-[min(var(--ui-width-s),calc(100vw-16px))] p-1 text-[length:var(--ui-font-m)]";
// Matches DockHeader's pressed-while-open treatment for its editor triggers: the trigger's `span`
// wrapper picks up Radix's `data-state` via `asChild`, so `group` + `group-data-` needs no state of
// its own and stays true to Popover's actual open/closed status.
export const TOOLBAR_TRIGGER_OPEN_CLASS =
  "group-data-[state=open]:bg-ui-hover group-data-[state=open]:text-foreground";

export function PresetMenu({ open, onOpenChange, children }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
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
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** @param {import("react").HTMLAttributes<HTMLElement> & {
 * autoHideControls?: boolean,
 * transport: import("react").ComponentProps<typeof SourceTransportCluster>,
 * status?: import("react").ReactNode
 * }} props */
export function ShellHeader({
  autoHideControls = false,
  transport,
  status,
  children,
  onPointerDown,
  ...events
}) {
  return (
    <header
      {...events}
      className={autoHideControls ? SHELL_HEADER_OVERLAY : SHELL_HEADER}
      onPointerDown={(event) => {
        dismissOnHeaderPress(event);
        onPointerDown?.(event);
      }}
    >
      <SourceTransportCluster {...transport} />
      <div className="pointer-events-none flex-1" />
      {status}
      <div className={SHELL_HEADER_ACTIONS}>{children}</div>
    </header>
  );
}

export function ShellFooter({
  footer,
  connection = null,
  autoHideControls = false,
  compactLabels = false,
  onPointerEnter = undefined,
  onPointerLeave = undefined,
}) {
  const showSource = Boolean(footer.sourceLabel);
  if (!connection && !showSource && !footer.loudnessProfileName && !footer.activePresetName)
    return null;
  const label = cn(FOOTER_LABEL, compactLabels && "@max-[32rem]:sr-only");
  const divider = cn(FOOTER_DIVIDER, compactLabels && "@max-[32rem]:mx-0");
  return (
    <footer
      className={cn(
        autoHideControls ? SHELL_FOOTER_OVERLAY : SHELL_FOOTER,
        compactLabels && "@container"
      )}
      onPointerEnter={autoHideControls ? onPointerEnter : undefined}
      onPointerLeave={autoHideControls ? onPointerLeave : undefined}
    >
      {connection}
      {showSource && (
        <>
          {connection && <div className={divider} />}
          <span className={label}>Source</span>
          <TruncatingLabel className={FOOTER_VALUE} text={footer.sourceLabel} />
        </>
      )}
      {/* The reference is already shown on the chart. Use Loudness here to
          distinguish the measurement regime from a Configuration Profile. */}
      {footer.loudnessProfileName ? (
        <>
          {(connection || showSource) && <div className={divider} />}
          <span className={label}>Loudness</span>
          <MiddleTruncatedText className={FOOTER_VALUE} text={footer.loudnessProfileName} />
        </>
      ) : null}
      {footer.activePresetName ? (
        <>
          {(connection || showSource || footer.loudnessProfileName) && <div className={divider} />}
          <span className={label}>Preset</span>
          <MiddleTruncatedText className={FOOTER_VALUE} text={footer.activePresetName} />
        </>
      ) : null}
    </footer>
  );
}
