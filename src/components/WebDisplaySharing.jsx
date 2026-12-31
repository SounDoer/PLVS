import { useUiNavigationTarget } from "../uiNavigation/UiNavigationContext.jsx";
import { useState, useEffect } from "react";
import { QrCode } from "lucide-react";
import { SettingsLabelWithTip, SettingsRow } from "./settings/SettingsRow.jsx";
import { HoverTip } from "./HoverTip.jsx";
import { Switch } from "./ui/switch.jsx";
import { IconAction } from "./ui/icon-action.jsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.jsx";
import { CopyTextButton } from "./CopyTextButton.jsx";
import { writeClipboardText } from "../ipc/clipboard.js";
import { observeWebDisplay, webDisplaySharing } from "../ipc/webDisplayProbe.js";

const WEB_DISPLAY_TIP =
  "Anyone with the link can view all tabs and visible history, source, profile and preset names, and file names and results. Sharing is unencrypted.";
const SHARE_WARNING = "Unencrypted. Use a trusted network.";

function InvitationCode({ url }) {
  const [code, setCode] = useState(null);
  useEffect(() => {
    let disposed = false;
    import("qrcode")
      .then(({ default: qr }) => qr.toDataURL(url, { margin: 4, scale: 5 }))
      .then((value) => {
        if (!disposed) setCode(value);
      })
      .catch(() => {
        if (!disposed) setCode("");
      });
    return () => {
      disposed = true;
    };
  }, [url]);
  if (code === "") {
    return (
      <p role="alert" className="w-36 text-[length:var(--ui-font-m)]">
        QR code unavailable. Copy the link instead.
      </p>
    );
  }
  return (
    <div className="aspect-square w-36 max-w-full">
      {code ? <img className="size-full rounded-xs" src={code} alt="Web Display QR code" /> : null}
    </div>
  );
}

function Invitation({ url, session }) {
  const [open, setOpen] = useState(false);
  useUiNavigationTarget("webQr", {
    setQr: ({ session: expected, show }) => {
      if (!session || session !== expected || typeof show !== "boolean")
        throw new Error("Web Display session changed.");
      setOpen(show);
    },
  });
  return (
    <div className="flex items-center">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <IconAction aria-label="web display qr code" tip={open ? undefined : "Show QR Code"}>
            <QrCode aria-hidden />
          </IconAction>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          aria-label="web display qr code"
          className="w-max max-w-[min(calc(100vw-1rem),var(--radix-popover-content-available-height))]"
        >
          <InvitationCode url={url} />
        </PopoverContent>
      </Popover>
      <CopyTextButton
        value={url}
        ariaLabel="copy web display link"
        writeText={writeClipboardText}
      />
    </div>
  );
}

// Sharing is a transient action of this Workbench, never a saved preference.
export function WebDisplaySharing() {
  const [status, setStatus] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => observeWebDisplay(setStatus), []);
  if (!status || status.available === false) return null;
  const { running, url } = status;
  async function change() {
    setPending(true);
    setError("");
    try {
      setStatus(await webDisplaySharing(running ? "stop" : "start"));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <SettingsRow labelNode={<SettingsLabelWithTip label="Web Display" tip={WEB_DISPLAY_TIP} />}>
        <div className="flex items-center gap-1">
          {running && url ? <Invitation key={url} url={url} session={status.session} /> : null}
          <HoverTip
            tip={running ? "Stop Sharing" : SHARE_WARNING}
            side="top"
            align="end"
            className="inline-flex"
          >
            <Switch
              aria-label="web display"
              aria-description={running ? "Stop Sharing" : SHARE_WARNING}
              checked={running}
              disabled={pending}
              onCheckedChange={change}
            />
          </HoverTip>
        </div>
      </SettingsRow>
      {error ? (
        <p role="alert" className="break-words text-[length:var(--ui-font-m)] text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
