import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import process from "node:process";
import { verifyPolicyPredecessor } from "./resolve-website-deployment.mjs";
import { policySnapshot, readPrivacyPolicy, validatePrivacyReview } from "./privacy-review.mjs";

const html = readPrivacyPolicy(process.cwd());
const review = JSON.parse(readFileSync("docs/privacy-review.json", "utf8"));

describe("Privacy Policy", () => {
  it("matches the reviewed body, links and explicit effective-date decision", () => {
    expect(validatePrivacyReview(html, review)).toEqual([]);
  });
  it("protects the core privacy promises from accidental removal", () => {
    expect(html).toContain("never uploads audio samples, audio files, or measurement data");
    expect(html).toContain("Web Display starts off.");
    expect(html).toContain("The link and data travel unencrypted.");
    expect(html).toContain("disconnects viewers and invalidates the link");
    expect(html).toContain("When automatic checking is enabled");
    expect(html).toContain("Subscriber records remain until you request deletion");
    expect(html).toContain("Diagnostics are off by default");
    expect(html).toContain("Feedback is sent only by an explicit <strong>Send</strong>");
    expect(html).toContain("Sending requires an explicit <strong>Send</strong>");
    expect(html).toContain("keeps at most the newest five local crash reports");
    expect(html).toContain("xichen@soundoer.com");
  });
});

