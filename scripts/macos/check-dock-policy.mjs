// Also called directly by the macOS native job, which has Node but no npm install.
import process from "node:process";
import { strictEqual } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

strictEqual(process.platform, "darwin", "The Dock policy check requires macOS and AppKit");
const directory = mkdtempSync(join(tmpdir(), "plvs-dock-policy-"));
try {
  const source = join(directory, "policy.m");
  const binary = join(directory, "policy");
  writeFileSync(
    source,
    `
#import "dock_window_policy.h"
#include <assert.h>
int main(void) {
  NSRect display = NSMakeRect(-1512, 200, 1512, 982);
  NSRect desktop = NSMakeRect(-1512, 270, 1512, 874);
  NSEdgeInsets safe = NSEdgeInsetsMake(38, 0, 0, 0);
  assert(NSEqualRects(plvs_dock_frame(desktop, display, safe, NO, YES, 150), NSMakeRect(-1512, 994, 1512, 150)));
  assert(NSEqualRects(plvs_dock_frame(desktop, display, safe, YES, YES, 150), NSMakeRect(-1512, 994, 1512, 150)));
  assert(NSEqualRects(plvs_dock_frame(desktop, display, safe, YES, NO, 150), NSMakeRect(-1512, 200, 1512, 150)));
  assert(NSEqualRects(plvs_dock_frame(desktop, display, safe, NO, NO, 150), NSMakeRect(-1512, 270, 1512, 150)));
  assert(plvs_dock_frame(desktop, display, safe, YES, YES, 2000).size.height == 944);
  assert(plvs_dock_frame(desktop, display, safe, NO, NO, 0).size.height == 1);
  for (int main = 0; main < 2; main++) {
    assert(!plvs_dock_may_show(YES, YES, YES, main, YES));
    assert(!plvs_dock_may_show(YES, NO, NO, main, YES));
    assert(plvs_dock_may_show(YES, YES, NO, main, YES));
  }
  assert(!plvs_dock_may_show(YES, YES, NO, NO, NO));
  assert(!plvs_dock_may_show(NO, YES, NO, NO, YES));
  assert(plvs_dock_may_show(NO, NO, YES, YES, YES));
  return 0;
}
`
  );
  const include = fileURLToPath(new URL("../../src-tauri/native/macos/", import.meta.url));
  const build = spawnSync(
    "clang",
    [
      "-x",
      "objective-c",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-framework",
      "AppKit",
      "-I",
      include,
      source,
      "-o",
      binary,
    ],
    { encoding: "utf8" }
  );
  if (build.error) throw build.error;
  strictEqual(build.status, 0, build.stderr);
  strictEqual(build.stderr, "");
  execFileSync(binary, { stdio: "inherit" });
  console.log("macOS Dock geometry and visibility assertions passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
