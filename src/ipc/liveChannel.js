import { Channel, invoke } from "@tauri-apps/api/core";
import { frameFromChannelMessage } from "./frameWire.js";

// Registration is independent of source ownership. Desktop binds to one
// reserved or running stream, other readers can stay attached across opens.
export async function attachLiveChannel(
  requests,
  receive,
  desktopStreamId = undefined,
  progress = undefined
) {
  const onFrame = new Channel();
  onFrame.onmessage = (message) => {
    if (progress) progress.callbacks++;
    const frame = frameFromChannelMessage(message);
    if (progress && frame?.seq) progress.decoded = frame.seq;
    receive(frame);
  };
  // Tauri waits for every earlier index before unregistering an ended
  // Channel. A permanently missing index would root its entire inbox.
  // Use the same idempotent removal as Channel's private cleanup method.
  function release() {
    const runtime = /** @type {{ unregisterCallback?: (id: number) => void } | undefined} */ (
      globalThis.window?.__TAURI_INTERNALS__
    );
    runtime?.unregisterCallback?.(onFrame.id);
  }
  let state;
  try {
    state = await invoke("attach_live_reader", {
      requests,
      onFrame,
      ...(desktopStreamId && { desktopStreamId }),
    });
  } catch (error) {
    release();
    throw error;
  }
  const { readerId } = state;
  return {
    state,
    inspect: () => invoke("inspect_live_reader", { readerId }),
    configure: (requests, expectedVersion, expectedStreamId) =>
      invoke("configure_live_reader", { readerId, requests, expectedVersion, expectedStreamId }),
    async ack(streamId, seq, lossSeq) {
      if (progress && !lossSeq) progress.ackRequested = seq;
      await invoke("ack_live_reader", { readerId, streamId, seq, lossSeq });
      if (progress && !lossSeq) progress.ackResolved = Math.max(progress.ackResolved, seq);
    },
    detach() {
      onFrame.onmessage = () => {};
      return invoke("detach_live_reader", { readerId }).finally(release);
    },
  };
}
