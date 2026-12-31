// Isolated candidate for Follow Desktop in another JS heap. readerSession
// stands in for Rust. Only spectrumHold is new on the simulated ReaderState.
// The cutoff must cover the last clear and cannot run ahead of the saved rows.
import { expect, it, onTestFinished, vi } from "vitest";
import { createLiveDelivery } from "../../src/lib/liveDelivery.js";
import { createLiveSpectrumHolds } from "../../src/lib/liveSpectrumHolds.js";
import { resolveDisplayConfig } from "../../src/runtime/displayConfig.js";
import { openLiveReader } from "../../src/runtime/liveReader.js";
import { readerSession } from "../../src/testing/readerSession.js";

const ids = ["a", "b"];
const settings = {
  historyRetentionSec: 0,
  followDesktop: true,
  workspace: {
    tree: { type: "leaf", tabs: ids, activeTab: "a" },
    panelOrder: ids,
    panelsById: Object.fromEntries(ids.map((id) => [id, { moduleId: "spectrum" }])),
    panelControlsById: Object.fromEntries(ids.map((id) => [id, { spectrumMaxHold: "hold" }])),
  },
};
const { requests } = resolveDisplayConfig(settings, { channels: 4, sampleRate: 48000 });
const key = requests.spectrum[0].key;
const grid = [1000];
function panels() {
  const holds = createLiveSpectrumHolds();
  holds.reconcile(ids.map((panelId) => ({ panelId, key })));
  return holds;
}

function frame(value) {
  return {
    spectrumResultsByKey: { [key]: { bandCentersHz: grid, smoothDb: Float32Array.of(value) } },
  };
}

function source() {
  const native = readerSession();
  const shared = panels();
  native.state({ spectrumHold: { through: 0, rows: new Map() } });
  return {
    native,
    shared,
    sample(value) {
      shared.ingest(frame(value).spectrumResultsByKey);
    },
    capture(through = 0) {
      native.state({ spectrumHold: { through, rows: structuredClone(shared.saveHolds()) } });
    },
  };
}

async function open(native, useCutoff = true) {
  const holds = panels();
  const levels = () => ids.map((id) => holds.read(id, key).primary?.[0] ?? null);
  const installed = [],
    ordinary = [];
  let state,
    pending,
    valid = false,
    through = 0,
    following = true;
  const failed = vi.fn();
  const inbox = createLiveDelivery({
    stream: () => state.boundary.streamId,
    install(next) {
      // The inbox uses the new stream to flush partial credit before ready().
      if (next.readerId !== client.state.readerId || (state && next.version !== state.version))
        throw new Error("Wrong registration or settings");
      if (following && !next.spectrumHold) throw new Error("Missing Hold state");
      if (state?.boundary.measurementId !== next.boundary.measurementId) holds.reset();
      if (state?.boundary.streamId !== next.boundary.streamId) through = 0;
      state = next;
      pending = following ? next.spectrumHold : null;
      valid = true;
    },
    ready() {
      // Coalesced notifications can supersede an inspection in flight.
      // Only the final Hold may replace the view before inbox replay.
      if (!pending) return;
      const snapshot = pending;
      pending = null;
      for (const id of ids) holds.read(id, key).clear();
      holds.restoreHolds(snapshot.rows, state.bandGridCentersHz);
      through = useCutoff ? snapshot.through : state.boundary.afterMessages;
      installed.push(levels());
    },
    deliver(message, received) {
      if (
        !valid ||
        message.lossSeq ||
        message.readerVersion !== state.version ||
        message.liveBoundary.measurementId !== state.boundary.measurementId ||
        received <= state.boundary.afterMessages
      )
        return false;
      ordinary.push(message.seq);
      if (received > through) holds.ingest(message.spectrumResultsByKey);
    },
    failed,
  });
  const client = await native.attach(null, inbox.receive, () => {});
  const close = () => {
    inbox.close();
    return client.detach();
  };
  onTestFinished(() => {
    if (!client.detach.mock.calls.length) return close();
  });
  await inbox.start({
    ...client,
    async inspect() {
      // settle() also calls ready() on failure. Do not publish the earlier reply.
      pending = null;
      valid = false;
      return client.inspect();
    },
  });
  return {
    client,
    levels,
    ordinary,
    installed,
    close,
    failed,
    send(seq, value) {
      client.send(seq, seq, frame(value));
    },
    settle: inbox.configure,
    switchView(follow) {
      return inbox.configure(async () => {
        const version = await client.configure(
          follow ? null : requests,
          state.version,
          state.boundary.streamId
        );
        state = { ...state, version };
        following = follow;
        through = 0;
        holds.reset();
        if (follow) inbox.receive({ readerStateChanged: true });
      });
    },
  };
}

