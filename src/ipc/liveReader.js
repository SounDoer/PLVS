import { attachLiveChannel } from "./liveChannel.js";
import {
  followLiveHistory,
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
  let channel;
  try {
    channel = await attachLiveChannel(requests, receive);
  } catch (error) {
    unlisten();
    throw error;
  }
  const { readerId } = channel.state;
  return {
    ...channel,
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
      return channel.detach();
    },
  };
}
