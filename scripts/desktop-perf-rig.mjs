import { spawn, spawnSync } from "node:child_process";
import { open, mkdtemp, rm, writeFile } from "node:fs/promises";
import process from "node:process";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { HISTORY_RETENTION_OPTIONS_SEC } from "../src/settings/defaults.js";
import { checkDesktopTray } from "./stage-desktop-dev.mjs";

import {
  CAPTURE_DEVICE,
  RigError,
  ROOT,
  locateHarness,
  resolveCaptureRoute,
  resolveRenderEndpointId,
  startPlayer,
  stopPlayer,
  synthesizeSignal,
} from "./capture-rig.mjs";
import {
  attachToMainWebView,
  macWebContentPids,
  readProcessTree,
  wait,
} from "./webview-observability.mjs";

export const DEFAULT_EXE = join(ROOT, "src-tauri", "target", "release", "plvs.exe");
export const LINUX_DEFAULT_EXE = join(ROOT, "src-tauri", "target", "release", "plvs");
export const MACOS_DEFAULT_EXE = join(
  ROOT,
  "src-tauri",
  "target",
  "release",
  "bundle",
  "macos",
  "PLVS Dev.app",
  "Contents",
  "MacOS",
  "plvs"
);
const DEV_APP_ID = "com.soundoer.plvs.dev";

export function defaultDesktopExecutable(platform = process.platform) {
  if (platform === "darwin") return MACOS_DEFAULT_EXE;
  if (platform === "linux") return LINUX_DEFAULT_EXE;
  return DEFAULT_EXE;
}

function usesAgentControlSession(platform = process.platform) {
  return platform === "darwin" || platform === "linux";
}

export function conflictingMacDevPids(processList, executable) {
  const exact = resolve(executable);
  return String(processList)
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\d+)\s+(.+)$/))
    .filter(Boolean)
    .filter((match) => {
      const command = match[2];
      return (
        command === exact ||
        command.startsWith(`${exact} `) ||
        command.includes("/PLVS Dev.app/Contents/MacOS/plvs")
      );
    })
    .map((match) => Number(match[1]));
}

export function macConsoleIsLocked(ioregOutput) {
  return /"IOConsoleLocked"\s*=\s*Yes/.test(String(ioregOutput));
}

function assertMacPerformanceIsolation(executable) {
  const consoleState = spawnSync("/usr/sbin/ioreg", ["-n", "Root", "-d1"], {
    encoding: "utf8",
  });
  if (consoleState.status === 0 && macConsoleIsLocked(consoleState.stdout)) {
    throw new RigError(
      "the macOS console is locked; unlock it before desktop performance acceptance"
    );
  }
  const list = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  if (list.status !== 0)
    throw new Error(list.stderr?.trim() || "could not inspect macOS processes");
  const conflicts = conflictingMacDevPids(list.stdout, executable);
  if (conflicts.length > 0) {
    throw new Error(
      `another PLVS Dev process is running (${conflicts.join(", ")}); close it before desktop performance acceptance`
    );
  }
}