it("recovers the final peak at Stop even when credit returns without applying the frame", async () => {
  const s = source();
  const r = await open(s.native);
  s.sample(-30);
  r.client.send(1, 1, { ...frame(-30), ackRequested: false });
  expect(r.client.ack).not.toHaveBeenCalled();
  await r.settle(async () => {
    s.sample(-1);
    r.send(2, -1);
    s.capture();
    s.native.control({ streamId: null });
  });
  expect(r.ordinary).toEqual([1]);
  expect(r.client.ack).toHaveBeenCalledWith(1, 1, undefined);
  expect(r.client.ack).toHaveBeenCalledWith(1, 2, undefined);
  expect(r.levels()).toEqual([-1, -1]);
  const late = await open(s.native);
  expect(late.levels()).toEqual([-1, -1]);
  expect(late.client.ack).not.toHaveBeenCalled();
});

// A cutoff sampled too early resurrects the cleared value. A late cutoff
// suppresses the first post-clear peak when the saved state ends at Clear.
it.each([
  ["measurement barrier only", false, 2, -1],
  ["early", true, 1, -1],
  ["matched", true, 2, -24],
  ["late", true, 3, null],
])(
  "orders a clear with a %s cutoff while ordinary readings continue",
  async (_name, useCutoff, cutoff, expected) => {
    const s = source();
    const r = await open(s.native, useCutoff);
    const { boundary } = r.client.state;
    await r.settle(async () => {
      r.client.receive({ lossSeq: 1, droppedChunks: 1, liveBoundary: boundary });
      s.sample(-1);
      r.send(1, -1);
      s.shared.read("a", key).clear();
      s.capture(cutoff);
      s.native.control({});
      s.sample(-24);
      r.send(2, -24);
    });
    expect(r.ordinary).toEqual([1, 2]);
    expect(r.client.ack).toHaveBeenCalledWith(1, 0, 1);
    expect(r.client.ack).toHaveBeenCalledWith(1, 2, undefined);
    expect(r.levels()).toEqual([expected, -1]);
  }
);

// Within one unchanged subscription and grid, repeating a maximum is
// harmless. The queue count can be frozen at Clear and rows captured later.
it.each([0, 1, 2, 3])(
  "accepts %i overlapping post-clear frames on the same grid",
  async (overlap) => {
    const s = source();
    const r = await open(s.native);
    await r.settle(async () => {
      s.sample(-1);
      r.send(1, -1);
      s.shared.read("a", key).clear();
      s.sample(-8); // No admission on this reader.
      const post = [-24, -5, -18];
      for (const [i, value] of post.entries()) {
        if (i === overlap) s.capture(1);
        s.sample(value);
        r.send(i + 2, value);
      }
      if (overlap === post.length) s.capture(1);
      s.native.control({});
    });
    expect(r.installed.at(-1)).toEqual([overlap < 2 ? -8 : -5, -1]);
    expect(r.ordinary).toEqual([1, 2, 3, 4]);
    expect(r.levels()).toEqual([-5, -1]);
  }
);

