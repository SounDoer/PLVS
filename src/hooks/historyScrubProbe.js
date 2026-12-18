// Only compiled into the opt-in desktop fixture. Exercise the real Spectrogram
// handlers without capturing the user's pointer or reaching into React state.
import { historyProbe } from "../ipc/commands.js";

export function scheduleHistoryScrub(id, onHold, onBaseline) {
  let cancelled = false;
  let frame = 0;
  let baseline = false;
  let hold = false;
  let status = "empty";
  const timer = setTimeout(async () => {
    try {
      // This command is available only in the explicitly enabled dev instance.
      await historyProbe(id, { report: "scrub begin" });
      if (cancelled) return;
      const canvas = document.elementFromPoint(780, 230);
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error("missing chart");
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 500 || rect.height > 170 || rect.right < 803)
        throw new Error("unexpected chart");
      const fire = (type, x) =>
        canvas.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 73,
            pointerType: "mouse",
            isPrimary: true,
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            clientX: x,
            clientY: 230,
            bubbles: true,
            cancelable: true,
          })
        );
      for (const mode of ["baseline", "file", "file", "baseline"]) {
        if (cancelled) return;
        baseline = mode === "baseline";
        onBaseline(baseline);
        const intervals = [];
        const counts = { empty: 0, previous: 0, ready: 0 };
        await historyProbe(id, { report: "scrub start " + mode });
        if (cancelled) return;
        const started = performance.now();
        let previous = started;
        fire("pointerdown", 760);
        for (let i = 1; i <= 180; i++) {
          await new Promise((done) => {
            frame = requestAnimationFrame(done);
          });
          if (cancelled) return;
          const now = performance.now();
          intervals.push(now - previous);
          if (import.meta.env.VITE_PLVS_HISTORY_NATIVE_ONLY === "1" && !baseline) counts[status]++;
          previous = now;
          fire("pointermove", 760 + 42 * (0.5 - 0.5 * Math.cos((i / 180) * 3 * Math.PI)));
        }
        fire("pointerup", 802);
        const elapsed = performance.now() - started;
        if (import.meta.env.VITE_PLVS_HISTORY_NATIVE_ONLY === "1" && !baseline) {
          await historyProbe(id, {
            report: [
              "scrub pending",
              hold ? "hold" : "clear",
              counts.empty,
              counts.previous,
              counts.ready,
            ].join(" "),
          });
          hold = true;
          onHold();
        }
        intervals.sort((a, b) => a - b);
        await historyProbe(id, {
          report: [
            "scrub end",
            mode,
            elapsed,
            intervals[89],
            intervals[170],
            intervals[179],
            intervals.filter((x) => x > 33.34).length,
          ].join(" "),
        });
        await new Promise((done) => setTimeout(done, 300));
      }
      baseline = false;
      onBaseline(false);
      await historyProbe(id, { report: "scrub complete" });
    } catch (error) {
      baseline = false;
      onBaseline(false);
      void historyProbe(id, { report: "scrub failed " + String(error) }).catch(() => {});
    }
  }, 2300);
  return {
    baseline: () => baseline,
    committed: (next) => {
      status = next;
    },
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    },
  };
}
