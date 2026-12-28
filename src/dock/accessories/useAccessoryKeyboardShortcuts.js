import { useEffect } from "react";
import { editingText } from "../../lib/accelerator.js";
import { emitDockShortcutEditing } from "../../ipc/dockAccessoryEvents.js";
import { isTauri } from "../../ipc/env.js";
import { useAppKeyboardShortcuts } from "../../hooks/useAppKeyboardShortcuts.js";

/** Reuse the ordinary keyboard interpreter without registering another native shortcut owner. */
export function useAccessoryKeyboardShortcuts(keyboard, action, surface = null) {
  // Native shortcuts arrive at the main window even when an accessory owns focus.
  useEffect(() => {
    if (!surface || !isTauri()) return;
    let sent = false;
    const publish = (editing) => {
      if (editing === sent) return;
      sent = editing;
      void emitDockShortcutEditing(surface, editing).catch(() => {});
    };
    const focus = () => publish(document.hasFocus() && editingText());
    const blur = () => publish(false);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    focus();
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
      blur();
    };
  }, [surface]);
  useAppKeyboardShortcuts({
    dispatchShortcutAction: (actionId) => action("keyboard-shortcut", { actionId }),
    canClear: keyboard?.canClear ?? false,
    keyboardShortcuts: keyboard?.bindings ?? {},
    shortcutCapturing: keyboard?.capturing ?? false,
    autoHideControls: false,
    toggleFocusControls: () => {},
  });
}
