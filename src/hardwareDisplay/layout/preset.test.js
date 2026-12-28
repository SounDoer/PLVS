/** @vitest-environment jsdom */
import { beforeEach, expect, it } from "vitest";
import { settingsStore } from "../../persistence/index.js";
import { DEFAULT_WORKSPACE_STATE } from "../../workspace/constants.js";
import {
  hardwareViewRecord,
  hardwarePresetValue,
  normalizeHardwareDisplay,
  patchHardwareDisplay,
} from "../hardwareDisplay.js";
import { chooseHardwarePreset, resolveHardwarePreset, rememberHardwarePreset } from "./preset.js";
import { readHardwareDisplay, updateHardwareDisplay } from "../hardwareDisplayStore.js";

const preset = {
  ...DEFAULT_WORKSPACE_STATE,
  id: "layout",
  name: "Layout",
  loudnessProfileActive: "off",
};
const library = { list: [preset], blocked: false };
const first = { enabled: true, displayId: "A", workbenchId: "mix", workbenchName: "Mix" };
beforeEach(() => {
  settingsStore.reset();
  updateHardwareDisplay(first);
});

it("keeps one view per USB identity through Workbench changes, switching boards and boot", () => {
  expect(hardwarePresetValue(readHardwareDisplay())).toBe("follow");
  expect(chooseHardwarePreset("A", preset.id, library, [])).toBe(true);
  const chosen = readHardwareDisplay();
  expect(hardwarePresetValue(chosen)).toBe("preset:layout");
  const moved = patchHardwareDisplay(chosen, { workbenchId: "aux", workbenchName: "Aux" }, "main");
  expect(hardwareViewRecord(moved)).toEqual(hardwareViewRecord(chosen));
  const second = patchHardwareDisplay(moved, { displayId: "B" }, "main");
  expect(second.workbenchId).toBe("main");
  expect(hardwarePresetValue(second)).toBe("follow");
  const boot = normalizeHardwareDisplay(JSON.parse(JSON.stringify(second)));
  const back = patchHardwareDisplay(boot, { displayId: "A" }, "main");
  expect(back).toMatchObject({ workbenchId: "aux", workbenchName: "Aux" });
  expect(hardwareViewRecord(back)).toEqual(hardwareViewRecord(chosen));
  expect(back.devices).toHaveLength(2);
  expect(chooseHardwarePreset("A", null, library, [])).toBe(true);
  expect(hardwareViewRecord(readHardwareDisplay())).toBeNull();
});

it("refuses an editor, stale device or trial before mutating any view", () => {
  const before = readHardwareDisplay();
  expect(chooseHardwarePreset("A", preset.id, { ...library, blocked: true }, [])).toBe(false);
  expect(chooseHardwarePreset("A", "gone", library, [])).toBe(false);
  expect(chooseHardwarePreset("B", preset.id, library, [])).toBe(false);
  expect(readHardwareDisplay()).toEqual(before);
  chooseHardwarePreset("A", preset.id, library, []);
  updateHardwareDisplay({ enabled: false, displayId: null });
  const trial = updateHardwareDisplay({ enabled: true }, "unverified");
  expect(chooseHardwarePreset(null, null, library, [])).toBe(false);
  expect(readHardwareDisplay()).toEqual(trial);
  expect(hardwarePresetValue(updateHardwareDisplay({ displayId: "A" }))).toBe("preset:layout");
});

it("defers Library updates, detaches on deletion and rejects stale writes after selection changes", () => {
  chooseHardwarePreset("A", preset.id, library, []);
  const previous = readHardwareDisplay();
  const record = hardwareViewRecord(previous);
  const updated = {
    ...preset,
    focusView: { autoHideControls: true, borderless: true },
    panelPresentation: { workspace: { hideAxesAndLabels: true } },
  };
  const resolve = (blocked) => resolveHardwarePreset(record, [updated], [], blocked);
  expect(resolve(true).current).toEqual(record.current);
  rememberHardwarePreset(previous, resolve(false));
  const applied = readHardwareDisplay();
  expect(hardwareViewRecord(applied).current.panelPresentation.workspace.hideAxesAndLabels).toBe(
    true
  );
  const detached = resolveHardwarePreset(hardwareViewRecord(applied), [], [], false);
  rememberHardwarePreset(applied, detached);
  expect(hardwarePresetValue(readHardwareDisplay())).toBe("detached");
  const boot = normalizeHardwareDisplay(JSON.parse(JSON.stringify(readHardwareDisplay())));
  expect(hardwareViewRecord(boot).current.autoHideControls).toBe(true);
  expect(hardwareViewRecord(boot).current).not.toHaveProperty("focusView");
  expect(hardwareViewRecord(readHardwareDisplay()).current).toEqual(detached.current);
  chooseHardwarePreset("A", null, library, []);
  rememberHardwarePreset(previous, resolve(false));
  expect(hardwareViewRecord(readHardwareDisplay())).toBeNull();
});

it("ignores broken layout data without losing the device or its Workbench", () => {
  const boot = normalizeHardwareDisplay({
    ...first,
    devices: [
      null,
      {
        displayId: "A",
        view: {
          presetId: "saved",
          current: {
            workspace: {
              panelsById: {},
              panelOrder: [],
              tree: { type: "split", children: [{ type: "leaf" }] },
            },
            panelPresentation: { workspace: {} },
          },
        },
      },
    ],
  });
  expect(hardwareViewRecord(boot)).toBeNull();
  expect(boot).toMatchObject(first);
});
