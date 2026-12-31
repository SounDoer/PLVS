import { useEffect, useState } from "react";
import { Pencil, QrCode, Unlink, Usb } from "lucide-react";
import {
  remoteAction,
  remoteDisplayControl,
  useRemoteStatus,
  usbSetupAction,
  useUsbSetup,
} from "../ipc/remoteDisplay.js";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { SettingsLabelWithTip, SettingsRow } from "./settings/SettingsRow.jsx";
import { Checkbox } from "./ui/checkbox.jsx";
import { Button } from "./ui/button.jsx";
import { IconAction } from "./ui/icon-action.jsx";
import { LinkButton } from "./ui/link-button.jsx";
import { Switch } from "./ui/switch.jsx";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "./ui/dialog.jsx";
import { LAYER_CONFIRMATION } from "./ui/layers.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.jsx";
import { MiddleTruncatedText } from "./MiddleTruncatedText.jsx";
import { ConfirmDialog } from "./ConfirmDialog.jsx";

export function CableApproval({ token }) {
  const answer = (allow) => remoteAction(allow ? "allow" : "deny", token).catch(console.error);
  const dismiss = () => answer(false);
  // Both cable decisions require an audited display action bound to the current request.
  useUiSurface({
    active: true,
    kind: "confirmation",
    origin: "nested",
    developmentFixture: { none: "USB approval requires a pending request from a wired device." },
    blocking: true,
    dismissible: false,
    target: { phase: "decision" },
    supportedActions: [],
    choices: { none: "Both cable decisions require the current USB request ID." },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent size="sm" role="alertdialog" layer={LAYER_CONFIRMATION}>
        <DialogTitle>Allow PLVS Remote?</DialogTitle>
        <DialogBody className="mt-0">
          <DialogDescription>
            This device can start, stop and clear Live measurements over USB or Wi-Fi. It can see
            source and Preset names and the current file summary. Only allow a device you recognize.
          </DialogDescription>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={dismiss}>
            Deny
          </Button>
          <Button onClick={() => answer(true)}>Allow</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConnectionHelp({ label, tip, icon, children }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconAction aria-label={label} tip={tip}>
          {icon}
        </IconAction>
      </PopoverTrigger>
      <PopoverContent side="top" aria-label={label} className="w-60 text-[length:var(--ui-font-m)]">
        {children}
      </PopoverContent>
    </Popover>
  );
}

const setupMessages = {
  checking: "Checking USB support…",
  available: "USB needs Apple Mobile Device Support. You can install it here without iTunes.",
  service:
    "Apple Mobile Device Service is installed. If USB stays unavailable, check that the service is running or contact your administrator.",
  appleDevices:
    "Open Apple Devices and check that it recognizes your iPhone or iPad. PLVS retries automatically.",
  itunes:
    "Open iTunes and check that it recognizes your iPhone or iPad. PLVS retries automatically.",
  noWinget: "WinGet is unavailable. Install Apple Devices from Microsoft Store and open it once.",
  unavailable:
    "PLVS could not verify USB support. Check your Apple software or contact your administrator.",
  busy: "USB setup is busy. Reopen this panel after setup finishes.",
  storeOpened: "Install Apple Devices and open it once. PLVS retries automatically.",
  storeFailed: "Search for Apple Devices by Apple Inc. in Microsoft Store and open it once.",
  installing: "USB setup is in progress. Check the Windows prompts.",
  failed: "Setup did not finish. Select the USB icon to try again or get Apple Devices.",
  finished: "Setup finished. If USB stays unavailable, select the USB icon for help.",
  missingAfterSetup:
    "PLVS still cannot find the Apple USB service. Check with your administrator or use Apple Devices.",
};

function WindowsUsbSetup({ session }) {
  const phase = useUsbSetup(session);
  const [check, setCheck] = useState("checking");
  useEffect(() => {
    if (phase === "installing") return;
    let active = true;
    setCheck("checking");
    void usbSetupAction(session, "check").then((result) => {
      if (active) setCheck(result);
    });
    return () => {
      active = false;
    };
  }, [session, phase]);
  const result =
    phase === "installing"
      ? phase
      : phase === "finished" && check === "available"
        ? "missingAfterSetup"
        : check;
  const retry = phase === "failed";
  async function openStore() {
    const response = await usbSetupAction(session, "store");
    setCheck(response === "storeOpened" ? response : "storeFailed");
  }
  return (
    <>
      <p aria-live="polite">{setupMessages[result] ?? setupMessages.unavailable}</p>
      {result === "available" ? (
        <Button className="mt-2" onClick={() => usbSetupAction(session, "install")}>
          {retry ? "Try Again" : "Set Up…"}
        </Button>
      ) : null}
      {result === "noWinget" ||
      result === "missingAfterSetup" ||
      (result === "available" && retry) ? (
        <div className="mt-2">
          <LinkButton className="underline" onClick={openStore}>
            Apple Devices in Microsoft Store
          </LinkButton>
        </div>
      ) : null}
    </>
  );
}

function UsbHelp({ status, connected }) {
  const missing = status.windows && !status.usbSupported && !connected;
  return (
    <ConnectionHelp
      label="usb connection help: check status and connect a device"
      tip="USB Connection"
      icon={<Usb aria-hidden />}
    >
      {connected ? (
        <p>
          Connected over USB. Paired devices reconnect automatically when you plug them back in.
        </p>
      ) : missing ? (
        <WindowsUsbSetup session={status.session} />
      ) : (
        <p>
          Unlock your iPhone or iPad, open PLVS Remote and connect it with a USB data cable. Wi-Fi
          is optional.
        </p>
      )}
      {!missing && (
        <p className="mt-2 text-muted-foreground">
          To pair a new device, connect only that device. Choose Allow in PLVS if you recognize it.
        </p>
      )}
    </ConnectionHelp>
  );
}

function PairCode({ session, windows }) {
  const [open, setOpen] = useState(false);
  useUiNavigationTarget("remoteQr", {
    session,
    open: !!open,
    setOpen: (show) => setOpen(show ? session : false),
  });
  const [code, setCode] = useState(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let invitation;
    const dismiss = () => {
      if (invitation) void remoteAction("dismiss", invitation.invite).catch(console.error);
    };
    async function load() {
      try {
        invitation =
          typeof open === "string"
            ? await remoteAction("showCode", open)
            : await remoteAction("invite");
        if (cancelled) {
          dismiss();
          return;
        }
        if (!invitation) throw Error("Connection unavailable");
        const { default: qr } = await import("qrcode");
        const url = await qr.toDataURL(JSON.stringify(invitation), { margin: 4, scale: 5 });
        if (!cancelled) setCode(url);
      } catch {
        if (!cancelled) setCode("");
      }
    }
    void load();
    const timeout = setTimeout(() => setOpen(false), 120000);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      dismiss();
      setCode(null);
    };
  }, [open]);
  return (
    <Popover open={!!open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconAction aria-label="pair remote display" tip="Pair Using QR Code">
          <QrCode aria-hidden />
        </IconAction>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        aria-label="pair remote display"
        className="w-60 max-w-[calc(100vw-1rem)]"
      >
        {code ? (
          <img className="w-full rounded-xs" src={code} alt="PLVS Remote pairing code" />
        ) : null}
        <p className="text-[length:var(--ui-font-m)]">
          {code === ""
            ? "Could not create a code. Close and try again."
            : "Scan within two minutes. Pairing allows Live control, including Clear, and shows source names and file summaries. Keep this code private."}
        </p>
        {windows && code ? (
          <p className="mt-2 text-[length:var(--ui-font-m)] text-muted-foreground">
            If scanning does not connect, check that both devices share a network and Windows
            Firewall allows PLVS Dev on your trusted private network.
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function DeviceRow({ device, pending, change, onForget }) {
  // Compare the draft with the value at focus, not a later poll from a peer.
  const [renaming, setRenaming] = useState(null);
  const { assigned, elsewhere, name, alias, display } = device;
  const label = name.toLowerCase();
  return (
    <div className="flex min-h-[var(--ui-height-m)] items-center text-[length:var(--ui-font-m)]">
      <Checkbox
        aria-label={`assign ${label} to this workbench`}
        checked={assigned}
        disabled={pending}
        onChange={(event) => change(event.target.checked ? "assign" : "unassign", device)}
      />
      {renaming ? (
        <input
          className="plvs-input mx-2 min-w-0 flex-1"
          aria-label={`device name for ${label}`}
          autoFocus
          defaultValue={renaming.alias}
          placeholder={name}
          maxLength={64}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.stopPropagation();
              event.currentTarget.value = renaming.alias;
              event.currentTarget.blur();
            }
          }}
          onBlur={(event) => {
            setRenaming(null);
            const value = event.currentTarget.value.trim();
            if (value !== renaming.alias && value !== alias) change("rename", renaming, value);
          }}
        />
      ) : (
        <>
          <MiddleTruncatedText text={name} className="mx-2 min-w-0 flex-1" />
          <span className="mr-1 text-muted-foreground">
            {elsewhere ? "Other Workbench" : assigned ? (display?.path ?? "Offline") : "Unassigned"}
          </span>
          <IconAction
            aria-label={`rename ${label}`}
            tip="Rename Device"
            disabled={pending}
            onClick={() => setRenaming({ generation: device.generation, alias })}
          >
            <Pencil aria-hidden />
          </IconAction>
        </>
      )}
      <IconAction
        aria-label={`forget ${label}`}
        tip="Forget Device"
        disabled={pending}
        onClick={() => onForget(device)}
      >
        <Unlink aria-hidden />
      </IconAction>
    </div>
  );
}

export function RemoteDisplaySharing() {
  const status = useRemoteStatus();
  const setupPhase = useUsbSetup(status?.session);
  const [pending, setPending] = useState(false);
  const [forgetTarget, setForget] = useState(null);
  const [error, setError] = useState("");
  if (status === undefined) return null;
  const devices = status?.devices ?? [];
  const forget =
    forgetTarget && status?.session === forgetTarget.session
      ? devices.find((device) => device.generation === forgetTarget.generation)
      : null;
  const connected = devices.filter((device) => device.display?.path);
  const waiting = status?.networkPending;
  const offline = status && !waiting && !status.wireless && !status.usbSupported;
  const idleLabel = waiting
    ? "Connecting"
    : status?.wireless
      ? devices.length
        ? "Paired"
        : "Ready"
      : offline
        ? "Offline"
        : "USB Only";
  async function change(action, device = null, alias = undefined) {
    setPending(true);
    setError("");
    try {
      const session = status?.session;
      if (action === "rename") {
        // A second Workbench can save between the last poll and blur.
        const latest = await remoteDisplayControl("status");
        const current = latest?.devices?.find((item) => item.generation === device.generation);
        if (latest?.session !== session || !current || current.alias !== device.alias) {
          setError("Device changed. Check its current name before renaming it again.");
          return;
        }
      }
      await remoteAction(
        action,
        device
          ? JSON.stringify({
              session,
              generation: device.generation,
              alias,
              expectedAlias: action === "rename" ? device.alias : undefined,
            })
          : session
      );
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <SettingsRow
        labelNode={
          <SettingsLabelWithTip
            label="Remote Display"
            tip="Check a device to move it to this Workbench. Each assigned device can view file summaries, choose a Preset and start, stop or clear Live measurements."
          />
        }
      >
        <div className="flex items-center gap-1">
          {status ? (
            <span role="status" className="text-muted-foreground">
              {connected.length === 1
                ? connected[0].display.path
                : connected.length
                  ? `${connected.length} Connected`
                  : idleLabel}
            </span>
          ) : null}
          {status ? (
            <UsbHelp
              key={status.session}
              status={status}
              connected={connected.some((device) => device.display.path === "USB")}
            />
          ) : null}
          {status?.wireless ? (
            <PairCode
              key={`${status.networkRevision}-${status.completedCodes}`}
              session={status.session}
              windows={status.windows}
            />
          ) : status ? (
            <ConnectionHelp
              label="qr code help: wireless pairing unavailable"
              tip="Pair Using QR Code"
              icon={<QrCode aria-hidden />}
            >
              {waiting
                ? "Checking for a local network. Try again when sharing is ready."
                : "Wireless sharing is unavailable. For QR pairing, both devices need to be on the same trusted local network."}
            </ConnectionHelp>
          ) : null}
          <Switch
            aria-label="remote display"
            checked={!!status}
            disabled={pending}
            onCheckedChange={(on) => change(on ? "start" : "stop")}
          />
        </div>
      </SettingsRow>
      {devices.map((device) => (
        <DeviceRow
          key={`${status.session}:${device.generation}`}
          device={device}
          pending={pending}
          change={change}
          onForget={({ generation }) => setForget({ generation, session: status.session })}
        />
      ))}
      {status?.windows && !status.usbSupported && setupMessages[setupPhase] ? (
        <p aria-live="polite" className="text-[length:var(--ui-font-m)] text-muted-foreground">
          {setupMessages[setupPhase]}
        </p>
      ) : offline ? (
        <p role="alert" className="text-[length:var(--ui-font-m)] text-muted-foreground">
          Connect to a private IPv4 network over Ethernet or Wi-Fi. PLVS retries automatically.
          {status.windows && " For a cable connection, select the USB icon."}
        </p>
      ) : null}
      {status?.discoveryFailed && !connected.length ? (
        <p role="alert" className="text-[length:var(--ui-font-m)] text-muted-foreground">
          Local discovery is unavailable. PLVS will retry.{" "}
          {devices.length
            ? "Remote can still try the saved address."
            : "You can still pair using the QR code."}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-[length:var(--ui-font-m)] text-destructive">
          {error}
        </p>
      ) : null}
      {forget ? (
        <ConfirmDialog
          open
          onOpenChange={() => setForget(null)}
          title="Forget Remote Device?"
          description={
            <>
              Revoke access for <bdi className="[overflow-wrap:anywhere]">{forget.name}</bdi> on
              this computer? Other devices stay paired. Remove the saved pairing in PLVS Remote
              before pairing again.
            </>
          }
          confirmLabel="Forget Device"
          onConfirm={() => change("forget", forget)}
        />
      ) : null}
    </>
  );
}
