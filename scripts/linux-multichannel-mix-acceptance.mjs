#!/usr/bin/env node
// Exercises the real Mix editor, persistence and Live engine on an isolated dev Workbench.
import process from "node:process";
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { buildPlvsCli } from "./build-plvs-cli.mjs";
import { moveLinuxFixture, stopPlayer, withCaptureRig } from "./capture-rig.mjs";
import { scopeDevCliToWorktree } from "./dev-worktree.mjs";

if (process.platform !== "linux" || !scopeDevCliToWorktree()) {
  throw new Error("Run against an isolated Linux dev app (set PLVS_TEST_IDENTITY_ROOT).");
}

const { executable } = buildPlvsCli({ identity: "dev" });
const scratch = await mkdtemp(join(tmpdir(), "plvs-mix-acceptance-"));
const prefix = `Mix Fixture ${process.pid}`;
let ownedSurface;

function call(args, input) {
  try {
    const body = JSON.parse(
      execFileSync(executable, [...args, "--json"], { encoding: "utf8", input, timeout: 15_000 })
    );
    if (!body.ok) throw new Error(JSON.stringify(body));
    return body.result;
  } catch (error) {
    if (error.stdout)
      throw new Error(`${args.join(" ")}: ${error.stdout.trim()}`, { cause: error });
    throw error;
  }
}

function revision() {
  return String(call(["inspect"]).revision);
}

function uiTokens(ui) {
  return [
    "--expected-revision",
    String(ui.revision),
    "--expected-ui-generation",
    String(ui.uiGeneration),
  ];
}

function conflict(error) {
  return /revisionConflict|uiGenerationConflict/.test(error.message);
}
function withUiRevision(action) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const ui = call(["ui", "inspect"]);
    try {
      return action(ui);
    } catch (error) {
      if (!conflict(error)) throw error;
    }
  }
  throw new Error("UI did not settle after inspecting revision conflicts.");
}
function decide(_ui, surface, choice) {
  return withUiRevision((ui) => {
    const current = ui.surfaces.find((row) => row.surfaceId === surface.surfaceId);
    if (!current?.choices?.some((row) => row.id === choice && !row.disabled))
      throw new Error(`Owned UI choice is no longer available: ${choice}`);
    return call([
      "ui",
      "decide",
      "--surface-id",
      current.surfaceId,
      "--choice",
      choice,
      ...uiTokens(ui),
    ]);
  });
}

function draftTokens(snapshot) {
  return [...uiTokens(snapshot), "--expected-draft-generation", String(snapshot.draftGeneration)];
}

function openMixEditor(choice) {
  withUiRevision((ui) =>
    call(["ui", "show", "toolbar-menu", "--menu", "sources", ...uiTokens(ui)])
  );
  const shown = call(["ui", "inspect"]);
  const sources = shown.surfaces.find(({ choices }) => choices?.some(({ id }) => id === choice));
  if (!sources) throw new Error(`Sources choice missing: ${choice}`);
  decide(shown, sources, choice);
  const surface = call(["ui", "inspect"]).surfaces.find(({ kind }) => kind === "sourceMixEditor");
  if (!surface) throw new Error("Mix draft did not open.");
  ownedSurface = surface.surfaceId;
  return ownedSurface;
}

function withDraftRevision(surface, action) {
  const original = JSON.stringify(call(["editor-draft", "inspect", "mix", surface]).document);
  for (let attempt = 0; attempt < 5; attempt++) {
    const draft = call(["editor-draft", "inspect", "mix", surface]);
    if (JSON.stringify(draft.document) !== original)
      throw new Error("Owned draft changed during reconciliation.");
    try {
      return action(draft);
    } catch (error) {
      if (!conflict(error)) throw error;
    }
  }
  throw new Error("Draft did not settle after inspecting revision conflicts.");
}
function patchMix(surface, operations) {
  return withDraftRevision(surface, (draft) =>
    call(
      ["editor-draft", "patch", "mix", surface, "-", ...draftTokens(draft)],
      JSON.stringify({ operations })
    )
  );
}
function saveMix(surface) {
  const result = withDraftRevision(surface, (draft) =>
    call(["editor-draft", "save", "mix", surface, ...draftTokens(draft)])
  );
  ownedSurface = undefined;
  return result;
}

