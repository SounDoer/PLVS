import { isRemoteDisplay } from "../ipc/env.js";
import {
  openRemoteDisplayConnection,
  remoteDisplaySocketUrl,
  setRemoteDisplayConnection,
} from "../ipc/remoteDisplayConnection.js";
import { startRemoteDisplayStats } from "../ipc/remoteDisplayStats.js";

// Entry of the Remote Display build (`vite.remote-display.config.js`). The app is the desktop
// React app. Persistence reads its boot state synchronously when its module loads, so the page
// first waits for PLVS's `snapshot`, installs it where the desktop's injected boot state lives,
// and only then loads the app. Unlike `src/main.jsx` it runs no persistence migration: the page
// does not own Workspace data.
if (!isRemoteDisplay()) {
  throw new Error("The Remote Display entry was built without VITE_PLVS_REMOTE_DISPLAY=1.");
}

function showStartupFailure(message) {
  const root = document.getElementById("root") ?? document.body;
  const text = document.createElement("p");
  text.textContent = message;
  text.style.cssText = "margin:2rem;font:14px system-ui,sans-serif;color:#ccc";
  root.replaceChildren(text);
}

async function start() {
  const connection = openRemoteDisplayConnection(remoteDisplaySocketUrl(window.location));
  const state = await connection.snapshot;
  // The page never coordinates Workbenches and never drives a hardware display.
  window.__PLVS_INITIAL_STATE__ = {
    ...state,
    isCoordinator: false,
    hardwareDisplayAvailable: false,
  };
  setRemoteDisplayConnection(connection);
  startRemoteDisplayStats(connection);

  const [{ default: React }, { createRoot }, { default: App }, { AppCrashBoundary }, bootstrap] =
    await Promise.all([
      import("react"),
      import("react-dom/client"),
      import("../App"),
      import("../components/AppCrashBoundary.jsx"),
      import("../lib/frontendBootstrap.js"),
      import("../index.css"),
    ]);
  const container = bootstrap.getFrontendRoot();
  bootstrap.initializeDocumentPresentation();
  createRoot(container).render(
    <React.StrictMode>
      <AppCrashBoundary>
        <App />
      </AppCrashBoundary>
    </React.StrictMode>
  );
}

start().catch((error) => {
  console.error(error);
  showStartupFailure(
    "Remote Display could not reach PLVS. Check that PLVS is running, then reload."
  );
});
