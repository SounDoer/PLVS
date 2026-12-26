// The fixed memory begins with the actual ImageData. The remaining bytes hold
// one row, the column plan, save and move pairs, the palette and color steps.
const PAGE = 65536;
export function rasterLayout(width, height, allowance) {
  // Leave room for rounding to Wasm pages and bookkeeping. Avoid making a
  // second image when a small remaining share would buy almost no columns.
  const capacity = Math.min(
    4 * width,
    Math.floor((allowance - 2 * PAGE - 128 * width) / (height + 80))
  );
  const start = 4 * width * height;
  const bytes = start + 24 * width + 1024 + capacity * height;
  const pages = Math.ceil(bytes / PAGE);
  const charge = pages * PAGE - start;
  if (allowance < 524288 || capacity < 1 || bytes >= 0x7fffffff || charge > allowance) return null;
  return { width, height, capacity, start, bytes, pages, charge };
}

function views(buffer, layout, kernel) {
  const { width, height, start, capacity } = layout;
  const image = new ImageData(new Uint8ClampedArray(buffer, 0, start), width, height);
  if (image.data.buffer !== buffer || image.data.byteOffset !== 0)
    throw Error("ImageData copied its input");
  return {
    image,
    kernel,
    capacity,
    line: new Uint32Array(buffer, start, width),
    pick: new Int32Array(buffer, start + 4 * width, width),
    stash: new Uint32Array(buffer, start + 8 * width, width * 2),
    palette: new Uint32Array(buffer, start + 16 * width, 256),
    ops: new Uint32Array(buffer, start + 16 * width + 1024, width * 2),
    vectors: new Uint8Array(buffer, start + 24 * width + 1024, capacity * height),
  };
}

// One capability decision per guest. No fetch, shared memory or policy exemption.
export function createKernel(encoded) {
  let compiled,
    disabled = false;
  function allocate(layout) {
    if (!disabled)
      try {
        compiled ??= new WebAssembly.Module(Uint8Array.from(atob(encoded), (v) => v.charCodeAt(0)));
        const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages });
        const kernel = new WebAssembly.Instance(compiled, { env: { memory } }).exports;
        const { scan, batch, cursor } = kernel;
        if (
          typeof scan !== "function" ||
          typeof batch !== "function" ||
          !(cursor instanceof WebAssembly.Global)
        )
          throw Error("Invalid raster module");
        // Exercise a two-pixel move before exposing the image.
        const test = new Uint32Array(memory.buffer, 0, 32);
        test[1] = 0x12345678;
        test[8] = 4;
        batch(8, 1, 1, 16, 0, 32, 8, 48, 0, 56, 0, 64, 96);
        if (test[0] !== test[1] || cursor.value !== 0) throw Error("Invalid move");
        test.fill(0);
        return views(memory.buffer, layout, kernel);
      } catch {
        disabled = true;
      }
    return views(new ArrayBuffer(layout.bytes), layout, null);
  }

  function apply(arena, words, packed, saved, repaintRow) {
    const {
      kernel,
      image: { width, height },
    } = arena;
    let start = 0;
    if (kernel && !disabled) {
      try {
        kernel.cursor.value = -1;
        arena.palette.set(packed);
        execute(arena, saved);
        return true;
      } catch (error) {
        disabled = true;
        const y = kernel.cursor.value / (4 * width);
        // Only a marked row of our fixed, row-local kernel can be resumed.
        // A trap during the save phase leaves no reliable checkpoint.
        if (
          !(error instanceof WebAssembly.RuntimeError) ||
          !Number.isInteger(y) ||
          y < 0 ||
          y >= height
        )
          return false;
        repaintRow(y);
        start = y + 1;
      }
    }
    scanRows(arena, words, packed, saved, start);
    return true;
  }
  return { allocate, apply };
}

// Each pick names an old column, a gap (-1), or a saved step vector (-2-slot).
// Take a copy before the first write, even if pixels move in both directions.
function scanRows(arena, words, packed, saved, start) {
  const { image, capacity, line, pick, stash, vectors } = arena;
  const { width, height, data } = image;
  for (let y = start; y < height; y++) {
    const offset = y * width,
      base = y * capacity;
    line.set(words.subarray(offset, offset + width));
    for (let i = 0; i < 2 * saved; i += 2)
      vectors[base + stash[i + 1]] = data[offset * 4 + stash[i]];
    for (let x = 0; x < width; x++) {
      const source = pick[x];
      words[offset + x] =
        source >= 0 ? line[source] : source === -1 ? 0 : packed[vectors[base - 2 - source]];
    }
  }
}

function execute(arena, saved) {
  const { image, capacity, line, pick, stash, palette, ops, vectors, kernel } = arena;
  const { width, height } = image;
  let moves = 0,
    restores = 0,
    left = false,
    right = false;
  for (let x = 0; x < width; x++) {
    const source = pick[x];
    if (source >= 0 && source !== x) {
      moves++;
      if (source > x) left = true;
      else right = true;
    } else if (source < -1) restores++;
  }
  if (left && right) {
    kernel.scan(
      width * 4,
      height,
      capacity,
      line.byteOffset,
      pick.byteOffset,
      stash.byteOffset,
      saved,
      palette.byteOffset,
      vectors.byteOffset
    );
    return;
  }
  // In-place moves must run in dependency order. Restores and clears
  // come last so no write destroys a donor that is still needed.
  let move = 0,
    restore = moves * 2,
    clear = (moves + restores) * 2;
  for (let i = 0; i < width; i++) {
    const x = right ? width - 1 - i : i,
      source = pick[x];
    if (source === x) continue;
    if (source >= 0) {
      ops[move++] = 4 * source;
      ops[move++] = 4 * x;
    } else if (source < -1) {
      ops[restore++] = -2 - source;
      ops[restore++] = 4 * x;
    } else {
      ops[clear + 1] = 4 * x;
      clear += 2;
    }
  }
  const base = ops.byteOffset;
  kernel.batch(
    width * 4,
    height,
    capacity,
    stash.byteOffset,
    saved * 8,
    base,
    move * 4,
    base + move * 4,
    (restore - move) * 4,
    base + restore * 4,
    (clear - restore) * 4,
    palette.byteOffset,
    vectors.byteOffset
  );
}
