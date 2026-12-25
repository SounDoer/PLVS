import { useRef } from "react";
import {
  UpdateDetailsContent,
  UpdateDetailsHeader,
  updateDetailsChoices,
} from "./UpdateDetailsContent.jsx";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";

const DETAILS_FIXTURES = {
  firmware: {
    none: "Firmware confirmation depends on a verified package and a connected display.",
  },
  event: "update.available",
  tutorial: "tutorial.update-available",
};

export function UpdateDialog({
  open,
  targetId = null,
  firmware = null,
  tutorialPreview = false,
  currentVersion,
  targetVersion = null,
  manualDownloadUrl = null,
  releaseNotes = "",
  ready = false,
  installationSupported = true,
  error = null,
  installStatus = "idle",
  downloading = false,
  downloadProgress = null,
  onConfirm,
  onCancel,
  onRestart,
  openExternalUrl,
}) {
  const returnFocus = useRef(/** @type {HTMLElement | null} */ (null));
  const busy = installStatus === "installing" || installStatus === "restarting";
  function handleDismiss() {
    if (!busy) onCancel();
  }

  useUiSurface({
    active: open,
    lifetimeKey: targetId,
    choices: updateDetailsChoices({
      firmware,
      installStatus,
      downloading,
      installationSupported,
      manualDownloadUrl,
      onConfirm,
      onCancel: handleDismiss,
      onRestart,
      openExternalUrl,
    }),
    kind: "update",
    origin: "event",
    developmentFixture:
      DETAILS_FIXTURES[firmware ? "firmware" : tutorialPreview ? "tutorial" : "event"],
    blocking: false,
    busy,
    dismissible: !busy,
    supportedActions: busy ? [] : ["cancel"],
    target: { phase: installStatus },
    onCancel: handleDismiss,
  });

  return (
    <Dialog open={open}>
      <DialogContent
        size="lg"
        data-update-dialog=""
        aria-describedby={undefined}
        overlayProps={{ "data-testid": "update-overlay", onClick: handleDismiss }}
        onOpenAutoFocus={() => {
          const opener = document.activeElement;
          returnFocus.current =
            firmware && opener instanceof HTMLElement && opener !== document.body ? opener : null;
        }}
        onCloseAutoFocus={(event) => {
          const opener = returnFocus.current;
          returnFocus.current = null;
          if (!opener?.isConnected || document.activeElement !== document.body) return;
          event.preventDefault();
          opener.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          handleDismiss();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        <UpdateDetailsHeader
          firmware={firmware}
          targetVersion={targetVersion}
          currentVersion={currentVersion}
          releaseNotes={releaseNotes}
        />

        <UpdateDetailsContent
          firmware={firmware}
          releaseNotes={releaseNotes}
          targetVersion={targetVersion}
          manualDownloadUrl={manualDownloadUrl}
          installStatus={installStatus}
          downloading={downloading}
          downloadProgress={downloadProgress}
          ready={ready}
          installationSupported={installationSupported}
          error={error}
          onConfirm={onConfirm}
          onCancel={onCancel}
          onRestart={onRestart}
          openExternalUrl={openExternalUrl}
        />
      </DialogContent>
    </Dialog>
  );
}