it.each([false, true])(
  "coalesces a delayed Stop and resume with a second Stop=%s",
  async (stopAgain) => {
    const s = source();
    const r = await open(s.native);
    s.sample(-4);
    s.capture();
    const gate = Promise.withResolvers();
    const inspect = r.client.inspect.getMockImplementation();
    r.client.inspect.mockImplementationOnce(async () => {
      const before = await inspect();
      await gate.promise;
      return before;
    });
    s.native.control({ streamId: null });
    expect(r.client.inspect).toHaveBeenCalledOnce();
    s.shared.read("a", key).clear();
    s.capture();
    s.native.control({ streamId: 2 });
    r.send(1, -28);
    if (stopAgain) {
      // Both stopped replies have identical boundaries. Only the later one
      // includes the clear and the peak that arrived while inspection waited.
      s.sample(-28);
      s.capture();
      s.native.control({ streamId: null });
    }
    gate.resolve();
    await vi.waitFor(() => expect(r.installed).toHaveLength(2));
    expect(r.ordinary).toEqual(stopAgain ? [] : [1]);
    expect(r.installed).toEqual([
      [null, null],
      [stopAgain ? -28 : null, -4],
    ]);
    expect(r.levels()).toEqual([-28, -4]);
    expect(r.client.inspect).toHaveBeenCalledTimes(2);
    expect(r.failed).not.toHaveBeenCalled();
  }
);

it("honors a silent clear with the same stream and reset version, then retires a measurement", async () => {
  const s = source();
  s.sample(-3);
  s.capture();
  const r = await open(s.native);
  s.shared.read("a", key).clear();
  s.capture();
  await r.settle(async () => s.native.control({}));
  expect(r.levels()).toEqual([null, -3]);
  const old = r.client.state.boundary;
  s.shared.reset();
  s.capture();
  await r.settle(async () => s.native.control({ measurementId: 2, resetVersion: 2 }));
  r.client.send(1, 1, { ...frame(-1), liveBoundary: old });
  expect(r.levels()).toEqual([null, null]);
  r.send(2, -32);
  expect(r.levels()).toEqual([-32, -32]);
});

it("keeps an independent Preset separate even with identical keys and refreshes on return", async () => {
  const s = source();
  s.sample(-3);
  s.capture();
  const r = await open(s.native);
  await r.switchView(false);
  r.send(1, -30);
  s.sample(-1);
  s.capture(1);
  await r.settle(async () => s.native.control({}));
  expect(r.levels()).toEqual([-30, -30]);
  await r.switchView(true);
  expect(r.levels()).toEqual([-1, -1]);
  r.client.send(2, 2, { ...frame(-0.5), readerVersion: 2 });
  expect(r.levels()).toEqual([-1, -1]);
  expect(r.client.configure).toHaveBeenLastCalledWith(null, 2, 1);
});

it("retires a delayed inspection with the old reader on replacement", async () => {
  const s = source();
  const old = await open(s.native);
  s.sample(-1);
  s.capture();
  const gate = Promise.withResolvers();
  const reply = await old.client.inspect();
  old.client.inspect.mockReturnValueOnce(gate.promise);
  s.native.control({ streamId: null });
  await old.close();
  s.shared.read("a", key).clear();
  s.capture();
  const fresh = await open(s.native);
  gate.resolve(reply);
  await gate.promise;
  expect(old.installed).toEqual([[null, null]]);
  expect(fresh.levels()).toEqual([null, -1]);
  expect(old.client.detach).toHaveBeenCalledOnce();
});

it("does not publish a superseded Stop if inspecting the new state fails", async () => {
  const s = source();
  const r = await open(s.native);
  s.sample(-2);
  s.capture();
  const inspect = r.client.inspect.getMockImplementation();
  r.client.inspect.mockImplementationOnce(inspect).mockRejectedValueOnce(new Error("detached"));
  s.native.control({ streamId: null });
  s.native.control({ streamId: 2 });
  await vi.waitFor(() => expect(r.failed).toHaveBeenCalledOnce());
  expect(r.installed).toEqual([[null, null]]);
  expect(r.levels()).toEqual([null, null]);
});

