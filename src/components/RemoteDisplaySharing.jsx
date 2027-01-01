import { useEffect, useRef, useState } from "react";
import {
  Check,
  LoaderCircle,
  Pencil,
  QrCode,
  Settings,
  TriangleAlert,
  Unlink,
  X,
} from "lucide-react";
import { remoteAction, remoteDisplayControl, useRemoteStatus } from "../ipc/remoteDisplay.js";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { SettingsLabelWithTip, SettingsRow } from "./settings/SettingsRow.jsx";
import { Checkbox } from "./ui/checkbox.jsx";
import { Button } from "./ui/button.jsx";
import { IconAction } from "./ui/icon-action.jsx";
import { ManagementIconAction } from "./ManagementRow.jsx";
import { HoverTip } from "./HoverTip.jsx";
import { UsbSetupLink } from "./UsbConnection.jsx";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "./ui/select.jsx";
import { Switch } from "./ui/switch.jsx";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogHeader,
  DialogNotice,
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

// Keep the Settings QR command available before the manager mounts. A request
// belongs to one network binding and is revoked when its parent dialog closes.
function usePairCode(status, inDialog, setDialog) {
  const [request, setRequest] = useState(null);
  const [code, setCode] = useState(null);
  const available =
    status?.wireless &&
    !status.usbOnly &&
    !status.unavailable &&
    status.running !== false &&
    !status.networkPending;
  const current =
    available &&
    inDialog &&
    request &&
    request.session === status.session &&
    request.networkRevision === status.networkRevision;
  const retired = !!code && code.completedCodes !== status?.completedCodes;
  const open = current && !retired ? request.open : false;
  useEffect(() => {
    if (!open && request) setRequest(null);
  }, [open, request]);
  function change(show, agent = false) {
    if (show) setDialog(true);
    setRequest(
      show
        ? {
            session: status.session,
            networkRevision: status.networkRevision,
            open: agent ? status.session : true,
          }
        : null
    );
  }
  useUiNavigationTarget(available ? "remoteQr" : null, {
    session: status?.session,
    inDialog,
    open: !!open,
    setOpen: (show) => change(show, true),
  });
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let invitation;
    const dismiss = () => {
      if (invitation) void remoteAction("dismiss", invitation.invite).catch(console.error);
    };
    async function load() {
      try {
        const issued =
          typeof open === "string"
            ? await remoteAction("showCode", open)
            : await remoteAction("invite");
        invitation = issued.invitation;
        if (cancelled) {
          dismiss();
          return;
        }
        if (!invitation) throw Error("Connection unavailable");
        const { default: qr } = await import("qrcode");
        const url = await qr.toDataURL(JSON.stringify(invitation), { margin: 4, scale: 5 });
        if (!cancelled) setCode({ url, completedCodes: issued.completedCodes });
      } catch {
        if (!cancelled) setCode("");
      }
    }
    void load();
    const timeout = setTimeout(() => setRequest(null), 120000);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      dismiss();
      setCode(null);
    };
  }, [open]);
  return { open: !!open, code, onOpenChange: change };
}

