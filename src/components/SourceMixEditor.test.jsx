/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { BlockingEditorsProvider, useBlockingEditors } from "../hooks/BlockingEditorsContext.jsx";
import { useSourceMixes } from "../hooks/useSourceMixes.js";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";
import { SCENE_OPERATIONS } from "../lib/sceneOperations.js";
import { isLinux, isWindows } from "../lib/platform.js";
import { sourceMixesStore } from "../persistence/index.js";
import { SourceMixEditor } from "./SourceMixEditor.jsx";
import {
  EditorDraftProvider,
  useEditorDraftRegistry,
} from "../agentControl/EditorDraftContext.jsx";
import { planEditorDraftPatch } from "../agentControl/editorDraftControl.js";

vi.mock("../lib/platform.js", async (importOriginal) => ({
  ...(await importOriginal()),
  isWindows: vi.fn(),
  isLinux: vi.fn(),
}));

vi.mock("../persistence/index.js", () => ({
  sourceMixesStore: { read: vi.fn(), persist: vi.fn(), subscribe: vi.fn(() => () => {}) },
}));

const applications = [
  { id: `app-${"1".repeat(32)}`, label: "Player" },
  { id: `app-${"2".repeat(32)}`, label: "DAW" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isWindows).mockReturnValue(false);
  vi.mocked(isLinux).mockReturnValue(false);
  vi.mocked(sourceMixesStore.read).mockReturnValue({ list: [] });
  vi.mocked(sourceMixesStore.persist).mockResolvedValue(undefined);
});

function mountEditor(
  onSelect = vi.fn(),
  inputs = [],
  outputs = [],
  defaultOutputReference = undefined,
  availableApplications = isWindows()
    ? applications
    : applications.map((application) => ({ ...application, captureRoles: ["L", "R"] }))
) {
  let registry;
  let navigation;
  let draftControl;
  function Harness() {
    const owner = useSourceMixes({
      supported: true,
      inputs,
      outputs,
      applications: availableApplications,
      onSelect,
      onError: vi.fn(),
    });
    registry = useBlockingEditors();
    navigation = useUiNavigation();
    draftControl = useEditorDraftRegistry();
    return owner.draft ? (
      <SourceMixEditor
        owner={owner}
        applications={availableApplications}
        inputs={inputs}
        outputs={outputs}
        defaultOutputReference={defaultOutputReference}
      />
    ) : (
      <button onClick={() => owner.open(owner.list[0])}>Add Mix</button>
    );
  }
  render(
    <BlockingEditorsProvider>
      <UiNavigationProvider getRevision={() => 3}>
        <EditorDraftProvider>
          <Harness />
        </EditorDraftProvider>
      </UiNavigationProvider>
    </BlockingEditorsProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Add Mix" }));
  return { onSelect, scene: () => registry, ui: () => navigation, drafts: () => draftControl };
}

const missing = { id: "cap-" + "9".repeat(32), label: "Old Interface", channels: [0, 3] };
const savedMix = {
  id: "mix-10000000-0000-4000-8000-000000000000",
  name: "Studio",
  members: [],
  inputs: [missing],
  format: "5.1",
  routes: { [missing.id]: { 0: "Ls", 3: "off" } },
};

it("replaces a missing input explicitly, keeps channel numbers and Off, and only writes on Save", async () => {
  vi.mocked(sourceMixesStore.read).mockReturnValue({ list: [savedMix] });
  const next = { id: "cap-" + "8".repeat(32), label: "Interface", channels: 4 };
  const small = { id: "cap-" + "7".repeat(32), label: "Stereo", channels: 2 };
  const { ui, drafts } = mountEditor(vi.fn(), [next, small]);
  const { surfaceId } = ui().inspectUi().surfaces[0];
  const before = drafts().inspect("mix", surfaceId);
  const patch = (replacementId) =>
    planEditorDraftPatch(
      "mix",
      before.document,
      { operations: [{ op: "replaceSource", sourceId: missing.id, replacementId }] },
      before.inventory
    );
  expect(patch(small.id).issues.length).toBeGreaterThan(0);
  const valid = patch(next.id);
  expect(valid.issues).toEqual([]);
  const trigger = screen.getByRole("combobox", { name: "replace Old Interface" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(
    screen.getByRole("option", { name: "Stereo · Needs Channel 4" }).getAttribute("aria-disabled")
  ).toBe("true");
  fireEvent.click(screen.getByRole("option", { name: "Interface" }));
  expect(drafts().inspect("mix", surfaceId).document).toEqual(valid.document);
  expect(screen.getByRole("combobox", { name: "route for Channel 4" }).textContent).toBe("Off");
  expect(sourceMixesStore.persist).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  });
  const saved = vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0];
  expect(saved.inputs).toEqual([{ ...next, channels: [0, 3] }]);
  expect(saved.routes).toEqual({ [next.id]: { 0: "Ls", 3: "off" } });
  expect(savedMix.routes[missing.id]).toEqual({ 0: "Ls", 3: "off" });
});

