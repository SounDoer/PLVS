import React from "react";
import { createRoot } from "react-dom/client";
import App from "../App";
import "../index.css";
import { AppCrashBoundary } from "../components/AppCrashBoundary.jsx";
import { getFrontendRoot, initializeDocumentPresentation } from "../lib/frontendBootstrap.js";
import { isRemoteDisplay } from "../ipc/env.js";

// Entry of the Remote Display build (`vite.remote-display.config.js`). The app is the desktop
// React app; frames arrive from the desktop over `/ws` (see `src/ipc/remoteDisplayFrames.js`).
// Unlike `src/main.jsx` it runs no persistence migration: the page does not own Workspace data.
if (!isRemoteDisplay()) {
  throw new Error("The Remote Display entry was built without VITE_PLVS_REMOTE_DISPLAY=1.");
}

const container = getFrontendRoot();
initializeDocumentPresentation(null);

createRoot(container).render(
  <React.StrictMode>
    <AppCrashBoundary>
      <App />
    </AppCrashBoundary>
  </React.StrictMode>
);
