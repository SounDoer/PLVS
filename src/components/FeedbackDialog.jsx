import { floatingPosition } from "../lib/dragClamp.js";
import { useRef, useState } from "react";
import { useFeedbackDraft } from "../hooks/useFeedbackDraft.js";
import { FLOATING_WINDOW_CLASS } from "@/components/ui/surfaceStyles.js";
import { DialogFooter } from "@/components/ui/dialog";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFloatingPanelDrag } from "../hooks/useFloatingPanelDrag.js";
import { openExternalUrl, PRIVACY_POLICY_URL } from "../ipc/openExternal.js";
import { LinkButton } from "@/components/ui/link-button";
import { Checkbox } from "@/components/ui/checkbox";
import { HoverTip } from "./HoverTip.jsx";
import { IconAction } from "./ui/icon-action";

const INITIAL_POS = { x: 120, y: 120 };
const DIAGNOSTICS_HELP =
  "Includes app and window state, Hardware Display status when available, recent Dock operations, and up to 500 log lines. Audio and screenshots are never attached.";

/**
 * @param {{ onClose: () => void, onDirtyChange?: (dirty: boolean) => void }} props
 */
export function FeedbackDialog({ onClose, onDirtyChange = () => {} }) {
  const controller = useFeedbackDraft({ onClose, onDirtyChange });
  return <FeedbackContent controller={controller} onClose={onClose} />;
}

export function FeedbackContent({
  controller,
  onClose,
  onPrivacy = () => openExternalUrl(PRIVACY_POLICY_URL),
}) {
  const {
    content,
    setContent,
    email,
    setEmail,
    setEmailTouched,
    attachDiagnostics,
    setAttachDiagnostics,
    diagnosticsPreview,
    setDiagnosticsPreview,
    showDiagnostics,
    setShowDiagnostics,
    status,
    setStatus,
    emailInvalid,
    busy,
    canSubmit,
    previewDiagnostics,
    handleSubmit,
  } = controller;
  const [pos, setPos] = useState(INITIAL_POS);
  const ref = useRef(null);
  const dragHandlers = useFloatingPanelDrag(ref, setPos);

  return (
    <div
      ref={ref}
      role="dialog"
      data-settings-editor
      aria-label="Send feedback"
      className={`${FLOATING_WINDOW_CLASS} w-[var(--ui-width-s)] max-h-[min(var(--ui-height-cap),calc(100dvh-16px))] overflow-y-auto max-w-[calc(100vw-16px)] gap-2`}
      style={floatingPosition(pos)}
    >
      <div
        {...dragHandlers}
        className="flex shrink-0 cursor-move items-center justify-between border-b border-border px-3 py-2"
      >
        <span className="text-[length:var(--ui-font-m)] font-semibold">Send Feedback</span>
      </div>

      <div
        data-settings-editor-body
        data-ui-target="scroll:feedback"
        className="flex min-h-0 flex-col gap-2 overflow-y-auto px-3 py-2"
      >
        <textarea
          aria-label="Feedback content"
          value={content}
          onInput={(e) => setContent(/** @type {HTMLTextAreaElement} */ (e.target).value)}
          rows={5}
          placeholder="What's on your mind?"
          className="resize-none rounded-xs border border-input bg-transparent px-2 py-1 text-[length:var(--ui-font-m)] outline-none"
        />
        <input
          aria-label="Your email (optional)"
          type="email"
          value={email}
          onInput={(e) => setEmail(/** @type {HTMLInputElement} */ (e.target).value)}
          onBlur={() => setEmailTouched(true)}
          placeholder="you@example.com (optional)"
          className="h-[var(--ui-height-s)] rounded-xs border border-input bg-transparent px-2 py-0 text-[length:var(--ui-font-m)] outline-none"
        />
        <div className="flex items-center gap-1 text-[length:var(--ui-font-m)]">
          <label className="flex items-center gap-2">
            <Checkbox
              aria-label="attach diagnostics"
              checked={attachDiagnostics}
              onChange={(event) => {
                setAttachDiagnostics(event.target.checked);
                setDiagnosticsPreview(null);
                setShowDiagnostics(false);
                setStatus("idle");
              }}
              disabled={busy}
            />
            <span className="font-normal">Attach Diagnostics</span>
          </label>
          <HoverTip
            tip={DIAGNOSTICS_HELP}
            side="top"
            align="start"
            className="inline-flex shrink-0"
            tipClassName="w-max max-w-[18rem] whitespace-normal"
          >
            <IconAction aria-label={`Attach Diagnostics help: ${DIAGNOSTICS_HELP}`} className="p-1">
              <CircleHelp className="size-[1em]" aria-hidden />
            </IconAction>
          </HoverTip>
        </div>
        {attachDiagnostics && (
          <>
            <LinkButton
              className="self-start text-[length:var(--ui-font-m)]"
              disabled={busy}
              onClick={() =>
                showDiagnostics ? setShowDiagnostics(false) : void previewDiagnostics()
              }
            >
              {showDiagnostics ? "Hide Diagnostics" : "View Diagnostics"}
            </LinkButton>
            {showDiagnostics && diagnosticsPreview && (
              <div className="flex flex-col gap-1">
                <span className="text-[length:var(--ui-font-m)] text-muted-foreground">
                  This snapshot will be attached when you send. Missing sections and shortened
                  records are marked in the file.
                </span>
                <pre
                  aria-label="diagnostics preview"
                  data-ui-target="scroll:diagnostics"
                  className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-xs border border-border p-2 text-[length:var(--ui-font-m)]"
                >
                  {JSON.stringify(diagnosticsPreview, null, 2)}
                </pre>
                <LinkButton
                  disabled={busy}
                  onClick={() => {
                    void previewDiagnostics(true);
                  }}
                >
                  Refresh Diagnostics
                </LinkButton>
              </div>
            )}
          </>
        )}
        <LinkButton
          className="self-start text-[length:var(--ui-font-m)] underline-offset-4 hover:underline"
          onClick={onPrivacy}
        >
          Privacy Policy
        </LinkButton>
        {emailInvalid ? (
          <span className="text-[length:var(--ui-font-m)] text-destructive">
            Enter a valid email or leave it blank.
          </span>
        ) : null}
        {status === "error" ? (
          <span className="text-[length:var(--ui-font-m)] text-destructive">
            Feedback delivery could not be confirmed. You can try again.
          </span>
        ) : null}
        {status === "diagnostics-error" ? (
          <span className="text-[length:var(--ui-font-m)] text-destructive">
            Could not prepare diagnostics. Nothing was sent.
          </span>
        ) : null}
        {status === "sent" ? (
          <span className="text-[length:var(--ui-font-m)] text-muted-foreground">
            Thanks! Feedback sent.
          </span>
        ) : null}
      </div>

      <DialogFooter divided className="mt-0 px-3 pb-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={handleSubmit} disabled={!canSubmit}>
          {status === "preparing" ? "Preparing..." : status === "sending" ? "Sending..." : "Send"}
        </Button>
      </DialogFooter>
    </div>
  );
}
