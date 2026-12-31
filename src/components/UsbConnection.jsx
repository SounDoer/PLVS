import { useEffect, useRef, useState } from "react";
import { Usb } from "lucide-react";
import { setUsbGuideOpen, usbSetupAction, useUsbGuide, useUsbSetup } from "../ipc/remoteDisplay.js";
import { useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { Button } from "./ui/button.jsx";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogNotice,
  DialogTitle,
} from "./ui/dialog.jsx";
import { IconAction } from "./ui/icon-action.jsx";
import { LAYER_CONFIRMATION } from "./ui/layers.js";
import { LinkButton } from "./ui/link-button.jsx";
import { ProgressBar } from "./ui/progress-bar.jsx";

const descriptions = {
  waiting: "Setting up USB…",
  repair: "Your iPhone or iPad needs a USB driver.",
  ready: "USB is ready.",
  checking: "Checking USB support…",
  available: "Install Apple Mobile Device Support to use USB.",
  installing: "Installing Apple Mobile Device Support…",
  service:
    "Apple Mobile Device Service is installed. Check that it’s running or contact your administrator.",
  appleDevices:
    "Open Apple Devices and check that it recognizes your iPhone or iPad. PLVS retries automatically.",
  itunes:
    "Open iTunes and check that it recognizes your iPhone or iPad. PLVS retries automatically.",
  noWinget: "WinGet is unavailable. Install Apple Devices from Microsoft Store and open it once.",
  unavailable:
    "PLVS couldn’t verify USB support. Check your Apple software or contact your administrator.",
  busy: "Another setup is in progress. Try again when it finishes.",
  storeOpened: "Install Apple Devices and open it once. PLVS retries automatically.",
  storeFailed: "Search for Apple Devices by Apple Inc. in Microsoft Store and open it once.",
  missingAfterSetup:
    "Setup finished, but PLVS still cannot find the Apple USB service. Check with your administrator or use Apple Devices.",
};

function SetupDetails() {
  return (
    <DialogBody className="mt-2 shrink-0">
      <dl className="grid grid-cols-[1fr_auto] items-center gap-x-3 text-right tabular-nums">
        <dt className="flex min-h-[var(--ui-height-m)] items-center text-left">
          Apple Mobile Device Support
        </dt>
        <dd>19.4.0.10</dd>
        <dt className="flex min-h-[var(--ui-height-m)] items-center text-left">Download Size</dt>
        <dd>~40 MB</dd>
      </dl>
    </DialogBody>
  );
}

