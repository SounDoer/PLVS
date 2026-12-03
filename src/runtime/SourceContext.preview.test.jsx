/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { SourceProvider, useSource } from "./SourceContext.jsx";

const data = vi.hoisted(() => ({
  linux: false,
  applications: [],
  devices: [],
  draft: null,
  list: [],
  requestedId: "default",
  defaultOutputReference: null,
  defaultOutputFormatSig: "2:48000",
  select: vi.fn(),
  selectMix: vi.fn(),
  pauseLegacyMigration: vi.fn(),
  refresh: vi.fn(),
  beginRestart: vi.fn(),
  beginSelection: vi.fn(),
}));

vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../lib/platform.js", () => ({
  isWindows: () => !data.linux,
  isMacOS: () => false,
  isLinux: () => data.linux,
}));
vi.mock("../persistence/index.js", () => ({ usesTransactionalPersistence: true }));
vi.mock("../hooks/useSourceMixes.js", () => ({
  useSourceMixes: ({ onSelect }) => {
    data.selectMix.mockImplementation(onSelect);
    return { supported: true, draft: data.draft, list: data.list };
  },
}));
vi.mock("../hooks/useAudioDevices.js", () => ({
  useAudioDevices: ({ beginDeviceRestartForControl }) => {
    data.beginSelection.mockImplementation(beginDeviceRestartForControl);
    return {
      audioDevices: data.devices,
      captureApplications: data.applications,
      captureDeviceId: data.requestedId,
      selectCaptureDevice: data.select,
      setLegacyMigrationPaused: data.pauseLegacyMigration,
      defaultOutputFormatSig: data.defaultOutputFormatSig,
      defaultOutputReference: data.defaultOutputReference,
      defaultOutputLabel: "Speakers",
      refreshCaptureApplications: data.refresh,
      snapshot: { inventoryReady: true },
    };
  },
}));
vi.mock("./MeterRuntimeContext.jsx", () => ({
  useMeterRuntime: () => ({
    sourceMode: "live",
    running: true,
    liveLifecycle: "running",
    beginDeviceRestartForControl: data.beginRestart,
  }),
  useMeterDisplayState: () => ({ clearNotice: vi.fn(), raiseNotice: vi.fn() }),
}));

const sourceId = `app-${"a".repeat(32)}`;
const previewId = "mix-00000000-0000-0000-0000-000000000001";
const newMix = { id: null, previewId, name: "", members: [{ id: sourceId, label: "Player" }] };
const wrapper = ({ children }) => <SourceProvider>{children}</SourceProvider>;

beforeEach(() => {
  data.linux = false;
  data.applications = [];
  data.devices = [];
  data.draft = null;
  data.list = [];
  data.requestedId = "default";
  data.defaultOutputReference = null;
  data.defaultOutputFormatSig = "2:48000";
  data.select.mockReset().mockImplementation(async (requestedId) => ({ requestedId }));
  data.beginRestart.mockReset().mockResolvedValue(undefined);
});

it("previews an unsaved Mix, holds its last valid routing, and restores the original source", () => {
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.captureRuntimeDeviceId).toBe("default");
  data.draft = { ...newMix, format: "5.1", routes: { [sourceId]: { L: "Ls" } } };
  rerender();
  const { captureFormatSignature, mixRouting } = result.current;
  expect(result.current.captureDeviceId).toBe("default");
  expect(result.current.captureRuntimeDeviceId).toBe(previewId);
  expect(result.current.mixPreviewActive).toBe(true);
  expect(mixRouting.routes[sourceId][0]).toEqual([[4, 1]]);

  data.draft = { ...data.draft, format: "stereo" };
  rerender();
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);

  data.draft = null;
  rerender();
  expect(result.current.captureRuntimeDeviceId).toBe("default");
  expect(result.current.mixPreviewActive).toBe(false);
  expect(data.select).not.toHaveBeenCalled();
});

it("pauses legacy Source migration while a Mix draft is open, even without a valid preview", () => {
  data.pauseLegacyMigration.mockClear();
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  data.draft = { ...newMix, members: [] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  expect(data.pauseLegacyMigration).toHaveBeenLastCalledWith(true);

  data.draft = null;
  rerender();
  expect(data.pauseLegacyMigration.mock.calls).toEqual([[false], [true], [false]]);
});

it("discards an unroutable App preview when the default capture layout becomes Stereo", () => {
  data.defaultOutputReference = {
    channelCount: 8,
    referenceRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"],
  };
  data.draft = { ...newMix, format: "follow", routes: { [sourceId]: { L: "Lb" } } };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.mixRouting.applicationChannels).toBe(8);
  expect(result.current.mixRouting.routes[sourceId][0]).toEqual([[4, 1]]);

  data.defaultOutputReference = { channelCount: 2, referenceRoles: ["L", "R"] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  expect(result.current.captureRuntimeDeviceId).toBe("default");
  expect(result.current.mixRouting).toBeUndefined();

  data.draft = { ...data.draft, routes: {} };
  rerender();
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.mixRouting.roles).toEqual(["L", "R"]);
  expect(result.current.mixRouting.routes[sourceId]).toEqual([[[0, 1]], [[1, 1]]]);
});