it("cancels replacement of an unavailable application without overwriting a selected member", () => {
  const old = { id: "app-" + "a".repeat(32), label: "Old Player" };
  vi.mocked(sourceMixesStore.read).mockReturnValue({
    list: [{ ...savedMix, members: [old, applications[1]], routes: { [old.id]: { L: "R" } } }],
  });
  const { ui, drafts } = mountEditor();
  const { surfaceId } = ui().inspectUi().surfaces[0];
  const trigger = screen.getByRole("combobox", { name: "replace Old Player" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(screen.queryByRole("option", { name: "DAW" })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "Player" }));
  expect(drafts().inspect("mix", surfaceId).document.routes).toEqual({
    [applications[0].id]: { L: "R" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(sourceMixesStore.persist).not.toHaveBeenCalled();
});

it("excludes invalid Linux application layouts from both replacement paths", () => {
  vi.mocked(isLinux).mockReturnValue(true);
  const old = { id: "app-" + "a".repeat(32), label: "Old Player" };
  const invalid = [
    { ...applications[0], captureRoles: [] },
    { ...applications[1], captureRoles: ["L", "L"] },
  ];
  const next = { id: "app-" + "b".repeat(32), label: "Next", captureRoles: ["L", "R"] };
  const routes = { [old.id]: { L: "off" } };
  vi.mocked(sourceMixesStore.read).mockReturnValue({
    list: [{ ...savedMix, members: [old], routes }],
  });
  const { ui, drafts } = mountEditor(vi.fn(), [], [], undefined, [...invalid, next]);
  const { surfaceId } = ui().inspectUi().surfaces[0];
  const before = drafts().inspect("mix", surfaceId);
  const patch = (replacementId) =>
    planEditorDraftPatch(
      "mix",
      before.document,
      {
        operations: [{ op: "replaceSource", sourceId: old.id, replacementId }],
      },
      before.inventory
    );
  fireEvent.keyDown(screen.getByRole("combobox", { name: "replace Old Player" }), {
    key: "ArrowDown",
  });
  for (const app of invalid) {
    expect(screen.queryByRole("option", { name: app.label })).toBeNull();
    expect(patch(app.id).issues.length).toBeGreaterThan(0);
  }
  expect(drafts().inspect("mix", surfaceId).document.routes).toEqual(routes);
  fireEvent.click(screen.getByRole("option", { name: "Next" }));
  expect(drafts().inspect("mix", surfaceId).document.routes).toEqual({ [next.id]: { L: "off" } });
  expect(patch(next.id).issues).toEqual([]);
  expect(sourceMixesStore.persist).not.toHaveBeenCalled();
});

it("keeps output overrides on a compatible replacement", () => {
  const old = { id: "lb-" + "a".repeat(32), label: "Old Speakers", roles: ["L", "R", "C"] };
  const next = { id: "lb-" + "b".repeat(32), label: "Speakers", mixOutputRoles: ["L", "R", "C"] };
  vi.mocked(sourceMixesStore.read).mockReturnValue({
    list: [{ ...savedMix, output: old, routes: { [old.id]: { C: "off" } } }],
  });
  const narrow = { id: "lb-" + "c".repeat(32), label: "Headphones", mixStereoOutput: true };
  const { ui, drafts } = mountEditor(vi.fn(), [], [next, narrow]);
  const { surfaceId } = ui().inspectUi().surfaces[0];
  fireEvent.keyDown(screen.getByRole("combobox", { name: "replace Old Speakers" }), {
    key: "ArrowDown",
  });
  expect(
    screen.getByRole("option", { name: "Headphones · Missing C" }).getAttribute("aria-disabled")
  ).toBe("true");
  fireEvent.click(screen.getByRole("option", { name: "Speakers" }));
  const { document } = drafts().inspect("mix", surfaceId);
  expect(document.output.id).toBe(next.id);
  expect(document.routes).toEqual({ [next.id]: { C: "off" } });
});

it("patches a complete named Mix with single destinations atomically and saves through the editor", async () => {
  const input = { id: `cap-${"3".repeat(32)}`, label: "Microphone", channels: 2 };
  const { ui, drafts, onSelect } = mountEditor(vi.fn(), [input]);
  const { surfaceId } = ui().inspectUi().surfaces[0];
  const before = drafts().inspect("mix", surfaceId);
  const operations = [
    { op: "setName", name: "My Mix" },
    { op: "setRoute", sourceId: input.id, lane: "0", destination: "Ls" },
    { op: "setFormat", format: "5.1" },
    { op: "setInputChannels", sourceId: input.id, channels: [0] },
  ];
  const invalid = planEditorDraftPatch(
    "mix",
    before.document,
    {
      operations: [
        ...operations,
        { op: "setRoute", sourceId: input.id, lane: "1", destination: "off" },
      ],
    },
    before.inventory
  );
  expect(invalid.changed).toBe(false);
  expect(invalid.document).toBe(before.document);
  for (const removedField of [
    { destinations: [{ role: "L", gainDb: -2 }] },
    { destination: ["L", "R"] },
    { destination: "L", gainDb: -2 },
  ]) {
    const removed = planEditorDraftPatch(
      "mix",
      before.document,
      {
        operations: [
          operations[2],
          operations[3],
          { op: "setRoute", sourceId: input.id, lane: "0", ...removedField },
        ],
      },
      before.inventory
    );
    expect(removed.issues).not.toHaveLength(0);
    expect(removed.document).toBe(before.document);
  }

  const patch = planEditorDraftPatch("mix", before.document, { operations }, before.inventory);
  expect(patch.issues).toEqual([]);
  act(() => drafts().commit("mix", surfaceId, patch.document));
  const after = drafts().inspect("mix", surfaceId);
  expect(after.draftGeneration).toBeGreaterThan(before.draftGeneration);
  expect(after.dirty).toBe(true);
  expect(after.document).toMatchObject({
    name: "My Mix",
    format: "5.1",
    routes: { [input.id]: { 0: "Ls" } },
  });
  expect(sourceMixesStore.persist).not.toHaveBeenCalled();
  expect(() => drafts().save("mix", surfaceId, before.draftGeneration)).toThrow(
    "draftGenerationConflict"
  );
  await act(async () => {
    const saved = await drafts().save("mix", surfaceId, after.draftGeneration);
    expect(onSelect).toHaveBeenCalledWith(saved.savedId);
  });
  expect(sourceMixesStore.persist).toHaveBeenCalledOnce();
  expect(ui().inspectUi().surfaces).toHaveLength(0);
});

it("exposes edit choices with generation checks and keeps the draft name out of inspection", async () => {
  const { ui } = mountEditor();
  expect(
    within(screen.getByRole("dialog", { name: "mix editor" }))
      .getAllByRole("button", { name: /^(Output|Input|Applications)$/ })
      .map((button) => button.textContent.trim())
  ).toEqual(["Output", "Input", "Applications"]);
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  const initial = ui().inspectUi();
  const editor = initial.surfaces.find(({ kind }) => kind === "sourceMixEditor");
  expect(editor.target).toEqual({ intent: "create" });
  expect(editor.choices.find(({ id }) => id === "save").disabled).toBe(true);
  const decide = (choice, generation) =>
    ui().decideSurface({
      surfaceId: editor.surfaceId,
      choice,
      expectedRevision: 3,
      expectedUiGeneration: generation,
    });
  await act(async () => {
    await decide(`toggle:${applications[0].id}`, initial.uiGeneration);
  });
  await expect(decide(`toggle:${applications[1].id}`, initial.uiGeneration)).rejects.toMatchObject({
    reason: "uiGenerationConflict",
  });
  await act(async () => {
    await decide(`toggle:${applications[1].id}`, ui().inspectUi().uiGeneration);
  });
  expect(
    ui()
      .inspectUi()
      .surfaces[0].choices.find(({ id }) => id === "save").disabled
  ).toBeUndefined();
  expect(sourceMixesStore.persist).not.toHaveBeenCalled();
  await act(async () => {
    await decide("cancel", ui().inspectUi().uiGeneration);
  });
  expect(ui().inspectUi().surfaces).toHaveLength(0);
});

it("keeps checked channels from two input devices and saves them with an application", async () => {
  const cable = { id: `cap-${"3".repeat(32)}`, label: "Cable", channels: 2 };
  const mic = { id: `cap-${"4".repeat(32)}`, label: "Microphone", channels: 1 };
  const { ui } = mountEditor(vi.fn(), [mic, cable]);
  const decide = async (choice) => {
    const state = ui().inspectUi();
    await act(async () => {
      await ui().decideSurface({
        surfaceId: state.surfaces[0].surfaceId,
        choice,
        expectedRevision: 3,
        expectedUiGeneration: state.uiGeneration,
      });
    });
  };
  await decide("group:input");
  await decide(`input:${mic.id}`);
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  await decide("input-toggle:0");
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
  await decide(`input:${cable.id}`);
  expect(screen.getByRole("button", { name: "Microphone 1 Selected" })).toHaveProperty(
    "type",
    "button"
  );
  expect(screen.getByRole("checkbox", { name: "Channel 1" })).toHaveProperty("checked", false);
  await decide("input-toggle:1");
  expect(screen.getByRole("button", { name: "Microphone 1 Selected" })).toHaveProperty(
    "type",
    "button"
  );
  await decide("group:applications");
  await decide(`toggle:${applications[0].id}`);
  await decide("save");
  expect(vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0]).toMatchObject({
    members: [applications[0]],
    inputs: [
      { id: mic.id, channels: [0] },
      { id: cable.id, label: cable.label, channels: [1] },
    ],
  });
});

it("blocks scene mutation from an open draft and discards it on Cancel", () => {
  const { onSelect, scene } = mountEditor();
  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Player" }));
  const mutateScene = vi.fn();
  expect(() => {
    scene().assertSceneOperationAllowed(SCENE_OPERATIONS.presetApply);
    mutateScene();
  }).toThrow();
  expect(mutateScene).not.toHaveBeenCalled();
  expect(sourceMixesStore.persist).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(scene().activeBlockingEditors).toEqual([]);
  expect(onSelect).not.toHaveBeenCalled();
});

it("saves a single application and selects the named Mix after persistence", async () => {
  let finishSave;
  vi.mocked(sourceMixesStore.persist).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      })
  );
  const { onSelect } = mountEditor();
  const save = screen.getByRole("button", { name: "Save" });
  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Player" }));
  expect(save).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "rename mix" }));
  fireEvent.change(screen.getByRole("textbox", { name: "mix name" }), {
    target: { value: "My Mix" },
  });
  fireEvent.click(save);
  expect(onSelect).not.toHaveBeenCalled();
  const mix = vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0];
  expect(mix).toMatchObject({ name: "My Mix", members: [applications[0]] });
  expect(mix.input).toBeUndefined();
  await act(async () => finishSave());
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith(mix.id));
});

