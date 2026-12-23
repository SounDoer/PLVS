import { waitingForLiveBands } from "./panelEmptyMessages.js";

// A resumed stream publishes meters before its first full spectral window.
// Carry only the previous drawing, never a history row or a Hold sample.
// Retire each key on its first result, even when that result is silence.
export function resumeBands(audio) {
  return {
    spectrumResultsByKey: { ...audio.spectrumResultsByKey },
    stereoMapResultsByKey: { ...audio.stereoMapResultsByKey },
  };
}

export function advanceResumeBands(pending, audio) {
  // Bound missing results if a request disappears during startup. The frame
  // timestamp is relative to this stream, independent of the session offset.
  if (!waitingForLiveBands(audio.frameElapsedMs)) return null;
  let waiting = false;
  for (const [name, field] of [
    ["spectrumResultsByKey", "smoothDb"],
    ["stereoMapResultsByKey", "pl"],
  ]) {
    for (const key of Object.keys(pending[name])) {
      if (audio[name]?.[key]?.[field]?.length) delete pending[name][key];
      else waiting = true;
    }
  }
  return waiting ? pending : null;
}

export function displayWithResumeBands(audio, pending) {
  if (!pending) return audio;
  return {
    ...audio,
    spectrumResultsByKey: { ...audio.spectrumResultsByKey, ...pending.spectrumResultsByKey },
    stereoMapResultsByKey: { ...audio.stereoMapResultsByKey, ...pending.stereoMapResultsByKey },
  };
}
