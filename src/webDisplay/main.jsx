import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { isWebDisplay } from "../ipc/env.js";
import { openWebDisplayConnection, webDisplaySocketUrl } from "../ipc/webDisplayConnection.js";
import { useLayoutEffect } from "react";
import { DisplayWorkspace } from "../workspace/DisplayWorkspace.jsx";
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
let appearance;
function MeasuredWorkspace({ view, onCommit }) {
  useLayoutEffect(onCommit, [view, onCommit]);
  return <DisplayWorkspace {...view} />;
}

function show(view, message, onCommit) {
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
    applyPanelAppearance(id, interfaceSize, custom ? { [id]: custom } : {});
  }
  root.render(
    <SpectrogramRasterContext.Provider value={raster}>
      {onCommit ? (
        <MeasuredWorkspace view={view} onCommit={onCommit} />
      ) : (
        <DisplayWorkspace {...view} />
      )}
    </SpectrogramRasterContext.Provider>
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
  window.addEventListener("pagehide", () => {
    // The page can be cached as soon as this handler returns.
    flushSync(() => connection.suspend());
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    connection.resume();
  });
} else show(null, "Open the link or scan the QR code in PLVS Settings.");