it.each([{ channels: [0] }, { channels: [0, 2] }])(
  "saves only the checked input channels without an application ($channels)",
  async ({ channels }) => {
    const input = { id: `cap-${"3".repeat(32)}`, label: "Interface", channels: 3 };
    const { ui } = mountEditor(vi.fn(), [input]);
    const decide = async (choice) => {
      const state = ui().inspectUi();
      await act(async () => {
        await ui().decideSurface({
          surfaceId: state.surfaces[0].surfaceId,
          choice,
          expectedRevision: 3,
          expectedUiGeneration: state.uiGeneration,
        });
      });
    };
    await decide("group:input");
    await decide(`input:${input.id}`);
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    for (const channel of channels) await decide(`input-toggle:${channel}`);
    await decide("save");
    expect(vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0]).toMatchObject({
      members: [],
      inputs: [{ id: input.id, channels }],
    });
  }
);

it("retains selections on conflict and saves a stereo output with input channels", async () => {
  const input = { id: `cap-${"3".repeat(32)}`, label: "Interface", channels: 2 };
  const output = { id: `lb-${"4".repeat(32)}`, label: "Speakers", mixStereoOutput: true };
  const surround = { id: `lb-${"5".repeat(32)}`, label: "Surround" };
  const { ui } = mountEditor(vi.fn(), [input], [output, surround]);
  const decide = async (choice) => {
    const state = ui().inspectUi();
    await act(async () => {
      await ui().decideSurface({
        surfaceId: state.surfaces[0].surfaceId,
        choice,
        expectedRevision: 3,
        expectedUiGeneration: state.uiGeneration,
      });
    });
  };

  await decide("group:applications");
  await decide(`toggle:${applications[0].id}`);
  await decide("group:output");
  await decide(`output:${output.id}`);
  expect(screen.queryByRole("checkbox", { name: "Surround" })).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Player" })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "Speakers" })).toHaveProperty("checked", true);
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("status").textContent).toContain("Deselect applications");
  await decide(`toggle:${applications[0].id}`);
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);

  await decide("group:input");
  await decide(`input:${input.id}`);
  await decide("input-toggle:0");
  expect(screen.getByRole("status").textContent).toContain("counted twice");
  await decide("save");
  expect(vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0]).toMatchObject({
    members: [],
    inputs: [{ id: input.id, channels: [0] }],
    output: { id: output.id, label: output.label },
  });
});

