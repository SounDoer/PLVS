import { createLiveDelivery } from "../lib/liveDelivery.js";
import { applyBandGrid, liveDrawing, reduceLiveAudioFrame } from "../lib/tauriFrameApply.js";

// Only the current Live readings need an independent clock. The Workbench
// remains the sole owner of history, Hold, cursor, labels and File playback.
function drawing(input) {
  const history = input?.data.historyData;
  if (history?.sourceMode !== "live" || !history.running || !(history.selectedOffset < 0)) return;
  const boundary = input.data.frameData.displayAudio?.[liveDrawing];
  return boundary?.streamId != null ? boundary : undefined;
}

function same(a, b) {
  return a?.streamId === b?.streamId && a?.resetVersion === b?.resetVersion;
}

export function followWebLive(startPublisher, attach, send) {
  let desktop, reader, retry, interrupted;
  // Registration sequences restart at one. Only the native frame clock
  // is comparable across two readers of the same stream and reset.
  let last;
  function observe(boundary, audio) {
    const time = audio.frameElapsedMs ?? -1;
    if (!same(last?.boundary, boundary) || time > last.time) {
      last = { boundary, audio, time };
    }
    if (same(interrupted, boundary) && last.time > interrupted.through) interrupted = null;
  }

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
        interrupted = { ...current.boundary, through: last.time };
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
    clearTimeout(retry?.timer);
    retry = null;
  }

  function repair(owner) {
    if (closed || reader !== owner) return;
    // Failure to attach says nothing about the last Workbench reading.
    // Preserve any earlier evidence of a lost frame or stalled meter.
    const through = owner.through();
    if (through != null && !same(interrupted, owner.boundary))
      interrupted = { ...owner.boundary, through };
    release();
    host.pause();
    const timer = setTimeout(() => {
      retry = null;
      reconcile();
    }, 1000);
    retry = { timer, boundary: owner.boundary };
  }

  function open(boundary) {
    let channel, installed;
    let through = last.time;
    let sequence = 0;
    let advanced = performance.now();
    const grid = { id: 0, centers: null };
    const owner = {
      boundary,
      sequence: () => sequence,
      through: () => (installed ? through : null),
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
        const { data } = desktop;
        const local = data.frameData.displayAudio;
        if (same(interrupted, boundary)) return;
        const { audio } = last;
        const frameData =
          audio !== local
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
        const resolved = applyBandGrid(frame, grid);
        sequence = frame.seq;
        advanced = performance.now();
        through = Math.max(through, frame.timestampMs);
        if (frame.timestampMs > last.time)
          observe(boundary, reduceLiveAudioFrame(last.audio, resolved));
        // Even if Desktop saw this observation first, it did not schedule
        // delivery. The independent channel owns the Live publication clock.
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
    observe(boundary, desktop.data.frameData.displayAudio);
    if (same(retry?.boundary, boundary)) return;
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
    desktop = last = null;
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
