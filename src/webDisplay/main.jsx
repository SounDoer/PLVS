import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { isWebDisplay } from "../ipc/env.js";
import { openWebDisplayConnection, webDisplaySocketUrl } from "../ipc/webDisplayConnection.js";
import { startWebDisplayStats } from "../ipc/webDisplayStats.js";
import { DisplayWorkspace } from "../workspace/DisplayWorkspace.jsx";
import {
  applyLayoutToDocument,
  applyThemeToDocument,
  initializePanelDocument,
} from "../preferences/applyDocumentTheme.js";
import { resolveInterfacePreferences, UI_PREFERENCES } from "../preferences/data.js";
import { SHELL_PAGE, SHELL_INNER } from "../lib/shellLayout.js";
import "../index.css";

if (!isWebDisplay()) throw Error("Expected a Web Display build.");
const root = createRoot(document.getElementById("root"));
let appearance;
function show(view, message) {
  if (!view) {
    root.render(
      <p role="status" className="m-8 text-foreground">
        {message}
      </p>
    );
    return;
  }
  if (view.appearance !== appearance) {
    appearance = view.appearance;
    const { id, custom, interfaceSize } = appearance;
    applyLayoutToDocument(resolveInterfacePreferences(UI_PREFERENCES, interfaceSize));
    applyThemeToDocument(id, custom ? { [id]: custom } : {});
  }
  root.render(
    <div className={SHELL_PAGE}>
      <div className={SHELL_INNER}>
        <DisplayWorkspace {...view} />
      </div>
    </div>
  );
}
initializePanelDocument("plvs-dark", "default");
show(null, "Connecting to PLVS…");
const invitation = window.location.hash.slice(1);
const local = window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
if (/^[a-f0-9]{32}$/.test(invitation) || (local && !invitation)) {
  const connection = openWebDisplayConnection(webDisplaySocketUrl(window.location), {
    show,
    invitation,
  });
  let stopStats = invitation ? null : startWebDisplayStats(connection);
  window.addEventListener("pagehide", () => {
    stopStats?.();
    // The page can be cached as soon as this handler returns.
    flushSync(() => connection.suspend());
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    connection.resume();
    if (!invitation) stopStats = startWebDisplayStats(connection);
  });
} else show(null, "Open the link or scan the QR code in PLVS Settings.");
