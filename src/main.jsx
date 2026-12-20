import React from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "./ipc/env.js";
import { seedLiveRetention } from "./persistence/index.js";
import { prepareLiveReload } from "./ipc/liveReload.js";
import App from "./App";
import "./index.css";
import { DockEditorApp } from "./dock/accessories/DockEditorApp.jsx";
import { DockImportApp } from "./dock/accessories/DockImportApp.jsx";
import { applyDocumentSurface } from "./dock/accessories/documentSurface.js";
import { DOCK_ACCESSORY_SURFACES } from "./dock/accessoryProtocol.js";
import { migrateDialogueVadEngine } from "./persistence/migrateDialogueVadEngine.js";
import { AppCrashBoundary } from "./components/AppCrashBoundary.jsx";
import { getFrontendRoot, initializeDocumentPresentation } from "./lib/frontendBootstrap.js";

const container = getFrontendRoot();
const surface = applyDocumentSurface(window.location.search);

// Main surface only: the dock accessories are separate webviews over the same storage and have no
// Stats panels to read from. Must run before `createRoot`, since the first workspace write-back
// normalizes the old panel-control key away.
if (!DOCK_ACCESSORY_SURFACES.includes(surface)) {
  migrateDialogueVadEngine();
}
initializeDocumentPresentation();

const root =
  surface === "dock-editor" ? (
    <DockEditorApp />
  ) : surface === "dock-import" ? (
    <DockImportApp />
  ) : (
    <AppCrashBoundary>
      <App />
    </AppCrashBoundary>
  );

function mount() {
  createRoot(container).render(<React.StrictMode>{root}</React.StrictMode>);
}

const navigation = /** @type {PerformanceNavigationTiming} */ (
  performance.getEntriesByType?.("navigation")[0]
);
if (!DOCK_ACCESSORY_SURFACES.includes(surface) && isTauri() && navigation?.type === "reload")
  void prepareLiveReload(seedLiveRetention).then(mount);
else mount();