export function parseRigArgs(argv, defaults = {}) {
  const options = {
    port: 9222,
    exe: defaultDesktopExecutable(),
    device: process.platform === "win32" ? CAPTURE_DEVICE : null,
    scenario: "default",
    ...defaults,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split("=");
    const take = () => {
      if (inline === undefined) i += 1;
      return inline ?? argv[i];
    };
    if (flag === "--port") options.port = Number(take());
    else if (flag === "--exe") options.exe = resolve(String(take()));
    else if (flag === "--device") options.device = String(take());
    else if (flag === "--scenario") options.scenario = String(take());
    else if (flag === "--seconds") options.seconds = Number(take());
    else if (flag === "--history-seconds" && "historyRetentionSec" in defaults) {
      const value = take();
      if (!value?.trim() || !HISTORY_RETENTION_OPTIONS_SEC.includes(Number(value)))
        throw new Error(
          `--history-seconds must be one of ${HISTORY_RETENTION_OPTIONS_SEC.join(", ")}`
        );
      options.historyRetentionSec = Number(value);
    } else if (flag === "--every") options.every = Number(take());
    else if (flag === "--stall-ms") options.stallMs = Number(take());
    else if (flag === "--browser-args") options.browserArgs = String(take());
    else if (flag === "--out") options.out = resolve(String(take()));
    else if (flag === "--wait") options.wait = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(options.port) || options.port <= 0)
    throw new Error("--port must be a port");
  if (!new Set(["default", "heavy", "all"]).has(options.scenario)) {
    throw new Error('--scenario must be "default", "heavy", or "all"');
  }
  if (
    options.scenario !== "default" &&
    argv.some((arg) => arg.split("=")[0] === "--history-seconds")
  )
    throw new Error("--history-seconds requires the default stereo scenario");
  for (const key of ["seconds", "every", "stallMs"]) {
    if (options[key] !== undefined && (!Number.isFinite(options[key]) || options[key] <= 0)) {
      throw new Error(`--${key === "stallMs" ? "stall-ms" : key} must be positive`);
    }
  }
  return options;
}

function terminateWindowsProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

async function terminateOwnedApp(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    terminateWindowsProcessTree(child.pid);
    return;
  }
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process exited after the timeout fired.
      }
      resolveExit();
    }, 1_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolveExit();
    }
  });
}

function safeTemporaryUserDataFolder(path) {
  const absolute = resolve(path);
  return (
    dirname(absolute).toLowerCase() === resolve(tmpdir()).toLowerCase() &&
    basename(absolute).startsWith("plvs-desktop-perf-")
  );
}

export async function removeDesktopPerfProfile(folder, remove = rm) {
  if (!safeTemporaryUserDataFolder(folder)) {
    throw new Error(`refusing to remove unexpected temporary path: ${folder}`);
  }
  // WebView2 can briefly retain database handles after taskkill returns.
  await remove(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}

async function releaseDesktopResources(route, folder) {
  let releaseError;
  try {
    route?.release?.();
  } catch (error) {
    releaseError = error;
  }
  try {
    await removeDesktopPerfProfile(folder);
  } catch (error) {
    if (releaseError) {
      throw new AggregateError([releaseError, error], "Desktop rig cleanup failed", {
        cause: error,
      });
    }
    throw error;
  }
  if (releaseError) throw releaseError;
}

function assertLinuxPerformanceIsolation(executable) {
  const lock = spawnSync(
    "gdbus",
    [
      "call",
      "--session",
      "--dest",
      "org.gnome.ScreenSaver",
      "--object-path",
      "/org/gnome/ScreenSaver",
      "--method",
      "org.gnome.ScreenSaver.GetActive",
    ],
    { encoding: "utf8" }
  );
  if (lock.status === 0 && /\(true,\)/.test(lock.stdout ?? "")) {
    throw new RigError(
      "the Linux session is locked; unlock it before desktop performance acceptance"
    );
  }
  const list = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  if (list.status !== 0)
    throw new Error(list.stderr?.trim() || "could not inspect Linux processes");
  const exact = resolve(executable);
  const conflicts = String(list.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\d+)\s+(.+)$/))
    .filter((match) => match && (match[2] === exact || match[2].startsWith(`${exact} `)))
    .map((match) => Number(match[1]));
  if (conflicts.length > 0) {
    throw new Error(
      `another PLVS Dev process is running (${conflicts.join(", ")}); close it before desktop performance acceptance`
    );
  }
}