it("expires Follow Output when the App inventory narrows before the default output refresh", () => {
  const bed = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"];
  data.defaultOutputReference = { referenceRoles: bed };
  data.applications = [{ id: sourceId, captureRoles: bed }];
  data.draft = { ...newMix, format: "follow", routes: { [sourceId]: { L: "Lb" } } };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  data.applications = [{ id: sourceId, captureRoles: ["L", "R"] }];
  rerender();
  expect(result.current.mixPreviewActive).toBe(true);
  data.defaultOutputReference = { referenceRoles: ["L", "R"] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  expect(result.current.captureRuntimeDeviceId).toBe("default");
});

it("keeps the active Mix capture unchanged when its preview is saved", () => {
  const saved = { ...newMix, id: previewId, format: "stereo" };
  data.requestedId = previewId;
  data.list = [saved];
  data.draft = { ...saved, original: saved };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixPreviewActive).toBe(false);
  data.draft = { ...data.draft, format: "5.1" };
  rerender();
  const { captureFormatSignature, mixRouting } = result.current;
  expect(result.current.mixPreviewActive).toBe(true);

  data.list = [{ ...saved, format: "5.1" }];
  data.draft = null;
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);
});

it("previews an inactive saved Mix immediately and returns to the original Source on cancel", async () => {
  const saved = { ...newMix, id: previewId, format: "stereo", name: "Saved Mix" };
  data.list = [saved];
  const { result, rerender } = renderHook(() => useSource(), { wrapper });

  data.draft = { ...saved, original: saved };
  rerender();
  expect(result.current.captureDeviceId).toBe("default");
  expect(result.current.captureRuntimeDeviceId).toBe(saved.id);
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.selectedSource).toEqual({ type: "Mix", label: saved.name });
  expect(data.beginSelection()).toBeNull();
  expect(data.beginRestart).not.toHaveBeenCalled();
  await expect(result.current.onSelectCaptureDevice(sourceId)).resolves.toBe(false);

  data.draft = null;
  rerender();
  expect(result.current.captureRuntimeDeviceId).toBe("default");
  expect(result.current.mixPreviewActive).toBe(false);
  expect(data.select).not.toHaveBeenCalled();
  expect(data.beginSelection()).toBeInstanceOf(Promise);
  expect(data.beginRestart).toHaveBeenCalledOnce();
});

it("keeps the capture plan when saving an inactive Mix preview, including from an unavailable App", async () => {
  const saved = { ...newMix, id: previewId, format: "stereo" };
  data.requestedId = `app-${"b".repeat(32)}`;
  data.list = [saved];
  data.draft = { ...saved, original: saved, format: "5.1" };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  const { captureFormatSignature, mixRouting } = result.current;
  expect(result.current.captureApplicationUnavailable).toBe(false);
  expect(result.current.captureRuntimeDeviceId).toBe(saved.id);

  await data.selectMix(saved.id);
  expect(data.select).toHaveBeenCalledWith(saved.id, { persistBeforePublish: true });
  data.list = [{ ...saved, format: "5.1" }];
  data.requestedId = saved.id;
  data.draft = null;
  rerender();
  expect(result.current.captureRuntimeDeviceId).toBe(saved.id);
  expect(result.current.mixPreviewActive).toBe(false);
  expect(result.current.captureApplicationUnavailable).toBe(false);
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);
});

it("uses the same cached Follow Output layout before and after selecting a saved Mix", () => {
  const saved = { ...newMix, id: previewId, format: "follow", referenceRoles: ["L", "R"] };
  data.list = [saved];
  data.requestedId = saved.id;
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  data.defaultOutputReference = { referenceRoles: surround, channelCount: 6 };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });

  data.requestedId = "default";
  data.defaultOutputReference = null;
  data.draft = { ...saved, original: saved };
  rerender();
  expect(result.current.sourceMixes.routingDraft.referenceRoles).toEqual(surround);
  expect(result.current.mixRouting.roles).toEqual(surround);
  const { captureFormatSignature, mixRouting } = result.current;

  data.list = [{ ...saved, referenceRoles: surround }];
  data.requestedId = saved.id;
  data.draft = null;
  rerender();
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);
});

