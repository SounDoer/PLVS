// Only the Web Display build sees this compiler. The move and save loops consume pairs of
// byte offsets or step indices. Emit eight operations per iteration and a scalar tail.
import wabt from "wabt";
import { SPECTROGRAM_DB_MIN, SPECTROGRAM_DB_MAX } from "../src/config/scales.js";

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
 ;; Cold spans after resize have no previous pixels. Keep the operation order of
 ;; heatmapLevel and spectrogramColorFrac, including tilt after interpolation.
 (func $at (param $base i32) (param $i i32) (result f64)
   (f64.load (i32.add (local.get $base) (i32.shl (local.get $i) (i32.const 3)))))
 (func $level (param $row i32) (param $values i32) (param $offsets i32) (result f64)
   (local $i i32) (local $end i32) (local $mix f64) (local $raw f64)
   (local $tilt f64) (local $db f64) (local $candidate f64)
   (local.set $i (i32.load (local.get $row)))
   (local.set $end (i32.load offset=4 (local.get $row)))
   (local.set $mix (f64.load offset=8 (local.get $row)))
   (local.set $raw (call $at (local.get $values) (local.get $i)))
   (local.set $tilt (call $at (local.get $offsets) (local.get $i)))
   (local.set $i (i32.add (local.get $i) (i32.const 1)))
   (if (f64.gt (local.get $mix) (f64.const 0)) (then
     (local.set $raw (f64.add (local.get $raw)
       (f64.mul (f64.sub (call $at (local.get $values) (local.get $i)) (local.get $raw)) (local.get $mix))))
     (return (f64.add (f64.add (local.get $raw) (local.get $tilt))
       (f64.mul (f64.sub (call $at (local.get $offsets) (local.get $i)) (local.get $tilt)) (local.get $mix))))))
   (local.set $db (f64.add (local.get $raw) (local.get $tilt)))
   (block $done (loop $bands
     (br_if $done (i32.ge_s (local.get $i) (local.get $end)))
     (local.set $candidate (f64.add (call $at (local.get $values) (local.get $i))
                                   (call $at (local.get $offsets) (local.get $i))))
     (if (f64.gt (local.get $candidate) (local.get $db))
       (then (local.set $db (local.get $candidate))))
     (local.set $i (i32.add (local.get $i) (i32.const 1)))
     (br $bands)))
   (local.get $db))
 (func $step (param $db f64) (param $floor f64) (result i32)
   (local $scaled f64) (local $whole f64)
   (if (i32.or (i32.eqz (f64.lt (local.get $db) (f64.const inf)))
               (f64.le (local.get $db) (local.get $floor))) (then (return (i32.const 0))))
   (if (f64.le (local.get $db) (f64.const ${SPECTROGRAM_DB_MIN})) (then (return (i32.const 0))))
   (if (f64.ge (local.get $db) (f64.const ${SPECTROGRAM_DB_MAX})) (then (return (i32.const 255))))
   (local.set $scaled (f64.mul (f64.div (f64.sub (local.get $db) (f64.const ${SPECTROGRAM_DB_MIN}))
     (f64.const ${SPECTROGRAM_DB_MAX - SPECTROGRAM_DB_MIN})) (f64.const 255)))
   ;; Math.round for nonnegative values. Adding 0.5 first can round up a near tie.
   (local.set $whole (f64.floor (local.get $scaled)))
   (i32.add (i32.trunc_f64_u (local.get $whole))
     (f64.ge (f64.sub (local.get $scaled) (local.get $whole)) (f64.const 0.5))))
 (func (export "span") (param $out i32) (param $columns i32) (param $stride i32)
   (param $row i32) (param $offsets i32) (param $values i32) (param $palette i32) (param $floor f64)
   (local $color i32) (local $x i32)
   (loop $paint
     (local.set $color (i32.load (i32.add (local.get $palette)
       (i32.shl (call $step (call $level (local.get $row) (local.get $values) (local.get $offsets))
         (local.get $floor)) (i32.const 2)))))
     (local.set $x (i32.const 0))
     (loop $span
       (i32.store (i32.add (local.get $out) (local.get $x)) (local.get $color))
       (local.set $x (i32.add (local.get $x) (i32.const 4)))
       (br_if $span (i32.lt_u (local.get $x) (local.get $columns))))
     (local.set $row (i32.add (local.get $row) (i32.const 16)))
     (local.set $out (i32.add (local.get $out) (local.get $stride)))
     (br_if $paint (i32.lt_u (local.get $row) (local.get $offsets)))))
 ;; JS resolves time coverage and column ownership. The memory starts with ImageData.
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
