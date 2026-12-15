// Resolve the current wire slot at the time of the gesture. Tabs can reuse a slot.
export function clearDeviceHold(panelId, slots, stereoMap, spectrum, polar, sendPanelData) {
  const slot = slots.find((panel) => panel.panelId === panelId);
  if (slot?.moduleId === "stereo-map") stereoMap.delete(slot.id);
  else if (slot?.moduleId === "spectrum") spectrum.drop(slot.id);
  else if (slot?.moduleId === "vectorscope") polar.clearHold(slot.id);
  else return;
  // A stopped source may never send another frame. Bypass the normal pacing once.
  sendPanelData({ immediately: true });
}
