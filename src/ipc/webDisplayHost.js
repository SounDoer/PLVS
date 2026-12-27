import { invoke } from "@tauri-apps/api/core";
import { createPublisher } from "../webDisplay/publisher.js";
import { projectConfig } from "../webDisplay/projectView.js";
import { displayLayout } from "../workspace/displayLayout.js";
import { listCustomThemes } from "../theme/customThemesRepo.js";
import { themeRuntime } from "../theme/themeRuntime.js";
import { subscribePanelHoldClear } from "../lib/panelHoldClear.js";
import { subscribePeakChange } from "../lib/levelMeterPeak.js";

export function startWebDisplayHost() {
  return startDisplayPublisher((clients, packet) =>
    invoke("web_display_publish", { clients, packet })
  );
}

// One publisher per audience. No shared packet cursors or client IDs.
export function startDisplayPublisher(send, personal = null) {
  function prepare({ workspace, data, interfaceSize, extent }, prior) {
    const theme = themeRuntime.getSnapshot();
    const deps = [
      workspace,
      interfaceSize,
      theme,
      extent,
      data.panelChromeData,
      data.profile,
      data.frameData.peakLabelContext,
    ];
    if (prior && deps.every((x, i) => prior.deps[i] === x)) return prior;
    const state = displayLayout(workspace, extent);
    const id = data.frameData.resolvedThemeId;
    const next = projectConfig(state, data, { interfaceSize, id, custom: listCustomThemes()[id] });
    if (personal) return { ...next, config: { ...next.config, remote: personal }, deps };
    return { ...next, deps };
  }
  const host = createPublisher(send, prepare);
  const refresh = () => host.update();
  const unsubs = [
    subscribePeakChange(refresh),
    subscribePanelHoldClear(refresh),
    themeRuntime.subscribe((t) => t, refresh),
  ];
  return {
    update: host.update,
    close() {
      for (const unsubscribe of unsubs) unsubscribe();
      host.close();
    },
  };
}
