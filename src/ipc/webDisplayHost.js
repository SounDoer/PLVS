import { invoke } from "@tauri-apps/api/core";
import { createPublisher } from "../webDisplay/publisher.js";
import { projectConfig } from "../webDisplay/projectView.js";
import { displayLayout } from "../workspace/displayLayout.js";
import { listCustomThemes } from "../theme/customThemesRepo.js";
import { themeRuntime } from "../theme/themeRuntime.js";
import { subscribePanelHoldClear } from "../lib/panelHoldClear.js";
import { subscribePeakChange } from "../lib/levelMeterPeak.js";

export function startWebDisplayHost() {
  let size;
  const extent = () => document.querySelector('[data-visual-capture-surface="workspace"]');
  function prepare({ workspace, data, interfaceSize }, prior) {
    const theme = themeRuntime.getSnapshot();
    const deps = [
      workspace,
      interfaceSize,
      theme,
      size,
      data.panelChromeData,
      data.profile,
      data.frameData.peakLabelContext,
    ];
    if (prior && deps.every((x, i) => prior.deps[i] === x)) return prior;
    const root = extent();
    const state = displayLayout(workspace, {
      width: root?.clientWidth || window.innerWidth,
      height: root?.clientHeight || window.innerHeight,
      dividerPx:
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-space-1")) *
          parseFloat(getComputedStyle(document.documentElement).fontSize) || 4,
    });
    const id = data.frameData.resolvedThemeId;
    const next = projectConfig(state, data, { interfaceSize, id, custom: listCustomThemes()[id] });
    return { ...next, deps };
  }
  const host = createPublisher(
    (clients, packet) => invoke("web_display_publish", { clients, packet }),
    prepare
  );
  const refresh = () => host.update();
  const unsubs = [
    subscribePeakChange(refresh),
    subscribePanelHoldClear(refresh),
    themeRuntime.subscribe((t) => t, refresh),
  ];
  const observer = new ResizeObserver(() => {
    size = {};
    refresh();
  });
  observer.observe(extent() ?? document.documentElement);
  return {
    update: host.update,
    close() {
      observer.disconnect();
      for (const unsubscribe of unsubs) unsubscribe();
      host.close();
    },
  };
}
