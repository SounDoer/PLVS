import { describe, expect, it, vi } from "vitest";
import { CHANNEL_LAYOUTS } from "../math/channelLayoutTable.js";
import { autoMixRoute, compileMixRouting, resolveMixFormat } from "./mixRouting.js";
import { planEditorDraftPatch } from "../agentControl/editorDraftControl.js";
import { readSourceMixes } from "./sourceMixes.js";
import * as platform from "./platform.js";

const rolesFor = (id) => CHANNEL_LAYOUTS.find((layout) => layout.id === id).roles;

describe("Mix channel conversion", () => {
  it("routes every supported layout pair by role and omits only an absent LFE", () => {
    for (const source of CHANNEL_LAYOUTS) {
      for (const target of CHANNEL_LAYOUTS) {
        for (const role of source.roles) {
          const routes = autoMixRoute(role, target.roles);
          expect(routes).not.toBeNull();
          expect(
            routes.every(
              ([destination, gain]) => target.roles.includes(destination) && Number.isFinite(gain)
            )
          ).toBe(true);
          if (target.roles.includes(role)) expect(routes).toEqual([[role, 1]]);
          else if (role === "LFE") expect(routes).toEqual([]);
          else expect(routes.length).toBeGreaterThan(0);
        }
      }
    }
    expect(autoMixRoute("Lb", rolesFor("5.1"))).toEqual([["Ls", 1]]);
    expect(autoMixRoute("Ltr", rolesFor("5.1.2"))).toEqual([["Ltf", Math.SQRT1_2]]);
    expect(autoMixRoute("Lc", rolesFor("7.1"))).toEqual([
      ["L", Math.SQRT1_2],
      ["C", Math.SQRT1_2],
    ]);
    expect(autoMixRoute("C", rolesFor("mono"))[0][1]).toBeCloseTo(1);
    expect(autoMixRoute("Rs", rolesFor("mono"))[0][1]).toBeCloseTo(0.5);
  });

  it("folds center surround into a complete pair on an asymmetric custom target", () => {
    const mix = { members: [{ id: "bed" }], format: "follow" };
    const applications = [{ id: "bed", captureRoles: ["Cs"] }];
    const reference = { referenceRoles: ["L", "R", "Lb"] };
    expect(compileMixRouting(mix, [], reference, applications)?.routes.bed).toEqual([
      [
        [0, 0.5],
        [1, 0.5],
      ],
    ]);
    expect(autoMixRoute("Cs", ["L", "R", "Lb", "Ls", "Rs"])).toEqual([
      ["Ls", Math.SQRT1_2],
      ["Rs", Math.SQRT1_2],
    ]);
  });

  it("drops absent LFE on a custom target while retaining explicit front-channel routes", () => {
    const mix = { members: [{ id: "app" }], routes: { app: { L: "Ls", R: "Rs" } } };
    const applications = [
      { id: "app", captureRoles: ["L", "R", "C", "LFE", "Ls", "Rs", "Lb", "Rb"] },
    ];
    const plan = compileMixRouting(mix, [], { referenceRoles: ["C", "Ls", "Rs"] }, applications);
    expect(plan?.routes.app).toEqual([
      [[1, 1]],
      [[2, 1]],
      [[0, 1]],
      [],
      [[1, 1]],
      [[2, 1]],
      [[1, 1]],
      [[2, 1]],
    ]);
  });

  it("starts a saved custom Mix with the application's last saved roles when it is absent", () => {
    const roles = ["C", "Ls", "Rs"];
    const mix = {
      members: [{ id: "app" }],
      inputs: [{ id: "input", channels: [0] }],
      applicationRoles: { app: roles },
      referenceRoles: roles,
      routes: { input: { 0: "C" } },
    };
    expect(compileMixRouting(mix, [], null, [{ id: "app", captureRoles: null }])).toEqual(
      compileMixRouting(mix, [], null, [])
    );
    expect(compileMixRouting(mix, [], null, [])?.routes).toEqual({
      input: [[[0, 1]]],
      app: [[[0, 1]], [[1, 1]], [[2, 1]]],
    });
    expect(compileMixRouting(mix, [], null, [{ id: "app", captureRoles: ["L", "R"] }])).toBeNull();
  });

  it("limits legacy Linux fallback to the saved member set", () => {
    vi.spyOn(platform, "isLinux").mockReturnValue(true);
    vi.spyOn(platform, "isWindows").mockReturnValue(false);
    try {
      const original = { id: "mix-existing", members: [{ id: "old" }], format: "stereo" };
      const applications = [
        { id: "old", label: "Old", captureRoles: [] },
        { id: "new", label: "New", captureRoles: [] },
      ];
      expect(compileMixRouting(original, [], null, applications)).not.toBeNull();
      const operation = planEditorDraftPatch(
        "mix",
        original,
        {
          operations: [{ op: "setApplication", sourceId: "new", enabled: true }],
        },
        {
          applications,
          routingApplications: applications,
          originalApplicationIds: ["old"],
          outputs: [],
          inputs: [],
        }
      );
      expect(operation.changed).toBe(false);
      expect(operation.document).toBe(original);
      expect(operation.issues.some(({ code }) => code === "invalidMixRouting")).toBe(true);
      const draft = { ...original, original, members: [...original.members, { id: "new" }] };
      expect(compileMixRouting(draft, [], null, applications)).toBeNull();
      expect(compileMixRouting(draft, [], null, [])).toBeNull();
      expect(
        compileMixRouting({ ...draft, members: original.members }, [], null, applications)
      ).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("validates route edits and repairs against the resulting draft", () => {
    const source = { id: `app-${"d".repeat(32)}`, label: "Player", captureRoles: ["L", "R"] };
    const document = {
      id: "mix-existing",
      name: "Mix",
      members: [source],
      format: "stereo",
      routes: {},
    };
    const inventory = {
      applications: [source],
      outputs: [],
      inputs: [],
      originalApplicationIds: [source.id],
    };
    const invalid = planEditorDraftPatch(
      "mix",
      document,
      { operations: [{ op: "setRoute", sourceId: source.id, lane: "L", destination: "C" }] },
      inventory
    );
    expect(invalid.changed).toBe(false);
    expect(invalid.document).toBe(document);
    expect(invalid.issues.some(({ code }) => code === "invalidMixRouting")).toBe(true);
    const broken = { ...document, routes: { [source.id]: { L: "C" } } };
    const repaired = planEditorDraftPatch(
      "mix",
      broken,
      { operations: [{ op: "setRoute", sourceId: source.id, lane: "L", destination: "auto" }] },
      inventory
    );
    expect(repaired.issues).toEqual([]);
    expect(repaired.changed).toBe(true);
    expect(compileMixRouting(repaired.document, [], null, [source])).not.toBeNull();
    expect(broken.routes).toEqual({ [source.id]: { L: "C" } });
  });

  it("keeps actual captured output roles separate from the reference format", () => {
    const id = `lb-${"1".repeat(32)}`;
    const output = {
      id,
      label: "Speakers",
      mixOutputRoles: ["L", "R"],
      referenceRoles: rolesFor("5.1"),
    };
    const mix = { members: [], output: { id, label: "Speakers" } };
    const format = resolveMixFormat(mix, [output], {
      label: "Headphones",
      referenceRoles: ["L", "R"],
    });
    expect(format.name).toBe("5.1");
    expect(compileMixRouting(mix, [output], null)).toMatchObject({
      roles: rolesFor("5.1"),
      outputRoles: ["L", "R"],
      routes: { [id]: [[[0, 1]], [[1, 1]]] },
    });
  });

  it("preserves Windows surround source lanes while routing another app to height channels", () => {
    const windows = vi.spyOn(platform, "isWindows").mockReturnValue(true);
    try {
      const surround = `app-${"a".repeat(32)}`;
      const stereo = `app-${"b".repeat(32)}`;
      const mix = {
        members: [{ id: surround }, { id: stereo }],
        format: "7.1.4",
        routes: { [stereo]: { L: "Ltf", R: "Rtf" } },
      };
      const referenceRoles = rolesFor("7.1");
      const plan = compileMixRouting(mix, [], { channelCount: 8, referenceRoles });
      expect(plan.applicationChannels).toBe(8);
      expect(plan.routes[surround]).toEqual(referenceRoles.map((_, index) => [[index, 1]]));
      expect(plan.routes[stereo].slice(0, 2)).toEqual([[[8, 1]], [[9, 1]]]);

      const stereoReference = { channelCount: 2, referenceRoles: ["L", "R"] };
      const smallerCapture = compileMixRouting(mix, [], stereoReference);
      expect(smallerCapture.roles).toEqual(plan.roles);
      expect(smallerCapture.applicationChannels).toBeUndefined();
      expect(smallerCapture.routes[surround]).toEqual([[[0, 1]], [[1, 1]]]);
      expect(smallerCapture.routes[stereo]).toEqual([[[8, 1]], [[9, 1]]]);

      const withSurroundOverride = {
        ...mix,
        routes: { ...mix.routes, [surround]: { Lb: "Ltr" } },
      };
      expect(compileMixRouting(withSurroundOverride, [], stereoReference)).toEqual(smallerCapture);
      expect(
        compileMixRouting(withSurroundOverride, [], { channelCount: 8, referenceRoles }).routes[
          surround
        ][4]
      ).toEqual([[10, 1]]);

      const follow = { members: [{ id: surround }], format: "follow" };
      const followStereo = compileMixRouting(follow, [], {
        channelCount: 2,
        referenceRoles,
      });
      expect(followStereo.roles).toEqual(referenceRoles);
      expect(followStereo.routes[surround]).toHaveLength(2);

      const surroundCapture = compileMixRouting(mix, [], {
        channelCount: 6,
        referenceRoles: rolesFor("5.1"),
      });
      expect(surroundCapture.applicationChannels).toBe(6);
      expect(surroundCapture.routes[surround]).toEqual(
        [0, 1, 2, 3, 6, 7].map((index) => [[index, 1]])
      );
      const monoCapture = compileMixRouting({ members: [{ id: surround }], format: "7.1.4" }, [], {
        channelCount: 1,
      });
      expect(monoCapture.applicationChannels).toBe(1);
      expect(monoCapture.routes[surround]).toEqual([[[2, 1]]]);
    } finally {
      windows.mockRestore();
    }
  });

  it("uses each Core Audio render stream's role order and restores dormant overrides", () => {
    const mix = {
      members: [{ id: "bed" }, { id: "stereo" }],
      format: "7.1.4",
      routes: { bed: { Lb: "Ltr" }, stereo: { L: "Ltf", R: "Rtf" } },
    };
    const roles = rolesFor("7.1");
    const stereo = { id: "stereo", captureRoles: ["L", "R"] };
    const plan = (captureRoles) =>
      compileMixRouting(mix, [], { referenceRoles: ["L", "R"] }, [
        { id: "bed", captureRoles },
        stereo,
      ]);
    expect(plan(roles).applicationRoles).toEqual({ bed: roles });
    expect(plan(roles).routes.stereo).toEqual([[[8, 1]], [[9, 1]]]);
    expect(plan(["L", "R"]).routes.bed).toEqual([[[0, 1]], [[1, 1]]]);
    expect(plan(roles).routes.bed[roles.indexOf("Lb")]).toEqual([[10, 1]]);
  });

  it("compiles one destination per manual lane at unity and supports Off", () => {
    const first = `cap-${"1".repeat(32)}`;
    const second = `cap-${"2".repeat(32)}`;
    const mix = {
      members: [],
      format: "5.1",
      inputs: [
        { id: first, channels: [2] },
        { id: second, channels: [0] },
      ],
      routes: { [first]: { 2: "Ls" } },
    };
    const plan = compileMixRouting(mix, [], null);
    expect(plan.routes[first]).toEqual([[[4, 1]]]);
    expect(plan.routes[second]).toEqual([[[2, 1]]]);
    expect(compileMixRouting({ ...mix, format: "stereo" }, [], null)).toBeNull();
    expect(
      compileMixRouting({ ...mix, routes: { [first]: { 2: "off" } } }, [], null).routes[first]
    ).toEqual([[]]);
  });

  it("normalizes former overrides without dropping saved Mixes or changing their read identity", () => {
    const id = `cap-${"a".repeat(32)}`;
    const store = {
      list: [
        {
          id: "mix-00000000-0000-0000-0000-000000000001",
          name: "Mix",
          members: [],
          inputs: [{ id, label: "Input", channels: [0, 1, 2] }],
          routes: {
            [id]: {
              0: [["L", 0.5]],
              1: [
                ["L", 1],
                ["R", 1],
              ],
              2: [],
            },
          },
        },
      ],
    };
    const [mix] = readSourceMixes(store);
    expect(mix.routes).toEqual({ [id]: { 0: "L", 2: "off" } });
    expect(readSourceMixes(store)[0]).toBe(mix);
    expect(compileMixRouting(mix, [], null).routes[id]).toEqual([
      [[0, 1]],
      [
        [0, Math.SQRT1_2],
        [1, Math.SQRT1_2],
      ],
      [],
    ]);
  });
});

it("uses each Linux App's verified roles independently of Mix Format and preserves inactive routes", () => {
  const linux = vi.spyOn(platform, "isLinux").mockReturnValue(true);
  const windows = vi.spyOn(platform, "isWindows").mockReturnValue(false);
  try {
    const wide = "app-" + "a".repeat(32),
      stereo = "app-" + "b".repeat(32);
    const mix = {
      members: [{ id: wide }, { id: stereo }],
      format: "7.1.4",
      routes: { [wide]: { Lb: "Ltr" }, [stereo]: { L: "Ltf", R: "Rtf" } },
    };
    const applications = [
      { id: wide, captureRoles: rolesFor("7.1") },
      { id: stereo, captureRoles: ["L", "R"] },
    ];
    const plan = compileMixRouting(mix, [], { channelCount: 2 }, applications);
    expect(plan.applicationRoles[wide]).toEqual(rolesFor("7.1"));
    expect(plan.routes[stereo]).toEqual([[[8, 1]], [[9, 1]]]);
    expect(plan.routes[wide][4]).toEqual([[10, 1]]);
    applications[0] = { id: wide, captureRoles: ["L", "R"] };
    const narrow = compileMixRouting(mix, [], { channelCount: 8 }, applications);
    expect(narrow.routes[wide]).toEqual([[[0, 1]], [[1, 1]]]);
    expect(mix.routes[wide].Lb).toBe("Ltr");
    applications[0] = { id: wide, captureRoles: rolesFor("7.1") };
    expect(compileMixRouting(mix, [], null, applications)).toEqual(plan);
    applications[0] = { id: wide, captureRoles: [] };
    expect(compileMixRouting(mix, [], null, applications)).toBeNull();
  } finally {
    windows.mockRestore();
    linux.mockRestore();
  }
});
