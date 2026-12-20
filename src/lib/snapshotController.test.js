import { expect, it, vi } from "vitest";
import { createSnapshotController } from "./snapshotController.js";
import { restoreSnapshot } from "./restoreSnapshot.js";

function state(revision, targetMs = null, token = 20) {
  return {
    stamp: { generation: 3, revision },
    position:
      targetMs == null
        ? null
        : { token, targetMs, sequence: 4, startMs: 0, endMs: 100000, sampleRate: 48000 },
  };
}
const move = (targetMs) => ({ generation: 3, targetMs });
function fixture() {
  const pending = [];
  const request = vi.fn(
    (expected, targetMs) =>
      new Promise((resolve, reject) => pending.push({ expected, targetMs, resolve, reject }))
  );
  const publish = vi.fn();
  const failed = vi.fn();
  const controller = createSnapshotController({ request, publish, failed });
  controller.observe(state(0));
  publish.mockClear();
  return { pending, request, publish, failed, controller };
}

it("coalesces reverse seeks, skips unaccepted positions and ignores reordered echoes", async () => {
  const { controller, pending, publish } = fixture();
  const done = controller.select(move(50));
  await Promise.resolve();
  controller.select(move(70));
  controller.select(move(20));
  controller.observe(state(1, 50));
  pending[0].resolve(state(1, 50));
  await Promise.resolve();
  expect(pending.map((p) => p.targetMs)).toEqual([50, 20]);
  expect(publish).not.toHaveBeenCalled();
  pending[1].resolve(state(2, 20));
  await done;
  controller.observe(state(1, 50));
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(2, 20), move(20));
});

it("orders Live before a new entry and never publishes a delayed reply from the old cut", async () => {
  const { controller, pending, publish } = fixture();
  const done = controller.select(move(20));
  await Promise.resolve();
  controller.clear();
  controller.select(move(90));
  pending[0].resolve(state(1, 20));
  await Promise.resolve();
  pending[1].resolve(state(2));
  await Promise.resolve();
  expect(pending.map((p) => p.targetMs)).toEqual([20, null, 90]);
  pending[2].resolve(state(3, 90, 21));
  await done;
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(3, 90, 21), move(90));
});

it("discards local intent if a peer has already advanced the cursor", async () => {
  const { controller, pending, publish } = fixture();
  const done = controller.select(move(10));
  await Promise.resolve();
  controller.select(move(80));
  controller.observe(state(2, 90));
  pending[0].resolve(state(1, 10));
  await done;
  expect(pending).toHaveLength(1);
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(2, 90), null);
});

it("inspects a lost reply and detaches without releasing the Workbench cut", async () => {
  const { controller, pending, request, publish } = fixture();
  const done = controller.select(move(100));
  await Promise.resolve();
  pending[0].reject(new Error("lost reply"));
  await Promise.resolve();
  expect(pending[1].expected).toBeUndefined();
  pending[1].resolve(state(1, 100));
  await done;
  controller.dispose();
  controller.observe(state(2));
  expect(request).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledExactlyOnceWith(state(1, 100), move(100));
});

it("rebuilds a bounded interval on late join and drops a released read", async () => {
  const selected = state(2, 80000);
  const abort = new AbortController();
  const read = vi.fn(async ({ after }) => ({
    through: after + 2,
    rows: [{ frame: { timestampMs: 79000 + after * 500, peakDb: [-1] } }],
  }));
  const restored = await restoreSnapshot(selected, ["key"], read, abort.signal);
  expect(read.mock.calls[1][0]).toEqual({
    generation: 3,
    after: 2,
    before: 5,
    keys: ["key"],
    frozen: [20, 20000, 100000],
  });
  expect(restored.intake.snapshotPlaybackHistory().length).toBe(2);
  const delayed = restoreSnapshot(selected, [], read, abort.signal);
  abort.abort();
  expect(await delayed).toBeNull();
});

it("does not release another reader's selection when cancelling during inspection", async () => {
  const { controller, pending, request, publish } = fixture();
  const done = controller.select({ ...move(10), generation: 4 });
  await Promise.resolve();
  controller.clear();
  const peer = { ...state(1, 30), stamp: { generation: 4, revision: 1 } };
  pending[0].resolve(peer);
  await done;
  expect(request).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledExactlyOnceWith(peer, null);
});
