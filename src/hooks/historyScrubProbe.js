// Only compiled into the opt-in desktop fixture. Exercise the real Spectrogram
// handlers without capturing the user's pointer or reaching into React state.
import { historyProbe } from "../ipc/commands.js";

export function scheduleHistoryScrub(id, onHold, onBaseline) {
  const edge = id === 2;
  const label = edge ? "scrub edge" : "scrub";
  const left = edge ? 482 : 760;
  let cancelled = false;
  let frame = 0;
  let baseline = false;
  let hold = false;
  let status = "empty";
  let pendingSince = null;
  let waits = [];
  const timer = setTimeout(async () => {
    try {
      // This command is available only in the explicitly enabled dev instance.
      await historyProbe(id, { report: label + " begin" });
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
      const paired = ["1", "control"].includes(import.meta.env.VITE_PLVS_HISTORY_SINGLE);
      for (const mode of paired
        ? edge
          ? ["file", "reverse"]
          : ["file", "file"]
        : edge
          ? ["baseline", "file", "reverse"]
          : ["baseline", "file", "file", "baseline"]) {
        if (cancelled) return;
        baseline = mode === "baseline";
        onBaseline(baseline);
        const intervals = [];
        waits = [];
        pendingSince = null;
        const turns = mode === "reverse" ? 15 : 3;
        let gap = 0,
          longest = 0;
        const counts = { empty: 0, previous: 0, ready: 0 };
        await historyProbe(id, { report: label + " start " + mode });
        if (cancelled) return;
        const started = performance.now();
        let previous = started;
        fire("pointerdown", left);
        for (let i = 1; i <= 180; i++) {
          await new Promise((done) => {
            frame = requestAnimationFrame(done);
          });
          if (cancelled) return;
          const now = performance.now();
          intervals.push(now - previous);
          if (import.meta.env.VITE_PLVS_HISTORY_NATIVE_ONLY === "1" && !baseline) {
            counts[status]++;
            gap = status === "ready" ? 0 : gap + 1;
            longest = Math.max(longest, gap);
          }
          previous = now;
          fire(
            "pointermove",
            left + (802 - left) * (0.5 - 0.5 * Math.cos((i / 180) * turns * Math.PI))
          );
        }
        fire("pointerup", 802);
        const elapsed = performance.now() - started;
        if (import.meta.env.VITE_PLVS_HISTORY_NATIVE_ONLY === "1" && !baseline) {
          await historyProbe(id, {
            report: [
              label + " pending",
              edge ? mode : hold ? "hold" : "clear",
              counts.empty,
              counts.previous,
              counts.ready,
              ...(edge ? [longest] : []),
            ].join(" "),
          });
          if (!edge) {
            hold = true;
            onHold();
          }
        }
        intervals.sort((a, b) => a - b);
        await historyProbe(id, {
          report: [
            label + " end",
            mode,
            elapsed,
            intervals[89],
            intervals[170],
            intervals[179],
            intervals.filter((x) => x > 33.34).length,
          ].join(" "),
        });
        await new Promise((done) => setTimeout(done, 300));
        if (edge && !baseline) {
          if (status !== "ready") throw new Error("unsettled sweep");
          waits.sort((a, b) => a - b);
          const p95 = waits[Math.ceil(waits.length * 0.95) - 1] ?? 0;
          await historyProbe(id, {
            report: [label, "waits", mode, waits.length, p95, waits.at(-1) ?? 0].join(" "),
          });
        }
      }
      baseline = false;
      onBaseline(false);
      if (edge && status !== "ready") throw new Error("final target did not settle");
      await historyProbe(id, { report: label + " complete" });
    } catch (error) {
      baseline = false;
      onBaseline(false);
      void historyProbe(id, { report: label + " failed " + String(error) }).catch(() => {});
    }
  }, 2300);
  return {
    baseline: () => baseline,
    committed: (next) => {
      if (next !== "ready" && pendingSince === null) pendingSince = performance.now();
      if (next === "ready" && pendingSince !== null) {
        waits.push(performance.now() - pendingSince);
        pendingSince = null;
      }
      status = next;
    },
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    },
  };
}
