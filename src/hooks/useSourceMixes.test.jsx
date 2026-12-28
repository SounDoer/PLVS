/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSourceMixes } from "./useSourceMixes.js";
import { compileMixRouting } from "../lib/mixRouting.js";
import { useBlockingEditor } from "./BlockingEditorsContext.jsx";

const store = vi.hoisted(() => ({
  read: vi.fn(),
  persist: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));
vi.mock("../persistence/index.js", () => ({ sourceMixesStore: store }));
vi.mock("./BlockingEditorsContext.jsx", () => ({ useBlockingEditor: vi.fn() }));
vi.mock("../lib/platform.js", () => ({ isLinux: () => true, isWindows: () => false }));
const wide = `app-${"a".repeat(32)}`;
const stereo = `app-${"b".repeat(32)}`;
const roles = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"];
const mix = {
  id: "mix-00000000-0000-0000-0000-000000000001",
  name: "Saved Mix",
  format: "7.1.4",
  members: [
    { id: wide, label: "Native" },
    { id: stereo, label: "Stereo" },
  ],
  applicationRoles: { [wide]: roles, [stereo]: ["L", "R"] },
};
beforeEach(() => {
  store.read.mockReturnValue({ list: [mix] });
  store.persist.mockImplementation(async (next) => {
    store.read.mockReturnValue(next);
  });
});
function mount(applications, selectedId = undefined, onSelect = vi.fn()) {
  return renderHook(
    ({ apps }) =>
      useSourceMixes({
        supported: true,
        selectedId,
        onSelect,
        onError: vi.fn(),
        applications: apps,
      }),
    { initialProps: { apps: applications } }
  );
}

it("persists an inactive Mix before selecting it and keeps its draft open through selection", async () => {
  let finishSelection;
  const onSelect = vi.fn(
    () =>
      new Promise((resolve) => {
        finishSelection = resolve;
      })
  );
  const { result } = mount([], "default", onSelect);
  act(() => result.current.open(mix));
  expect(useBlockingEditor).toHaveBeenLastCalledWith("sourceMix", true, true);
  let saving;
  await act(async () => {
    saving = result.current.save();
  });

  expect(store.read().list[0].id).toBe(mix.id);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(mix.id);
  expect(result.current.draft.id).toBe(mix.id);
  expect(result.current.saving).toBe(true);
  expect(useBlockingEditor).toHaveBeenLastCalledWith("sourceMix", true, false);
  await act(async () => {
    finishSelection(true);
    await saving;
  });
  expect(result.current.draft).toBeNull();
});

it("confirms the active Source preference when saving a rename", async () => {
  const onSelect = vi.fn();
  const saved = { ...mix, referenceRoles: ["L", "R"] };
  store.read.mockReturnValue({ list: [saved] });
  const { result } = mount([], saved.id, onSelect);
  act(() => result.current.open(saved));
  act(() => result.current.rename("Renamed Mix"));
  await act(async () => {
    await result.current.save();
  });
  expect(store.read().list[0]).toMatchObject({ name: "Renamed Mix", referenceRoles: ["L", "R"] });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(saved.id);
});

it("persists the explicit output roles used in the preview for an unavailable-device restart", async () => {
  const output = {
    id: `lb-${"b".repeat(32)}`,
    label: "Speakers",
    roles: ["L", "R"],
    referenceRoles: ["L", "R"],
  };
  const saved = {
    ...mix,
    members: [],
    output,
    format: "follow",
    routes: { [output.id]: { L: "Ls" } },
  };
  store.read.mockReturnValue({ list: [saved] });
  const { result } = mount([], saved.id);
  act(() => result.current.open(saved));
  const latest = ["L", "R", "C", "LFE", "Ls", "Rs"];
  await act(async () => {
    await result.current.save({
      referenceRoles: latest,
      output: { ...output, roles: latest, referenceRoles: latest },
    });
  });
  const restarted = store.read().list[0];
  const routing = compileMixRouting(restarted, [], null);
  expect(routing.roles).toEqual(latest);
  expect(routing.routes[output.id][0]).toEqual([[4, 1]]);
});

it("keeps the new Mix preview ID and retries selection without duplicating the saved Mix", async () => {
  const onSelect = vi.fn().mockRejectedValueOnce(new Error("disk full"));
  const onError = vi.fn();
  const { result } = renderHook(() =>
    useSourceMixes({ supported: true, selectedId: "default", onSelect, onError })
  );
  act(() => result.current.open());
  act(() => result.current.toggle({ id: stereo, label: "Stereo" }));
  const { previewId } = result.current.draft;
  await act(async () => {
    await expect(
      result.current.save({ throwOnError: true, referenceRoles: roles })
    ).rejects.toThrow("The Mix was saved, but selecting it failed: disk full");
  });
  expect(store.read().list).toHaveLength(2);
  expect(result.current.draft.id).toBe(previewId);
  expect(result.current.draft.referenceRoles).toEqual(roles);
  expect(result.current.draft.original).toBe(store.read().list[1]);

  await act(async () => {
    await result.current.save({ throwOnError: true });
  });
  expect(onSelect.mock.calls).toEqual([[previewId], [previewId]]);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(store.read().list.map(({ id }) => id)).toEqual([mix.id, previewId]);
  expect(result.current.draft).toBeNull();
});
it("keeps a healthy member's routes when a listed App loses every supported role", () => {
  const healthy = { id: stereo, captureRoles: ["L", "R"] };
  const { result, rerender } = mount([{ id: wide, captureRoles: roles }, healthy]);
  const before = compileMixRouting(mix, [], null, result.current.routingApplications);
  rerender({ apps: [{ id: wide, captureRoles: [] }, healthy] });
  expect(compileMixRouting(mix, [], null, result.current.routingApplications)).toEqual(before);
  expect(compileMixRouting(mix, [], null, [{ id: wide, captureRoles: [] }, healthy])).toEqual(
    before
  );
});
it("prefers the latest observed layout over older persisted roles during an unusable layout", () => {
  const { result, rerender } = mount([{ id: wide, captureRoles: ["L", "R"] }]);
  rerender({ apps: [{ id: wide, captureRoles: [] }] });
  expect(result.current.routingApplications[0].captureRoles).toEqual(["L", "R"]);
});
it("uses the live inventory for replacement even when the open Mix retains earlier roles", () => {
  const candidate = `app-${"c".repeat(32)}`;
  const valid = { id: candidate, label: "New Player", captureRoles: ["L", "R"] };
  store.persist.mockClear();
  const saved = { ...mix, routes: { [wide]: { L: "off" } } };
  store.read.mockReturnValue({ list: [saved] });
  const { result, rerender } = mount([{ id: wide, captureRoles: roles }, valid]);
  act(() => result.current.open(saved));
  const original = result.current.draft;
  act(() => result.current.replaceSource(wide, candidate));
  expect(result.current.draft).toBe(original);
  rerender({
    apps: [
      { id: wide, captureRoles: [] },
      { ...valid, captureRoles: [] },
    ],
  });
  expect(result.current.routingApplications[0].captureRoles).toEqual(roles);
  act(() => result.current.replaceSource(wide, candidate));
  expect(result.current.draft).toBe(original);
  rerender({ apps: [{ id: wide, captureRoles: [] }, valid] });
  act(() => result.current.replaceSource(wide, candidate));
  expect(result.current.draft.routes).toEqual({ [candidate]: { L: "off" } });
  expect(result.current.draft.members.map(({ id }) => id)).toEqual([candidate, stereo]);
  expect(saved.routes).toEqual({ [wide]: { L: "off" } });
  expect(store.persist).not.toHaveBeenCalled();
});
it("restores saved roles for an unusable App on a fresh owner", () => {
  const { result } = mount([{ id: wide, captureRoles: [] }]);
  expect(result.current.routingApplications[0].captureRoles).toEqual([]);
  expect(
    compileMixRouting(mix, [], null, result.current.routingApplications)?.routes[wide]
  ).toHaveLength(8);
});

it("keeps saved fallbacks per Mix and never caches them as observed roles", async () => {
  const first = { ...mix, applicationRoles: { [wide]: ["L", "R"] } };
  const second = {
    ...mix,
    id: "mix-00000000-0000-0000-0000-000000000002",
    routes: { [wide]: { Lb: "Ltr" } },
  };
  store.read.mockReturnValue({ list: [first, second] });
  const { result } = mount([{ id: wide, captureRoles: [] }]);
  expect(result.current.routingApplications[0].captureRoles).toEqual([]);
  expect(
    compileMixRouting(first, [], null, result.current.routingApplications)?.routes[wide]
  ).toHaveLength(2);
  expect(
    compileMixRouting(second, [], null, result.current.routingApplications)?.routes[wide][4]
  ).toEqual([[10, 1]]);
  act(() => result.current.open(result.current.list[1]));
  await act(async () => {
    await result.current.save();
  });
  expect(store.read().list[1].applicationRoles[wide]).toEqual(roles);
});
it("keeps implicit Stereo routes for a legacy saved member with no observed layout", () => {
  const legacy = { ...mix, applicationRoles: undefined };
  const plan = compileMixRouting(legacy, [], null, [
    { id: wide, captureRoles: [] },
    { id: stereo, captureRoles: ["L", "R"] },
  ]);
  expect(plan?.routes[wide]).toEqual([[[0, 1]], [[1, 1]]]);
  expect(plan?.routes[stereo]).toEqual([[[0, 1]], [[1, 1]]]);
  expect(
    compileMixRouting({ ...legacy, id: null }, [], null, [{ id: wide, captureRoles: [] }])
  ).toBeNull();
});

it("keeps a newly checked unknown App invalid after it disappears", () => {
  const unknown = { id: `app-${"c".repeat(32)}`, label: "Unknown", captureRoles: [] };
  const { result, rerender } = mount([unknown]);
  act(() => result.current.open(mix));
  act(() => result.current.toggle(unknown));
  expect(
    compileMixRouting(result.current.draft, [], null, result.current.routingApplications)
  ).toBeNull();
  rerender({ apps: [] });
  expect(
    compileMixRouting(result.current.draft, [], null, result.current.routingApplications)
  ).toBeNull();
  expect(result.current.draft.original).toBe(mix);
});