it("edits a mono route in 5.1 and requires repair when switching to stereo", async () => {
  const input = { id: `cap-${"3".repeat(32)}`, label: "Microphone", channels: 1 };
  mountEditor(vi.fn(), [input]);
  fireEvent.click(screen.getByRole("button", { name: "Input" }));
  fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Channel 1" }));
  const setFormat = (value) =>
    chooseOption(screen.getByRole("combobox", { name: "mix format" }), value);
  setFormat("5.1");
  const route = screen.getByRole("combobox", { name: "route for Channel 1" });
  expect(route.textContent).toBe("Auto · C");
  chooseOption(route, "Ls");
  setFormat("Stereo");
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  expect(screen.getByRole("status").textContent).toContain("Fix the unavailable channel routes");
  chooseOption(route, "Auto · L / R");
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
  setFormat("5.1");
  chooseOption(route, "Ls");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  });
  expect(vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0]).toMatchObject({
    format: "5.1",
    routes: { [input.id]: { 0: "Ls" } },
  });
});

function chooseOption(trigger, option) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("option", { name: option }));
}

it("routes mono and stereo from their row dropdowns and opens details beneath only that row", () => {
  const input = { id: `cap-${"3".repeat(32)}`, label: "Microphone", channels: 2 };
  mountEditor(vi.fn(), [input]);
  fireEvent.click(screen.getByRole("button", { name: "Input" }));
  fireEvent.click(screen.getByRole("button", { name: "Microphone" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Channel 1" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Channel 2" }));
  chooseOption(screen.getByRole("combobox", { name: "mix format" }), "5.1");
  const first = screen.getByRole("combobox", { name: "route for Channel 1" });
  const second = screen.getByRole("combobox", { name: "route for Channel 2" });
  expect(first.textContent).toContain("Auto · C");
  chooseOption(first, "Ls");
  expect(first.textContent).toBe("Ls");
  expect(second.textContent).toBe("Auto · C");
  expect(screen.queryByRole("group", { name: "per-channel settings" })).toBeNull();

  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(screen.queryByRole("option", { name: "Per-Channel Settings" })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "Off" }));
  expect(first.textContent).toBe("Off");

  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Player" }));
  const stereo = screen.getByRole("combobox", { name: "route for Player" });
  expect(stereo.textContent).toBe("Auto · L / R");
  chooseOption(stereo, "Ls / Rs");
  expect(stereo.textContent).toBe("Ls / Rs");
  chooseOption(stereo, "Per-Channel Settings");
  const stereoDetails = screen.getByRole("group", { name: "per-channel settings" });
  expect(stereoDetails.previousElementSibling.contains(stereo)).toBe(true);
  const right = within(stereoDetails).getByRole("combobox", { name: "destination for R" });
  expect(right.textContent).toBe("Rs");
  chooseOption(right, "Off");
  expect(right.textContent).toBe("Off");
  expect(
    within(stereoDetails).getByRole("combobox", { name: "destination for L" }).textContent
  ).toBe("Ls");
  expect(within(stereoDetails).queryByRole("spinbutton")).toBeNull();
  expect(stereo.textContent).toBe("Custom");
  chooseOption(stereo, "Hide Channel Settings");
  expect(screen.queryByRole("group", { name: "per-channel settings" })).toBeNull();
  chooseOption(stereo, "Per-Channel Settings");
  expect(screen.getByRole("combobox", { name: "destination for R" }).textContent).toBe("Off");
});

