import { useLayoutEffect, useRef } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action.jsx";
import { TabButton } from "@/components/ui/tab-button.jsx";
import {
  PANEL_HEADER_ACTION_BUTTON,
  PANEL_HEADER_ACTIONS,
  PANEL_HEADER_BAR,
  PANEL_HEADER_TAB_LIST,
} from "@/lib/shellLayout";
import { cn } from "@/lib/utils";
import { resolvePanelDisplayName } from "./panelInstances.js";
import { resolvePanelDefinition } from "./registry.jsx";
import { PanelTitleGroup } from "./PanelTitleGroup.jsx";

function PanelTabs({
  state,
  tabs,
  activeId,
  onSelect = undefined,
  onDragStart = undefined,
  draggingId = undefined,
  onCloseTab = undefined,
}) {
  const multiple = tabs.length > 1;
  const current = useRef(null);
  useLayoutEffect(() => {
    const pill = current.current;
    if (!pill) return;
    const strip = pill.parentElement;
    const reveal = () => {
      if (strip.clientWidth && strip.scrollWidth > strip.clientWidth) {
        pill.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
    reveal();
    // Restoring an enlarged panel can shrink the strip without changing its selection.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [activeId, multiple]);

  function navigate(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next;
    switch (event.key) {
      case "ArrowLeft":
        next = (index + tabs.length - 1) % tabs.length;
        break;
      case "ArrowRight":
        next = (index + 1) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.currentTarget.closest('[role="tablist"]').querySelectorAll('[role="tab"]')[next]?.focus();
    onSelect(tabs[next]);
  }

  const items = tabs.map((id, index) => {
    const active = id === activeId;
    const title = resolvePanelDisplayName(state, id);
    const label = <PanelTitleGroup icon={resolvePanelDefinition(state, id)?.Icon} title={title} />;
    return (
      <div
        key={id}
        ref={multiple && active ? current : undefined}
        data-tab-pill
        data-tab-pill-index={index}
        data-ui-target={onDragStart ? `panel:${id}:tab` : undefined}
        className={cn(
          "group flex items-center rounded-t-xs",
          !multiple
            ? "min-w-0"
            : onCloseTab
              ? "min-w-[calc(3.5em+var(--compact-action-size)+var(--ui-space-1))]"
              : "min-w-[3.5em]",
          active
            ? "text-foreground"
            : "text-muted-foreground hover:text-foreground hover:bg-ui-hover",
          draggingId === id && "opacity-35",
          onDragStart && "cursor-pointer"
        )}
        onMouseDown={onDragStart && ((event) => onDragStart(event, id))}
      >
        {multiple ? (
          <TabButton
            variant="panel"
            selected={active}
            aria-label={title}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(id)}
            onKeyDown={(event) => navigate(event, index)}
          >
            {label}
          </TabButton>
        ) : (
          label
        )}
        {multiple && onCloseTab && (
          <IconAction
            aria-label={`Close ${title}`}
            tip="Close Tab"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onCloseTab(id);
            }}
            className={cn(
              PANEL_HEADER_ACTION_BUTTON,
              "mr-1 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
              active && "opacity-100"
            )}
          >
            <X className="size-[length:var(--ui-icon)]" />
          </IconAction>
        )}
      </div>
    );
  });
  return multiple ? (
    <div role="tablist" className={PANEL_HEADER_TAB_LIST}>
      {items}
    </div>
  ) : (
    items
  );
}

/** @param {Parameters<typeof PanelTabs>[0] & {
 *  children: import("react").ReactNode, hint?: import("react").ReactNode,
 *  onPointerDown?: import("react").PointerEventHandler<HTMLDivElement>
 * }} props */
export function PanelHeader({ onPointerDown = undefined, hint = null, children, ...tabProps }) {
  return (
    <div data-leaf-tabs className={PANEL_HEADER_BAR} onPointerDown={onPointerDown}>
      {hint}
      <PanelTabs {...tabProps} />
      <div className={PANEL_HEADER_ACTIONS}>{children}</div>
    </div>
  );
}

export function PanelExpandAction({ expanded, label, tip, tipSide = undefined, onClick }) {
  const Icon = expanded ? Minimize2 : Maximize2;
  return (
    <IconAction
      aria-label={label}
      tip={tip}
      tipSide={tipSide}
      data-ui-part="fullscreen"
      className={PANEL_HEADER_ACTION_BUTTON}
      onClick={onClick}
    >
      <Icon className="size-[length:var(--ui-icon)]" />
    </IconAction>
  );
}
