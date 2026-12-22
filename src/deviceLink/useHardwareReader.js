import { useEffect, useEffectEvent, useState } from "react";
import { attachLiveReader } from "../ipc/liveReader.js";
import { openLiveReader } from "../runtime/liveReader.js";
import { liveChannelTopology } from "../runtime/displayConfig.js";
import { HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { liveSnapshotTime } from "../lib/historyTimestamps.js";

// One subscription per Hello, including while the Workbench reviews a File.
// A replacement connection must never consume the previous reader's last publication.
export function useHardwareReader(connection, settings) {
  const [publication, setPublication] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const currentSettings = useEffectEvent(() => settings);
  useEffect(() => {
    if (!connection) return;
    const controller = new AbortController();
    const { signal } = controller;
    let retry;
    const open = async () => {
      const initial = currentSettings();
      try {
        const reader = await openLiveReader({
          attach: attachLiveReader,
          settings: initial,
          signal,
          publish: (view) => setPublication({ connection, view }),
        });
        if (!signal.aborted) setSubscription({ connection, reader, applied: initial });
      } catch (error) {
        if (signal.aborted) return;
        console.error("Cannot attach Hardware Display reader", error);
        retry = setTimeout(open, 2000);
      }
    };
    void open();
    return () => {
      clearTimeout(retry);
      controller.abort();
      setPublication(null);
      setSubscription(null);
    };
  }, [connection]);

  useEffect(() => {
    if (
      !subscription ||
      subscription.connection !== connection ||
      subscription.applied === settings
    )
      return;
    let cancelled = false;
    let retry;
    // A stream boundary can be installing when controls change. Retry only
    // the newest configuration, without reopening the reader or its history.
    const apply = async () => {
      try {
        await subscription.reader.configure(settings);
        // A control can change back to the original value during an install.
        // Record the actual result even if its effect has already been superseded.
        setSubscription((active) =>
          active?.reader === subscription.reader ? { ...active, applied: settings } : active
        );
      } catch (error) {
        if (cancelled) return;
        if (error.message !== "Live reader unavailable") {
          console.error("Cannot configure Hardware Display reader", error);
          return;
        }
        retry = setTimeout(apply, 50);
      }
    };
    void apply();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [subscription, connection, settings]);

  return {
    view: publication?.connection === connection ? publication.view : null,
    reader: subscription?.connection === connection ? subscription.reader : null,
  };
}

// Adapt a reader's own history, time and channel metadata to the existing USB builders.
// A pending cursor deliberately has no live fallback.
const emptyView = { selectedOffset: -1, histSourceList: [] };
export function hardwareLiveView(view, overrides) {
  if (!view) return emptyView;
  const { snapshot, intake, displayAudio, measurementTimeMs, boundary } = view;
  const history = intake.displayHistory ?? intake;
  const source = snapshot?.source;
  const position = snapshot?.position;
  const selectedOffset = position ? Math.max(0, position.endMs - position.targetMs) / 1000 : -1;
  const histSourceList = snapshot ? (source?.loudness ?? []) : history.getLoudnessHistory();
  const waveformBlocks = snapshot ? source?.waveformBlocks : history.getWaveformBlocks();
  const topology =
    snapshot && displayAudio?.peakDb?.length
      ? liveChannelTopology(
          {
            channelCount: displayAudio.peakDb.length,
            autoChannelRoles: displayAudio.autoChannelRoles,
          },
          overrides
        )
      : view.display.topology;
  return {
    ...topology,
    intake,
    displayAudio,
    measurementResetEpoch: boundary.measurementId,
    getElapsedMs: () => measurementTimeMs ?? 0,
    selectedOffset,
    selectedSnapshotTimeMs: position
      ? liveSnapshotTime(
          position.endMs,
          selectedOffset,
          snapshot.targetTimestampMs,
          histSourceList,
          waveformBlocks
        )
      : null,
    frozenHistorySec: source?.loudnessDisplayIndex?.capacity
      ? source.loudnessDisplayIndex.capacity * HIST_SAMPLE_SEC
      : null,
    histSourceList,
    waveformBlocks,
    visualWaveformHist: snapshot ? source?.visualWaveform : history.getVisualWaveformHist(),
    targetTimestampMs: snapshot?.targetTimestampMs,
    visualTimestampMs: snapshot?.visualTimestampMs,
    snapshotPlaybackMax: snapshot?.snapshotPlaybackMax,
    snapshotSpectrumByKey: source?.spectrumByKey,
    resolveSpectrumSnapshotForKey: snapshot?.resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey: snapshot?.resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey: snapshot?.resolveStereoMapSnapshotForKey,
  };
}
