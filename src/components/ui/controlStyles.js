export const LABEL_TEXT_CLASS = "text-[length:var(--ui-font-m)] leading-normal font-normal";

export const COMPACT_SWITCH_CLASS =
  "h-[var(--ui-toggle)] w-[var(--ui-switch-width)] border border-input bg-input checked:border-primary checked:bg-primary";

export const COMPACT_SWITCH_THUMB_CLASS =
  "size-[var(--ui-toggle-thumb)] bg-background peer-checked:translate-x-[var(--ui-toggle-thumb)]";

export const ICON_TARGET_CLASS =
  "inline-flex shrink-0 size-[var(--ui-height-s)] items-center justify-center rounded-xs [&_svg]:size-[length:var(--ui-icon)]";

export const ICON_ACTION_CLASS =
  ICON_TARGET_CLASS +
  " bg-transparent text-muted-foreground hover:bg-ui-hover hover:text-foreground disabled:cursor-default disabled:opacity-50";
