import { historyPage } from "./visibleHistory.js";
import { projectView } from "./projectView.js";
import { encodePacket } from "./wire.js";

// One in-flight IPC call, one replaceable input. Viewers on the same baseline
// share encoding. A late join never restarts another viewer's recovery.
export function createPublisher(send, prepare, onError = console.error) {
  let latest,
    prepared,
    timer,
    busy = false,
    stopped = false,
    dirty = false;
  let groups = [],
    generation = 0;
  function reconcile(ids) {
    const joined = new Set(ids);
    groups = groups.filter((group) => {
      group.ids = group.ids.filter((id) => joined.delete(id));
      return group.ids.length;
    });
    if (joined.size) groups.push({ ids: [...joined] });
  }
  function schedule(ms) {
    clearTimeout(timer);
    if (!busy && !stopped) timer = setTimeout(flush, ms);
  }
  async function flush() {
    if (busy || stopped) return;
    busy = true;
    dirty = false;
    let wait = 400;
    try {
      if (!groups.length || !latest) {
        const ids = await send([], null);
        if (ids == null) {
          stopped = true;
          return;
        }
        reconcile(ids);
        if (groups.length && latest) wait = 0;
        else prepared = null;
        return;
      }
      const input = latest;
      const next = prepare(input, prepared);
      const { historyData: h, frameData: f } = input.data;
      const identity = [
        next.config,
        f.measurementResetEpoch,
        h.sourceMode,
        h.selectedOffset >= 0,
        h.histSourceList,
        h.fileDisplayIntake,
      ];
      if (!prepared || identity.some((x, i) => x !== prepared.identity[i])) {
        generation++;
        groups = [{ ids: groups.flatMap((group) => group.ids) }];
      }
      prepared = { ...next, identity };
      const view = projectView(next, input.data);
      // Equal sections need no retransmission on ordered sockets. Compare
      // their wire values, since live trackers mutate arrays in place.
      const sections = {};
      const frame = { ...view.frame, audio: { ...view.frame.audio } };
      for (const name of [
        "selected",
        "vectors",
        "holds",
        "peaks",
        "spectrumResultsByKey",
        "vectorscopeResultsByKey",
        "stereoMapResultsByKey",
      ]) {
        const owner = name in frame ? frame : frame.audio;
        sections[name] = encodePacket(owner[name]);
        delete owner[name];
      }
      let ids;
      for (const group of groups) {
        const page = historyPage(view.history, group.cursor ?? new Map());
        const packet = encodePacket({
          generation,
          config: group.cursor ? undefined : next.config,
          frame,
          sections: Object.fromEntries(
            Object.entries(sections).filter(([key, value]) => group.sections?.[key] !== value)
          ),
          ...page.packet,
        });
        ids = await send(group.ids, packet);
        if (stopped || ids == null) {
          stopped = true;
          return;
        }
        group.sections = sections;
        group.cursor = page.next;
        group.more = page.more;
        if (page.more) wait = 24;
      }
      reconcile(ids);
      if (groups.some((g) => !g.cursor)) wait = 0;
      // Once caught up the same delta applies to all current viewers.
      const ready = groups.filter((g) => g.cursor && !g.more);
      if (ready.length > 1)
        groups = [
          ...groups.filter((g) => !ready.includes(g)),
          { ...ready[0], ids: ready.flatMap((g) => g.ids) },
        ];
      if (!groups.length) prepared = null;
    } catch (error) {
      groups = [];
      prepared = null;
      onError(error);
      wait = 1000;
    } finally {
      busy = false;
      schedule(dirty && groups.length ? 0 : wait);
    }
  }
  return {
    update(input) {
      if (stopped) return;
      if (input) latest = input;
      dirty = true;
      if (timer === undefined || groups.length) schedule(0);
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      latest = null;
      prepared = null;
      groups = [];
    },
  };
}