it("keeps Windows surround lanes available when moving only the application L and R pair", () => {
  vi.mocked(isWindows).mockReturnValue(true);
  mountEditor(vi.fn(), [], [], { channelCount: 8 });
  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Player" }));
  chooseOption(screen.getByRole("combobox", { name: "mix format" }), "7.1.4");
  const route = screen.getByRole("combobox", { name: "route for Player" });
  chooseOption(route, "Per-Channel Settings");
  const details = screen.getByRole("group", { name: "per-channel settings" });
  expect(within(details).getAllByRole("combobox")).toHaveLength(8);
  const rear = within(details).getByRole("combobox", { name: "destination for Lb" });
  chooseOption(rear, "Ltr");
  chooseOption(route, "L / R → Ltf / Rtf");
  expect(within(details).getByRole("combobox", { name: "destination for L" }).textContent).toBe(
    "Ltf"
  );
  expect(within(details).getByRole("combobox", { name: "destination for R" }).textContent).toBe(
    "Rtf"
  );
  expect(rear.textContent).toBe("Ltr");
});

it("shows two Windows application routes on a stereo playback device even with a 7.1.4 target", () => {
  vi.mocked(isWindows).mockReturnValue(true);
  mountEditor(vi.fn(), [], [], { channelCount: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Player" }));
  chooseOption(screen.getByRole("combobox", { name: "mix format" }), "7.1.4");
  const route = screen.getByRole("combobox", { name: "route for Player" });
  expect(route.textContent).toBe("Auto · L / R");
  chooseOption(route, "Per-Channel Settings");
  const details = screen.getByRole("group", { name: "per-channel settings" });
  expect(within(details).getAllByRole("combobox")).toHaveLength(2);
  expect(within(details).queryByRole("combobox", { name: "destination for Lb" })).toBeNull();
});

it("routes a custom application's front pair by role and saves its confirmed layout", async () => {
  const player = { ...applications[0], captureRoles: ["C", "L", "R", "Ls"] };
  mountEditor(vi.fn(), [], [], undefined, [player]);
  fireEvent.click(screen.getByRole("button", { name: "Applications" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Player" }));
  chooseOption(screen.getByRole("combobox", { name: "mix format" }), "7.1.4");
  const route = screen.getByRole("combobox", { name: "route for Player" });
  chooseOption(route, "L / R → Ltf / Rtf");
  expect(route.textContent).toBe("L / R → Ltf / Rtf");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sourceMixesStore.persist).toHaveBeenCalled());
  expect(vi.mocked(sourceMixesStore.persist).mock.calls[0][0].list[0]).toMatchObject({
    applicationRoles: { [player.id]: player.captureRoles },
    routes: { [player.id]: { L: "Ltf", R: "Rtf" } },
  });
});