export async function launchDesktopPerfRig(options) {
  if (process.platform === "win32") checkDesktopTray(options.exe);
  if (process.platform === "darwin") assertMacPerformanceIsolation(options.exe);
  if (process.platform === "linux") assertLinuxPerformanceIsolation(options.exe);
  const userDataFolder = await mkdtemp(join(tmpdir(), "plvs-desktop-perf-"));
  const agentControl = options.stereoSoak || usesAgentControlSession();
  let route;
  let player;
  let app;
  let session;
  try {
    const wav = join(userDataFolder, "signal.wav");
    await synthesizeSignal(
      wav,
      options.stereoSoak ? { seconds: options.seconds + 120, allowRf64: true } : undefined
    );
    route = agentControl
      ? resolveCaptureRoute(process.platform === "win32" ? null : locateHarness())
      : {
          platform: "win32",
          label: "VB-Cable",
          captureDevice: options.device ?? CAPTURE_DEVICE,
          playerTarget: resolveRenderEndpointId(),
        };
    player = await startPlayer(route.playerTarget, wav, {
      wait: options.wait,
      loop: !options.stereoSoak,
      independent: options.stereoSoak,
    });
    player.on("error", (error) => {
      player.launchError = error;
    });
    const identityRoot = join(userDataFolder, "multi-instance");
    if (options.stereoSoak) {
      await writeFile(
        join(userDataFolder, "plvs-settings.json"),
        JSON.stringify({
          agentControlEnabled: true,
          "plvs:settings": {
            closeAction: "quit",
            updatePreferences: { choiceMade: true, autoCheck: false, autoDownload: false },
          },
        })
      );
    }
    const previousRenderers =
      options.stereoSoak && process.platform === "darwin" ? new Set(macWebContentPids()) : null;
    const appLog = options.stereoSoak
      ? await open(join(dirname(options.out), "app.log"), "a")
      : null;
    try {
      app = spawn(
        options.exe,
        [
          ...(process.platform === "darwin" ? ["-ApplePersistenceIgnoreState", "YES"] : []),
          ...(agentControl ? ["--plvs-test-app-data-root", userDataFolder] : []),
        ],
        {
          env: {
            ...process.env,
            ...(process.platform === "win32"
              ? {
                  WEBVIEW2_USER_DATA_FOLDER: join(userDataFolder, "webview2"),
                  ...(agentControl
                    ? {}
                    : {
                        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
                          `--remote-debugging-port=${options.port} ${options.browserArgs ?? ""}`.trim(),
                      }),
                }
              : {}),
            ...(agentControl ? { PLVS_TEST_IDENTITY_ROOT: identityRoot } : {}),
          },
          stdio: appLog ? ["ignore", appLog.fd, appLog.fd] : "ignore",
          windowsHide: false,
        }
      );
      app.on("error", (error) => {
        app.launchError = error;
      });
    } finally {
      await appLog?.close();
    }
    session = agentControl
      ? await attachToDesktopAgentControl(options.exe, identityRoot, process.platform)
      : await attachToMainWebView(options.port);
    session.route = route;
    if (process.platform === "darwin") await focusMacSession(session, app.pid);
    if (process.platform === "linux") await focusLinuxSession(session);
    let macRendererPid;
    if (previousRenderers) {
      // WKWebView launches WebContent through launchd and it may have no open cache file.
      let renderers = macWebContentPids().filter((pid) => !previousRenderers.has(pid));
      if (renderers.length > 1) {
        const attributed = await readProcessTree(app.pid, "darwin");
        renderers = attributed
          .filter((row) => row.kind === "renderer" && renderers.includes(row.pid))
          .map(({ pid }) => pid);
      }
      if (renderers.length !== 1) {
        throw new RigError(`Expected one new Workbench renderer, found ${renderers.length}`);
      }
      [macRendererPid] = renderers;
    }
    return {
      app,
      player,
      session,
      userDataFolder,
      route,
      macRendererPid,
      keepLease: options.keepLease,
    };
  } catch (error) {
    session?.close();
    await terminateOwnedApp(app);
    stopPlayer(player, { keepLease: options.keepLease });
    await releaseDesktopResources(route, userDataFolder);
    throw app?.launchError ?? player?.launchError ?? error;
  }
}