it("uses a newer Library record instead of the prior draft's cached output roles", () => {
  const stereo = ["L", "R"];
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const original = { ...newMix, id: previewId, format: "follow", referenceRoles: stereo };
  data.defaultOutputReference = { referenceRoles: stereo, channelCount: 2 };
  data.list = [original];
  data.draft = { ...original, original };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(stereo);

  data.draft = null;
  rerender();
  data.defaultOutputReference = null;
  const updated = {
    ...original,
    referenceRoles: surround,
    routes: { [sourceId]: { L: "Ls" } },
  };
  data.list = [updated];
  data.draft = { ...updated, original: updated };
  rerender();
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.mixRouting.roles).toEqual(surround);
  expect(result.current.mixRouting.routes[sourceId][0]).toEqual([[4, 1]]);
});

it("retains a running Mix's observed roles when another Workbench only renames it", () => {
  const stereo = ["L", "R"];
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const saved = { ...newMix, id: previewId, name: "Mix", format: "follow", referenceRoles: stereo };
  data.list = [saved];
  data.requestedId = saved.id;
  data.defaultOutputReference = { referenceRoles: surround };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(surround);
  data.defaultOutputReference = null;
  rerender();
  const { captureFormatSignature, mixRouting } = result.current;

  data.list = [{ ...saved, name: "Renamed elsewhere" }];
  rerender();
  expect(result.current.selectedSource.label).toBe("Renamed elsewhere");
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);
  expect(result.current.mixRouting.roles).toEqual(surround);
});

it("discards an earlier output observation when the Library changes and restores a Mix's routing", () => {
  const stereo = ["L", "R"];
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const saved = { ...newMix, id: previewId, format: "follow", referenceRoles: stereo };
  data.list = [saved];
  data.requestedId = saved.id;
  data.defaultOutputReference = { referenceRoles: surround };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(surround);

  data.requestedId = "default";
  data.defaultOutputReference = null;
  data.list = [{ ...saved, routes: { [sourceId]: { L: "R" } } }];
  rerender();
  const restored = { ...saved };
  data.list = [restored];
  data.draft = { ...restored, original: restored };
  rerender();
  expect(result.current.mixRouting.roles).toEqual(stereo);
});

it("keeps the last valid preview through a missing output observation and an invalid draft", () => {
  const inputs = [{ id: `cap-${"a".repeat(32)}`, label: "Input", channels: [0] }];
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const saved = {
    id: previewId,
    name: "Input Mix",
    format: "follow",
    members: [],
    inputs,
    referenceRoles: ["L", "R"],
  };
  data.list = [saved];
  data.draft = { ...saved, original: saved };
  data.defaultOutputReference = { referenceRoles: surround };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(surround);
  const { captureFormatSignature } = result.current;
  data.defaultOutputReference = null;
  rerender();
  data.draft = { ...data.draft, inputs: [] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
});

it("does not carry a cancelled draft's output observations into the next edit", () => {
  const stereo = ["L", "R"];
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const inputs = [{ id: `cap-${"a".repeat(32)}`, label: "Input", channels: [0] }];
  const output = {
    id: `lb-${"a".repeat(32)}`,
    label: "Speakers",
    roles: stereo,
    referenceRoles: stereo,
  };
  const saved = {
    id: previewId,
    name: "Output Mix",
    format: "follow",
    members: [],
    inputs,
    output,
    referenceRoles: stereo,
  };
  data.list = [saved];
  data.draft = { ...saved, original: saved, output: null };
  data.defaultOutputReference = { referenceRoles: surround };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(surround);

  data.draft = null;
  data.defaultOutputReference = null;
  rerender();
  data.draft = { ...saved, original: saved, output: null };
  rerender();
  expect(result.current.mixRouting.roles).toEqual(stereo);
});

it("keeps the most recent explicit output layout when that device disappears during preview", () => {
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const output = {
    id: `lb-${"a".repeat(32)}`,
    label: "Speakers",
    roles: ["L", "R"],
    referenceRoles: ["L", "R"],
  };
  const saved = {
    id: previewId,
    name: "Output Mix",
    format: "follow",
    members: [],
    output,
    routes: { [output.id]: { L: "Ls" } },
  };
  data.list = [saved];
  data.draft = { ...saved, original: saved };
  data.devices = [
    {
      ...output,
      isSystemOutputMonitor: true,
      mixOutputRoles: surround,
      referenceRoles: surround,
    },
  ];
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(surround);
  const { captureFormatSignature, mixRouting } = result.current;
  data.devices = [];
  rerender();
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);
});

