import { lazy, Suspense } from "react";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { hasMultipleChangelogVersions } from "../lib/changelogAggregate.js";

/** @typedef {import("react").ComponentProps<typeof import("./ReleaseNotesMarkdown.jsx").ReleaseNotesMarkdown>} ReleaseNotesProps */

const ReleaseNotesMarkdown = lazy(loadReleaseNotesMarkdown);

/** @returns {Promise<{ default: import("react").ComponentType<ReleaseNotesProps> }>} */
function loadReleaseNotesMarkdown() {
  return import("./ReleaseNotesMarkdown.jsx").then(
    ({ ReleaseNotesMarkdown }) => ({ default: ReleaseNotesMarkdown }),
    () => ({ default: PlainReleaseNotes })
  );
}

/** @param {{ notes?: string | null }} props */
function PlainReleaseNotes({ notes }) {
  return <p className="whitespace-pre-wrap">{notes}</p>;
}

/** The same heading in both native hosts. */
export function UpdateDetailsHeader({
  targetVersion,
  currentVersion,
  releaseNotes,
  accessory = false,
  firmware = null,
}) {
  const Title = accessory ? "h1" : DialogTitle;
  const multipleVersions = hasMultipleChangelogVersions(releaseNotes);
  const titleVersion = multipleVersions ? currentVersion : targetVersion;
  return (
    <>
      <Title className="flex min-h-[var(--ui-height-s)] items-center text-[length:var(--ui-font-m)] font-semibold text-foreground">
        {firmware
          ? "PLVS Firmware Update"
          : titleVersion
            ? `What’s New ${multipleVersions ? "Since" : "in"} v${titleVersion}`
            : "What’s New"}
      </Title>
      {!firmware && currentVersion && targetVersion && currentVersion !== targetVersion && (
        <p className="mt-1 text-[color:var(--ui-text-annotation)]">
          {multipleVersions
            ? `PLVS ${targetVersion} is available.`
            : `You’re using PLVS ${currentVersion}.`}
        </p>
      )}
    </>
  );
}

/** Shared content for the normal dialog and the Dock accessory; owns no update or window state. */
export function updateDetailsChoices({
  firmware = null,
  installStatus,
  downloading,
  installationSupported,
  manualDownloadUrl,
  onConfirm,
  onCancel,
  onRestart,
  openExternalUrl,
}) {
  if (firmware)
    return {
      none: "Firmware installation requires the dedicated command for this reviewed display and version.",
    };
  return [
    { id: "cancel", label: "Cancel", run: onCancel },
    {
      id:
        installStatus === "restart-error"
          ? "restart"
          : installationSupported
            ? "install"
            : "download",
      label:
        installStatus === "restart-error"
          ? "Restart"
          : installationSupported
            ? "Update and Restart"
            : "Download Manually",
      disabled: downloading,
      afterDelivery: installationSupported || installStatus === "restart-error",
      run: installStatus === "restart-error" ? onRestart : onConfirm,
    },
    ...(installStatus === "install-error" && manualDownloadUrl
      ? [
          {
            id: "download",
            label: "Download Manually",
            run: () => openExternalUrl(manualDownloadUrl),
          },
        ]
      : []),
  ];
}

