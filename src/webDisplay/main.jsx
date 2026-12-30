import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { isWebDisplay } from "../ipc/env.js";
import { openWebDisplayConnection, webDisplaySocketUrl } from "../ipc/webDisplayConnection.js";
import { useLayoutEffect } from "react";
import { WebWorkspace } from "./WebWorkspace.jsx";
import { ConnectionScreen } from "./ConnectionScreen.jsx";
import {
  applyPanelAppearance,
  initializePanelDocument,
} from "../preferences/applyDocumentTheme.js";
import { SpectrogramRasterContext } from "../hooks/useSpectrogramCanvas.js";
import { createSpectrogramRaster } from "./spectrogramRaster.js";
import "../index.css";

if (!isWebDisplay()) throw Error("Expected a Web Display build.");
const root = createRoot(document.getElementById("root"));
const raster = createSpectrogramRaster(import.meta.env.PLVS_SPECTROGRAM_KERNEL);
let appearance, connection, memory;
function MeasuredWorkspace({ view, onCommit, memory }) {
  useLayoutEffect(() => {
    onCommit?.();
  }, [view, onCommit]);
  return <WebWorkspace view={view} memory={memory} />;
}

function show(view, status, onCommit) {
  if (!view) {
    root.render(<ConnectionScreen status={status} onRetry={() => connection?.retry()} />);
    return;
  }
  if (view.appearance !== appearance) {
    appearance = view.appearance;
    const { id, custom, interfaceSize } = appearance;
    applyPanelAppearance(id, interfaceSize, custom ? { [id]: custom } : {});
  }
  root.render(
    <SpectrogramRasterContext.Provider value={raster}>
      <MeasuredWorkspace view={view} memory={memory} onCommit={onCommit} />
    </SpectrogramRasterContext.Provider>
  );
}
function join() {
  connection?.close();
  connection = null;
  appearance = null;
  // Remember only local choices while reconnecting to this invitation.
  memory = { tabs: new Map(), enlarged: null };
  initializePanelDocument("plvs-dark", "default");
  const invitation = window.location.hash.slice(1);
  const local =
    window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
  if (!/^[a-f0-9]{32}$/.test(invitation) && !(local && !invitation)) {
    show(null, "invalid");
    return;
  }
  show(null, "connecting");
  connection = openWebDisplayConnection(webDisplaySocketUrl(window.location), {
    show,
    invitation,
  });
}
join();
window.addEventListener("hashchange", join);
window.addEventListener("pagehide", () => {
  // The page can be cached as soon as this handler returns.
  flushSync(() => connection?.suspend());
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) connection?.resume();
});