export async function stopDesktopPerfRig(rig) {
  try {
    if (rig.session?.control) {
      await stopAgentControlLiveCapture(rig.session).catch(() => {});
    } else {
      await rig.session
        ?.evaluate(
          `(async () => {
          const {streamId} = await window.__TAURI_INTERNALS__.invoke("inspect_live_boundary");
          if (streamId) await window.__TAURI_INTERNALS__.invoke("audio_stop", { streamId });
        })()`
        )
        .catch(() => {});
    }
    if (rig.session?.platform !== "darwin" && rig.session?.captureDeviceRestoreLabel) {
      await clickByLabel(rig.session, "Devices").catch(() => {});
      await wait(150);
      await rig.session
        .evaluate(
          `(()=>{const label=${JSON.stringify(rig.session.captureDeviceRestoreLabel)};
          const hit=[...document.querySelectorAll("button")].find(button=>button.getAttribute("aria-label")===label);
          if(!hit)return false;hit.click();return true;})()`
        )
        .catch(() => {});
      await wait(250);
    }
  } finally {
    rig.session?.close();
    await terminateOwnedApp(rig.app);
    stopPlayer(rig.player, { keepLease: rig.keepLease });
    await releaseDesktopResources(rig.route, rig.userDataFolder);
  }
}

function parseControlReport(result, label) {
  if (result.error) throw new Error(`${label} failed: ${result.error.message}`);
  const line = result.stdout?.trim().split(/\r?\n/).filter(Boolean).at(-1);
  let report;
  try {
    report = JSON.parse(line);
  } catch {
    throw new Error(`${label} returned invalid JSON: ${line || "<empty>"}`);
  }
  if (result.status !== 0 || report?.ok !== true) {
    throw new Error(
      `${label} failed: ${report?.error?.message || result.stderr?.trim() || "unknown error"}`
    );
  }
  return report.result;
}

function desktopControl(executable, identityRoot, args) {
  const result = spawnSync(executable, ["--cli", DEV_APP_ID, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
    env: { ...process.env, PLVS_TEST_IDENTITY_ROOT: identityRoot },
  });
  return parseControlReport(result, `plvs-cli ${args.slice(0, -1).join(" ")}`);
}

async function attachToDesktopAgentControl(
  executable,
  identityRoot,
  platform = "darwin",
  timeoutMs = 30_000
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const instances = desktopControl(executable, identityRoot, ["instances", "--json"]).instances;
      if (instances.length === 1) {
        desktopControl(executable, identityRoot, ["inspect", "--json"]);
        return {
          platform,
          appPid: null,
          control: (args) => desktopControl(executable, identityRoot, args),
          inspect: () => desktopControl(executable, identityRoot, ["inspect", "--json"]),
          readPerformanceSnapshot: () =>
            desktopControl(executable, identityRoot, ["dev", "performance", "inspect", "--json"]),
          stall: (milliseconds) =>
            desktopControl(executable, identityRoot, [
              "dev",
              "performance",
              "stall",
              String(milliseconds),
              "--json",
            ]),
          close: () => {},
        };
      }
      if (instances.length > 1) throw new Error("isolated performance root has several instances");
    } catch (error) {
      lastError = error;
    }
    await wait(250);
  }
  throw new Error(
    `no isolated ${platform} Agent Control instance appeared` +
      (lastError ? ` (${lastError.message})` : "")
  );
}

async function focusMacSession(session, appPid) {
  if (!Number.isInteger(appPid) || appPid <= 0) throw new RigError("macOS app PID is invalid");
  const source = [
    "import AppKit",
    "import Foundation",
    `guard let app = NSRunningApplication(processIdentifier: ${appPid}) else { exit(2) }`,
    "var active = false",
    "for _ in 0..<15 {",
    "  _ = app.unhide()",
    "  _ = app.activate(options: [.activateAllWindows])",
    "  Thread.sleep(forTimeInterval: 0.2)",
    "  if app.isActive { active = true; break }",
    "}",
    'print(active ? "active" : "inactive")',
  ].join("\n");
  const activation = spawnSync("/usr/bin/xcrun", ["swift", "-e", source], { encoding: "utf8" });
  if (activation.status !== 0 || activation.stdout.trim() !== "active") {
    throw new RigError(
      `could not activate the isolated macOS app: ${activation.stderr?.trim() || activation.stdout?.trim() || "unknown error"}`
    );
  }
  const before = session.readPerformanceSnapshot().renderer.animationFrame.count;
  await wait(300);
  const after = session.readPerformanceSnapshot().renderer.animationFrame;
  if (after.count <= before || !Number.isFinite(after.latestAgeMs) || after.latestAgeMs > 250) {
    throw new RigError("the activated macOS renderer did not produce fresh animation frames");
  }
}