export function UpdateDetailsContent({
  releaseNotes = "",
  targetVersion = null,
  manualDownloadUrl = null,
  accessory = false,
  firmware = null,
  installStatus = "idle",
  downloading = false,
  downloadProgress = null,
  ready = false,
  installationSupported = true,
  error = null,
  onConfirm,
  onCancel,
  onRestart,
  openExternalUrl,
}) {
  const installing = installStatus === "installing";
  const restarting = installStatus === "restarting";
  const installFailed = installStatus === "install-error";
  const restartFailed = installStatus === "restart-error";
  const busy = installing || restarting;
  const waitingForDownload = downloading && !busy;

  const firmwareAction =
    {
      download: "Downloading…",
      install: "Installing…",
      reboot: "Waiting for Display…",
    }[firmware?.phase] ?? "Install Firmware";
  const primaryLabel = firmware
    ? firmwareAction
    : restarting
      ? "Restarting..."
      : installing
        ? "Updating..."
        : waitingForDownload
          ? "Downloading..."
          : restartFailed
            ? "Restart"
            : installFailed
              ? "Retry"
              : installationSupported
                ? "Update and Restart"
                : "Download Manually";

  function handlePrimary() {
    if (busy || waitingForDownload) return;
    if (restartFailed) {
      onRestart();
      return;
    }
    onConfirm();
  }

  function handleDismiss() {
    if (!busy) onCancel();
  }

  function handleManualDownload() {
    if (!busy && manualDownloadUrl) void openExternalUrl(manualDownloadUrl);
  }

  return (
    <>
      {firmware && (
        <div className="mt-2 space-y-1 text-[length:var(--ui-font-m)]">
          <p className="break-words">
            {firmware.name} · {firmware.serial}
          </p>
          <p>
            PLVS Firmware {firmware.currentVersion} → {targetVersion}
          </p>
          <p className="text-muted-foreground">
            Keep the USB cable connected until the display restarts.
          </p>
        </div>
      )}
      {releaseNotes && (
        <DialogBody
          style={accessory ? { maxHeight: 320 } : undefined}
          data-ui-target="scroll:update-details"
          className="max-h-[50vh] border-t border-border pt-3 text-[length:var(--ui-font-m)] text-[color:var(--ui-text-annotation)] [&_a]:text-primary [&_a]:underline [&_code]:rounded-xs [&_code]:bg-secondary [&_code]:px-1 [&_h2]:mb-1 [&_h2]:mt-3 [&_h2:first-child]:mt-0 [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:mb-1 [&_h3]:mt-3 [&_h3:first-child]:mt-0 [&_h3]:font-semibold [&_h3]:text-foreground [&_hr]:my-3 [&_hr]:border-border [&_li+li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-secondary [&_pre]:p-2 [&_ul]:list-disc [&_ul]:pl-5"
        >
          <Suspense fallback={<p role="status">Loading release notes…</p>}>
            <ReleaseNotesMarkdown notes={releaseNotes} openExternalUrl={openExternalUrl} />
          </Suspense>
        </DialogBody>
      )}
      {installing || waitingForDownload ? (
        <div className="mt-3">
          <UpdateDownloadBar progress={downloadProgress} firmwarePhase={firmware?.phase} />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-destructive [overflow-wrap:anywhere]">
          {firmware?.errorLabel && (
            <span className="block font-semibold">{firmware.errorLabel}</span>
          )}
          {error}
        </p>
      ) : null}
      {installFailed && !firmware ? (
        <p className="mt-2 text-[length:var(--ui-font-m)] text-destructive">
          {manualDownloadUrl && targetVersion
            ? `Update failed. Please try again, or download v${targetVersion} manually from GitHub Releases.`
            : "Update failed. Please try again."}
        </p>
      ) : null}
      {restartFailed ? (
        <p className="mt-2 text-[length:var(--ui-font-m)] text-destructive">
          Update installed. Restart PLVS to finish.
        </p>
      ) : null}
      <DialogFooter
        divided
        className={installFailed && manualDownloadUrl ? "justify-between" : undefined}
      >
        {installFailed && manualDownloadUrl ? (
          <Button variant="outline" disabled={busy} onClick={handleManualDownload}>
            Download Manually
          </Button>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={handleDismiss}>
            {restartFailed || firmware?.detached ? "Close" : ready ? "Skip This Time" : "Cancel"}
          </Button>
          {!firmware?.detached && (
            <Button disabled={busy || waitingForDownload} onClick={handlePrimary}>
              {primaryLabel}
            </Button>
          )}
        </div>
      </DialogFooter>
    </>
  );
}

function UpdateDownloadBar({ progress, firmwarePhase }) {
  const determinate = typeof progress === "number" && Number.isFinite(progress);
  const percent = determinate ? Math.round(Math.min(1, Math.max(0, progress)) * 100) : null;
  const caption = {
    download: "Downloading Firmware…",
    install: "Updating Firmware…",
    reboot: "Restarting…",
  }[firmwarePhase];

  return (
    <>
      {caption && (
        <div
          className="mb-1 flex justify-between gap-2 text-[length:var(--ui-font-m)]"
          aria-hidden="true"
        >
          <span>{caption}</span>
          {percent !== null && <span className="tabular-nums">{percent}%</span>}
        </div>
      )}
      <div
        className="h-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={caption ?? "Update download"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div
          className={
            determinate
              ? "h-full rounded-full bg-primary"
              : "update-progress-indeterminate h-full w-1/3 rounded-full bg-primary motion-reduce:w-full motion-reduce:opacity-60"
          }
          style={determinate ? { width: `${percent}%` } : undefined}
        />
      </div>
    </>
  );
}
