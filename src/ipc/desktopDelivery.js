import { createLiveDelivery } from "../lib/liveDelivery.js";
import { attachLiveChannel } from "./liveChannel.js";

// Only replace the desktop registration. The source, meter resets and archive
// belong to the running stream and must survive a broken ordered channel.
export function desktopDelivery({ streamId, rejoining, onReader, install, deliver, inspect, log }) {
  let active;
  let stopped = false;
  let timer;
  let probing = false;
  let previous;
  let sequence = 0;
  let retry = false;
  let failures = 0;
  let nextAttempt = 0;

  function report(event, counters = {}) {
    void log("[Live delivery] " + JSON.stringify({ event, streamId, ...counters })).catch(
      console.error
    );
  }

  function retire(reader) {
    if (!reader) return;
    reader.delivery.close();
    reader.release?.();
    void reader.registration.detach().catch(console.error);
  }

  async function connect(replacing) {
    const progress = { callbacks: 0, decoded: 0, applied: 0, ackRequested: 0, ackResolved: 0 };
    let offset = 0;
    const delivery = createLiveDelivery({
      stream: () => streamId,
      install,
      deliver(message) {
        if (!message.seq) return deliver(message);
        // Native acknowledgements are per registration. Keep public sample
        // numbers increasing across a repair within one measurement.
        const seq = offset + message.seq;
        const result = deliver(offset ? { ...message, seq } : message);
        sequence = seq;
        if (replacing && !progress.applied && !stopped)
          report("first frame", { readerId: registration.state.readerId, sequence });
        progress.applied = message.seq;
        return result;
      },
    });
    const registration = await attachLiveChannel(null, delivery.receive, streamId, progress);
    const reader = { delivery, registration, progress, release: undefined };
    if (
      stopped ||
      ((replacing || rejoining) && registration.state.boundary.streamId !== streamId)
    ) {
      retire(reader);
      if (stopped) return;
      throw new Error("Live stream changed");
    }
    retire(active);
    active = reader;
    offset = sequence;
    reader.release = onReader?.(registration.state, replacing);
    await delivery.start(registration);
  }

  async function check() {
    if (stopped || probing) return;
    const { registration, progress, delivery } = active;
    const applied = progress.applied;
    if (previous?.applied !== applied && (!retry || applied > 0)) {
      if (applied > 0) {
        retry = false;
        failures = 0;
        nextAttempt = 0;
      }
      previous = { applied };
      return;
    }
    if (performance.now() < nextAttempt) return;
    probing = true;
    try {
      if (!retry) {
        const { sentFrames, currentInflightFrames, droppedFrames } = await inspect();
        if (stopped || progress.applied !== applied) return;
        const before = previous;
        previous = { applied, droppedFrames, sentFrames };
        // Silence or a suspended WebView alone is insufficient evidence.
        if (!(
          currentInflightFrames > 0 &&
          sentFrames === before.sentFrames &&
          droppedFrames > before.droppedFrames
        ))
          return;
        report("stalled", {
          readerId: registration.state.readerId,
          sentFrames,
          currentInflightFrames,
          droppedFrames,
          observing: delivery.observing,
          ...progress,
        });
      }
      retry = true;
      await connect(true);
      retry = false;
      previous = undefined;
      if (!stopped)
        report("reattached", { readerId: active.registration.state.readerId, sequence });
    } catch {
      // A failed attach may already have retired the old reader. Retry
      // without requiring it to accumulate more drops, unless it recovers.
      if (!stopped) {
        const delayMs = Math.min(60000, 3000 * 2 ** Math.min(failures++, 5));
        nextAttempt = performance.now() + delayMs;
        if (failures === 1 || failures === 6)
          report(retry ? "reattach failed" : "probe failed", { failures, delayMs });
      }
    } finally {
      probing = false;
    }
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
  }

  return {
    start: () => connect(false),
    watch() {
      timer = setInterval(check, 3000);
    },
    stop,
    close() {
      stop();
      retire(active);
      active = undefined;
    },
  };
}