async function focusLinuxSession(session) {
  const before = session.readPerformanceSnapshot().renderer.animationFrame.count;
  await wait(500);
  const after = session.readPerformanceSnapshot().renderer.animationFrame;
  if (after.count <= before || !Number.isFinite(after.latestAgeMs) || after.latestAgeMs > 250) {
    throw new RigError(
      "the Linux window did not produce fresh animation frames; keep it visible and unlocked"
    );
  }
}

async function clickByLabel(session, label) {
  const found = await waitForValue(
    () =>
      session.evaluate(`(()=>{const hit=[...document.querySelectorAll("button")]
        .find(button=>button.getAttribute("aria-label")===${JSON.stringify(label)}||(button.innerText||"").trim()===${JSON.stringify(label)});
        if(!hit)return false;(hit.closest("[data-slot=popover-trigger]")||hit).click();return true;})()`),
    3_000
  );
  if (!found) {
    const available = await session.evaluate(
      '[...document.querySelectorAll("button")].map(button=>button.getAttribute("aria-label")||(button.innerText||"").trim()).filter(Boolean).slice(0,40)'
    );
    throw new Error(`button not found: ${label}; available: ${available.join(", ")}`);
  }
}

export async function configureScenario(session, scenario) {
  if (scenario === "default") return;
  if (usesAgentControlSession(session.platform)) {
    const inspection = session.inspect();
    const panels = inspection.workspace?.panels ?? [];
    const layout = {
      leafCount: panels.length,
      titles: panels.map((panel) => panel.title),
      moduleIds: panels.map((panel) => panel.moduleId),
    };
    if (layout.leafCount < 8 || !layout.moduleIds.includes("stereo-map")) {
      throw new Error(
        `heavy preset is not active: ${layout.leafCount} panels (${layout.titles.join(", ")})`
      );
    }
    return layout;
  }
  const ready = await waitUntil(
    () =>
      session.evaluate(
        'Boolean([...document.querySelectorAll("button")].find(button=>button.getAttribute("aria-label")==="Panels"))'
      ),
    15_000
  );
  if (!ready) throw new Error("PLVS frontend did not expose the Panels control");
  const layout =
    await session.evaluate(`(()=>{const leaves=[...document.querySelectorAll("[data-leaf-path]")];
    return {leafCount:leaves.length,titles:leaves.map(leaf=>(leaf.innerText||"").split("\\n")[0].trim())};})()`);
  if (layout.leafCount < 8 || !layout.titles.some((title) => /Stereo Map/i.test(title))) {
    throw new Error(
      `heavy preset is not active: ${layout.leafCount} visible leaves (${layout.titles.join(", ")})`
    );
  }
  return layout;
}