async function waitFor(label, observe, matches) {
  let last;
  for (let attempt = 0; attempt < 50; attempt++) {
    last = observe();
    if (matches(last)) return last;
    await setTimeout(200);
  }
  throw new Error(`${label}: ${JSON.stringify(last)}`);
}

function meetsPeaks(reading, expected) {
  const peaks = reading.levels?.channels?.map(({ peakDbfs }) => peakDbfs);
  return Boolean(
    Number.isFinite(reading.loudness?.integratedLufs) &&
    peaks &&
    expected.every((target, index) =>
      target == null
        ? peaks[index] == null || peaks[index] < -60
        : Number.isFinite(peaks[index]) && Math.abs(peaks[index] - target) < 0.6
    )
  );
}

// Deliberately use the actual sink-input format, independently identified fixture processes,
// and the application's normal editor/transport business functions.
const nativeMap =
  "front-left,front-right,front-center,lfe,rear-left,rear-right,side-left,side-right";
const nativeRoles = ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"];
const evidence = new Proxy(
  {},
  {
    set(target, key, value) {
      target[key] = value;
      if (process.env.PLVS_LINUX_MIX_EVIDENCE)
        writeFileSync(process.env.PLVS_LINUX_MIX_EVIDENCE, JSON.stringify(target, null, 2) + "\n");
      return true;
    },
  }
);
evidence.status = "running";
const players = [];
const modules = [];
let savedId;
let originalDefault;
const sink = `plvs_multichannel_${process.pid}`;
const narrowSink = `${sink}_stereo`;
function pulse(args) {
  return execFileSync("pactl", args, { encoding: "utf8" }).trim();
}
function select(id) {
  const inventory = call(["device", "list"]);
  return call([
    "device",
    "select",
    id,
    "--expected-revision",
    revision(),
    "--expected-generation",
    String(inventory.generation),
    "--allow-measurement-restart",
  ]);
}
async function fixture(channels, index) {
  const frames = 48000 * 240;
  const path = join(scratch, `${channels}.raw`);
  // Generate independent frequencies and levels; native channel order is explicit above.
  const data = Buffer.alloc(frames * channels * 4);
  for (let frame = 0; frame < frames; frame++)
    for (let channel = 0; channel < channels; channel++) {
      const db = (channels === 8 ? -20 : -38) - channel * 2;
      data.writeFloatLE(
        10 ** (db / 20) *
          Math.sin((2 * Math.PI * (401 + channel * 113 + index * 31) * frame) / 48000),
        (frame * channels + channel) * 4
      );
    }
  await writeFile(path, data);
  const name = `${prefix} ${channels}ch`;
  const player = spawn(
    "paplay",
    [
      `--device=${sink}`,
      `--client-name=${name}`,
      `--property=application.id=org.plvs.multichannel.${process.pid}.${index}`,
      "--raw",
      "--format=float32le",
      "--rate=48000",
      `--channels=${channels}`,
      `--channel-map=${channels === 8 ? nativeMap : "front-left,front-right"}`,
      path,
    ],
    { stdio: "ignore" }
  );
  players.push(player);
  return name;
}
function stopLive() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = call(["inspect"]);
    if (state.transport.live.state === "stopped") return;
    try {
      return call(["transport", "live", "stop", "--expected-revision", String(state.revision)]);
    } catch (error) {
      if (!conflict(error)) throw error;
    }
  }
  throw new Error("Live transport did not settle for cleanup.");
}
function deleteSavedMix() {
  if (!savedId) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    const library = call(["mix", "list"]);
    if (!library.mixes.some((row) => row.id === savedId)) return;
    const state = call(["inspect"]);
    try {
      return call(["mix", "delete", savedId, "--expected-revision", String(state.revision)]);
    } catch (error) {
      if (!conflict(error)) throw error;
    }
  }
  throw new Error("Saved fixture Mix did not settle for cleanup.");
}
async function reading(expected) {
  return waitFor(
    "Expected role-isolated PCM",
    () => call(["measurement", "inspect"]),
    (r) => r.topology?.channelCount === expected.length && meetsPeaks(r, expected)
  );
}
function cancel(surface) {
  for (let attempt = 0; attempt < 3; attempt++) {
    // A layout change may advance revision while we inspect. Reconcile the owned
    // surface after a conflict; never repeat a mutation with stale tokens.
    const ui = call(["ui", "inspect"]);
    if (!ui.surfaces.some((row) => row.surfaceId === surface)) {
      ownedSurface = undefined;
      return;
    }
    try {
      call(["ui", "cancel", surface, ...uiTokens(ui)]);
      ownedSurface = undefined;
      return;
    } catch (error) {
      if (!conflict(error)) throw error;
    }
  }
  throw new Error("Owned Mix editor did not settle for cancellation.");
}

