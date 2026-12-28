export const QUICK_TOUR_STEPS = Object.freeze([
  {
    target: "transport",
    title: "Start Monitoring",
    body: "Play some audio, then click Start to watch the meters respond. Automatic follows your default system output.",
  },
  {
    target: "sources",
    title: "Choose Your Source",
    body: "Monitor a system output, an input device, or a supported application.",
  },
  {
    target: "profile",
    title: "Set Your Loudness Profile",
    body: "A Loudness Profile sets the reference line and the rules that flag readings. PLVS Default is a starting point. Choose or edit a profile to match your delivery requirements.",
  },
  {
    target: "history",
    title: "Explore Your History",
    body: "Click or drag on a history chart to inspect a moment across all meters.",
  },
  {
    target: "clear",
    title: "Pause or Start Fresh",
    body: "Stop pauses measurement. Start normally resumes it if the source and format stay the same. Clear resets the readings and history for a fresh measurement.",
  },
  {
    target: "panel-settings",
    title: "Customize a Panel",
    body: "Open Panel Settings to adjust analysis and display options. Hover over the ? button in a panel header to see its mouse and keyboard controls.",
  },
  {
    target: "modules",
    title: "Arrange Your Workspace",
    body: "Add, rename, or remove panels here. You can add the same meter twice. Drag a panel by its title to move it, or drop it on another title to create a tab.",
  },
  {
    target: "views",
    title: "Adjust Your View",
    body: "Keep PLVS on top, hide controls or panel headers, and adjust window transparency.",
  },
  {
    target: "presets",
    title: "Save a Preset",
    body: "Enter a name and choose Add Preset to save your layout and settings. Switch between Presets for different tasks, such as mixing and mastering.",
  },
  {
    target: "settings",
    title: "Explore Settings",
    body: "Adjust History Length, manage Live Dialogue Detection, or connect another display. To replay this guide, choose Quick Tour at the bottom of Settings.",
  },
]);

export function tourStepContent(
  step,
  {
    running,
    snapshot,
    hasHistory,
    historyOff,
    dockSupported,
    applicationsSupported,
    mixesSupported,
  }
) {
  const content = { ...QUICK_TOUR_STEPS[step] };
  switch (content.target) {
    case "transport":
      if (snapshot) {
        content.body = "You're viewing a Snapshot. Return to Live to access Start or Stop.";
      } else if (running) {
        content.body =
          "Metering is running. All panels follow the same source. Click Stop to pause measurement.";
      }
      break;
    case "sources":
      if (!applicationsSupported) content.body = "Monitor a system output or an input device.";
      if (mixesSupported) content.body += " Use Add Mix to combine sources.";
      content.body += " Expand Channels to check the channel layout.";
      break;
    case "history":
      if (snapshot) {
        content.target = "transport";
        content.title = "Return to Live";
        content.body =
          "Drag along a history chart to explore your Snapshot. Click Live to return to the latest readings.";
      } else if (historyOff) {
        content.target = "settings";
        content.body =
          "History Length is Off. Choosing a duration in Settings clears the current Live measurement and lets you review future readings. You can continue without changing it.";
      } else if (!hasHistory) {
        content.body =
          "Once readings appear, click or drag on a history chart to inspect a Snapshot across all meters. You can continue now.";
      } else {
        content.body += running
          ? " Capture continues while you explore a Snapshot."
          : " You can explore a Snapshot even while measurement is stopped.";
      }
      break;
    case "views":
      if (dockSupported) content.body += " Use Dock for a slim meter strip at the screen edge.";
      break;
  }
  return content;
}

/** Keep a card in the viewport, preferring a side that does not cover its target. CSS px only. */
export function positionTourCard(target, card, viewport) {
  const gap = 12;
  const margin = 8;
  const clamp = (value, max) => Math.max(margin, Math.min(value, max - margin));
  if (!target)
    return {
      left: clamp(viewport.width - card.width - margin, viewport.width - card.width),
      top: margin,
    };
  const candidates = [
    { left: target.left, top: target.bottom + gap },
    { left: target.left, top: target.top - card.height - gap },
    { left: target.right + gap, top: target.top },
    { left: target.left - card.width - gap, top: target.top },
  ].map((point) => ({
    left: clamp(point.left, viewport.width - card.width),
    top: clamp(point.top, viewport.height - card.height),
  }));
  const overlap = ({ left, top }) =>
    Math.max(0, Math.min(left + card.width, target.right) - Math.max(left, target.left)) *
    Math.max(0, Math.min(top + card.height, target.bottom) - Math.max(top, target.top));
  return candidates.reduce((best, point) => (overlap(point) < overlap(best) ? point : best));
}
