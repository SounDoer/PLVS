import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { LAYER_CONFIRMATION } from "@/components/ui/layers.js";
import { useId, useRef } from "react";
import { useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { useEditorDraftDecision } from "../agentControl/EditorDraftContext.jsx";

/**
 * Modal confirmation for a single decision.
 *
 * The heavier sibling of `InlineConfirm`, which arms a single control in place. Use that one for
 * an action whose cost is one item the user can recreate; use this one when the consequence needs
 * words -- unsaved work about to be discarded, or state about to be wiped app-wide.
 *
 * Its layer sits above a draggable editor panel, which is where both discard confirmations live.
 *
 * @param {object} props
 * @param {boolean} props.open
 * @param {(open: boolean) => void} [props.onOpenChange]
 * @param {() => void} [props.onCancel]
 * @param {import("react").ReactNode} [props.children] Scrollable details for a review.
 * @param {import("react").ReactNode} [props.notice] Consequence kept beside the actions.
 * @param {string} props.title
 * @param {import("react").ReactNode} props.description
 * @param {string} props.confirmLabel
 * @param {boolean} [props.destructive]
 * @param {string} [props.cancelLabel]  text of the dismissing button
 * @param {() => void} props.onConfirm  runs after the dialog closes itself
 * @param {{editorKind: string, editorSurfaceId: string}|null} [props.editorDraftDecision]
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  onCancel,
  children,
  notice,
  destructive = true,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  onConfirm,
  editorDraftDecision = null,
}) {
  const detailed = Boolean(children);
  const noticeId = useId();
  const previousOpenRef = useRef(false);
  const decisionLifetimeRef = useRef(0);
  if (open && !previousOpenRef.current) decisionLifetimeRef.current += 1;
  previousOpenRef.current = open;
  const cancel = () => (onCancel ? onCancel() : onOpenChange?.(false));
  const confirm = () => {
    onOpenChange?.(false);
    return onConfirm();
  };
  const decisionSurfaceId = useUiSurface({
    active: open,
    lifetimeKey: editorDraftDecision
      ? `${editorDraftDecision.editorSurfaceId}:${decisionLifetimeRef.current}`
      : undefined,
    kind: "confirmation",
    origin: "nested",
    developmentFixture: {
      none: "Opened by the action that needs it; editor discard decisions follow ui cancel on a patched draft.",
    },
    blocking: true,
    dismissible: true,
    supportedActions: ["cancel"],
    target: editorDraftDecision
      ? {
          phase: "decision",
          purpose: "discardDraft",
          editorKind: editorDraftDecision.editorKind,
          editorSurfaceId: editorDraftDecision.editorSurfaceId,
        }
      : { phase: "decision" },
    choices: [
      { id: "cancel", label: cancelLabel, run: cancel },
      ...(!editorDraftDecision
        ? [{ id: "confirm", label: confirmLabel, run: confirm, afterDelivery: true }]
        : []),
    ],
    onCancel: cancel,
  });
  useEditorDraftDecision({
    active: open && editorDraftDecision != null,
    decisionSurfaceId,
    editorKind: editorDraftDecision?.editorKind,
    editorSurfaceId: editorDraftDecision?.editorSurfaceId,
    onDiscard: confirm,
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel();
      }}
    >
      <DialogContent role="alertdialog" size={detailed ? "md" : "sm"} layer={LAYER_CONFIRMATION}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-0 min-h-[var(--ui-height-s)]">
          <DialogDescription>{description}</DialogDescription>
          {detailed && <div className="mt-3">{children}</div>}
        </DialogBody>
        {notice && (
          <div id={noticeId} className="shrink-0">
            {notice}
          </div>
        )}
        <DialogFooter divided={detailed}>
          <Button variant="ghost" onClick={cancel}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            aria-describedby={notice ? noticeId : undefined}
            onClick={confirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