async function assertStereoLanes(surface, stereo) {
  const draft = call(["editor-draft", "inspect", "mix", surface]);
  let rejected = false;
  try {
    patchMix(surface, [{ op: "setRoute", sourceId: stereo, lane: "C", destination: "C" }]);
  } catch {
    rejected = true;
  }
  if (
    !rejected ||
    JSON.stringify(call(["editor-draft", "inspect", "mix", surface]).document) !==
      JSON.stringify(draft.document)
  )
    throw new Error("Stereo App admitted a nonexistent C lane or mutated on refusal.");
  evidence.stereoHasOnlyLR = true;
}
function applicationLaneAvailable(surface, sourceId, lane) {
  return withDraftRevision(surface, (draft) => {
    let available;
    try {
      call(
        ["editor-draft", "patch", "mix", surface, "-", ...draftTokens(draft)],
        JSON.stringify({
          operations: [
            {
              op: "setRoute",
              sourceId,
              lane,
              destination: draft.document.routes[sourceId]?.[lane] ?? "auto",
            },
          ],
        })
      );
      available = true;
    } catch (error) {
      if (!/invalidValue/.test(error.message) || !/\.lane/.test(error.message)) throw error;
      available = false;
    }
    if (
      JSON.stringify(call(["editor-draft", "inspect", "mix", surface]).document) !==
      JSON.stringify(draft.document)
    )
      throw new Error("Lane validation changed the owned draft.");
    return available;
  });
}

