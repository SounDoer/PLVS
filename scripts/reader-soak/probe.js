// Only bundled into the dedicated diagnostic app. No USB or network traffic.
import { openLiveReader } from "../../src/runtime/liveReader.js";
import { attachLiveReader } from "../../src/ipc/liveReader.js";

const settings = {
  workspace: { tree: null, panelsById: {}, panelOrder: [] },
  followDesktop: true,
  historyRetentionSec: 14400,
};
const peers = [];
const errors = [];
const events = [];
const failed = (error) => {
  if (errors.length < 8) errors.push(String(error));
};
let started = false;
let holding = false;
let reconnecting = false;
let repeats = 0;
function event(name) {
  events.push({
    name,
    at: Date.now(),
    frames: peers.map((p) => p.frames),
    ids: peers.map((p) => p.reader?.read().readerId),
  });
  if (events.length > 16) events.shift();
}

// Hold only the most recent cumulative acknowledgement on each stream.
async function attach(index) {
  const p = { frames: 0, publications: 0, lastWall: 0, maxGap: 0, skipped: 0, archiveSkipped: 0 };
  peers[index] = p;
  let last;
  const held = new Map();
  p.reader = await openLiveReader({
    settings,
    failed,
    schedule: (paint) => setTimeout(paint, index ? 80 : 32),
    publish() {
      p.publications++;
    },
    attach: async (requests, receive, observe) => {
      const channel = await attachLiveReader(
        requests,
        (message) => {
          if (message?.seq && message.liveBoundary) {
            const now = Date.now();
            const b = message.liveBoundary;
            if (last && last.stream === b.streamId && last.measurement === b.measurementId) {
              p.maxGap = Math.max(p.maxGap, now - p.lastWall);
              if (message.historySequence > last.sequence + 1)
                p.skipped += message.historySequence - last.sequence - 1;
            }
            if (message.historySkipped) p.archiveSkipped++;
            p.lastWall = now;
            p.frames++;
            last = {
              stream: b.streamId,
              measurement: b.measurementId,
              sequence: message.historySequence,
            };
            if (index && !started) {
              started = true;
              setTimeout(exercise, 1200);
              setInterval(exercise, 1800000);
            }
          }
          receive(message);
        },
        observe
      );
      p.release = async () => {
        for (const [id, seq] of held) await channel.ack(id, seq);
        held.clear();
      };
      return {
        ...channel,
        async ack(id, seq, loss) {
          if (index && holding && !loss) {
            held.set(id, seq);
            return;
          }
          return channel.ack(id, seq, loss);
        },
      };
    },
  });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function exercise() {
  runExercise().catch(failed);
}
async function runExercise() {
  holding = true;
  event("hold");
  await wait(3800);
  event("blocked");
  await wait(2000);
  event("release");
  holding = false;
  await peers[1].release();
  await wait(3000);
  event("recovered");
  if (repeats++ % 2 === 0) {
    reconnecting = true;
    event("detach");
    await peers[1].reader.detach();
    await wait(1600);
    await attach(1);
    reconnecting = false;
    event("reattach");
  }
}

Promise.all([attach(0), attach(1)]).catch(failed);
export function readerStatus() {
  return {
    errors,
    events,
    holding,
    reconnecting,
    repeats,
    peers: peers.map((p) => {
      const { reader, release, ...stats } = p;
      if (!reader) return stats;
      const v = reader.read();
      const hist = v.intake.getLoudnessHistory();
      return {
        ...stats,
        id: v.readerId,
        stream: v.boundary.streamId,
        measurement: v.boundary.measurementId,
        time: v.measurementTimeMs,
        level: v.displayAudio?.integrated,
        count: hist.length,
        first: hist.length ? hist.timestampAt(0) : null,
        last: hist.length ? hist.timestampAt(hist.length - 1) : null,
      };
    }),
  };
}