function PairCode({ open, code, onOpenChange }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <IconAction aria-label="pair remote display" tip={open ? undefined : "Pair Using QR Code"}>
          <QrCode aria-hidden />
        </IconAction>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        aria-label="pair remote display"
        className="w-60 max-w-[min(calc(100vw-1rem),var(--radix-popover-content-available-height))]"
      >
        {code === "" ? (
          <p role="alert" className="text-[length:var(--ui-font-m)]">
            Could not create a code. Close and try again.
          </p>
        ) : (
          <div className="aspect-square w-full">
            {code ? (
              <img className="size-full rounded-xs" src={code.url} alt="PLVS Remote pairing code" />
            ) : null}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function DeviceRow({ device, running, pending, change, onForget, error }) {
  // Compare the draft with the value at focus, not a later poll from a peer.
  const [renaming, setRenaming] = useState(null);
  const input = useRef(null);
  const { assigned, elsewhere, name, alias, display } = device;
  function commitRename() {
    const value = input.current.value.trim();
    setRenaming(null);
    if (value !== renaming.initial && value !== renaming.alias && value !== alias)
      change("rename", renaming, value);
  }
  function cancelRename() {
    setRenaming(null);
  }
  const label = name.toLowerCase();
  const tip = !running
    ? "Enable Remote Display to change assignments."
    : elsewhere
      ? "Move to This Workbench"
      : assigned
        ? "Unassign from This Workbench"
        : "Assign to This Workbench";
  return (
    <div>
      <div className="flex min-h-[var(--ui-height-m)] items-center text-[length:var(--ui-font-m)]">
        <HoverTip tip={tip} className="flex shrink-0">
          <Checkbox
            aria-label={`assign ${label} to this workbench`}
            checked={assigned}
            disabled={!running || pending}
            onChange={(event) => change(event.target.checked ? "assign" : "unassign", device)}
          />
        </HoverTip>
        {renaming ? (
          <div
            data-remote-rename=""
            className="compact-actions flex min-w-0 flex-1 items-center"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) commitRename();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                event.stopPropagation();
                cancelRename();
              }
            }}
          >
            <input
              ref={input}
              className="plvs-input mx-2 min-w-0 flex-1"
              aria-label={`device name for ${label}`}
              autoFocus
              defaultValue={renaming.initial}
              onFocus={(event) => event.currentTarget.select()}
              placeholder={name}
              maxLength={64}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === "Enter") commitRename();
              }}
            />
            <ManagementIconAction
              label="save rename"
              tip="Save"
              icon={<Check aria-hidden />}
              onMouseDown={(event) => event.preventDefault()}
              onClick={commitRename}
            />
            <ManagementIconAction
              label="cancel rename"
              tip="Cancel"
              icon={<X aria-hidden />}
              onMouseDown={(event) => event.preventDefault()}
              onClick={cancelRename}
            />
          </div>
        ) : (
          <>
            <MiddleTruncatedText text={name} className="mx-2 min-w-0 flex-1" />
            <span className="mr-1 shrink-0 text-muted-foreground">
              {elsewhere
                ? "Other Workbench"
                : assigned
                  ? (display?.path ?? "Offline")
                  : "Unassigned"}
            </span>
            <div className="compact-actions flex shrink-0 items-center">
              <ManagementIconAction
                label={`rename ${label}`}
                tip="Rename Device"
                icon={<Pencil aria-hidden />}
                disabled={pending}
                onClick={() =>
                  setRenaming({ generation: device.generation, alias, initial: alias || name })
                }
              />
              <ManagementIconAction
                label={`forget ${label}`}
                tip="Forget Device"
                icon={<Unlink aria-hidden />}
                disabled={pending}
                onClick={() => onForget(device)}
              />
            </div>
          </>
        )}
      </div>
      {error && <RemoteWarning>{error}</RemoteWarning>}
    </div>
  );
}

function RemoteWarning({ children }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 text-[length:var(--ui-font-m)] text-[color:var(--ui-feedback-warning)] [overflow-wrap:anywhere]"
    >
      <TriangleAlert aria-hidden className="mt-[0.25em] size-[1em] shrink-0" />
      <div>{children}</div>
    </div>
  );
}

function connectionWarning(status) {
  if (status?.unavailable)
    return status.enabled && !status.running
      ? "Remote Display could not start. Turn it off to prevent automatic sharing when access returns."
      : "Could not load Remote Display. Check access to your saved pairings.";
  if (!status || status.running === false) return null;

  const noNetwork = !status.networkPending && !status.usbOnly && !status.wireless;
  const stage = status.usbGuide?.stage;
  if (
    status.windows &&
    !status.approval &&
    !status.devices?.some((d) => d.display?.path === "USB") &&
    (!status.usbSupported || ["service", "waiting", "repair"].includes(stage))
  ) {
    return (
      <>
        {noNetwork && "No local network. "}
        {stage === "waiting" ? "Setting up USB…" : "USB needs setup."}{" "}
        <UsbSetupLink status={status} />
      </>
    );
  }
  if (noNetwork)
    return status.usbSupported
      ? "No local network. USB is still available."
      : "No local network or USB connection available.";
  if (status.usbOnly && status.usbSupported === false) return "USB is unavailable.";
  return null;
}