it("remembers the observed Follow Output roles while previewing a fixed-format Mix", () => {
  const surround = ["L", "R", "C", "LFE", "Ls", "Rs"];
  const output = {
    id: `lb-${"a".repeat(32)}`,
    label: "Speakers",
    roles: ["L", "R"],
    referenceRoles: ["L", "R"],
  };
  const saved = { id: previewId, name: "Output Mix", format: "stereo", members: [], output };
  data.list = [saved];
  data.draft = { ...saved, original: saved };
  data.devices = [
    { ...output, isSystemOutputMonitor: true, mixOutputRoles: surround, referenceRoles: surround },
  ];
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixRouting.roles).toEqual(["L", "R"]);
  data.devices = [];
  data.draft = { ...data.draft, format: "follow" };
  rerender();
  expect(result.current.mixRouting.roles).toEqual(surround);
});

it("preserves the current capture when opening, renaming and saving the active Mix", () => {
  const saved = { ...newMix, id: previewId, format: "stereo", name: "Saved Mix" };
  data.requestedId = saved.id;
  data.list = [saved];
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  const { captureFormatSignature, mixRouting } = result.current;
  for (const name of [saved.name, "New name"]) {
    data.draft = { ...saved, original: saved, name };
    rerender();
    expect(result.current.mixPreviewActive).toBe(false);
    expect(result.current.captureRuntimeDeviceId).toBe(saved.id);
    expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
    expect(result.current.mixRouting).toBe(mixRouting);
  }
  data.list = [{ ...saved, name: "New name" }];
  data.draft = null;
  rerender();
  expect(result.current.selectedSource.label).toBe("New name");
  expect(result.current.captureFormatSignature).toBe(captureFormatSignature);
  expect(result.current.mixRouting).toBe(mixRouting);
});

it("ends an invalid Linux preview when the application's verified layout changes", () => {
  data.linux = true;
  data.applications = [
    { id: sourceId, captureRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"] },
  ];
  data.defaultOutputReference = { referenceRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"] };
  data.draft = { ...newMix, format: "follow", routes: { [sourceId]: { L: "Lb" } } };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixPreviewActive).toBe(true);
  data.applications = [{ id: sourceId, captureRoles: ["L", "R"] }];
  data.defaultOutputReference = { referenceRoles: ["L", "R"] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  expect(result.current.captureRuntimeDeviceId).toBe("default");
});

it("ends a Linux preview when Follow Output changes after the App has already narrowed", () => {
  data.linux = true;
  data.applications = [
    { id: sourceId, captureRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"] },
  ];
  data.defaultOutputReference = { referenceRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"] };
  data.draft = { ...newMix, format: "follow", routes: { [sourceId]: { L: "Lb" } } };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixPreviewActive).toBe(true);
  data.applications = [{ id: sourceId, captureRoles: ["L", "R"] }];
  rerender();
  expect(result.current.mixPreviewActive).toBe(true);
  expect(result.current.mixRouting.routes[sourceId]).toHaveLength(2);
  data.defaultOutputReference = { referenceRoles: ["L", "R"] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  expect(result.current.captureRuntimeDeviceId).toBe("default");
});

it("waits for a listed standalone Linux App with no usable layout and recovers on valid roles", () => {
  data.linux = true;
  data.requestedId = sourceId;
  data.applications = [{ id: sourceId, captureRoles: [] }];
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.captureApplicationUnavailable).toBe(true);
  data.applications = [{ id: sourceId, captureRoles: ["L", "R"] }];
  rerender();
  expect(result.current.captureApplicationUnavailable).toBe(false);
});
it("expires a Linux preview when default output refreshes before App inventory", () => {
  data.linux = true;
  data.applications = [
    { id: sourceId, captureRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"] },
  ];
  data.defaultOutputReference = { referenceRoles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"] };
  data.draft = { ...newMix, format: "follow", routes: { [sourceId]: { L: "Lb" } } };
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  expect(result.current.mixPreviewActive).toBe(true);
  data.defaultOutputReference = { referenceRoles: ["L", "R"] };
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
  data.applications = [{ id: sourceId, captureRoles: ["L", "R"] }];
  rerender();
  expect(result.current.mixPreviewActive).toBe(false);
});

it("keeps a Linux App signature independent of unrelated default-output changes", () => {
  data.linux = true;
  data.requestedId = sourceId;
  data.applications = [
    { id: sourceId, label: "Player", processIds: [123], captureRoles: ["L", "R"] },
  ];
  const { result, rerender } = renderHook(() => useSource(), { wrapper });
  const signature = result.current.captureFormatSignature;
  data.defaultOutputFormatSig = "8:96000|another-output";
  rerender();
  expect(result.current.captureFormatSignature).toBe(signature);
  data.applications = [{ ...data.applications[0], captureRoles: ["M"] }];
  rerender();
  expect(result.current.captureFormatSignature).not.toBe(signature);
});
