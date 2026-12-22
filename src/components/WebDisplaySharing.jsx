import { useState, useEffect } from "react";
import { Button } from "./ui/button.jsx";
import { CopyTextButton } from "./CopyTextButton.jsx";
import { writeClipboardText } from "../ipc/clipboard.js";
import { observeWebDisplay, webDisplaySharing } from "../ipc/webDisplayProbe.js";

function Invitation({ url }) {
  const [code, setCode] = useState(null);
  useEffect(() => {
    let disposed = false;
    import("qrcode")
      .then(({ default: qr }) => qr.toDataURL(url, { margin: 4, scale: 5 }))
      .then((value) => {
        if (!disposed) setCode(value);
      })
      .catch(() => {
        if (!disposed) setCode(null);
      });
    return () => {
      disposed = true;
    };
  }, [url]);
  return (
    <div className="flex flex-col items-center gap-2">
      {code ? (
        <img className="w-36 max-w-full rounded-xs" src={code} alt="Web Display QR code" />
      ) : null}
      <div className="flex w-full min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 select-text break-all font-mono text-[length:var(--ui-font-s)]">
          {url}
        </span>
        <CopyTextButton
          value={url}
          ariaLabel="copy web display link"
          writeText={writeClipboardText}
        />
      </div>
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
    <section className="flex flex-col gap-2" aria-label="web display">
      <div className="flex items-center justify-between gap-2">
        <span>Web Display</span>
        <Button variant={running ? "secondary" : "outline"} disabled={pending} onClick={change}>
          {running ? "Stop Sharing" : "Share Display"}
        </Button>
      </div>
      <p className="text-[length:var(--ui-font-s)] text-muted-foreground">
        Anyone with the link on your network can view this Workbench, including all tabs and visible
        history. Sharing is unencrypted. Use a trusted network only.
      </p>
      {error ? (
        <p role="alert" className="text-[length:var(--ui-font-s)] text-destructive">
          {error}
        </p>
      ) : null}
      {running && url ? <Invitation key={url} url={url} /> : null}
    </section>
  );
}
