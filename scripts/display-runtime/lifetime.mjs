// Negative control for moving a publisher into a runtime that outlives its input.
// One synthetic observation, then no further measurement or state notification.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { setImmediate } from "node:timers/promises";
import { openWebDisplayConnection } from "../../src/ipc/webDisplayConnection.js";
import { createPublisher } from "../../src/webDisplay/publisher.js";

async function simulate(retire) {
  mock.timers.enable({ apis: ["setTimeout"] });
  let socket,
    code,
    state,
    receipts = 0;
  const page = openWebDisplayConnection("unused", {
    WebSocketImpl: class {
      constructor() {
        socket = this;
      }
      close(reason) {
        code = reason;
      }
    },
    show(view, status) {
      if (view) receipts++;
      state = view?.frameData.displayAudio.frameSequence ?? status;
    },
  });
  const publisher = createPublisher(
    async (_, packet) => {
      if (packet) socket.onmessage({ data: new TextEncoder().encode(packet).buffer });
      return [1];
    },
    () => ({ panels: [], config: { state: { panelsById: {} } } })
  );
  try {
    socket.onmessage({ data: JSON.stringify({ type: "hello", session: "test" }) });
    publisher.update({
      data: {
        frameData: { displayAudio: { frameSequence: 1 } },
        metricsData: {},
        historyData: { sourceMode: "live", selectedOffset: -1, running: true, histSourceList: [] },
      },
    });
    // Audience discovery, then the initial baseline.
    for (const delta of [0, 0]) {
      mock.timers.tick(delta);
      await setImmediate();
    }
    assert.equal(state, 1);
    if (retire) publisher.close();
    for (let i = 0; i < 29; i++) {
      mock.timers.tick(400);
      await setImmediate();
    }
    mock.timers.tick(399);
    assert.equal(state, 1);
    mock.timers.tick(1);
    await setImmediate();
    if (retire) assert.deepEqual([receipts, state, code], [1, "lost", 4001]);
    console.log(JSON.stringify({ retire, receipts, state, code }));
  } finally {
    publisher.close();
    page.close();
    mock.timers.reset();
  }
}

await simulate(false);
await simulate(true);
