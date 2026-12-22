import { vi } from "vitest";

// In-memory native channel and archive shared by the Live reader and device bridge tests.
export function selection(revision, targetMs = null, generation = 10) {
  return {
    stamp: { generation, revision },
    position:
      targetMs == null
        ? null
        : {
            token: 22,
            firstSequence: 1,
            sequence: 4,
            startMs: 100,
            endMs: 800,
            sampleRate: 48000,
            targetMs,
          },
  };
}
export function observation(sequence, timestampMs = sequence * 100, peak = -24) {
  return {
    sequence,
    frame: {
      timestampMs,
      peakDb: [peak, peak],
      rmsDb: [peak, peak],
      integrated: -16,
      lufsMomentary: -20,
      truePeakMaxDbtp: -1,
      samplePeakMaxByChannel: [-2, -2],
      truePeakMaxByChannel: [-1, -1],
      loudnessHistTick: { timestampMs, integrated: -16, lufsMomentary: -20 },
      visualHistTick: { timestampMs },
    },
  };
}

export function readerSession() {
  const frames = new Map();
  const clients = [];
  let boundary = {
    streamId: 1,
    measurementId: 1,
    resetVersion: 1,
    afterMessages: 0,
    droppedChunks: 0,
  };
  let snapshot = selection(0);
  let processedSequence = 0;
  let state = {};
  const attach = vi.fn(async (requests, receive, observe) => {
    const readerId = clients.length + 1;
    let version = 1;
    const inspect = () => ({
      ...state,
      readerId,
      version,
      boundary,
      history: { snapshot, processedSequence },
      format: { channels: 4, sampleRate: 48000 },
      bandGridCentersHz: [1000],
    });
    const client = {
      state: inspect(),
      receive,
      observe,
      requests,
      inspect: vi.fn(async () => inspect()),
      configure: vi.fn(async (replacement, expected, stream) => {
        if (expected !== version || stream !== boundary.streamId) throw new Error("Stale version");
        client.requests = replacement;
        return ++version;
      }),
      ack: vi.fn(async () => {}),
      detach: vi.fn(async () => {}),
      readGap: vi.fn(async ({ after, before }) => {
        const through = Math.min(processedSequence, before - 1, after + 2);
        return {
          through,
          rows: [...frames.values()].filter(
            (row) => row.sequence > after && row.sequence <= through
          ),
        };
      }),
      send(seq, index = seq, extra = {}) {
        const { frame } = frames.get(index) ?? observation(index);
        receive({
          ...frame,
          seq,
          historyGeneration: snapshot.stamp.generation,
          historySequence: index,
          liveBoundary: boundary,
          readerVersion: version,
          ackRequested: true,
          ...extra,
        });
      },
    };
    clients.push(client);
    return client;
  });
  return {
    clients,
    attach,
    state(update) {
      state = update;
    },
    replaceArchive() {
      frames.clear();
      processedSequence = 0;
      snapshot = selection(0, null, snapshot.stamp.generation + 1);
    },
    record(...rows) {
      for (const row of rows) {
        processedSequence = Math.max(processedSequence, row.sequence);
        frames.set(row.sequence, row);
      }
    },
    select(next) {
      snapshot = next;
      for (const c of clients) c.observe(snapshot);
    },
    control(changes) {
      boundary = { ...boundary, ...changes };
      for (const c of clients) c.receive({ readerStateChanged: true });
    },
  };
}
