import { historyPage } from "./visibleHistory.js";
import { projectView } from "./projectView.js";
import { encodePacket } from "./wire.js";

// A soft limit between viewer groups. Always finish the current readings
// and at least one older page, even when a single group exceeds this time.
const BACKFILL_BUDGET_MS = 2;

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
    backfillTurn = 0,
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
      const { truePeakMaxByChannel, samplePeakMaxByChannel, ...audio } = view.frame.audio;
      // An empty object explicitly clears prior maxima when the source stops providing them.
      const sections = {
        channelMaxima: encodePacket({ truePeakMaxByChannel, samplePeakMaxByChannel }),
      };
      const frame = { ...view.frame, audio };
      for (const name of [
        "selected",
        "vectors",
        "holds",
        "peaks",
        "bandCentersByKey",
        "spectrumResultsByKey",
        "vectorscopeResultsByKey",
        "stereoMapResultsByKey",
      ]) {
        const owner = name in frame ? frame : frame.audio;
        sections[name] = encodePacket(owner[name]);
        delete owner[name];
      }
      // History lookups use indices relative to this publication's retained
      // start. Encode every group before yielding to IPC so a Live rollover
      // cannot shift a late viewer's rows under the same timeline.
      let order = groups;
      if (groups.length > 1) {
        // Keep viewers already at Live and new baselines ahead of old pages.
        // Rotate the first recovery slot without reordering the stored cursors.
        const recovering = groups.filter((g) => g.more);
        const first = recovering.length > 1 ? backfillTurn++ % recovering.length : 0;
        order = [
          ...groups.filter((g) => !g.more),
          ...recovering.slice(first),
          ...recovering.slice(0, first),
        ];
      }
      const deadline = performance.now() + BACKFILL_BUDGET_MS;
      let advanced = false;
      const deliveries = order.map((group) => {
        const backfill = !group.more || !advanced || performance.now() < deadline;
        if (group.more) advanced = true;
        const page = historyPage(view.history, group.cursor ?? new Map(), backfill);
        const packet = encodePacket({
          generation,
          config: group.cursor ? undefined : next.config,
          frame,
          sections: Object.fromEntries(
            Object.entries(sections).filter(([key, value]) => group.sections?.[key] !== value)
          ),
          ...page.packet,
        });
        return { group, packet, cursor: page.next, more: page.more };
      });
      let ids;
      for (const { group, packet, cursor, more } of deliveries) {
        ids = await send(group.ids, packet);
        if (stopped || ids == null) {
          stopped = true;
          return;
        }
        group.sections = sections;
        group.cursor = cursor;
        group.more = more;
        if (more) wait = 24;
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
