import { createSectionEncoder } from "./sectionEncoding.js";
import { historyPage } from "./visibleHistory.js";
import { projectView } from "./projectView.js";
import { encodePacket, fields } from "./wire.js";

// A soft limit between viewer groups. Always finish the current readings
// and at least one older page, even when a single group exceeds this time.
const BACKFILL_BUDGET_MS = 2;
const RETRY_MIN_MS = 32;
const RETRY_MAX_MS = 100;

// One in-flight IPC call, one replaceable input. Viewers on the same baseline
// share encoding. A late join never restarts another viewer's recovery.
export function createPublisher(send, prepare, onError = console.error) {
  let latest,
    prepared,
    timer,
    busy = false,
    stopped = false,
    dirty = false,
    queued = false;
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
    if (busy || stopped || queued) return;
    // Live channel delivery is already paced. A hidden window may delay
    // zero-delay timers. Keep discovery, backfill and slow-client waits timed.
    if (ms === 0 && latest?.live && groups.length) {
      queued = true;
      queueMicrotask(() => {
        queued = false;
        void flush();
      });
    } else timer = setTimeout(flush, ms);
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
      // No need to prepare a view when every socket is still cooling down.
      const now = performance.now();
      const eligible = groups.filter((g) => !g.retryAt || g.retryAt <= now);
      if (!eligible.length) {
        wait = Math.min(...groups.map((g) => g.retryAt - now));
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
      let order = eligible;
      let encodeSection = prepared?.encodeSection;
      if (!prepared || identity.some((x, i) => x !== prepared.identity[i])) {
        generation++;
        encodeSection = createSectionEncoder();
        // A waiting viewer also needs a fresh baseline, but must keep its
        // independent retry deadline while other viewers change sources.
        order = [{ ids: eligible.flatMap((group) => group.ids) }];
        groups = [
          ...order,
          ...groups
            .filter((g) => !eligible.includes(g))
            .map(({ ids, retryAt, delay }) => ({ ids, retryAt, delay })),
        ];
      }
      prepared = { ...next, identity, encodeSection };
      const view = projectView(next, input.data);
      // Compare against each viewer's accepted sections, even on a cache hit.
      const web = !next.config.remote && input.data.webShell;
      const frame = {
        ...view.frame,
        audio: { ...view.frame.audio },
        webTransport: web
          ? fields(web.sourceTransportState, "sourceLabel statusLabel chromeState")
          : undefined,
      };
      // Only the personal host installs config.remote. Browser guests get
      // display text, never an action, ticket or personal dashboard.
      const dashboard = next.config.remote ? input.dashboard : null;
      const labels = dashboard ? encodePacket(dashboard.labels) : undefined;
      const channelMaxima = {};
      for (const name of ["truePeakMaxByChannel", "samplePeakMaxByChannel"]) {
        channelMaxima[name] = frame.audio[name];
        delete frame.audio[name];
      }
      // An empty object explicitly clears prior maxima when the source stops providing them.
      const sections = { channelMaxima: encodePacket(channelMaxima) };
      if (web) sections.webLabels = encodePacket(web.labels);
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
        sections[name] = encodeSection(name, owner[name]);
        delete owner[name];
      }
      // History lookups use indices relative to this publication's retained
      // start. Encode every group before yielding to IPC so a Live rollover
      // cannot shift a late viewer's rows under the same timeline.
      if (order.length > 1) {
        // Keep viewers already at Live and new baselines ahead of old pages.
        // Rotate the first recovery slot without reordering the stored cursors.
        const recovering = order.filter((g) => g.more);
        const first = recovering.length > 1 ? backfillTurn++ % recovering.length : 0;
        order = [
          ...order.filter((g) => !g.more),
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
          dashboard: dashboard
            ? { ...dashboard, labels: group.labels === labels ? undefined : dashboard.labels }
            : undefined,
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
        if (!prepared || stopped) return;
        const reply = input.live
          ? await send(group.ids, packet, input.live.proof())
          : await send(group.ids, packet);
        if (stopped || reply == null) {
          stopped = true;
          return;
        }
        ids = reply.clients ?? reply;
        // No audience or rejected admission. Stop this entire batch before
        // a later group can make an unsent cursor look accepted.
        if (!ids.length) {
          groups = [];
          prepared = null;
          return;
        }
        if (reply.deferred?.length) {
          // Split before advancing any cursor. The socket still owns its
          // accepted prefix. Regenerate its next delta from that exact point.
          const delay = Math.min(RETRY_MAX_MS, group.delay ? group.delay * 2 : RETRY_MIN_MS);
          const deferred = reply.deferred;
          groups.push({ ...group, ids: deferred, delay, retryAt: performance.now() + delay });
          group.ids = group.ids.filter((id) => !deferred.includes(id));
        }
        group.retryAt = 0;
        group.delay = 0;
        group.sections = sections;
        group.labels = labels;
        group.cursor = cursor;
        group.more = more;
        if (more && group.ids.length) wait = 24;
      }
      reconcile(ids);
      for (const g of groups) {
        if (g.retryAt) wait = Math.min(wait, Math.max(0, g.retryAt - performance.now()));
        else if (!g.cursor) wait = 0;
      }
      // Once caught up the same delta applies to all current viewers.
      const ready = groups.filter((g) => g.cursor && !g.more && !g.retryAt);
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
    update(input, passive = false) {
      if (stopped) return;
      if (input) latest = input;
      if (passive) return;
      dirty = true;
      if (timer === undefined || groups.length) schedule(0);
    },
    pause() {
      // Continue audience discovery, but never renew an expired Live view.
      latest = null;
      prepared = null;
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
