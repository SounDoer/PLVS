import { Channel, invoke } from "@tauri-apps/api/core";
import { frameFromChannelMessage } from "./frameWire.js";

// Registration is independent of source ownership. Desktop binds to one
// reserved or running stream, other readers can stay attached across opens.
export async function attachLiveChannel(requests, receive, desktopStreamId = undefined) {
  const onFrame = new Channel();
  onFrame.onmessage = (message) => receive(frameFromChannelMessage(message));
  const state = await invoke("attach_live_reader", {
    requests,
    onFrame,
    ...(desktopStreamId && { desktopStreamId }),
  });
  const { readerId } = state;
  return {
    state,
    inspect: () => invoke("inspect_live_reader", { readerId }),
    configure: (requests, expectedVersion, expectedStreamId) =>
      invoke("configure_live_reader", { readerId, requests, expectedVersion, expectedStreamId }),
    ack: (streamId, seq, lossSeq) =>
      invoke("ack_live_reader", { readerId, streamId, seq, lossSeq }),
    detach() {
      onFrame.onmessage = () => {};
      return invoke("detach_live_reader", { readerId });
    },
  };
}
