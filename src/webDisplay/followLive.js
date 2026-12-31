import { createLiveDelivery } from "../lib/liveDelivery.js";
import { applyBandGrid, liveDrawing, reduceLiveAudioFrame } from "../lib/tauriFrameApply.js";

// Only the current Live readings need an independent clock. The Workbench
// remains the sole owner of history, Hold, cursor, labels and File playback.
function drawing(input) {
  const history = input?.data.historyData;
  if (history?.sourceMode === "live" && history.running && history.selectedOffset < 0)
    return input.data.frameData.displayAudio?.[liveDrawing]?.streamId != null
      ? input.data.frameData.displayAudio[liveDrawing]
      : undefined;
}

function same(a, b) {
  return a?.streamId === b?.streamId && a?.resetVersion === b?.resetVersion;
}

export function followWebLive(startPublisher, attach, send) {
  let desktop, reader, retry, interrupted;
  let listening = false;
  let closed = false;
  const host = startPublisher(async (clients, packet, stamp) => {
    const current = reader;
    const live = packet ? stamp : current?.proof();
    try {
      const audience = await send(clients, packet, live);
      if (!closed) {
        if (audience == null) close();
        else {
          const next = (audience.clients ?? audience).length > 0;
          if (listening !== next) {
            listening = next;
            reconcile();
          }
        }
      }
      return audience;
    } catch (error) {
      // A replacement or a new frame can overtake an idle reader check.
      if (
        closed ||
        (live &&
          (current !== reader ||
            (live.checkSequence != null && live.checkSequence !== current.sequence())))
      )
        return [];
      if (live && String(error) === "Live meter unresponsive") {
        // Discovery remains active. Keep the channel open for the first
        // new frame, unless the final viewer leaves in the meantime.
        interrupted = current.boundary;
        host.pause();
        return [];
      }
      if (live && String(error) === "Live display changed") {
        repair(current);
        // No packet was admitted. Force discovery and a fresh baseline.
        return [];
      }
      throw error;
    }
  });

  function release() {
    const previous = reader;
    reader = null;
    if (previous) {
      previous.close();
      host.pause();
    }
    clearTimeout(retry);
    retry = null;
  }

  function repair(owner) {
    if (closed || reader !== owner) return;
    interrupted = owner.boundary;
    release();
    host.pause();
    retry = setTimeout(() => {
      retry = null;
      reconcile();
    }, 1000);
  }

  function open(boundary) {
    let channel, installed;
    let audio = null;
    let sequence = 0;
    let advanced = performance.now();
    const grid = { id: 0, centers: null };
    const owner = {
      boundary,
      sequence: () => sequence,
      proof() {
        if (!installed) return;
        return {
          readerId: channel.state.readerId,
          streamId: boundary.streamId,
          resetVersion: boundary.resetVersion,
          // Avoid guessing from silence. Ask native whether the channel
          // actually owes us a frame before replacing a quiet reader.
          checkSequence: performance.now() - advanced >= 2000 ? sequence : undefined,
        };
      },
      publish(passive = false) {
        if (reader !== owner || !installed) return;
        // Recovery needs new input. Reopening a registration alone must
        // never renew the guest deadline with the original Desktop frame.
        if (same(interrupted, boundary)) return;
        const { data } = desktop;
        const frameData = audio
          ? {
              ...data.frameData,
              displayAudio: audio,
              correlation: audio.correlation,
              hasTpMaxValue: Number.isFinite(audio.tpMax),
            }
          : data.frameData;
        host.update({ ...desktop, data: { ...data, frameData }, live: owner }, passive);
      },
      close() {
        delivery.close();
        if (channel) void channel.detach().catch(console.error);
      },
    };
    reader = owner;
    const delivery = createLiveDelivery({
      stream: () => boundary.streamId,
      install(state) {
        if (!same(boundary, state.boundary)) return repair(owner);
        installed = true;
        grid.centers ??= state.bandGridCentersHz;
      },
      ready: () => owner.publish(),
      deliver(frame, received) {
        if (!same(boundary, frame.liveBoundary)) {
          if (frame.liveBoundary.resetVersion > boundary.resetVersion) repair(owner);
          return false;
        }
        if (frame.lossSeq || received <= channel.state.boundary.afterMessages) return false;
        if (!grid.id && grid.centers) grid.id = frame.bandGridId;
        audio = reduceLiveAudioFrame(
          audio ?? desktop.data.frameData.displayAudio,
          applyBandGrid(frame, grid)
        );
        interrupted = null;
        sequence = frame.seq;
        advanced = performance.now();
        owner.publish();
      },
      failed: () => repair(owner),
    });
    // A null request follows the Workbench's analysis without allocating
    // an independent analysis slot or duplicating its retained archive.
    void attach(null, delivery.receive)
      .then((next) => {
        if (reader !== owner) return next.detach();
        channel = next;
        return delivery.start(channel);
      })
      .catch(() => repair(owner));
  }

  function reconcile() {
    const boundary = drawing(desktop);
    if (!listening || !boundary) {
      release();
      if (boundary) {
        host.pause();
        host.update();
      } else host.update(desktop);
      return;
    }
    if (retry && same(interrupted, boundary)) return;
    if (reader && same(reader.boundary, boundary)) {
      // Refresh the template without sending each frame twice.
      reader.publish(true);
      return;
    }
    release();
    host.pause();
    open(boundary);
  }

  function close() {
    if (closed) return;
    closed = true;
    release();
    host.close();
    desktop = null;
  }

  return {
    update(input) {
      if (closed || !input) return;
      desktop = input;
      reconcile();
    },
    close,
  };
}