export function RemoteDisplaySharing({ registerOpen = undefined }) {
  const status = useRemoteStatus();
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const pair = usePairCode(status, open, setOpen);
  const available = status !== undefined;
  useEffect(() => {
    if (!available || !registerOpen) return;
    registerOpen(() => () => setOpen(true));
    return () => registerOpen(null);
  }, [available, registerOpen]);
  const [pending, setPending] = useState(false);
  const [forgetTarget, setForget] = useState(null);
  const [error, setError] = useState(null);
  function close() {
    setOpen(false);
    setForget(null);
  }
  useUiSurface({
    active: open,
    kind: "remoteDisplay",
    origin: "nested",
    developmentFixture: { none: "Open Remote Display from Settings on a supported Workbench." },
    blocking: true,
    dismissible: true,
    supportedActions: ["close"],
    choices: { none: "Sharing and device changes use the audited display commands." },
    onClose: close,
  });
  const running = !!status && status.running !== false;
  const enabled = status?.enabled ?? running;
  const ready = running && !status?.unavailable;
  // Other Workbenches can edit the same catalogue. Refresh only while Settings
  // is open when sharing is off. Running hosts already poll for peer actions.
  const idle = status?.running === false && !enabled;
  useEffect(() => {
    if (!idle) return;
    const refresh = () => remoteAction("status").catch(console.error);
    refresh();
    const interval = setInterval(refresh, 3000);
    return () => clearInterval(interval);
  }, [idle]);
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
    setError(null);
    try {
      const session = status?.session;
      if (action === "rename") {
        // A second Workbench can save between the last poll and blur.
        const latest = await remoteDisplayControl("status");
        const current = latest?.devices?.find((item) => item.generation === device.generation);
        if (latest?.session !== session || !current || current.alias !== device.alias) {
          setError({
            device,
            message: "Device changed. Check its current name before renaming it again.",
          });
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
      setError({ device, message: String(reason) });
    } finally {
      setPending(false);
    }
  }
  const failedDevice =
    open && error?.device && devices.find((d) => d.generation === error.device.generation);
  const warning = connectionWarning(status);
  const actionError = !failedDevice && error?.message && (
    <RemoteWarning>{error.message}</RemoteWarning>
  );
  const toggle = (
    <Switch
      aria-label="remote display"
      checked={enabled}
      disabled={pending || (status?.unavailable && !enabled)}
      onCheckedChange={(on) => change(on ? "start" : "stop")}
    />
  );
  const announcement = ready && (
    <span role="status" className="sr-only">
      {connected.length ? `${connected.length} Connected` : idleLabel}
    </span>
  );
  return (
    <>
      <SettingsRow
        labelNode={
          <SettingsLabelWithTip
            label="Remote Display"
            tip="Share this Workbench with PLVS Remote. Assigned devices can view file summaries, choose a Preset and start, stop or clear Live measurements."
          />
        }
      >
        <div className="flex items-center gap-1">
          {!open && announcement}
          <IconAction
            ref={trigger}
            aria-label="remote display settings"
            tip="Remote Display Settings"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <Settings aria-hidden />
          </IconAction>
          {toggle}
        </div>
      </SettingsRow>
      {!open && warning && <RemoteWarning>{warning}</RemoteWarning>}
      {!open && actionError}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent
          size="sm"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
          onEscapeKeyDown={(event) => {
            if (event.target instanceof Element && event.target.closest("[data-remote-rename]"))
              event.preventDefault();
          }}
        >
          <DialogHeader>
            <div className="flex items-center justify-between">
              <DialogTitle>Remote Display</DialogTitle>
              <IconAction
                aria-label="close remote display settings"
                tip="Close"
                showTipOnFocus={false}
                onClick={close}
              >
                <X aria-hidden />
              </IconAction>
            </div>
            {warning && (
              <div className="mt-1">
                <RemoteWarning>{warning}</RemoteWarning>
              </div>
            )}
          </DialogHeader>
          <div className="mt-2 flex shrink-0 flex-col gap-1">
            <SettingsRow label="Enable">
              <div className="flex items-center gap-1">
                {announcement}
                {ready &&
                  !status.usbOnly &&
                  (waiting ? (
                    <span className="grid size-[var(--ui-height-s)] place-items-center">
                      <LoaderCircle
                        aria-hidden
                        className="size-[var(--ui-icon)] motion-safe:animate-spin text-muted-foreground"
                      />
                    </span>
                  ) : status.wireless ? (
                    <PairCode {...pair} />
                  ) : (
                    <ConnectionHelp
                      label="qr code help: wireless pairing unavailable"
                      tip="Pair Using QR Code"
                      icon={<QrCode aria-hidden />}
                    >
                      Connect both devices to the same trusted local network for QR pairing. PLVS
                      retries automatically.
                    </ConnectionHelp>
                  ))}
                {toggle}
              </div>
            </SettingsRow>
            <SettingsRow label="Connection">
              <Select
                value={status?.usbOnly ? "usbOnly" : "auto"}
                disabled={pending || status?.forcedUsb || status?.unavailable}
                onValueChange={(mode) => change(mode)}
              >
                <SelectTrigger aria-label="remote display connection" variant="flush">
                  <SelectValue>{status?.usbOnly ? "USB Only" : "Auto"}</SelectValue>
                </SelectTrigger>
                <SelectContent
                  align="end"
                  variant="flush"
                  className="w-[min(21em,calc(100vw-16px))] text-[length:var(--ui-font-m)]"
                >
                  <SelectItem value="auto" textValue="Auto">
                    Auto
                    <span className="block whitespace-normal text-muted-foreground">
                      Prefer USB. Switch to Wi-Fi when the cable is disconnected.
                    </span>
                  </SelectItem>
                  <SelectItem value="usbOnly" textValue="USB Only">
                    USB Only
                    <span className="block whitespace-normal text-muted-foreground">
                      Disconnect Wi-Fi devices and turn off wireless pairing for this Workbench.
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </SettingsRow>
            {actionError}
          </div>
          {devices.length > 0 ? (
            <DialogBody
              className="mt-2 space-y-1 border-t border-border pt-2"
              role="group"
              aria-label="paired devices"
            >
              {devices.map((device) => (
                <DeviceRow
                  key={`${status.session}:${device.generation}`}
                  device={device}
                  running={running}
                  pending={pending}
                  change={change}
                  error={failedDevice === device ? error.message : null}
                  onForget={({ generation }) => setForget({ generation, session: status.session })}
                />
              ))}
            </DialogBody>
          ) : ready ? (
            <DialogBody className="mt-2 border-t border-border pt-3 pb-1 text-center text-muted-foreground">
              {status.usbOnly || (!waiting && !status.wireless)
                ? status.windows && !status.usbSupported
                  ? "Set up USB to pair a device."
                  : "Open PLVS Remote and connect a USB data cable."
                : status.windows && !status.usbSupported
                  ? "Scan the QR code in PLVS Remote to pair over Wi-Fi."
                  : "Connect via USB or scan the QR code in PLVS Remote."}
            </DialogBody>
          ) : null}
        </DialogContent>
      </Dialog>
      {forget ? (
        <ConfirmDialog
          open
          onOpenChange={() => setForget(null)}
          title="Forget Remote Device?"
          description={
            <>
              Revoke access for <bdi className="[overflow-wrap:anywhere]">{forget.name}</bdi> on
              this computer? Remove the saved pairing in PLVS Remote before pairing again.
            </>
          }
          notice={
            <DialogNotice warning>
              This device will lose access to all Workbenches in this app.
            </DialogNotice>
          }
          confirmLabel="Forget Device"
          onConfirm={() => change("forget", forget)}
        />
      ) : null}
    </>
  );
}
