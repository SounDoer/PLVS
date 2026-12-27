import { createKernel, rasterLayout } from "./spectrogramKernel.js";
import { heatmapLevel } from "../math/heatmapProjection.js";
import { spectrogramColorFrac } from "../theme/spectrogramColormap.js";

const MiB = 1024 * 1024;

// Budget optional typed storage in one document. The existing RGBA backing,
// canvas, JS objects and garbage awaiting collection are outside this limit.
export function createSpectrogramRaster(encoded, budget = 4 * MiB) {
  const kernel = createKernel(encoded);
  const panels = new Map();
  let used = 0;

  // A channel exists only for a slow enlargement. Each message allows input,
  // layout and newer Live views to run between complete spans. Only the panel
  // frame callback may submit pixels or choose the next view.
  function defer(cache, view, resume, wake) {
    let channel;
    try {
      channel = new MessageChannel();
    } catch {
      // A restricted environment may expose the constructor but reject it.
      // Discard the partial plan. The next frame paints directly.
      release(cache);
      wake();
      return;
    }
    const job = {
      view,
      wake,
      done: false,
      close() {
        channel.port1.onmessage = null;
        channel.port1.close();
        channel.port2.close();
      },
    };
    cache.pendingRaster = job;
    cache.paintedSnaps = null;
    channel.port1.onmessage = () => {
      if (cache.pendingRaster !== job) return;
      let result;
      try {
        result = resume();
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        result = false;
      }
      if (typeof result === "function") {
        channel.port2.postMessage(0);
        return;
      }
      if (result) {
        job.done = true;
        job.close();
      } else release(cache);
      job.wake();
    };
    channel.port2.postMessage(0);
  }

  function release(cache) {
    cache.pendingRaster?.close();
    cache.pendingRaster = null;
    const panel = panels.get(cache);
    if (!panel) return;
    used -= panel.bytes;
    panels.delete(cache);
    distribute();
    cache.colors = null;
    if (panel.arena) {
      cache.imageData = null;
      cache.paintedSnaps = null;
      cache.paintedOldestMs = NaN;
    }
  }

  function distribute() {
    // Preserve small vector caches first. Under pressure, avoid splitting
    // large views into so many tiny caches that none can reuse its working set.
    const order = [...panels.values()].sort((a, b) => a.cost - b.cost || b.area - a.area);
    let left = budget;
    const large = [];
    for (const p of order) {
      p.share = 0;
      if (p.cost === Infinity) large.push(p);
      else if (p.cost <= left) {
        p.share = p.cost;
        left -= p.cost;
      }
    }
    const count = Math.min(large.length, Math.floor(left / MiB) || (left >= MiB / 2 ? 1 : 0));
    for (let i = 0; i < count; i++) large[i].share = Math.min(2 * MiB, Math.floor(left / count));
  }

  function prepare(cache, count, compatible, overlap, growing = false) {
    const { W, H } = cache;
    const limit = Math.min(4 * W, Math.floor(MiB / H));
    const rows = Math.min(limit, 2 ** Math.ceil(Math.log2(count)));
    const cost = count <= limit ? 2 * rows * H : Infinity;
    let p = panels.get(cache);
    if (!p) {
      p = { bytes: 0, area: W * H, weak: 0, share: 0 };
      panels.set(cache, p);
    }
    if (p.cost !== cost || p.area !== W * H) {
      p.cost = cost;
      p.area = W * H;
      distribute();
    }
    if (!compatible) {
      cache.colors = null;
      p.plan = null;
    }
    p.weak = overlap ? 0 : p.weak + 1;
    if (p.arena && p.share > p.allowance * 1.4) p.growth++;
    else p.growth = 0;
    if (
      p.bytes &&
      (p.bytes > p.share ||
        p.growth >= 8 ||
        p.weak >= 4 ||
        (p.arena ? cost !== Infinity : p.bytes !== cost))
    ) {
      if (p.arena) cache.imageData = null;
      cache.colors = null;
      used -= p.bytes;
      p.bytes = 0;
      p.arena = null;
      p.plan = null;
    }
    if (!p.share || p.failed) return null;
    if (cost !== Infinity) {
      if (!compatible || !overlap) return null;
      if (!p.bytes) {
        if (used + cost > budget) return null;
        used += cost;
        p.bytes = cost;
      }
      return { rows };
    }
    if (!overlap || W >= 8192) {
      p.plan = null;
      return null;
    }
    if (!p.arena) {
      const allowance = Math.min(p.share, budget - used);
      const layout = rasterLayout(W, H, allowance, cache.projection?.offsets.length);
      if (!layout) return null;
      try {
        p.arena = kernel.allocate(layout);
      } catch {
        p.failed = true;
        return null;
      }
      p.bytes = layout.charge;
      used += p.bytes;
      p.allowance = allowance;
      cache.imageData = p.arena.image;
    }
    p.plan ??= createPlan(p.arena, kernel, growing);
    return { plan: p.plan };
  }
  function shift(cache, amount, end) {
    panels.get(cache)?.plan?.shift(amount, end);
  }
  return {
    prepare,
    defer,
    release,
    shift,
    get bytes() {
      return used;
    },
  };
}

