import { useEffect, useState } from "react";
import { QrCode, Unlink } from "lucide-react";
import { remoteAction, useRemoteStatus } from "../ipc/remoteDisplay.js";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { SettingsLabelWithTip, SettingsRow } from "./settings/SettingsRow.jsx";
import { Button } from "./ui/button.jsx";
import { IconAction } from "./ui/icon-action.jsx";
import { Switch } from "./ui/switch.jsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "./ui/dialog.jsx";
import { LAYER_CONFIRMATION } from "./ui/layers.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.jsx";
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
        <DialogDescription>
          This device can start, stop and clear Live measurements over USB or Wi-Fi. It can see
          source and Preset names and the current file summary. Only allow a device you recognize.
        </DialogDescription>
        <DialogFooter className="mt-3">
          <Button variant="ghost" onClick={dismiss}>
            Deny
          </Button>
          <Button onClick={() => answer(true)}>Allow</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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

export function RemoteDisplaySharing() {
  const status = useRemoteStatus();
  const [pending, setPending] = useState(false);
  const [forget, setForget] = useState(false);
  const [error, setError] = useState("");
  if (status === undefined) return null;
  const waiting = status?.networkPending;
  const offline = status && !waiting && !status.wireless && !status.usbSupported;
  const idleLabel = waiting
    ? "Connecting"
    : status?.wireless
      ? status.paired
        ? "Paired"
        : "Connect"
      : offline
        ? "Offline"
        : "USB Only";
  async function change(action) {
    setPending(true);
    setError("");
    try {
      await remoteAction(action, status?.session);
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
            tip="Pair one iPhone or iPad with this Workbench. The paired device can view file summaries, choose a Preset and start, stop or clear Live measurements."
          />
        }
      >
        <div className="flex items-center gap-1">
          {status ? (
            <span role="status" className="text-muted-foreground">
              {status.path ?? idleLabel}
            </span>
          ) : null}
          {status?.paired ? (
            <IconAction
              aria-label="forget remote device"
              tip="Forget Device"
              onClick={() => setForget(true)}
            >
              <Unlink aria-hidden />
            </IconAction>
          ) : status?.wireless ? (
            <PairCode key={status.networkRevision} session={status.session} windows={!status.usbSupported} />
          ) : null}
          <Switch
            aria-label="remote display"
            checked={!!status}
            disabled={pending}
            onCheckedChange={(on) => change(on ? "start" : "stop")}
          />
        </div>
      </SettingsRow>
      {offline ? (
        <p role="alert" className="text-[length:var(--ui-font-m)] text-muted-foreground">
          Connect to a private IPv4 network over Ethernet or Wi-Fi. PLVS retries automatically.
        </p>
      ) : null}
      {status?.discoveryFailed && !status.path ? (
        <p role="alert" className="text-[length:var(--ui-font-m)] text-muted-foreground">
          Local discovery is unavailable. PLVS will retry.{" "}
          {status.paired
            ? "Remote can still try the saved address."
            : "You can still pair using the QR code."}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-[length:var(--ui-font-m)] text-destructive">
          {error}
        </p>
      ) : null}
      {forget && status?.paired ? (
        <ConfirmDialog
          open
          onOpenChange={setForget}
          title="Forget Remote Device?"
          description="This stops Remote Display and revokes the device’s access. Remove the saved pairing in PLVS Remote before pairing again."
          confirmLabel="Forget Device"
          onConfirm={() => change("forget")}
        />
      ) : null}
    </>
  );
}
