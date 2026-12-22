import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { inspectTests, auditTests, silentDecoderSkips } from "./test-quality.mjs";

it("checks the default suite without loading marketing tooling", () => {
  expect(auditTests()).toEqual([]);
}, 60000);

it("rejects missing decoder returns with or without a skip message", () => {
  const source =
    'if !crate::locate_sidecar("ffmpeg").exists() { eprintln!("missing; skipping test"); return; }\nif !locate_sidecar("ffprobe").is_file() { return; }';
  expect(silentDecoderSkips(source, "session.rs")).toEqual([
    "session.rs:1 Missing decoder silently passes",
    "session.rs:2 Missing decoder silently passes",
  ]);
  expect(silentDecoderSkips('assert!(locate_sidecar("ffmpeg").is_file());', "session.rs")).toEqual(
    []
  );
});

it.each([
  ['it("path",()=>{if(ready){expect(value).toBe(1)}else{return}})', "Silent"],
  ["items.forEach(item=>it.skip(item.name,()=>{}))", "skip"],
  ['describe("nested",()=>it("empty",()=>{}))', "Empty test"],
  [
    'it("setup",()=>{const fixture=lookup(); if(!fixture)return;expect(fixture).toBeDefined()})',
    "Silent",
  ],
  ['it("empty",()=>{/* no checks */})', "Empty test"],
  ['it("missing")', "Missing test body"],
  ['test("nothing",()=>true)', "No call"],
  ['test("no matcher",()=>{expect(value).not;})', "no matcher"],
  ['it("constant",()=>expect(true).toBeTruthy())', "Constant"],
  ['it("self",()=>expect(actual).toEqual(actual))', "Self comparison"],
  ['it("silent",()=>{if(!ready){return;} expect(run()).toBe(1)})', "Silent"],
  ['describe.only("one",()=>{})', "focus"],
  ['it.skip("off",check)', "skip"],
  ['test.only.each([1])("one",check)', "focus"],
  ['it("a",()=>expect(x).toBe(1)); test("b",()=> /* copied */ expect(x).toBe(1))', "Duplicate"],
])("rejects %s", (code, reason) => {
  expect(inspectTests(code)).toContainEqual(expect.stringContaining(reason));
});

it("allows distinct tables, templates, setup scopes and explicit platform conditions", () => {
  const body = "()=>expect(render(<View/>)).toBeTruthy()";
  const code = [
    'it.each([0])("zero",' + body + ")",
    'it.each([1])("one",' + body + ")",
    'describe("first",()=>{it("case",' + body + ")})",
    'describe("second",()=>{it("case",' + body + ")})",
    'it.skipIf(windows)("unix",()=>assertUnix())',
    'it("a",()=>expect(format(1)).toBe(`first`))',
    'it("b",()=>expect(format(1)).toBe(`second`))',
  ].join(";\n");
  expect(inspectTests(code)).toEqual([]);
});

it("includes root and spec cases and excludes separate suites and generated outputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "plvs-quality-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of ["src", "scripts/marketing", "artifacts"])
    mkdirSync(join(dir, folder), { recursive: true });
  for (const file of [
    "root.test.js",
    "src/x.spec.jsx",
    "scripts/marketing/x.test.mjs",
    "artifacts/y.test.js",
  ])
    writeFileSync(join(dir, file), 'test("empty",()=>{})');
  expect(auditTests(dir)).toEqual(["root.test.js:1 Empty test", "src/x.spec.jsx:1 Empty test"]);
});

it("accepts branch-local assertion methods and parses typed suites", () => {
  expect(
    inspectTests(
      'it("typed",()=>{const x:number=1;if(!x){assert.fail("missing");return}assert.equal(x,1)})',
      "typed.spec.ts"
    )
  ).toEqual([]);
  expect(
    inspectTests(
      'test("typed",()=>{const x:number=1;if(!x)return;expect(x).toBe(1)})',
      "typed.spec.tsx"
    )
  ).toContainEqual(expect.stringContaining("Silent"));
});
