// Only the Web Display build sees this compiler. Each operation consumes pairs of
// byte offsets or step indices. Emit eight operations per iteration and a scalar tail.
import wabt from "wabt";

function operations(list, bytes, instruction) {
  function loop(count) {
    const body = Array.from({ length: count }, (_, i) => {
      const load = (offset) => `(i32.load offset=${8 * i + offset} (local.get $ptr))`;
      return instruction(load(0), load(4));
    });
    return `(block $done (loop $items
      (br_if $done (i32.gt_u (i32.add (local.get $ptr) (i32.const ${8 * count})) (local.get $end)))
      ${body.join("\n")}
      (local.set $ptr (i32.add (local.get $ptr) (i32.const ${8 * count}))) (br $items)))`;
  }
  return `(local.set $ptr (local.get $${list}))
    (local.set $end (i32.add (local.get $ptr) (local.get $${bytes})))
    ${loop(8)}
    ${loop(1)}`;
}

// A valid cursor is the byte offset of the current row after its spills are saved.
// No operation can read another image row. JS validates the marker on a trap.
const source = `(module
 (import "env" "memory" (memory 1))
 (global $cursor (export "cursor") (mut i32) (i32.const -1))
 ;; All source taps, coverage and rounding come from JS. The memory starts with ImageData.
 (func (export "scan") (param $width i32) (param $height i32) (param $cap i32)
   (param $line i32) (param $indices i32) (param $stash i32) (param $count i32)
   (param $palette i32) (param $steps i32)
   (local $row i32) (local $ptr i32) (local $end i32) (local $s i32)
   (local $out i32) (local $v i32)
   (loop $y (global.set $cursor (i32.const -1))
    (memory.copy (local.get $line) (local.get $row) (local.get $width))
    (if (local.get $count) (then
      (local.set $ptr (local.get $stash))
      (local.set $end (i32.add (local.get $ptr) (i32.shl (local.get $count) (i32.const 3))))
      (loop $save
       (i32.store8 (i32.add (local.get $steps) (i32.load offset=4 (local.get $ptr)))
          (i32.load8_u (i32.add (local.get $row) (i32.load (local.get $ptr)))))
       (local.set $ptr (i32.add (local.get $ptr) (i32.const 8)))
       (br_if $save (i32.lt_u (local.get $ptr) (local.get $end))))))
    (global.set $cursor (local.get $row))
    (local.set $ptr (local.get $indices))
    (local.set $end (i32.add (local.get $ptr) (local.get $width)))
    (local.set $out (local.get $row))
    (loop $x
     (local.set $s (i32.load (local.get $ptr)))
     (if (i32.ge_s (local.get $s) (i32.const 0))
      (then (local.set $v (i32.load (i32.add (local.get $line) (i32.shl (local.get $s) (i32.const 2))))))
      (else
       (local.set $v (i32.const 0))
       (if (i32.ne (local.get $s) (i32.const -1))
        (then
         (local.set $v (i32.load (i32.add (local.get $palette)
          (i32.shl (i32.load8_u (i32.sub (i32.sub (local.get $steps) (i32.const 2)) (local.get $s))) (i32.const 2)))))))))
     (i32.store (local.get $out) (local.get $v))
     (local.set $out (i32.add (local.get $out) (i32.const 4)))
     (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
     (br_if $x (i32.lt_u (local.get $ptr) (local.get $end))))
    (local.set $steps (i32.add (local.get $steps) (local.get $cap)))
    (local.set $row (local.get $out))
    (local.set $height (i32.sub (local.get $height) (i32.const 1)))
    (br_if $y (local.get $height))))
 (func (export "batch") (param $stride i32)(param $rows i32)(param $cap i32)
  (param $stash i32)(param $saved i32)(param $move i32)(param $moved i32)
  (param $restore i32)(param $restored i32)(param $clear i32)(param $zeros i32)
  (param $palette i32)(param $steps i32)
  (local $row i32)(local $ptr i32)(local $end i32)
  (loop $rowsLoop (global.set $cursor (i32.const -1))

    ${operations(
      "stash",
      "saved",
      (from, to) => `(i32.store8 (i32.add (local.get $steps) ${to})
      (i32.load8_u (i32.add (local.get $row) ${from})))`
    )}
    (global.set $cursor (local.get $row))
    ${operations(
      "move",
      "moved",
      (from, to) => `(i32.store (i32.add (local.get $row) ${to})
      (i32.load (i32.add (local.get $row) ${from})))`
    )}
    ${operations(
      "restore",
      "restored",
      (from, to) => `(i32.store (i32.add (local.get $row) ${to})
      (i32.load (i32.add (local.get $palette)
        (i32.shl (i32.load8_u (i32.add (local.get $steps) ${from})) (i32.const 2)))))`
    )}
    ${operations("clear", "zeros", (_, to) => `(i32.store (i32.add (local.get $row) ${to}) (i32.const 0))`)}
    (local.set $steps (i32.add (local.get $steps) (local.get $cap)))
 (local.set $row (i32.add (local.get $row) (local.get $stride)))
 (local.set $rows (i32.sub (local.get $rows) (i32.const 1)))
 (br_if $rowsLoop (local.get $rows)))))`;

export async function spectrogramKernel() {
  const compiler = await wabt();
  const module = compiler.parseWat("spectrogram.wat", source);
  try {
    module.validate();
    return Buffer.from(module.toBinary({}).buffer).toString("base64");
  } finally {
    module.destroy();
  }
}
