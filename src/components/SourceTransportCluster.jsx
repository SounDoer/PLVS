import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, FolderOpen, Play, Radio, RotateCw, Square } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HoverTip } from "@/components/HoverTip";

import { TruncatingLabel } from "./TruncatingLabel.jsx";

const CHROME = {
  ready: {
    shell: "border border-border bg-secondary text-muted-foreground",
    action:
      "bg-primary text-primary-foreground hover:bg-[color:var(--ui-primary-hover)] focus-visible:bg-[color:var(--ui-primary-hover)] active:bg-[color:var(--ui-primary-hover)]",
    Icon: Play,
  },
  live: {
    shell:
      "border border-[color:var(--ui-live-border)] bg-[color:var(--ui-live-surface)] text-[color:var(--ui-activity-live)]",
    action:
      "bg-[color:var(--ui-live-active)] text-[color:var(--ui-activity-live)] hover:bg-[color:var(--ui-live-hover)] focus-visible:bg-[color:var(--ui-live-hover)] active:bg-[color:var(--ui-live-hover)]",
    Icon: Square,
  },
  snapshot: {
    shell:
      "border border-[color:var(--ui-snapshot-border)] bg-[color:var(--ui-snapshot-surface)] text-[color:var(--ui-activity-snapshot)]",
    action:
      "bg-[color:var(--ui-snapshot-active)] text-[color:var(--ui-activity-snapshot)] hover:bg-[color:var(--ui-snapshot-hover)] focus-visible:bg-[color:var(--ui-snapshot-hover)] active:bg-[color:var(--ui-snapshot-hover)]",
    Icon: Radio,
  },
};

const SOURCE_OPTIONS = [
  {
    id: "live",
    label: "LIVE",
  },
  {
    id: "file",
    label: "FILE",
  },
];

/** Dock has no visible label, so its tip spells out the Snapshot action. */
const dockActionTip = ({ actionKind, actionLabel }) =>
  actionKind === "returnToLive"
    ? "Return to Live"
    : actionLabel.charAt(0) + actionLabel.slice(1).toLowerCase();

