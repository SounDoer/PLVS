const AUDIO_FIELDS = Object.freeze([
  "truePeakL",
  "truePeakR",
  "tpMax",
  "momentary",
  "shortTerm",
  "integrated",
  "precisionLimited",
  "mMax",
  "stMax",
  "lra",
  "correlation",
  "sideToMidDb",
  "vectorscopePairX",
  "vectorscopePairY",
  "dialogueIntegrated",
  "dialogueLra",
  "dialoguePercent",
  "dialogueActiveNow",
  "dialogueDetectionError",
]);

function freezeAudio(audio) {
  const frozen = {
    samplePeakMaxByChannel: Object.freeze(Array.from(audio?.samplePeakMaxByChannel ?? [])),
    truePeakMaxByChannel: Object.freeze(Array.from(audio?.truePeakMaxByChannel ?? [])),
    peakDb: Object.freeze(Array.from(audio?.peakDb ?? [])),
    rmsDb: Object.freeze(Array.from(audio?.rmsDb ?? [])),
    autoChannelRoles: Array.isArray(audio?.autoChannelRoles)
      ? Object.freeze([...audio.autoChannelRoles])
      : null,
  };
  for (const field of AUDIO_FIELDS) frozen[field] = audio?.[field];
  return Object.freeze(frozen);
}

/**
 * @param {boolean} dialogueActive
 */
function freezeRecord(frame, audio, generation, receivedAtMs, dialogueActive) {
  return Object.freeze({
    generation,
    sequence: Number.isSafeInteger(frame?.seq) ? frame.seq : null,
    elapsedMs: Number.isFinite(frame?.timestampMs) ? frame.timestampMs : null,
    receivedAtMs,
    loudnessLayout: typeof frame?.loudnessLayout === "string" ? frame.loudnessLayout : "unknown",
    loudnessLayoutKnown: frame?.loudnessLayoutKnown === true,
    dialogueActive: dialogueActive === true,
    audio: freezeAudio(audio),
  });
}

/**
 * Process-local owner for the latest immutable LIVE semantic sample.
 * @param {{ now?: (...args: any[]) => any }} [options]
 */
export function createLiveMeasurementOwner({ now = () => Date.now() } = {}) {
  let generation = 0;
  let latest = null;
  let pending = null;
  const listeners = new Set();

  const read = () => Object.freeze({ generation, record: latest });
  const publish = () => {
    const snapshot = read();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Measurement observers must never interrupt frame publication.
      }
    }
  };

  return {
    beginSession() {
      if (pending) return pending.generation;
      pending = { generation: generation + 1, latest: null };
      return pending.generation;
    },
    commitSession() {
      if (!pending) return generation;
      generation = pending.generation;
      latest = pending.latest;
      pending = null;
      publish();
      return generation;
    },
    abortSession() {
      pending = null;
    },
    capture(frame, audio, { dialogueActive = false } = {}) {
      const targetGeneration = pending?.generation ?? generation;
      const record = freezeRecord(frame, audio, targetGeneration, now(), dialogueActive);
      if (pending) pending.latest = record;
      else {
        latest = record;
        publish();
      }
      return record;
    },
    resetSamplePeakMax() {
      if (!latest) return;
      latest = Object.freeze({
        ...latest,
        audio: Object.freeze({
          ...latest.audio,
          samplePeakMaxByChannel: Object.freeze([]),
        }),
      });
      publish();
    },
    resetTruePeakMax() {
      if (!latest) return;
      latest = Object.freeze({
        ...latest,
        audio: Object.freeze({
          ...latest.audio,
          tpMax: -Infinity,
          truePeakMaxByChannel: Object.freeze([]),
        }),
      });
      publish();
    },
    clear() {
      generation += 1;
      latest = null;
      pending = null;
      publish();
      return generation;
    },
    read,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
