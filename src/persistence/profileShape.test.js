import { describe, expect, it } from "vitest";
import {
  PROFILE_APP,
  PROFILE_EXTENSION,
  PROFILE_KIND,
  PROFILE_VERSION,
  ProfileValidationError,
  buildProfileSnapshot,
  normalizeImportedProfile,
} from "./profileShape.js";

const VALID_PRESET = {
  id: "p1",
  name: "Preset",
  tree: { type: "leaf", tabs: ["levelMeter-1"], activeTab: "levelMeter-1" },
  panelsById: { "levelMeter-1": { id: "levelMeter-1", moduleId: "levelMeter" } },
  panelOrder: ["levelMeter-1"],
  panelControlsById: {},
};

const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [
    { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
    { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    { metricId: "truePeak", op: ">", value: -1, severity: "fail" },
  ],
};

describe("profileShape", () => {
  it("defines the PLVS profile identity", () => {
    expect(PROFILE_APP).toBe("PLVS");
    expect(PROFILE_KIND).toBe("configuration-profile");
    expect(PROFILE_VERSION).toBe(3);
    expect(PROFILE_EXTENSION).toBe("plvsconfig");
  });

  it("builds a complete normalized profile snapshot", () => {
    const profile = buildProfileSnapshot(
      {
        settings: { referenceLufs: "-23", panelOpacity: 120 },
        workspace: { visibleModules: ["levelMeter"] },
        presets: { list: [VALID_PRESET], activeId: "p1" },
        themes: { themes: {}, order: ["missing"] },
        windowBounds: { x: 1.2, y: 2.8, width: 800.4, height: 600.6, isMaximized: true },
        captureDeviceId: "out:3",
        clearShortcut: "CmdOrCtrl+L",
        clearGlobal: true,
      },
      { exportedAt: "2026-06-27T00:00:00.000Z" }
    );

    expect(profile).toMatchObject({
      app: "PLVS",
      kind: "configuration-profile",
      version: 3,
      sourceMixes: { list: [] },
      exportedAt: "2026-06-27T00:00:00.000Z",
      settings: { referenceLufs: -23, surfaceOpacity: 100 },
      workspace: { visibleModules: ["levelMeter"] },
      presets: { list: [VALID_PRESET], activeId: "p1" },
      themes: { themes: {}, order: [] },
      windowBounds: { x: 1, y: 3, width: 800, height: 601, isMaximized: true },
      captureDeviceId: "out:3",
      keyboardShortcuts: {
        toggleLiveCapture: { accelerator: "CmdOrCtrl+1", global: false },
        toggleLiveSnapshot: { accelerator: "CmdOrCtrl+2", global: false },
        clear: { accelerator: "CmdOrCtrl+L", global: true },
      },
    });
  });

  it("fills defaults for missing optional fields", () => {
    expect(buildProfileSnapshot({}, { exportedAt: "now" })).toEqual({
      app: "PLVS",
      kind: "configuration-profile",
      version: 3,
      sourceMixes: { list: [] },
      exportedAt: "now",
      settings: {},
      workspace: {},
      presets: { list: [], activeId: null },
      themes: { themes: {}, order: [] },
      windowBounds: null,
      captureDeviceId: "default",
      keyboardShortcuts: {
        toggleLiveCapture: { accelerator: "CmdOrCtrl+1", global: false },
        toggleLiveSnapshot: { accelerator: "CmdOrCtrl+2", global: false },
        clear: { accelerator: "CmdOrCtrl+3", global: false },
      },
    });
  });

  it("keeps relative placement for the workbench and saved presets", () => {
    const windowBounds = {
      x: 768,
      y: 432,
      width: 1024,
      height: 576,
      isMaximized: false,
      relative: {
        monitor: "test",
        workArea: { x: 0, y: 0, width: 2560, height: 1440 },
        scale: 1,
        logicalWidth: 1024,
        logicalHeight: 576,
        frameWidth: 0,
        frameHeight: 0,
        horizontal: 0.5,
        vertical: 0.5,
      },
    };
    const profile = buildProfileSnapshot({
      windowBounds,
      presets: { list: [{ ...VALID_PRESET, windowBounds }], activeId: VALID_PRESET.id },
    });
    expect(profile.windowBounds).toEqual(windowBounds);
    expect(profile.presets.list[0].windowBounds).toEqual(windowBounds);
  });

  it("migrates a version 1 Clear shortcut into the version 2 action map", () => {
    const profile = normalizeImportedProfile({
      app: "PLVS",
      kind: "configuration-profile",
      version: 1,
      settings: {},
      workspace: {},
      presets: { list: [] },
      themes: { themes: {} },
      clearShortcut: "CmdOrCtrl+Alt+K",
      clearGlobal: true,
    });

    expect(profile.version).toBe(2);
    expect(profile.keyboardShortcuts.clear).toEqual({
      accelerator: "CmdOrCtrl+Alt+K",
      global: true,
    });
  });

  it("keeps an unavailable Mix selected and distinguishes older backups from an empty Library", () => {
    const id = "mix-10000000-0000-4000-8000-000000000000";
    const input = "cap-" + "a".repeat(32);
    const mix = {
      id,
      name: "Desk",
      members: [],
      inputs: [{ id: input, label: "Interface", channels: [0, 3] }],
      format: "stereo",
      routes: { [input]: { 0: "off", 3: "R" } },
    };
    const profile = buildProfileSnapshot({ sourceMixes: { list: [mix] }, captureDeviceId: id });
    expect(normalizeImportedProfile(profile)).toMatchObject({
      version: 3,
      sourceMixes: { list: [mix] },
      captureDeviceId: id,
    });
    const empty = buildProfileSnapshot();
    expect(normalizeImportedProfile(empty).sourceMixes).toEqual({ list: [] });
    for (const version of [1, 2]) {
      const legacy = normalizeImportedProfile({ ...profile, version });
      expect(normalizeImportedProfile(legacy)).not.toHaveProperty("sourceMixes");
      expect(legacy.captureDeviceId).toBe("default");
    }
    for (const sourceMixes of [
      null,
      {},
      { list: [] },
      { list: [mix, mix] },
      { list: [{ ...mix, members: [null] }] },
      { list: [{ ...mix, routes: { [input]: { 3: [] } } }] },
      { list: [{ ...mix, routes: { [input]: { 3: "unknown" } } }] },
      { list: [{ ...mix, inputs: [] }] },
    ]) {
      expect(() => normalizeImportedProfile({ ...profile, sourceMixes })).toThrow(
        ProfileValidationError
      );
    }
  });

  it("round-trips the complete ordered Library including application and output fallback roles", () => {
    const app = "app-" + "a".repeat(32);
    const output = "lb-" + "b".repeat(32);
    const roles = ["L", "R"];
    const list = [
      {
        id: "mix-10000000-0000-4000-8000-000000000001",
        name: "Player",
        members: [{ id: app, label: "Offline player" }],
        applicationRoles: { [app]: roles },
        routes: { [app]: { L: "R", R: "off" } },
        format: "follow",
        referenceRoles: roles,
      },
      {
        id: "mix-10000000-0000-4000-8000-000000000002",
        name: "Desk",
        members: [],
        output: { id: output, label: "Old output", roles, referenceRoles: roles },
        format: "stereo",
        routes: { [output]: { L: "R" } },
      },
    ];
    const exported = buildProfileSnapshot({ sourceMixes: { list }, captureDeviceId: list[1].id });
    expect(normalizeImportedProfile(JSON.parse(JSON.stringify(exported)))).toMatchObject({
      sourceMixes: { list },
      captureDeviceId: list[1].id,
    });
    expect(() => normalizeImportedProfile({ ...exported, captureDeviceId: "mix-invalid" })).toThrow(
      ProfileValidationError
    );
    expect(() =>
      normalizeImportedProfile({
        ...exported,
        sourceMixes: { list: [{ ...list[0], applicationRoles: { [app]: ["bad"] } }, list[1]] },
      })
    ).toThrow(ProfileValidationError);
  });

  it("normalizes imported interface size settings", () => {
    expect(
      buildProfileSnapshot({ settings: { interfaceSize: "extra-large" } }).settings.interfaceSize
    ).toBe("extra-large");
    expect(
      buildProfileSnapshot({ settings: { interfaceSize: "huge" } }).settings.interfaceSize
    ).toBe("default");
  });

  it("round-trips the flat loudness profile library", () => {
    const loudnessProfiles = {
      active: "profile:test-profile",
      profiles: [TEST_PROFILE],
    };

    expect(
      buildProfileSnapshot({ settings: { loudnessProfiles } }).settings.loudnessProfiles
    ).toEqual(loudnessProfiles);
  });

  it("keeps a preset selection that exists in the settings profile library", () => {
    const profile = buildProfileSnapshot({
      settings: {
        loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] },
      },
      presets: {
        list: [{ ...VALID_PRESET, loudnessProfileActive: "profile:test-profile" }],
        activeId: "p1",
      },
    });

    expect(profile.presets.list[0].loudnessProfileActive).toBe("profile:test-profile");
  });

  it("turns a dangling preset profile selection Off", () => {
    const profile = buildProfileSnapshot({
      settings: {
        loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] },
      },
      presets: {
        list: [{ ...VALID_PRESET, loudnessProfileActive: "profile:missing" }],
        activeId: "p1",
      },
    });

    expect(profile.presets.list[0].loudnessProfileActive).toBe("off");
  });

  it.each([undefined, ["builtin", "ebu-r128"].join(":"), ["user", "test-profile"].join(":")])(
    "turns a missing or legacy preset selection Off (%s)",
    (loudnessProfileActive) => {
      const preset = { ...VALID_PRESET };
      if (loudnessProfileActive !== undefined)
        /** @type {Record<string, unknown>} */ (preset).loudnessProfileActive =
          loudnessProfileActive;

      const profile = buildProfileSnapshot({
        settings: {
          loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] },
        },
        presets: { list: [preset], activeId: "p1" },
      });

      expect(profile.presets.list[0].loudnessProfileActive).toBe("off");
    }
  );

  it("rejects unrelated JSON", () => {
    expect(() => normalizeImportedProfile({ app: "Other" })).toThrow(ProfileValidationError);
    expect(() => normalizeImportedProfile({ app: "Other" })).toThrow(
      "This is not a PLVS configuration file."
    );
  });

  it("rejects future profile versions", () => {
    expect(() =>
      normalizeImportedProfile({
        app: "PLVS",
        kind: "configuration-profile",
        version: PROFILE_VERSION + 1,
      })
    ).toThrow("newer version");
  });

  it.each([
    {},
    { settings: {}, workspace: {}, presets: {}, themes: { themes: {} } },
    { settings: {}, workspace: {}, presets: { list: [] }, themes: { themes: [] } },
  ])("rejects missing or malformed configuration domains (%j)", (domains) => {
    expect(() =>
      normalizeImportedProfile({
        app: "PLVS",
        kind: "configuration-profile",
        version: 2,
        ...domains,
      })
    ).toThrow("configuration is incomplete");
  });

  it("falls back invalid capture device ids to default", () => {
    expect(buildProfileSnapshot({ captureDeviceId: "speaker" }).captureDeviceId).toBe("default");
  });

  it("normalizes a null Source and preserves a stable modern Source", () => {
    expect(buildProfileSnapshot({ captureDeviceId: null }).captureDeviceId).toBe("default");
    expect(
      buildProfileSnapshot({ captureDeviceId: "app-00112233445566778899aabbccddeeff" })
        .captureDeviceId
    ).toBe("app-00112233445566778899aabbccddeeff");
  });

  it("drops invalid window bounds", () => {
    expect(
      buildProfileSnapshot({ windowBounds: { x: 0, y: 0, width: 0, height: 1 } }).windowBounds
    ).toBeNull();
  });
});
