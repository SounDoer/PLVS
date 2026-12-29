function sampleForProperty(entry, name, schema) {
  const fixed = {
    afterGeneration: 0,
    afterRevision: entry.id === "app.wait" ? 1 : 0,
    configuration: {},
    decisionSurfaceId: `ui-${"b".repeat(16)}`,
    deviceId: "default",
    document: {},
    expectedGeneration: 1,
    expectedDraftGeneration: 1,
    control: "setting:appearance.interfaceSize",
    durationMs: entry.id === "panel.holdSlow" ? 100 : 600,
    expectedRevision: 0,
    expectedUiGeneration: 0,
    version: "0.27.0",
    kind: entry.family === "editor-draft" ? "theme" : "frequency",
    layout: entry.id === "dock.layout.apply" ? { panels: [] } : {},
    moduleId: "spectrum",
    mixId: "mix-00000000-0000-0000-0000-000000000001",
    name: "Name",
    pack: { app: "PLVS" },
    panelId: "spectrum",
    patch: entry.id === "axis.panel.update" ? { linked: false } : {},
    path: "C:\\audio\\mix.wav",
    paths: ["C:\\audio\\mix.wav"],
    presetId: "preset-1",
    presetIds: ["preset-1"],
    predicate: { kind: "signalPresent" },
    profileId: entry.id === "loudnessProfile.select" ? "off" : "profile-1",
    profileIds: [],
    range: { minHz: 200, maxHz: 5000 },
    recordingId: `rec-${"a".repeat(32)}`,
    sessionId: "file-1",
    sessionIds: ["file-1"],
    section: "appearance",
    surfaceId: `ui-${"a".repeat(16)}`,
    target:
      entry.family === "firmware"
        ? "review"
        : entry.id === "ui.action"
          ? "help:docs"
          : ["ui.scroll", "ui.reveal", "ui.locate", "pointer.move"].includes(entry.id)
            ? "toolbar:presets"
            : { kind: "main" },
    themeId: "custom-1",
    themeIds: [],
    timeoutMs: 100,
  };
  if (Object.hasOwn(fixed, name)) return structuredClone(fixed[name]);
  if (schema.default !== undefined) return structuredClone(schema.default);
  if (schema.enum) return structuredClone(schema.enum[0]);
  if (schema.type === "boolean") return false;
  if (schema.type === "integer" || schema.type === "number") return schema.minimum ?? 0;
  if (schema.type === "array") return [];
  if (schema.type === "object" || schema.schemaRef) return {};
  return "fixture";
}

export function canonicalManifestParams(entry) {
  const params = {};
  for (const name of entry.wireParams.required) {
    params[name] = sampleForProperty(entry, name, entry.wireParams.properties[name]);
  }
  if (entry.dryRun) params.dryRun = true;
  if (entry.id === "app.wait") params.timeoutMs = 100;
  if (entry.id === "measurement.waitUntil") params.timeoutMs = 100;
  if (entry.id === "ui.scroll") params.to = "bottom";
  return params;
}