try {
  await withCaptureRig(
    async () => {
      originalDefault = pulse(["get-default-sink"]);
      try {
        modules.push(
          pulse([
            "load-module",
            "module-null-sink",
            `sink_name=${sink}`,
            "rate=48000",
            "channels=8",
            `channel_map=${nativeMap}`,
          ])
        );
        modules.push(
          pulse([
            "load-module",
            "module-null-sink",
            `sink_name=${narrowSink}`,
            "rate=48000",
            "channels=2",
          ])
        );
        const ui = call(["ui", "inspect"]);
        const welcome = ui.surfaces.find(
          ({ kind, target }) => kind === "update" && target.phase === "preferences"
        );
        if (welcome) decide(ui, welcome, "save");
        const names = [await fixture(8, 0), await fixture(2, 1)];
        const applications = await waitFor(
          "Fixture Apps discovered",
          () => call(["device", "list"]).applications,
          (apps) => names.every((name) => apps.some((a) => a.label === name))
        );
        const [wide, stereo] = names.map((name) => applications.find((a) => a.label === name).id);
        evidence.playback = JSON.parse(pulse(["-f", "json", "list", "sink-inputs"]))
          .filter((row) =>
            players.some((p) => String(p.pid) === row.properties["application.process.id"])
          )
          .map((row) => ({
            index: row.index,
            sampleSpecification: row.sample_specification,
            channelMap: row.channel_map,
          }));
        select(wide);
        call(["transport", "live", "start", "--expected-revision", revision()]);
        evidence.standaloneNative = await reading(nativeRoles.map((_, i) => -20 - i * 2));
        select(stereo);
        evidence.standaloneStereo = await reading([-38, -40]);
        const surface = openMixEditor("add-mix");
        patchMix(surface, [
          { op: "setName", name: prefix },
          { op: "setFormat", format: "7.1.4" },
          { op: "setApplication", sourceId: wide, enabled: true },
          { op: "setApplication", sourceId: stereo, enabled: true },
          { op: "setRoute", sourceId: stereo, lane: "L", destination: "Ltf" },
          { op: "setRoute", sourceId: stereo, lane: "R", destination: "Rtf" },
        ]);
        await assertStereoLanes(surface, stereo);
        const expected = [-20, -22, -24, -26, -28, -30, -32, -34, -38, -40, null, null];
        evidence.nativeAndHeight = await reading(expected);
        const shown = call(["ui", "inspect"]);
        const editor = shown.surfaces.find((s) => s.surfaceId === surface);
        decide(shown, editor, `routing:${stereo}`);
        evidence.stereoRoutingChoices = call(["ui", "inspect"]).surfaces.find(
          (s) => s.surfaceId === surface
        ).choices;
        if (process.env.PLVS_LINUX_MIX_SCREENSHOT)
          call([
            "visual",
            "screenshot",
            "--target",
            "main",
            "--out",
            process.env.PLVS_LINUX_MIX_SCREENSHOT,
          ]);
        savedId = saveMix(surface).savedId;
        let edit = openMixEditor(`edit:${savedId}`);
        const saved = call(["editor-draft", "inspect", "mix", edit]);
        if (saved.document.routes[stereo].L !== "Ltf" || saved.document.routes[stereo].R !== "Rtf")
          throw new Error("Saved height routes lost");
        patchMix(edit, [{ op: "setRoute", sourceId: wide, lane: "Lb", destination: "Ltr" }]);
        evidence.overrideBeforeNarrow = await reading([
          -20,
          -22,
          -24,
          -26,
          null,
          -30,
          -32,
          -34,
          -38,
          -40,
          -28,
          null,
        ]);
        saveMix(edit);
        const observePlayback = () =>
          JSON.parse(pulse(["-f", "json", "list", "sink-inputs"])).find(
            (row) => row.properties["application.process.id"] === String(players[0].pid)
          );
        const sinks = JSON.parse(pulse(["-f", "json", "list", "sinks"]));
        const narrowIndex = sinks.find((row) => row.name === narrowSink).index;
        const wideIndex = sinks.find((row) => row.name === sink).index;
        moveLinuxFixture({
          inputIndex: observePlayback().index,
          playerPid: players[0].pid,
          sinkName: narrowSink,
        });
        evidence.narrowSinkAssignment = await waitFor(
          "Playback reached the Stereo sink",
          observePlayback,
          (row) => row?.sink === narrowIndex
        );
        edit = openMixEditor(`edit:${savedId}`);
        evidence.narrowAppRoleProbe = await waitFor(
          "App exposes only L/R after narrowing",
          () =>
            Object.fromEntries(
              ["L", "R", "C", "LFE", "Ls", "Rs", "Lb", "Rb"].map((role) => [
                role,
                applicationLaneAvailable(edit, wide, role),
              ])
            ),
          (available) =>
            available.L &&
            available.R &&
            Object.entries(available).every(
              ([role, present]) => role === "L" || role === "R" || !present
            )
        );
        evidence.narrowCapture = await waitFor(
          "Fresh narrowed PCM with the healthy height member",
          () => call(["measurement", "inspect"]),
          (row) => {
            const channels = row.levels?.channels;
            return (
              row.sample?.freshness === "fresh" &&
              channels?.length === 12 &&
              Number.isFinite(channels[0].peakDbfs) &&
              Number.isFinite(channels[1].peakDbfs) &&
              [2, 3, 4, 5, 6, 7, 10, 11].every(
                (index) => channels[index].peakDbfs == null || channels[index].peakDbfs < -60
              ) &&
              Math.abs(channels[8].peakDbfs + 38) < 0.6 &&
              Math.abs(channels[9].peakDbfs + 40) < 0.6
            );
          }
        );
        const narrow = call(["editor-draft", "inspect", "mix", edit]);
        if (narrow.document.routes[wide].Lb !== "Ltr")
          throw new Error("Inactive saved override discarded");
        evidence.savedOverrideRetained = true;
        cancel(edit);
        moveLinuxFixture({
          inputIndex: observePlayback().index,
          playerPid: players[0].pid,
          sinkName: sink,
        });
        evidence.wideSinkAssignment = await waitFor(
          "Playback returned to the wide sink",
          observePlayback,
          (row) => row?.sink === wideIndex
        );
        evidence.overrideRestored = await reading([
          -20,
          -22,
          -24,
          -26,
          null,
          -30,
          -32,
          -34,
          -38,
          -40,
          -28,
          null,
        ]);
        if (
          evidence.overrideRestored.source.sessionGeneration ===
            evidence.narrowCapture.source.sessionGeneration ||
          evidence.overrideRestored.sample.freshness !== "fresh"
        )
          throw new Error(
            "Wide restoration did not supply a fresh measurement after narrowed PCM."
          );
        // Follow Output must change destination layout. A now-invalid preview must end
        // when the App also loses its wider capture roles.
        pulse(["set-default-sink", sink]);
        await setTimeout(3000);
        edit = openMixEditor("add-mix");
        patchMix(edit, [
          { op: "setFormat", format: "follow" },
          { op: "setApplication", sourceId: wide, enabled: true },
          { op: "setRoute", sourceId: wide, lane: "L", destination: "Lb" },
        ]);
        evidence.followOutputWidePreview = await waitFor(
          "Follow Output wide preview active",
          () => call(["editor-draft", "inspect", "mix", edit]),
          (draft) => draft.mix?.canSave === true && draft.mix?.previewActive === true
        );
        pulse(["set-default-sink", narrowSink]);
        moveLinuxFixture({
          inputIndex: observePlayback().index,
          playerPid: players[0].pid,
          sinkName: narrowSink,
        });
        evidence.followOutputNarrowSink = await waitFor(
          "Playback reached Stereo during Follow Output",
          observePlayback,
          (row) => row?.sink === narrowIndex
        );
        await waitFor(
          "Invalid preview ended after capture-layout change",
          () => call(["editor-draft", "inspect", "mix", edit]),
          (draft) => draft.mix?.canSave === false && draft.mix?.previewActive === false
        );
        evidence.invalidPreviewEnded = true;
        cancel(edit);
        evidence.status = "passed";
        console.log(JSON.stringify(evidence, null, 2));
        if (process.env.PLVS_LINUX_MIX_EVIDENCE)
          await writeFile(
            process.env.PLVS_LINUX_MIX_EVIDENCE,
            JSON.stringify(evidence, null, 2) + "\n"
          );
      } catch (error) {
        evidence.status = "failed";
        evidence.error = error.message;
        console.error("Scenario failed before cleanup:", error);
        throw error;
      } finally {
        try {
          if (ownedSurface) cancel(ownedSurface);
          stopLive();
          deleteSavedMix();
        } finally {
          for (const player of players) stopPlayer(player, { keepLease: true });
          try {
            if (originalDefault && [sink, narrowSink].includes(pulse(["get-default-sink"])))
              pulse(["set-default-sink", originalDefault]);
          } finally {
            for (const module of modules.reverse()) pulse(["unload-module", module]);
          }
        }
      }
    },
    { wait: process.argv.includes("--wait") }
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
