import assert from "node:assert/strict";

export function checkFaults(events) {
  for (let i = 0; i < events.length; i++) {
    const e = events[i],
      previous = events[i - 1];
    if (e.name === "release" && previous?.name === "blocked") {
      assert.equal(e.frames[1], previous.frames[1], "stalled reader exceeded its credit");
      assert.ok(e.frames[0] > previous.frames[0], "healthy reader stopped during stall");
    }
    if (e.name === "recovered" && previous?.name === "release") {
      assert.ok(e.frames[1] > previous.frames[1], "reader failed to resume");
    }
    if (e.name === "reattach" && previous?.name === "detach") {
      assert.notEqual(e.ids[1], previous.ids[1], "registration reused after detach");
      assert.equal(e.ids[0], previous.ids[0], "healthy reader replaced after detach");
      assert.ok(e.frames[0] > previous.frames[0], "healthy reader stopped on detach");
    }
  }
}

export function checkLive(sample, now, previous) {
  const { readers, native } = sample;
  assert.equal(native.audioDroppedChunks, 0, "lost PCM");
  assert.equal(native.droppedFrames, 0, "Desktop delivery skipped");
  assert.deepEqual(readers.errors, []);
  assert.equal(readers.peers.length, 2);
  checkFaults(readers.events);
  const [first, second] = readers.peers;
  const transition = readers.events.at(-1);
  // Inspection can land between returning credit and the next native frame.
  const waitingForFrame =
    ["release", "reattach"].includes(transition?.name) && now - transition.at < 1000;
  assert.notEqual(first.id, second.id);
  assert.equal(first.skipped, 0, "healthy reader missed observations");
  for (const peer of readers.peers) {
    if (peer === second && (readers.holding || readers.reconnecting || waitingForFrame)) continue;
    assert.ok(peer.stream && peer.measurement && peer.time > 0, "reader stopped");
    assert.equal(peer.measurement, first.measurement);
    assert.equal(peer.stream, first.stream);
    assert.ok(
      Number.isFinite(peer.level) && Math.abs(peer.level - sample.level) < 0.5,
      "loudness mismatch"
    );
    assert.ok(now - peer.lastWall < 3000, "reader stalled");
    const before = previous?.readers.peers.find((p) => p.id === peer.id);
    if (before && peer === first) {
      assert.equal(peer.measurement, before.measurement);
      assert.equal(peer.stream, before.stream);
      assert.ok(
        peer.time > before.time && peer.publications > before.publications,
        "healthy reader stopped advancing"
      );
    }
  }
}

export function checkHistory(peer, rollover) {
  assert.ok(peer.count > 0 && Number.isFinite(peer.first) && peer.last > 0);
  assert.ok(Math.abs(peer.time - peer.last) < 2000, "history did not catch up");
  if (rollover) {
    assert.ok(peer.time > 14400000 && peer.first > 10000, "retained history did not roll");
    assert.ok(Math.abs(peer.last - peer.first - 14400000) < 5000, "incorrect retained interval");
  }
}
