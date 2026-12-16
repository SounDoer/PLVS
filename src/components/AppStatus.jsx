import {
  TriangleAlert,
  CircleAlert,
  Info,
  Download,
  LoaderCircle,
  Check,
  ExternalLink,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.jsx";
import { LinkButton } from "./ui/link-button.jsx";
import { openExternalUrl } from "../ipc/openExternal.js";
import { activeStatusItems, statusHelpTarget } from "../lib/appStatus.js";
import { troubleshootingUrl } from "../lib/troubleshooting.js";
import { cn } from "../lib/utils.js";
import { useCallback, useEffect, useState } from "react";

const STATUS_ACTION_LABELS = {
  update: "View Update Details",
  "check-update": "Check Again",
  "restart-configuration": "Restart PLVS",
  settings: "Open Settings",
  channels: "Open Channels",
};

export function StatusIcon({ item, className = "size-3.5 shrink-0" }) {
  const Icon =
    item?.id === "update"
      ? ({ downloading: LoaderCircle, ready: Check, error: CircleAlert }[item.phase] ?? Download)
      : item?.kind === "error"
        ? CircleAlert
        : item?.kind === "warning"
          ? TriangleAlert
          : Info;
  return (
    <Icon
      aria-hidden="true"
      className={cn(className, item?.phase === "downloading" && "animate-spin")}
    />
  );
}

/**
 * @typedef {{ items: import("../lib/appStatus.js").AppStatusItem[], onAction?: (action: string) => void,
 *   onHelp?: (topic: string) => void, onDismiss?: (id: string, key: string) => void,
 *   onClear?: (key: string) => void, clearDisabled?: boolean }} StatusProps
 */

/** @param {StatusProps & { accessory?: boolean, showTitle?: boolean }} props */
export function AppStatusList({
  items,
  onAction = () => {},
  accessory = false,
  showTitle = true,
  onHelp,
  onDismiss,
  onClear,
  clearDisabled = false,
}) {
  return (
    <section
      aria-label="status details"
      data-ui-target="scroll:status"
      className={cn(
        "overflow-y-auto p-3 text-[length:var(--ui-fs-control)]",
        accessory ? "max-h-screen w-full" : "max-h-[min(28rem,80vh)]"
      )}
    >
      {showTitle ? <h2 className="mb-2 font-semibold">Status</h2> : null}
      {items.length === 0 ? (
        <p className="text-muted-foreground">No Active Notices</p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li
              key={item.id}
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2"
              data-status-id={item.id}
            >
              <span className="flex h-[1lh] items-center">
                <StatusIcon item={item} />
              </span>
              <p
                tabIndex={-1}
                className={cn(
                  "font-medium",
                  item.kind === "error" && "text-[color:var(--ui-feedback-danger)]"
                )}
              >
                {item.text}
              </p>
              <div className="col-start-2">
                {item.details !== item.text ? (
                  <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                    {item.details}
                  </p>
                ) : null}
                {statusHelpTarget(item) ||
                item.action ||
                item.dismissed ||
                (item.dismissKey && onDismiss) ||
                (item.id === "audio-drop" && onClear) ? (
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                    {statusHelpTarget(item) ? (
                      <LinkButton
                        data-ui-target={statusHelpTarget(item)}
                        className="flex w-fit items-center gap-1 text-foreground"
                        onClick={() => {
                          if (onHelp) onHelp(item.helpTopic);
                          else void openExternalUrl(troubleshootingUrl(item.helpTopic));
                        }}
                      >
                        <span className="underline">Troubleshooting</span>
                        <ExternalLink className="size-[1em] shrink-0" aria-hidden="true" />
                      </LinkButton>
                    ) : null}
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
                      {item.dismissed ? (
                        <span className="text-muted-foreground">Dismissed</span>
                      ) : item.dismissKey && onDismiss ? (
                        <LinkButton
                          className="text-foreground hover:underline"
                          onClick={(event) => {
                            event.currentTarget.closest("li")?.querySelector("p")?.focus();
                            onDismiss(item.id, item.dismissKey);
                          }}
                        >
                          Dismiss
                        </LinkButton>
                      ) : null}
                      {item.id === "audio-drop" && onClear ? (
                        <LinkButton
                          onClick={() => onClear(item.dismissKey)}
                          disabled={clearDisabled}
                          className="text-primary hover:text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
                        >
                          Clear Measurement
                        </LinkButton>
                      ) : null}
                      {item.action ? (
                        <LinkButton
                          data-ui-target={`status-action:${item.id}`}
                          onClick={() => onAction(item.action)}
                          className="text-primary hover:text-primary hover:underline"
                        >
                          {item.actionLabel ?? STATUS_ACTION_LABELS[item.action] ?? "Open Settings"}
                        </LinkButton>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** @param {{ items: import("../lib/appStatus.js").AppStatusItem[], onClick?: (event: any) => void, [key: string]: any }} props */
export function AppStatusSummary({ items, onClick, ...props }) {
  if (!items.length) return null;
  const active = activeStatusItems(items);
  const first = active[0];
  // No hover tip: a click opens the status details, which hold every notice in full.
  return (
    <LinkButton
      type="button"
      aria-label={
        first
          ? `status: ${first.text}${active.length > 1 ? `, ${active.length} notices` : ""}`
          : "status"
      }
      onClick={onClick}
      className={cn(
        "flex min-w-0 max-w-[min(32rem,38vw)] items-center gap-2 text-[length:var(--ui-fs-status)] font-medium hover:underline",
        // Hover and open keep the status colour; the underline is the hover feedback.
        !first
          ? "text-muted-foreground"
          : first.kind === "error"
            ? "text-[color:var(--ui-feedback-danger)] hover:text-[color:var(--ui-feedback-danger)]"
            : first.kind === "warning"
              ? "text-[color:var(--ui-feedback-warning)] hover:text-[color:var(--ui-feedback-warning)]"
              : "text-primary hover:text-primary"
      )}
      {...props}
    >
      {first ? <StatusIcon item={first} /> : null}
      <span className="truncate">{first?.text ?? "Status"}</span>
      {active.length > 1 ? <span className="shrink-0">· {active.length}</span> : null}
    </LinkButton>
  );
}

/** @param {StatusProps & { onOpenChange?: (open: boolean) => void, requestedOpen?: boolean }} props */
export function AppStatusPopover({
  items,
  onAction,
  onOpenChange,
  requestedOpen = false,
  ...listProps
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(requestedOpen);
  }, [requestedOpen]);
  const changeOpen = useCallback(
    (value) => {
      setOpen(value);
      onOpenChange?.(value);
    },
    [onOpenChange]
  );
  useEffect(() => {
    if (open && items.length === 0) changeOpen(false);
  }, [open, items.length, changeOpen]);
  if (!items.length) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (value !== open) changeOpen(value);
      }}
    >
      <PopoverTrigger asChild>
        <AppStatusSummary data-ui-target="toolbar:status" items={items} />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[var(--ui-surface-status-w)] max-w-[calc(100vw-1rem)] p-0"
        onCloseAutoFocus={(event) => {
          // An action such as Open Channels can move focus before Status finishes closing.
          if (document.activeElement !== document.body) event.preventDefault();
        }}
      >
        <AppStatusList
          items={items}
          {...listProps}
          onAction={(action) => {
            changeOpen(false);
            onAction?.(action);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
