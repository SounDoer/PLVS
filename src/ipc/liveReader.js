import { Channel, invoke } from "@tauri-apps/api/core";
import {
  followLiveHistory,
  frameFromChannelMessage,
  readLiveHistoryRange,
  readMeterRange,
  readSpectrumColumns,
  readSpectrumPage,
  readWaveformColumns,
} from "./commands.js";
import { readHistoryGap } from "./historyGap.js";
import { onLiveSnapshot } from "./liveSnapshot.js";

// One connection owns one native registration. Listen before sampling the
// cursor so a selection during attach cannot disappear between the two.
export async function attachLiveReader(requests, receive, observe) {
  const unlisten = await onLiveSnapshot(observe);
  const onFrame = new Channel();
  onFrame.onmessage = (message) => receive(frameFromChannelMessage(message));
  let state;
  try {
    state = await invoke("attach_live_reader", { requests, onFrame });
  } catch (error) {
    unlisten();
    throw error;
  }
  const { readerId } = state;
  return {
    state,
    inspect: () => invoke("inspect_live_reader", { readerId }),
    configure: (requests, expectedVersion, expectedStreamId) =>
      invoke("configure_live_reader", { readerId, requests, expectedVersion, expectedStreamId }),
    ack: (streamId, seq, lossSeq) =>
      invoke("ack_live_reader", { readerId, streamId, seq, lossSeq }),
    readGap: (request) => readHistoryGap({ ...request, readerId }),
    readMeters: (token, start, end) => readMeterRange(token, start, end, readerId),
    readColumns: (token, key, times) => readSpectrumColumns(token, key, times, readerId),
    readWaveform: (token, channels, times) => readWaveformColumns(token, channels, times, readerId),
    readRange: (token, start, end, signal) =>
      readLiveHistoryRange(token, start, end, signal, readerId),
    readSpectrum: (token, selection) => readSpectrumPage(token, selection, readerId),
    follow: (options) => followLiveHistory({ ...options, readerId }),
    detach() {
      unlisten();
      onFrame.onmessage = () => {};
      return invoke("detach_live_reader", { readerId });
    },
  };
}