export function SourceTransportCluster({
  state,
  sourceMode,
  onOpenChange = null,
  onSourceModeChange = null,
  sourceLocked = !onSourceModeChange,
  onPrimaryAction = null,
  presentation = "horizontal",
  uiTarget = null,
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const contentRef = useRef(null);
  const chrome = CHROME[state.chromeState] ?? CHROME.ready;
  const ActionIcon =
    state.actionKind === "chooseFile"
      ? FolderOpen
      : state.actionKind === "retryFile"
        ? RotateCw
        : chrome.Icon;
  const vertical = presentation === "dock";
  const statusOnly = !vertical && sourceLocked && (!onPrimaryAction || !state.actionKind);
  const hours = /^(\d+):\d{2}:\d{2}$/.exec(state.statusLabel)?.[1];
  const hourDigits = Math.max(3, hours?.length ?? 0);
  const clockRef = useRef(null);
  const sizingRef = useRef(null);
  const layoutRef = useRef(null);

  // The sizing row stays at its natural width even when the header compresses the pill.
  useLayoutEffect(() => {
    const sizing = sizingRef.current;
    const content = layoutRef.current;
    const clock = clockRef.current;
    if (statusOnly || !clock || !sizing || !content || typeof ResizeObserver === "undefined")
      return;
    const measure = () => {
      const width = sizing.getBoundingClientRect().width;
      const available = content.getBoundingClientRect().width;
      const iconWidth = sizing.parentElement.getBoundingClientRect().height;
      const compactWidth = clock.getBoundingClientRect().width + iconWidth * (sourceLocked ? 1 : 2);
      content.toggleAttribute("data-compact", available < width);
      content.toggleAttribute("data-hide-status", available < compactWidth);
      content.style.setProperty(
        "--source-width",
        `${sizing.firstElementChild.getBoundingClientRect().width}px`
      );
      content.style.setProperty(
        "--action-width",
        `${sizing.lastElementChild.getBoundingClientRect().width}px`
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    observer.observe(sizing);
    measure();
    return () => observer.disconnect();
  }, [vertical, sourceLocked, statusOnly]);

  useEffect(() => {
    if (!open || !onOpenChange) return undefined;
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event) => {
      const target = event.target;
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [open]);

  const actionButton = statusOnly ? null : (
    <button
      type="button"
      disabled={state.primaryActionDisabled}
      data-tour-target={vertical ? undefined : "transport"}
      data-ui-target={uiTarget ?? (vertical ? "dock:transport" : "toolbar:transport")}
      aria-label={vertical ? state.actionLabel.toLowerCase() : undefined}
      onClick={() => onPrimaryAction(state.actionKind)}
      className={cn(
        "flex shrink-0 items-center justify-center gap-1 text-[length:var(--ui-font-m)] font-semibold tracking-[0.06em] disabled:cursor-default disabled:opacity-50",
        vertical
          ? "dock-transport-action w-full"
          : "transport-action ml-1 h-full rounded-full px-2",
        chrome.action
      )}
    >
      {vertical ? (
        <ActionIcon className="size-[length:var(--ui-icon)]" />
      ) : (
        <ActionIcon className="size-[1em] shrink-0" aria-hidden="true" />
      )}
      <span className={vertical ? "sr-only" : "transport-action-label"}>{state.actionLabel}</span>
    </button>
  );

  return (
    <div
      data-chrome={vertical ? state.chromeState : undefined}
      className={cn(
        "relative inline-flex max-w-full items-center overflow-hidden",
        vertical
          ? "dock-transport shrink-0 w-full flex-col rounded-xs"
          : "transport-pill h-[var(--ui-height-s)] rounded-full leading-normal text-[length:var(--ui-font-m)]",
        chrome.shell
      )}
    >
      {!vertical && !statusOnly && (
        <div
          ref={sizingRef}
          aria-hidden="true"
          className="transport-sizing invisible flex w-max shrink-0 select-none font-semibold"
        >
          <span className="flex items-center pl-3 pr-2 tracking-[0.08em]" data-label="LIVE">
            {!sourceLocked && <span className="ml-1 size-[1em]" />}
          </span>
          <span
            ref={clockRef}
            className="transport-clock-space px-1 font-normal tabular-nums"
            data-label={"0".repeat(hourDigits) + ":00:00"}
          />
          <span className="ml-1 flex items-center gap-1 px-2 tracking-[0.06em]" data-label="CANCEL">
            <span className="size-[1em]" />
          </span>
        </div>
      )}
      <div
        ref={layoutRef}
        className={
          vertical
            ? "contents"
            : statusOnly
              ? "flex min-w-0 items-center pr-2"
              : "transport-content absolute inset-0 flex items-center"
        }
      >
        {vertical ? null : sourceLocked ? (
          <span className="transport-source-locked flex justify-center h-full shrink-0 items-center rounded-full pl-3 pr-2 font-semibold uppercase tracking-[0.08em]">
            <span className="transport-source-label">{state.sourceLabel}</span>
          </span>
        ) : (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button
                ref={triggerRef}
                type="button"
                aria-label={`Source: ${state.sourceLabel}`}
                className="transport-source flex justify-center h-full shrink-0 items-center gap-1 rounded-full pl-3 pr-2 font-semibold uppercase tracking-[0.08em] hover:bg-ui-hover"
              >
                <span className="transport-source-label">{state.sourceLabel}</span>
                <ChevronDown className="size-[1em]" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              ref={contentRef}
              role="menu"
              aria-label="Source"
              align="start"
              sideOffset={6}
              className="w-auto min-w-[var(--radix-popover-trigger-width)] p-1"
            >
              {SOURCE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sourceMode === option.id}
                  onClick={() => {
                    setOpen(false);
                    if (option.id !== sourceMode) onSourceModeChange(option.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-xs px-2 py-1 text-left text-[length:var(--ui-font-m)] hover:bg-ui-hover"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full border",
                      sourceMode === option.id
                        ? "border-primary bg-primary"
                        : "border-muted-foreground bg-transparent"
                    )}
                  />
                  <span className="min-w-0 font-normal text-foreground">{option.label}</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        )}
        {!vertical && (
          <TruncatingLabel
            text={state.statusLabel}
            side="bottom"
            className="transport-status min-w-0 flex-1 px-1 text-center font-normal tabular-nums"
          />
        )}

        {vertical ? (
          // Dock shows no label; match the hover tips of the neighbouring Dock controls.
          <HoverTip tip={dockActionTip(state)} side="left" align="center" className="size-full">
            {actionButton}
          </HoverTip>
        ) : (
          actionButton
        )}
      </div>
    </div>
  );
}
