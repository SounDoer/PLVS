/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSourceMixes } from "./useSourceMixes.js";
import { compileMixRouting } from "../lib/mixRouting.js";

const store = vi.hoisted(() => ({ read: vi.fn(), subscribe: vi.fn(() => () => {}) }));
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
beforeEach(() => store.read.mockReturnValue({ list: [mix] }));
function mount(applications) {
  return renderHook(
    ({ apps }) =>
      useSourceMixes({
        supported: true,
        onSelect: vi.fn(),
        onError: vi.fn(),
        applications: apps,
      }),
    { initialProps: { apps: applications } }
  );
}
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
it("restores saved roles for an unusable App on a fresh owner", () => {
  const { result } = mount([{ id: wide, captureRoles: [] }]);
  expect(result.current.routingApplications[0].captureRoles).toEqual(roles);
});
