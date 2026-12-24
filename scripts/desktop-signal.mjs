// Only a continuous run of fresh, advancing, quiet samples can justify
// touching a player. An unavailable observer cannot establish silence.
export function desktopSignal(initial) {
  let last = initial.seq;
  let since = 0;
  let previous;
  let attempted = false;
  return (sample, ms) => {
    let status = "unavailable";
    if (sample) {
      if (
        sample.state !== "running" ||
        sample.gen !== initial.gen ||
        sample.channels !== initial.channels
      )
        return { status: "session-changed", end: "session-changed" };
      if (Number.isSafeInteger(sample.seq)) {
        if (sample.fresh === "stale" || sample.seq <= last) status = "desktop-stalled";
        else if (sample.fresh === "fresh" && sample.peaks?.length === initial.channels) {
          if (!sample.peaks.some((x) => Number.isFinite(x) && x > -85)) status = "quiet";
          else if (Number.isFinite(sample.integrated)) status = "healthy";
        }
        last = Math.max(last, sample.seq);
      }
    }
    if (previous !== status) {
      since = ms;
      previous = status;
      attempted = false;
    }
    const elapsed = ms - since;
    const resume = status === "quiet" && !attempted && elapsed >= 60000 && elapsed < 180000;
    if (resume) attempted = true;
    const end =
      status !== "healthy" && elapsed >= 180000
        ? status === "quiet"
          ? "signal-lost"
          : status
        : null;
    return { status, resume, end };
  };
}