describe("privacy review gate", () => {
  const fixture = `<nav>Navigation</nav><main>
    <p class="eyebrow">Effective <time data-policy-effective-date datetime="2026-09-20">September 20, 2026</time></p>
    <h1>Privacy Policy</h1><p>We keep <strong>local</strong> records.</p>
    <p>See <a href="https://example.com/privacy">provider policy</a>.</p>
  </main><footer>Contact</footer>`;
  const record = {
    schemaVersion: 1,
    reviewedOn: "2026-10-14",
    ...policySnapshot(fixture),
    previousEffectiveDate: "2026-09-20",
    dateDecision: "retained",
    changeSummary: "Clarify existing behavior.",
    dateRationale: "No data-handling change.",
    scope: "Example source review.",
    evidence: [{ source: "example.js", revision: "test-fixture", notes: "Reviewed the sender." }],
    limitations: "Source review only.",
  };

  it("ignores chrome, comments, style, inline formatting and whitespace changes", () => {
    const styled = fixture
      .replace("Navigation", "New navigation")
      .replace("Contact", "New footer")
      .replace("<strong>local</strong>", '<span class="new">local</span>')
      .replace("<main>", '<main class="reading"><!-- comment --><style>p {color: red}</style>')
      .replace("We keep", "We\n    keep");
    expect(validatePrivacyReview(styled, record)).toEqual([]);
  });

  it.each([
    ["wording", fixture.replace("local", "remote")],
    ["new paragraph", fixture.replace("</main>", "<p>We collect identifiers.</p></main>")],
    ["deleted section", fixture.replace("<p>We keep <strong>local</strong> records.</p>", "")],
    [
      "destination",
      fixture.replace("https://example.com/privacy", "https://other.example/privacy"),
    ],
  ])("rejects unreviewed %s changes", (_, changed) => {
    expect(validatePrivacyReview(changed, record)).toContain(
      "Policy body or links changed: review the diff and update docs/privacy-review.json."
    );
  });

  it("checks dates separately and accepts a reviewed forward date change", () => {
    const changed = fixture
      .replace("2026-09-20", "2026-10-14")
      .replace("September 20, 2026", "October 14, 2026");
    expect(policySnapshot(changed).contentSha256).toBe(record.contentSha256);
    expect(validatePrivacyReview(changed, record)).toContain(
      "Policy Effective date does not match the review record."
    );
    expect(
      validatePrivacyReview(changed, {
        ...record,
        effectiveDate: "2026-10-14",
        dateDecision: "updated",
      })
    ).toEqual([]);
    expect(validatePrivacyReview(changed, { ...record, effectiveDate: "2026-10-14" })).toContain(
      "A retained date must equal previousEffectiveDate."
    );
    expect(validatePrivacyReview(fixture, { ...record, dateDecision: "updated" })).toContain(
      "An updated date must be later than previousEffectiveDate."
    );
  });

  it("requires a dated and distinct predecessor for a second update on the same day", () => {
    const prior = { commit: "b".repeat(40), contentSha256: "a".repeat(64) };
    const second = fixture.replace("</h1>", "</h1><p data-policy-revision>Revision 2</p>");
    const next = {
      ...record,
      ...policySnapshot(second),
      reviewedOn: record.effectiveDate,
      dateDecision: "updated",
      previousPolicy: prior,
    };
    expect(validatePrivacyReview(second, next)).toEqual([]);
    expect(validatePrivacyReview(fixture, next)).not.toEqual([]);
    const live = { ...record, contentSha256: prior.contentSha256 };
    expect(() => verifyPolicyPredecessor(next, live, prior.commit)).not.toThrow();
    expect(() => verifyPolicyPredecessor(next, live, "c".repeat(40))).toThrow(/live policy/);
    expect(() =>
      verifyPolicyPredecessor(next, { ...live, contentSha256: "e".repeat(64) }, prior.commit)
    ).toThrow(/live policy/);
    expect(() => verifyPolicyPredecessor(next, next, "c".repeat(40))).not.toThrow();
    expect(() =>
      verifyPolicyPredecessor({ ...next, revision: undefined }, next, "c".repeat(40))
    ).toThrow(/live policy/);
    const stale = { ...next, previousEffectiveDate: "2026-09-19", previousPolicy: undefined };
    for (const candidate of [
      { ...next, revision: 3 },
      { ...stale, effectiveDate: "2026-09-21" },
      { ...stale, dateDecision: "retained", effectiveDate: "2026-09-19" },
    ])
      expect(() => verifyPolicyPredecessor(candidate, live, prior.commit)).toThrow(/live policy/);
    expect(() => verifyPolicyPredecessor(stale, live, prior.commit)).toThrow(/live policy/);
    const forward = { ...next, effectiveDate: "2026-09-21", revision: undefined };
    const correction = { ...next, dateDecision: "retained", revision: undefined };
    for (const candidate of [forward, correction]) {
      expect(() => verifyPolicyPredecessor(candidate, live, prior.commit)).not.toThrow();
      expect(() => verifyPolicyPredecessor(candidate, live, "c".repeat(40))).toThrow(/live policy/);
      expect(() =>
        verifyPolicyPredecessor({ ...candidate, revision: 2 }, live, prior.commit)
      ).toThrow(/live policy/);
    }
    for (const patch of [
      { reviewedOn: "2026-10-14" },
      { previousEffectiveDate: "2026-09-21" },
      { previousPolicy: { ...prior, commit: "invalid" } },
      { previousPolicy: { ...prior, contentSha256: next.contentSha256 } },
    ])
      expect(validatePrivacyReview(second, { ...next, ...patch })).not.toEqual([]);
  });

  it.each(["changeSummary", "dateRationale", "scope", "limitations"])("requires %s", (key) => {
    expect(validatePrivacyReview(fixture, { ...record, [key]: " " })).toContain(
      `${key} must explain the review decision.`
    );
  });

  it("rejects missing records, evidence, invalid dates and unsupported schemas", () => {
    expect(validatePrivacyReview(fixture, null).length).toBeGreaterThan(0);
    for (const mutation of [
      { evidence: [] },
      { evidence: [{ source: "file" }] },
      { reviewedOn: "2026-02-30" },
      { previousEffectiveDate: "invalid" },
      { schemaVersion: 2 },
      { dateDecision: "automatic" },
    ]) {
      expect(validatePrivacyReview(fixture, { ...record, ...mutation }).length).toBeGreaterThan(0);
    }
  });

  it("rejects missing or misleading displayed dates and duplicate policy containers", () => {
    for (const changed of [
      fixture.replace("data-policy-effective-date", "data-other"),
      fixture.replace("September 20", "September 21"),
      fixture.replace("2026-09-20", "2026-02-30"),
      fixture + "<main>Extra</main>",
    ]) {
      expect(() => policySnapshot(changed)).toThrow();
    }
  });
});
