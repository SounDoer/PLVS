import { marked } from "marked";
import { measuredFileSession } from "../testing/fileAnalysisSession.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFileAnalysisReport } from "./fileAnalysisReport.js";
import { renderFileAnalysisReportMarkdown } from "./fileAnalysisReportMarkdown.js";

import { standIn } from "../testing/standIn.js";
const ORIGINAL_TZ = globalThis.process.env.TZ;

const SESSION = measuredFileSession();

function profile(rules, mode = "saved") {
  return { mode, id: "p1", name: "Broadcast", document: { id: "p1", name: "Broadcast", rules } };
}

const BROADCAST_RULES = [
  { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
  { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
  { metricId: "truePeak", op: ">", value: -2, severity: "fail" },
  { metricId: "psr", op: "<", value: 8, severity: "warn" },
];

/** @param {typeof SESSION & {summary: Record<string, unknown>}} [session] */
function render(session = SESSION, loudnessProfile = profile(BROADCAST_RULES)) {
  return renderFileAnalysisReportMarkdown(
    buildFileAnalysisReport(session, {
      appVersion: "0.6.4",
      exportedAt: "2026-07-06T12:30:00.000Z",
      loudnessProfile,
    })
  );
}

const cells = (line) =>
  line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());

describe("renderFileAnalysisReportMarkdown", () => {
  it("uses the Stats rounding boundary for the reading and the editor precision for the limit", () => {
    const session = { ...SESSION, summary: { ...SESSION.summary, integratedLufs: -23.05 } };
    const rules = [{ metricId: "integrated", op: ">", value: -23.01, severity: "fail" }];
    const text = render(session, profile(rules));
    expect(text).toContain("- Integrated: -23.0 LUFS");
    expect(text).toMatch(/fail if > -23\.0 LUFS\s*\|\s*-23\.0 LUFS\s*\|\s*OK/);
  });

  beforeAll(() => {
    globalThis.process.env.TZ = "Asia/Shanghai";
  });
  afterAll(() => {
    if (ORIGINAL_TZ === undefined) delete globalThis.process.env.TZ;
    else globalThis.process.env.TZ = ORIGINAL_TZ;
  });

  it("renders the header, file details, and whole-file measurements", () => {
    const lines = render().split("\n");

    expect(lines.slice(0, 5)).toEqual([
      "# PLVS Loudness Report",
      "",
      "**final\\_mix.wav**",
      "",
      "Exported 2026-07-06 20:30 (UTC+08:00) · PLVS 0.6.4",
    ]);
    for (const line of [
      "- Container: WAV",
      "- Duration: 00:00:10",
      "- Track: Audio track 0 - English - PCM s16le - 48 kHz - 2 ch",
      "- Integrated: -23.1 LUFS",
      "- Loudness Range: 4.2 LU",
      "- Momentary Max: -18.5 LUFS",
      "- Short-term Max: -20.2 LUFS",
      "- True Peak Max: -1.0 dBTP",
      "- Sample Peak Max: -2.1 dBFS (Ch1 -2.4 · Ch2 -2.1)",
      "- Engine: firered",
      "- Dialogue Loudness: -24.0 LUFS",
      "- Loudness-to-Dialogue Ratio: 0.9 LU",
      "- Dialogue Coverage: 63 %",
      "- Dialogue Range: 2.5 LU",
    ]) {
      expect(lines).toContain(line);
    }
  });

  it("orders the sections and ends with a newline", () => {
    const markdown = render();
    const order = [
      "## Summary",
      "## File",
      "## Measurements",
      "## Loudness Profile",
      "## Analysis Details",
    ].map((heading) => markdown.indexOf(`\n${heading}\n`));

    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markdown.endsWith("\n")).toBe(true);
    expect(markdown.endsWith("\n\n")).toBe(false);
  });

  it("keeps untrusted names in the document text and excludes paths", () => {
    const text = render(
      { ...SESSION, fileName: "Mix [A] | <tag>\n## Injected.wav" },
      { ...profile(BROADCAST_RULES), name: "Name\n## Surprise" }
    );
    expect(text).not.toContain("\n## Injected");
    expect(text).not.toContain("\n## Surprise");
    expect(text).not.toContain("<tag>");
    expect(text).not.toContain("mixes");
    expect(text.split("\n").filter((line) => line.startsWith("## "))).toHaveLength(5);
  });

  it("preserves paired tildes in file and profile names in rendered Markdown", () => {
    const text = render(
      { ...SESSION, fileName: "Mix ~~A~~.wav" },
      { ...profile(BROADCAST_RULES), name: "Broadcast ~~UK~~" }
    );
    const html = marked.parse(text, { gfm: true, async: false });
    expect(html).toContain("<strong>Mix ~~A~~.wav</strong>");
    expect(html).toContain("Loudness Profile: Broadcast ~~UK~~ (Saved)");
  });

  it("renders one padded table row per judged metric", () => {
    const table = render()
      .split("\n")
      .filter((line) => line.startsWith("|"));

    expect(cells(table[0])).toEqual(["Metric", "Rule", "Measured", "Result"]);
    expect(table[1]).toMatch(/^\| -+ \| -+ \| -+ \| -+ \|$/);
    expect(table.slice(2).map(cells)).toEqual([
      ["Integrated", "fail if > -22.5 or < -23.5 LUFS", "-23.1 LUFS", "OK"],
      ["True Peak Max", "fail if > -2.0 dBTP", "-1.0 dBTP", "Fail"],
      ["Short-term Dynamics", "warn if < 8.0 dB", "—", "Not Applicable"],
    ]);
    expect(new Set(table.map((line) => line.length)).size).toBe(1);
  });

  it("merges several severities on one metric into one row", () => {
    const table = render(
      SESSION,
      profile([
        { metricId: "integrated", op: ">", value: -22, severity: "warn" },
        { metricId: "integrated", op: ">", value: -21, severity: "fail" },
      ])
    )
      .split("\n")
      .filter((line) => line.startsWith("|"));

    expect(cells(table[2])[1]).toBe("warn if > -22.0; fail if > -21.0 LUFS");
  });

  it("marks a verdict judged against an unsaved draft", () => {
    expect(render(SESSION, profile(BROADCAST_RULES, "preview"))).toContain(
      "\nUnsaved draft — rules may change before they are saved.\n"
    );
  });

  it("says so when the profile has no rules", () => {
    expect(render(SESSION, profile([]))).toContain("\nNo rules are set.\n");
  });

  it("keeps five chapters and explains disabled measurements", () => {
    const markdown = render(
      { ...SESSION, analysisSettings: { dialogue: standIn({ enabled: false }) } },
      null
    );

    expect(markdown).toContain("## Loudness Profile\n\nLoudness Profile is off.");
    expect(markdown).toContain("### Dialogue");
    expect(markdown.match(/Dialogue Detection was off\./g)).toHaveLength(1);
  });

  it("explains an explicit dialogue detector failure", () => {
    const markdown = render({
      ...SESSION,
      summary: {
        ...SESSION.summary,
        dialogueIntegrated: -Infinity,
        dialogueDetectionError: "initializationFailed",
      },
    });

    expect(markdown).toContain(
      "- Detection Error: Dialogue Detection could not start. Programme loudness is still available."
    );
  });

  it("names an unrecognized loudness layout", () => {
    const lines = render({
      ...SESSION,
      summary: { ...SESSION.summary, loudnessLayout: "unknown", loudnessLayoutKnown: false },
    }).split("\n");

    expect(lines).toContain(
      "- Calculation Layout: Unknown layout — loudness uses channels 1–2 only"
    );
  });

  it("names a known loudness layout", () => {
    const lines = render({
      ...SESSION,
      summary: { ...SESSION.summary, loudnessLayout: "7.1", loudnessLayoutKnown: true },
    }).split("\n");

    expect(lines).toContain("- Calculation Layout: 7.1");
    expect(lines).toContain("- Layout Source: Inferred");
    expect(lines.join(" ")).toContain("Verify the channel order");
  });

  it("omits the loudness layout line when absent", () => {
    const markdown = render();

    expect(markdown).not.toContain("Loudness Layout");
  });

  it("renders missing values as a dash", () => {
    const lines = render({
      ...SESSION,
      path: undefined,
      summary: { ...SESSION.summary, mMaxLufs: -Infinity },
    }).split("\n");

    expect(lines.some((line) => line.startsWith("- Path:"))).toBe(false);
    expect(lines).toContain("- Momentary Max: —");
  });
});