// Only receiver-owned immutable arrays have an identity across published views.
// Remap pixels by that identity after the normal painter resolves the exact time
// coverage. An evicted column needs just one byte per row: alpha is the color step.
function createPlan(arena, kernel, growing) {
  const { image, capacity, pick, stash } = arena;
  const { width, height } = image;
  const owners = new Array(width);
  const slots = [],
    free = [];
  let visible = [],
    cursor = 0,
    frame = 0;
  let keys = new WeakMap(),
    previous = new WeakMap(),
    recorded = 0;
  let valid = true;
  let coldProjection, coldSpan;

  function shift(amount, end) {
    for (const entry of visible) {
      entry.x -= amount;
      if (entry.x >= end) entry.x = -1;
    }
  }
  function add(snap, from, to) {
    if (snap.dbAt || typeof snap.dbList !== "object") {
      valid = false;
      return;
    }
    let entry = keys.get(snap.dbList);
    if (!entry) {
      entry = previous.get(snap.dbList) ?? { slot: -1, x: -1 };
      keys.set(snap.dbList, entry);
      recorded++;
    }
    owners.fill({ entry, snap }, from, to);
  }

  // Never overwrite a slot that is about to be restored. Limit eviction
  // search to a single traversal of the table across this whole frame.
  function saveEvictions() {
    let probes = capacity,
      saved = 0;
    for (const entry of visible) {
      if (entry.x < 0 || entry.used === frame || entry.slot >= 0) continue;
      let slot = free.pop();
      if (slot === undefined && slots.length < capacity) slot = slots.length;
      while (slot === undefined && probes > 0) {
        probes--;
        const index = cursor;
        cursor = (cursor + 1) % capacity;
        if (slots[index].used === frame) continue;
        slots[index].slot = -1;
        slot = index;
      }
      if (slot === undefined) break;
      slots[slot] = entry;
      entry.slot = slot;
      entry.used = frame;
      stash[2 * saved] = 4 * entry.x + 3;
      stash[2 * saved + 1] = slot;
      saved++;
    }
    return saved;
  }

  function finish(words, packed, projection, floor, paintSpan) {
    if (!valid) return false;
    frame++;
    let missing = 0;
    let reuse = false;
    const next = [];
    for (let x = 0; x < width; x++) {
      const entry = owners[x]?.entry;
      pick[x] = -1;
      if (!entry) continue;
      if (entry.used !== frame) {
        entry.used = frame;
        next.push(entry);
      }
      if (entry.frame === frame - 1 && entry.x >= 0) pick[x] = entry.x;
      else if (entry.slot >= 0) pick[x] = -2 - entry.slot;
      if (pick[x] !== -1) reuse = true;
      else missing++;
    }
    const saved = saveEvictions();
    if (!reuse && !saved) words.fill(0);
    else if (
      !kernel.apply(arena, words, packed, saved, (y) => {
        for (let x = 0; x < width; x++) {
          const snap = owners[x]?.snap;
          words[y * width + x] = snap
            ? packed[
                Math.round(spectrogramColorFrac(heatmapLevel(projection, snap, y), floor) * 255)
              ]
            : 0;
        }
      })
    )
      return false;

    // An enlarged image can start with millions of uncached pixels. Keep
    // small repairs on the direct path without packing a whole input vector.
    const cold = missing * height >= 65536;
    if (cold && projection !== coldProjection) {
      coldSpan = kernel.spanPainter(arena, projection);
      coldProjection = projection;
    }
    if (cold && coldSpan) arena.palette.set(packed);

    // A moving time grid can expose another batch of uncached columns on
    // the next view. Limit deferral to two passes so Live cannot starve.
    const slice = growing && cold && frame <= 2 && typeof MessageChannel === "function";
    let x = 0;
    let remaining = missing;
    return paint();

    function paint() {
      const start = slice ? performance.now() : 0;
      const first = x === 0;
      let checkAt = x + 8;
      // Respect last-writer ownership for overlapping spans. Only misses
      // evaluate levels. A failed native write invalidates the entire plan.
      while (x < width) {
        const owner = owners[x];
        if (!owner) {
          x++;
          continue;
        }
        const { entry, snap } = owner;
        entry.x = x;
        entry.frame = frame;
        if (pick[x] !== -1) {
          x++;
          continue;
        }
        let end = x + 1;
        while (end < width && owners[end] === owner) end++;
        if (cold && coldSpan && snap.dbList.length === projection.offsets.length) {
          if (!coldSpan(x, end, snap.dbList, floor)) return false;
        } else paintSpan(words, width, height, x, end, snap, projection, packed, floor);
        remaining -= end - x;
        x = end;
        if (slice && x >= checkAt && x < width) {
          const elapsed = performance.now() - start;
          // Avoid adding a frame on fast guests already over halfway through
          // the misses at the first deadline. Keep checking for a slow tail.
          const nearEnd = first && 2 * remaining <= missing;
          if (elapsed >= (nearEnd ? 16 : 8)) return paint;
          checkAt = x + 8;
        }
      }
      for (const entry of next) {
        if (entry.slot < 0) continue;
        slots[entry.slot] = null;
        free.push(entry.slot);
        entry.slot = -1;
      }
      visible = next;
      owners.fill(null);
      if (recorded > 2 * Math.max(width, capacity)) {
        previous = keys;
        keys = new WeakMap();
        recorded = 0;
      }
      return true;
    }
  }
  return { add, finish, shift };
}
