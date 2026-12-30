import { Button } from "../components/ui/button.jsx";
import mark from "../../src-tauri/app-icon.svg?inline";
import { version } from "../../package.json";

const screens = {
  connecting: { title: "Connecting to PLVS…", detail: "Waiting for the Workbench." },
  invalid: {
    title: "Incomplete Link",
    detail: "Open the full link or scan the QR code in PLVS Settings → Web Display.",
  },
  lost: {
    title: "Connection Lost",
    detail: "Reconnecting automatically. If sharing restarted, open the new link.",
    retry: true,
  },
  unavailable: {
    title: "Unable to Join",
    detail:
      "Check your network and make sure Web Display is on. Open the latest link from PLVS Settings.",
    retry: true,
  },
  full: {
    title: "Viewer Limit Reached",
    detail:
      "All four viewer slots are in use. This page will join automatically when a slot opens.",
    retry: true,
  },
  ended: {
    title: "Sharing Ended",
    detail: "To join again, open a new link or scan the new QR code in PLVS Settings.",
  },
};

export function ConnectionScreen({ status, onRetry }) {
  const { title, detail, retry } = screens[status];
  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 text-center text-[length:var(--ui-font-m)]">
      <div className="m-auto flex w-full max-w-[28em] flex-col items-center gap-3 py-5">
        <img src={mark} alt="" className="size-[clamp(3em,12vmin,5em)]" />
        <div role="status" aria-atomic="true" className="flex flex-col gap-2">
          <h1 className="text-[clamp(1.35em,5vmin,2.25em)] font-semibold leading-tight tracking-tight">
            {title}
          </h1>
          <p className="text-balance leading-normal text-muted-foreground">{detail}</p>
        </div>
        {retry && (
          <Button variant="secondary" className="mt-2" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
      <p className="shrink-0 pb-5 text-[length:var(--ui-font-s)] text-muted-foreground">
        PLVS Web Display · {version}
      </p>
    </main>
  );
}
