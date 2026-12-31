import { invoke } from "@tauri-apps/api/core";
import { createPublisher } from "../webDisplay/publisher.js";
import { prepareDisplay } from "../webDisplay/projectView.js";
import { listCustomThemes } from "../theme/customThemesRepo.js";
import { themeRuntime } from "../theme/themeRuntime.js";
import { subscribePanelHoldClear } from "../lib/panelHoldClear.js";
import { subscribePeakChange } from "../lib/levelMeterPeak.js";

export function startWebDisplayHost(session) {
  return startDisplayPublisher((clients, packet) =>
    invoke("web_display_publish", { session, clients, packet })
  );
}

// One publisher per audience. No shared packet cursors or client IDs.
export function startDisplayPublisher(send, personal = null) {
  const host = createPublisher(send, (input, prior) =>
    prepareDisplay(
      input,
      prior,
      themeRuntime.getSnapshot(),
      (id) => listCustomThemes()[id],
      personal
    )
  );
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
