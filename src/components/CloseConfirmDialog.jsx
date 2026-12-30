import { closeDecision } from "../lib/closeDecision.js";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";

const ROW_LABEL_CLASS = "text-[length:var(--ui-font-m)] font-normal text-foreground";

/**
 * @param {{
 *   open: boolean,
 *   error?: any,
 *   busy?: boolean,
 *   onConfirm: (...args: any[]) => any,
 *   onRetry: (...args: any[]) => any,
 *   onCancel: (...args: any[]) => any,
 *   multiple?: boolean,
 *   onSaveAndQuit?: (name:string) => any,
 *   docked?: boolean,
 * }} props
 */
export function CloseConfirmDialog({
  open,
  error = null,
  busy = false,
  onConfirm,
  onRetry,
  onCancel,
  multiple = false,
  onSaveAndQuit,
  docked = false,
}) {
  const [action, setAction] = useState("quit");
  const [dontAsk, setDontAsk] = useState(false);
  const [presetName, setPresetName] = useState(null);
  const retiring = multiple && action === "quit";
  const saving = retiring && presetName !== null;
  const actionLabel =
    action === "tray"
      ? "Minimize to Tray"
      : saving
        ? "Save and Quit"
        : retiring
          ? "Quit Workbench"
          : "Quit";

  function handleConfirm() {
    if (saving) {
      if (!presetName.trim()) return;
      setPresetName(null);
      return onSaveAndQuit(presetName.trim());
    }
    setPresetName(null);
    const a = action;
    const d = !retiring && dontAsk;
    setAction("quit");
    setDontAsk(false);
    return onConfirm(a, d);
  }

  function handleCancel() {
    setPresetName(null);
    setAction("quit");
    setDontAsk(false);
    onCancel();
  }

  // Switching to Tray hides the field without abandoning the unfinished name.
  useUiNavigationTarget(open && !busy && !error && presetName === null ? "closeChoice" : null, {
    prepare(params) {
      if (!open || busy || error || presetName !== null) return null;
      const decision = closeDecision(params, { multiple, onSaveAndQuit });
      if (!decision) return null;
      return () => {
        if (decision.name !== undefined) return onSaveAndQuit(decision.name);
        setAction("quit");
        setDontAsk(false);
        return onConfirm(decision.choice, decision.remember === "yes");
      };
    },
  });

  useUiSurface({
    active: open,
    kind: "closeConfirmation",
    origin: "event",
    developmentFixture: "close-confirmation.requested",
    blocking: true,
    busy,
    dismissible: !busy,
    supportedActions: busy ? [] : ["cancel"],
    target: { phase: error ? "error" : "decision", intent: error ? undefined : action },
    generationKey: [dontAsk, retiring, saving, Boolean(presetName?.trim())].join("-"),
    choices: [
      { id: "cancel", label: "Cancel", run: handleCancel },
      ...(saving && !presetName.trim() && !error
        ? []
        : [
            error
              ? { id: "retry", label: "Retry", run: onRetry, afterDelivery: true }
              : { id: "confirm", label: actionLabel, run: handleConfirm, afterDelivery: true },
          ]),
    ],
    onCancel: handleCancel,
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !busy) handleCancel();
      }}
    >
      <DialogContent
        size="sm"
        className={
          docked
            ? "max-h-[calc(100vh-16px)] w-[min(var(--ui-width-s),calc(100vw-16px))] overflow-y-auto"
            : "overflow-y-auto"
        }
        aria-describedby={undefined}
        dimmed={!docked}
        data-dock-authoring-dialog={docked || undefined}
      >
        <DialogTitle>{retiring ? "Quit Workbench?" : "Close PLVS?"}</DialogTitle>
        <DialogBody data-ui-target="scroll:close-confirm" className="mt-2">
          {error ? (
            <div role="alert" className="text-destructive">
              {error}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex min-h-[var(--ui-height-m)] flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className={ROW_LABEL_CLASS}>Close Action</span>
                <Select value={action} onValueChange={setAction}>
                  <SelectTrigger
                    aria-label="close action"
                    variant="inline"
                    className="text-popover-foreground"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" variant="inline">
                    <SelectItem value="tray">Minimize to Tray</SelectItem>
                    <SelectItem value="quit">Quit</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {retiring ? (
                <>
                  <p className="mt-1 text-[color:var(--ui-text-annotation)]">
                    This Workbench and its local settings will be removed. Saved Presets, Themes and
                    Loudness Profiles will be kept. Use Quit PLVS to restore all open Workbenches
                    next time.
                  </p>
                  {saving ? (
                    <input
                      autoFocus
                      className="plvs-input min-w-0"
                      aria-label="New preset name"
                      placeholder="New preset name"
                      value={presetName}
                      onChange={(event) => setPresetName(event.target.value)}
                      disabled={busy}
                    />
                  ) : (
                    <Button variant="outline" disabled={busy} onClick={() => setPresetName("")}>
                      Save as Preset…
                    </Button>
                  )}
                </>
              ) : (
                <div className="flex min-h-[var(--ui-height-m)] items-center justify-between gap-4">
                  <span className={ROW_LABEL_CLASS}>Remember This Choice</span>
                  <Switch
                    aria-label="remember this choice"
                    checked={dontAsk}
                    onCheckedChange={setDontAsk}
                  />
                </div>
              )}
            </div>
          )}
        </DialogBody>
        <DialogFooter divided>
          <Button variant="ghost" onClick={handleCancel} disabled={busy}>
            Cancel
          </Button>
          {error ? (
            <Button onClick={onRetry} disabled={busy}>
              {busy ? "Saving…" : "Retry"}
            </Button>
          ) : (
            <Button
              variant={retiring ? "destructive" : "default"}
              onClick={handleConfirm}
              disabled={busy || (saving && !presetName.trim())}
            >
              {busy ? "Saving…" : actionLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
