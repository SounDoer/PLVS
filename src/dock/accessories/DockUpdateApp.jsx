import { useEffect, useLayoutEffect, useRef } from "react";
import { useAccessoryClient } from "./useAccessoryClient.js";
import {
  UpdateDetailsContent,
  UpdateDetailsHeader,
} from "../../components/UpdateDetailsContent.jsx";
import { UpdateSetupContent } from "../../components/UpdatePreferencesControls.jsx";

export function DockUpdateApp() {
  const { payload, action } = useAccessoryClient("dock-update");
  const key = payload?.key;
  const rootRef = useRef(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!key || !root) return;
    let lastHeight = 0;
    const measure = () => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height > 0 && height !== lastHeight) {
        lastHeight = height;
        void action("update-resize", { key, height });
      }
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    return () => observer?.disconnect();
  }, [action, key]);
  useEffect(() => {
    if (key)
      void action("update-ready", { key, ...(payload.reviewId && { reviewId: payload.reviewId }) });
  }, [action, key, payload?.reviewId]);
  useEffect(() => {
    const escape = (event) => {
      if (event.key === "Escape" && payload?.kind === "details" && !payload?.busy) {
        void action("update-dismiss", { key });
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [action, key, payload?.busy, payload?.kind]);
  if (!payload?.key) return null;
  const send = (type, extra = {}) => void action(type, { key, ...extra });
  return (
    <div
      className="max-h-screen overflow-y-auto"
      data-ui-target={payload.kind === "setup" ? undefined : "scroll:dock-update"}
      data-update-dialog=""
    >
      <main
        ref={rootRef}
        className="flex max-h-[var(--ui-height-cap)] flex-col overflow-y-auto rounded-md border border-border bg-card px-3 py-2 text-[length:var(--ui-font-m)] text-foreground"
        data-dock-update
      >
        {payload.kind === "setup" ? (
          <h1 className="flex min-h-[var(--ui-height-s)] shrink-0 items-center font-semibold">
            Welcome to PLVS
          </h1>
        ) : (
          <UpdateDetailsHeader
            accessory
            firmware={payload.firmware}
            targetVersion={payload.targetVersion}
            currentVersion={payload.currentVersion}
            releaseNotes={payload.releaseNotes}
          />
        )}
        {payload.kind === "setup" ? (
          <UpdateSetupContent
            scrollTarget="scroll:dock-update"
            preferences={payload.preferences}
            appearance={payload.appearance}
            interfaceSize={payload.interfaceSize}
            askToSendCrashReports={payload.askToSendCrashReports}
            onAppearanceChange={(value) => send("welcome-appearance-change", { value })}
            onInterfaceSizeChange={(value) => send("welcome-interface-size-change", { value })}
            onCrashReportChange={(value) => send("welcome-crash-report-change", { value })}
            installationUnavailableReason={payload.installationUnavailableReason}
            installationSupported={payload.installationSupported}
            busy={payload.busy}
            error={payload.error}
            onChange={(patch) => send("update-preferences-change", { patch })}
            onSave={() => send("update-preferences-save")}
          />
        ) : (
          <UpdateDetailsContent
            accessory
            firmware={payload.firmware}
            releaseNotes={payload.releaseNotes}
            targetVersion={payload.targetVersion}
            manualDownloadUrl={payload.manualDownloadUrl}
            ready={payload.ready}
            installationSupported={payload.installationSupported}
            installStatus={payload.installStatus}
            downloading={payload.downloading}
            downloadProgress={payload.downloadProgress}
            error={payload.error}
            onConfirm={() => send("update-confirm", { targetId: payload.targetId })}
            onRestart={() => send("update-confirm", { targetId: payload.targetId })}
            onCancel={() => send("update-dismiss")}
            openExternalUrl={(url) => send("update-link", { url })}
          />
        )}
      </main>
    </div>
  );
}
