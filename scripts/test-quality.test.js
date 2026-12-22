import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { inspectTests, auditTests } from "./test-quality.mjs";

it("checks all repository Vitest suites including marketing", () => {
  expect(auditTests()).toEqual([]);
});

it.each([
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

it("includes root, spec and marketing cases and excludes generated outputs", () => {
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
  expect(auditTests(dir)).toEqual([
    "root.test.js:1 Empty test",
    "scripts/marketing/x.test.mjs:1 Empty test",
    "src/x.spec.jsx:1 Empty test",
  ]);
});