it("returns the final partial credit on Stop in silence", async () => {
  const s = source();
  const r = await open(s.native);
  s.sample(-5);
  r.client.send(1, 1, { ...frame(-5), ackRequested: false });
  s.capture();
  await r.settle(async () => s.native.control({ streamId: null }));
  expect(r.client.ack).toHaveBeenCalledWith(1, 1, undefined);
  expect(r.levels()).toEqual([-5, -5]);
});

it("blocks queued pre-clear input on failed inspection until the next valid baseline", async () => {
  const s = source();
  const r = await open(s.native);
  r.client.inspect.mockRejectedValueOnce(new Error("inspection failed"));
  await expect(
    r.settle(async () => {
      s.sample(-2);
      r.send(1, -2);
      s.shared.read("a", key).clear();
      s.capture(1);
      s.native.control({});
    })
  ).rejects.toThrow("inspection failed");
  expect(r.client.ack).toHaveBeenCalledWith(1, 1, undefined);
  expect(r.levels()).toEqual([null, null]);
  s.sample(-18);
  r.send(2, -18);
  s.capture(2);
  expect(r.levels()).toEqual([null, null]);
  expect(r.client.ack).toHaveBeenCalledWith(1, 2, undefined);
  await r.settle(async () => s.native.control({}));
  expect(r.levels()).toEqual([-18, -2]);
});

it("keeps different cutoffs for two attachments to the same accumulated rows", async () => {
  const s = source();
  const a = await open(s.native);
  const b = await open(s.native);
  s.sample(-4);
  a.send(1, -4);
  s.sample(-2);
  s.shared.read("a", key).clear();
  s.capture(2);
  // Only the first reader admitted the two pre-clear frames.
  const inspect = b.client.inspect.getMockImplementation();
  b.client.inspect.mockImplementationOnce(async () => {
    const next = await inspect();
    return { ...next, spectrumHold: { ...next.spectrumHold, through: 0 } };
  });
  await a.settle(async () =>
    b.settle(async () => {
      a.send(2, -2);
      s.native.control({});
      s.sample(-20);
      a.send(3, -20);
      b.send(1, -20);
    })
  );
  expect(a.ordinary).toEqual([1, 2, 3]);
  expect(b.ordinary).toEqual([1]);
  expect(a.levels()).toEqual([-20, -2]);
  expect(b.levels()).toEqual(a.levels());
});

it.each([{ readerId: 99 }, { version: 99 }])(
  "rejects a reply for a different registration or configuration %j",
  async (mismatch) => {
    const s = source();
    s.sample(-20);
    s.capture();
    const r = await open(s.native);
    s.sample(-1);
    s.capture();
    const reply = await r.client.inspect();
    r.client.inspect.mockResolvedValueOnce({ ...reply, ...mismatch });
    await expect(r.settle(async () => s.native.control({}))).rejects.toThrow(
      "Wrong registration or settings"
    );
    expect(r.levels()).toEqual([-20, -20]);
    await r.settle(async () => s.native.control({}));
    expect(r.levels()).toEqual([-1, -1]);
  }
);

// Negative control for a proposed second heap. A normal local follower has
// desktopInstruments. Here it has only the stopped audio and registration.
it("does not reconstruct an earlier maximum from the stopped curve alone", async () => {
  const s = source();
  s.sample(-1);
  s.sample(-30);
  s.capture();
  s.native.control({ streamId: null });
  const reader = await openLiveReader({
    settings,
    attach: s.native.attach,
    readStopped: () => ({
      displayAudio: { peakDb: [-30, -30], ...frame(-30) },
      getElapsedMs: () => 200,
    }),
    publish: vi.fn(),
  });
  onTestFinished(() => reader.detach());
  const view = reader.read();
  expect(view.displayAudio.peakDb).toEqual([-30, -30]);
  const request = view.display.derived.spectrumRequests[0].key;
  expect(request).toBe(key);
  expect(view.displayAudio.spectrumResultsByKey[request].smoothDb[0]).toBe(-30);
  expect(view.instruments.liveSpectrumHolds.read("a", request).primary).toBeNull();
  const candidate = await open(s.native);
  expect(candidate.levels()).toEqual([-1, -1]);
});
