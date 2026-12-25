/**
 * Shared layout class strings for the main app shell.
 * Uses Tailwind semantic tokens plus existing `--ui-*` layout variables from `uiPreferences`.
 */

export const SHELL_PAGE = "flex h-[100dvh] min-h-0 w-full flex-col overflow-hidden text-foreground";

export const SHELL_INNER =
  "flex min-h-0 w-full flex-1 select-none flex-col gap-[var(--ui-space-1)] p-[var(--ui-space-1)]";

export const SHELL_INNER_FOCUS =
  "relative flex min-h-0 w-full flex-1 select-none flex-col p-[var(--ui-space-1)]";

export const SHELL_SURFACE_BASE = "rounded-md px-[var(--ui-space-2)]";

/** The header's row without the shell card's corners and side padding; Dock's toolbar spans its window. */
export const SHELL_HEADER_BAR =
  "flex shrink-0 items-center gap-1 bg-[color:var(--ui-surface-panel)] py-[var(--ui-space-1)] z-10";

export const SHELL_HEADER = `${SHELL_HEADER_BAR} ${SHELL_SURFACE_BASE}`;

export const SHELL_HEADER_OVERLAY = `absolute left-[var(--ui-space-1)] right-[var(--ui-space-1)] top-[var(--ui-space-1)] flex shrink-0 items-center gap-1 bg-popover py-[var(--ui-space-1)] shadow-raised z-30 ${SHELL_SURFACE_BASE}`;

export const SHELL_HEADER_ACTIONS = "flex items-center gap-0";

// The header is as tall as its tallest control plus its padding. The footer holds only a line of
// status text, so it takes the same height as a minimum to read as the header's counterpart.
const SHELL_BAR_MIN_H = "min-h-[var(--ui-height-l)]";

export const SHELL_FOOTER = `${SHELL_BAR_MIN_H} flex shrink-0 overflow-hidden items-center gap-x-2 rounded-md bg-[color:var(--ui-surface-panel)] px-[var(--ui-space-2)] py-[var(--ui-space-1)] text-[length:var(--ui-font-s)] leading-normal text-muted-foreground`;

export const SHELL_FOOTER_OVERLAY = `${SHELL_BAR_MIN_H} absolute bottom-[var(--ui-space-1)] left-[var(--ui-space-1)] right-[var(--ui-space-1)] flex shrink-0 overflow-hidden items-center gap-x-2 rounded-md bg-popover px-[var(--ui-space-2)] py-[var(--ui-space-1)] text-[length:var(--ui-font-s)] leading-normal text-muted-foreground shadow-raised z-30`;

export const SHELL_TOP_REVEAL_HOT_ZONE = "absolute left-0 right-0 top-0 z-20 h-3 cursor-move";

export const SHELL_BOTTOM_REVEAL_HOT_ZONE = "absolute bottom-0 left-0 right-0 z-20 h-3";

export const PANEL_HEADER_BAR =
  "compact-actions @container relative flex h-[var(--ui-height-s)] shrink-0 items-center gap-0 px-1 text-[length:var(--ui-font-m)] font-normal";

export const PANEL_HEADER_ACTIONS =
  "panel-actions ml-auto flex max-w-full shrink-0 items-center gap-0 pl-1";

export const PANEL_HEADER_ACTION_BUTTON =
  "p-1 hover:bg-ui-hover disabled:pointer-events-none disabled:opacity-50";

export const RESIZE_HANDLE_LINE_CLASS =
  "bg-transparent group-hover:bg-border group-focus-visible:bg-border group-data-[dragging=true]:bg-primary";

/** Optical compensation for Lucide Pin / PinOff, whose drawing fills more of the viewBox. */
export const PANEL_HEADER_PIN_ICON = "size-[calc(var(--ui-icon)*0.9)]";

// Restore the original title icon and its axis-width slot across desktop and Web Display.
export const SHOW_PANEL_TITLE_ICON = false;

const PANEL_TITLE_VISIBILITY = "@max-[80px]:hidden";
export const PANEL_HEADER_TITLE_GROUP = `${PANEL_TITLE_VISIBILITY} flex min-w-0 items-center gap-1 overflow-hidden px-1 py-0 text-[length:var(--ui-font-m)] font-normal`;
export const PANEL_HEADER_TAB_LIST = `${PANEL_TITLE_VISIBILITY} flex min-w-0 overflow-x-auto [scrollbar-width:none]`;

export const FOOTER_LABEL =
  "text-[length:var(--ui-font-s)] tracking-[0.06em] text-muted-foreground";

export const FOOTER_VALUE = "min-w-0 truncate tabular-nums text-muted-foreground";

export const FOOTER_DIVIDER = "mx-2 h-3 w-px shrink-0 bg-border";

/** Keep technical annotations separate from the quieter axis ticks. */
export const ANNOTATION_TEXT = "text-[color:var(--ui-text-annotation)]";
export const CAPTION_TEXT =
  "text-[length:var(--ui-font-s)] font-[family-name:var(--ui-font-sans)] font-normal proportional-nums leading-none text-muted-foreground";

/**
 * Bottom metric line shared by panels whose chart area sits above an inline
 * metric (level meter, vectorscope). It mirrors the neighbouring charts' x-axis
 * row: same height, same axis gap above it, axis-sized text. When hidden in
 * narrow panes (`@max-[220px]`) it collapses entirely so the chart area expands
 * to align its bottom with the neighbours' x-axis bottom.
 */
export const PANEL_METRIC_FOOTER =
  "@max-[220px]:hidden mt-[var(--ui-space-1)] flex h-[var(--ui-chart-x-axis-row-h)] shrink-0 items-start justify-center text-[length:var(--ui-font-s)]";

export const PANEL_MIN_HISTORY = "min-h-[var(--ui-min-h-history)]";
export const PANEL_MIN_SPECTRUM = "min-h-[var(--ui-min-h-spectrum)]";
export const PANEL_MIN_SPECTROGRAM = "min-h-[120px]";
export const PANEL_MIN_WAVEFORM = "min-h-[80px]";

export const W_PEAK_TICKS = "w-[var(--ui-chart-y-axis-rail-w)]";
export const W_LOUDNESS_Y_AXIS = "w-[var(--ui-chart-y-axis-rail-w)]";
export const W_SPECTRUM_Y_AXIS = "w-[var(--ui-chart-y-axis-rail-w)]";
