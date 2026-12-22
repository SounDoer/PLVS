import { expect, it } from "vitest";
import { checkFaults, checkLive, checkHistory } from "./verify.mjs";

function live() {
  return {
    native: { audioDroppedChunks: 0, droppedFrames: 0 },
    level: -22,
    readers: {
      errors: [],
      events: [],
      peers: [1, 2].map((id) => ({
        id,
        time: 1200,
        publications: 30,
        stream: 1,
        measurement: 1,
        level: -22,
        lastWall: 1200,
        skipped: 0,
      })),
    },
  };
}
it("keeps the healthy reader and PCM under test during an injected pause", () => {
  const row = live();
  row.readers.holding = true;
  row.readers.peers[1].lastWall = -10000;
  checkLive(row, 1250);
  expect(() => checkLive(row, 1250, live())).toThrow(/advancing/);
  row.native.audioDroppedChunks = 1;
  expect(() => checkLive(row, 1250)).toThrow(/PCM/);
});
it("requires an isolated stall, recovery and fresh registration", () => {
  const events = [
    { name: "blocked", frames: [300, 192] },
    { name: "release", frames: [420, 192] },
    { name: "recovered", frames: [600, 372] },
    { name: "detach", frames: [600, 372], ids: [1, 2] },
    { name: "reattach", frames: [700, 0], ids: [1, 3] },
  ];
  checkFaults(events);
  events[4].ids[1] = 2;
  expect(() => checkFaults(events)).toThrow(/reused/);
  events[1].frames[1]++;
  expect(() => checkFaults(events)).toThrow(/credit/);
});
it("requires the retained four-hour window to advance at both edges", () => {
  const peer = { time: 15300000, first: 900000, last: 15299900, count: 144000 };
  checkHistory(peer, true);
  expect(() => checkHistory({ ...peer, first: 100 }, true)).toThrow(/roll/);
  expect(() => checkHistory({ ...peer, first: 950000 }, true)).toThrow(/interval/);
  expect(() => checkHistory({ ...peer, last: 14000000 }, true)).toThrow(/catch up/);
});