export async function startLiveCapture(session, device) {
  if (session.control) return startAgentControlLiveCapture(session, device);
  const appLoaded = await waitUntil(
    () =>
      session.evaluate(
        'Boolean(document.querySelector("button[aria-label=Devices]") || [...document.querySelectorAll("button")].some(button=>(button.innerText||"").trim()==="START"))'
      ),
    15_000
  );
  if (!appLoaded) {
    const body = await session.evaluate("document.body?.innerText?.slice(0, 200) ?? ''");
    throw new Error(`PLVS frontend did not load${body ? `: ${body}` : ""}`);
  }
  const ready = await waitUntil(async () => {
    return session.evaluate(
      '[...document.querySelectorAll("button")].some(button=>button.getAttribute("aria-label")==="Devices"&&!button.disabled)'
    );
  }, 20_000);
  if (!ready) throw new Error("audio device list did not become available");

  await clickByLabel(session, "Devices");
  const selection = await waitForValue(
    () =>
      session.evaluate(`(()=>{const buttons=[...document.querySelectorAll("button")];
        const hit=buttons.find(button=>(button.getAttribute("aria-label")||"").startsWith(${JSON.stringify(device)}));
        if(!hit)return null;const previous=buttons.find(button=>button.querySelector(".bg-primary"))?.getAttribute("aria-label")??null;
        const selected=hit.getAttribute("aria-label");hit.click();return {previous,selected};})()`),
    3_000
  );
  if (!selection) throw new Error(`capture device not offered: ${device}`);
  if (selection.previous && selection.previous !== selection.selected) {
    session.captureDeviceRestoreLabel = selection.previous;
  }
  await wait(250);

  const started = await session.evaluate(`(()=>{const hit=[...document.querySelectorAll("button")]
    .find(button=>(button.innerText||"").trim()==="START");if(!hit)return false;hit.click();return true;})()`);
  if (!started) throw new Error("START button not found");
  await wait(2_000);
  return selection.selected;
}

export function matchCaptureDeviceId(devices, selector) {
  if (selector === "default" || /^(?:lb|cap)-[0-9a-f]{32}$/.test(selector)) return selector;
  const rows = Array.isArray(devices) ? devices : [];
  const matches = rows.filter((device) => String(device?.label ?? "").includes(selector));
  if (matches.length !== 1) {
    const available = rows.map((device) => device?.label).filter(Boolean);
    throw new Error(
      `capture device selector ${selector} matched ${matches.length} devices` +
        (available.length > 0 ? `: ${available.join(", ")}` : "")
    );
  }
  return matches[0].id;
}

async function startAgentControlLiveCapture(session, requestedDevice) {
  const before = session.inspect();
  const selector = requestedDevice ?? session.route.captureDevice;
  const device = /^(?:default|lb-[0-9a-f]{32}|cap-[0-9a-f]{32})$/.test(selector)
    ? selector
    : matchCaptureDeviceId(session.control(["device", "list", "--json"]).devices, selector);
  session.captureDeviceRestoreId = before.device.selection.requestedId;
  let revision = before.revision;
  if (before.device.selection.requestedId !== device) {
    const selected = session.control([
      "device",
      "select",
      device,
      "--expected-revision",
      String(revision),
      "--expected-generation",
      String(before.device.generation),
      "--allow-measurement-restart",
      "--json",
    ]);
    revision = selected.revision;
  }
  const started = session.control([
    "transport",
    "live",
    "start",
    "--expected-revision",
    String(revision),
    "--json",
  ]);
  session.liveRevision = started.revision;
  await wait(2_000);
  const running = session.inspect();
  if (running.transport.live.state !== "running") {
    throw new Error(
      `Live capture did not start: ${running.transport.live.error || "unknown error"}`
    );
  }
  return running.device.selection.resolved?.label ?? device;
}

async function stopAgentControlLiveCapture(session) {
  let inspection = session.inspect();
  if (inspection.transport.live.state === "running") {
    const stopped = session.control([
      "transport",
      "live",
      "stop",
      "--expected-revision",
      String(inspection.revision),
      "--json",
    ]);
    inspection = session.inspect();
    if (stopped.revision !== inspection.revision) inspection = session.inspect();
  }
  const restoreId = session.captureDeviceRestoreId;
  if (restoreId && inspection.device.selection.requestedId !== restoreId) {
    session.control([
      "device",
      "select",
      restoreId,
      "--expected-revision",
      String(inspection.revision),
      "--expected-generation",
      String(inspection.device.generation),
      "--json",
    ]);
  }
}

async function waitUntil(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await wait(250);
  }
  return false;
}

async function waitForValue(read, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await wait(100);
  }
  return null;
}