function UsbConnectionDialog({ session, ready, phase, onClose, trigger = null, stage = null }) {
  const installing = phase === "installing";
  const [check, setCheck] = useState("checking");
  const [returnFocus] = useState(() => document.activeElement);
  const [updateFailed, setUpdateFailed] = useState(false);
  useEffect(() => {
    if (ready || installing) return;
    let active = true;
    setCheck("checking");
    void usbSetupAction(session, "check").then((result) => {
      if (active) setCheck(result);
    });
    return () => {
      active = false;
    };
  }, [session, ready, installing]);

  // A successful installer exit alone doesn't mean the service is ready.
  const driverStep =
    stage === "repair"
      ? "repair"
      : stage === "waiting" || stage === "detecting"
        ? "waiting"
        : "ready";
  const setupStep =
    check === "available" && phase === "finished"
      ? "missingAfterSetup"
      : check === "available" && phase === "busy"
        ? "busy"
        : check;
  const step = installing ? "installing" : ready ? driverStep : setupStep;
  const offer = step === "available";
  const retry = offer && phase === "failed";
  const showStore = retry || step === "noWinget" || step === "missingAfterSetup";
  async function openUpdate() {
    const response = await usbSetupAction(session, "windowsUpdate");
    setUpdateFailed(response !== "settingsOpened");
  }
  async function openStore() {
    const response = await usbSetupAction(session, "store");
    setCheck(response === "storeOpened" ? response : "storeFailed");
  }
  useUiSurface({
    active: true,
    kind: "confirmation",
    origin: "nested",
    developmentFixture: {
      none: "USB setup depends on the local Apple software and sharing session.",
    },
    blocking: true,
    dismissible: !installing,
    busy: installing,
    target: { phase: "decision" },
    supportedActions: installing ? [] : ["cancel"],
    choices: { none: "Only the local user can start setup or open external apps." },
    onCancel: installing ? undefined : onClose,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !installing) onClose();
      }}
    >
      <DialogContent
        size="md"
        layer={LAYER_CONFIRMATION}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (trigger?.current ?? returnFocus)?.focus?.();
        }}
      >
        <DialogHeader>
          <DialogTitle>USB Connection</DialogTitle>
          <DialogDescription
            aria-live="polite"
            className={step === "ready" || (offer && !retry) ? "sr-only" : undefined}
          >
            {retry
              ? "Installation didn’t finish. Try again or use Apple Devices."
              : (descriptions[step] ?? descriptions.unavailable)}
          </DialogDescription>
        </DialogHeader>
        {step === "ready" && (
          <DialogBody className="mt-2">
            <ol className="list-decimal space-y-2 pl-5">
              <li>Open PLVS Remote and connect the USB data cable.</li>
              <li>Adding another computer? Tap Pair Using USB.</li>
              <li>If prompted, click Allow in PLVS.</li>
            </ol>
          </DialogBody>
        )}
        {offer && <SetupDetails />}
        {step === "waiting" && (
          <DialogBody>
            <ProgressBar label="usb driver setup" />
            <DialogNotice>Keep your iPhone or iPad connected.</DialogNotice>
          </DialogBody>
        )}
        {step === "repair" && (
          <DialogBody className="mt-2">
            <ol className="list-decimal space-y-2 pl-5">
              <li>Open Windows Update.</li>
              <li>Check for Apple driver updates.</li>
              <li>Reconnect your iPhone or iPad.</li>
            </ol>
            {updateFailed && <p role="alert">Open Windows Update in Settings.</p>}
          </DialogBody>
        )}
        {(step === "checking" || installing) && (
          <DialogBody>
            <ProgressBar label={installing ? "usb installation" : "checking usb support"} />
            {installing && (
              <DialogNotice>Follow the prompts in Windows and the Apple installer.</DialogNotice>
            )}
          </DialogBody>
        )}
        {showStore && (
          <div className="mt-2">
            <LinkButton className="underline" onClick={openStore}>
              Apple Devices in Microsoft Store
            </LinkButton>
          </div>
        )}
        {!installing && (
          <DialogFooter>
            {step === "ready" ? (
              <Button onClick={onClose}>Done</Button>
            ) : (
              <Button variant="ghost" onClick={onClose}>
                {offer || step === "checking" ? "Cancel" : "Close"}
              </Button>
            )}
            {step === "repair" && <Button onClick={openUpdate}>Open Windows Update</Button>}
            {offer && (
              <Button onClick={() => usbSetupAction(session, "install")}>
                {retry ? "Try Again" : "Install"}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function WindowsUsbGuide({ status }) {
  const open = useUsbGuide();
  const phase = useUsbSetup(status.session);
  if (status.approval || status.devices?.some(({ display }) => display?.path === "USB"))
    return null;
  if (!open && phase !== "installing") return null;
  return (
    <UsbConnectionDialog
      session={status.session}
      ready={status.usbSupported}
      phase={phase}
      stage={status.usbGuide?.stage}
      onClose={() => setUsbGuideOpen(status.session, false)}
    />
  );
}

export function UsbConnection({ status, connected }) {
  const trigger = useRef(null);
  const phase = useUsbSetup(status.session);
  const windowsOpen = useUsbGuide();
  const [open, setOpen] = useState(false);
  const dismiss = connected || !!status.approval;
  const disabled = dismiss || phase === "installing";
  useEffect(() => {
    if (dismiss) setOpen(false);
  }, [dismiss]);

  return (
    <>
      <IconAction
        ref={trigger}
        aria-label="usb connection help: check status and connect a device"
        aria-haspopup="dialog"
        tip={disabled || open || windowsOpen ? undefined : "USB Connection"}
        className="disabled:pointer-events-none"
        disabled={disabled}
        onClick={(event) => {
          if (!status.windows) return setOpen(true);
          event.currentTarget.focus();
          setUsbGuideOpen(status.session, true);
        }}
      >
        <Usb aria-hidden />
      </IconAction>
      {!status.windows && open && !dismiss && (
        <UsbConnectionDialog
          session={status.session}
          ready
          phase={phase}
          onClose={() => setOpen(false)}
          trigger={trigger}
        />
      )}
    </>
  );
}