it("renders per-channel peaks without inventing speaker roles", () => {
  const text = render({
    ...SESSION,
    summary: {
      ...SESSION.summary,
      channels: 3,
      samplePeakMaxDb: -2,
      truePeakMaxDbtp: -1.25,
      loudnessLayoutKnown: false,
      channelPeaks: [
        { channelIndex: 0, samplePeakMaxDb: null, truePeakMaxDbtp: null },
        { channelIndex: 1, samplePeakMaxDb: null, truePeakMaxDbtp: null },
        { channelIndex: 2, samplePeakMaxDb: -2, truePeakMaxDbtp: -1.25 },
      ],
    },
  });
  expect(text).toContain("- Sample Peak Max: -2.0 dBFS\n");
  expect(text).toContain("- Ch1: Sample Peak Max — · True Peak Max —\n");
  expect(text).toContain("- Ch3: Sample Peak Max -2.0 dBFS · True Peak Max -1.2 dBTP\n");
  expect(text).not.toContain("(L ");
  expect(text).toContain("- True Peak Max: -1.2 dBTP\n");
});

it("renders exact peak positions, corrected padding coordinates and explicit unavailable window ends", () => {
  const text = render({
    ...SESSION,
    summary: {
      ...SESSION.summary,
      maximaLocations: {
        samplePeakMax: { channelIndex: 2, framePosition: 48000, timeSeconds: 1 },
        truePeakMax: { channelIndex: 2, framePosition: -0.125, timeSeconds: -0.125 / 48000 },
        mMaxWindowEnd: { framePosition: 48001, timeSeconds: 48001 / 48000 },
        stMaxWindowEnd: null,
      },
    },
  });
  expect(text).toContain("- Sample Peak Max Location: Ch3 · 1.000000000 s (Frame 48000)");
  expect(text).toContain(
    "- True Peak Max Location: Ch3 · -0.000002604 s (Frame -0.125; Before Start)"
  );
  expect(text).toContain("- Momentary Max Window End: 1.000020833 s (Frame 48001)");
  expect(text).toContain("- Short-term Max Window End: —");
});
