import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import {
  requireSuccessfulCI,
  resolveWebsiteBaseline,
  validateWebsiteMarker,
  verifyPublishedMetering,
} from "./website-publication.mjs";
import { selectPolicyRef, verifyProductRelease } from "./resolve-website-deployment.mjs";
import { releaseAssetNames } from "./release-assets.mjs";

const sha = "a".repeat(40);
const marker = {
  schemaVersion: 1,
  repository: "SounDoer/PLVS",
  websiteSha: sha,
  contentSha: "b".repeat(40),
};
describe("website publication identity and gate", () => {
  it("requires the live download to match the exact release attachment", async () => {
    const attachment = Buffer.from('{"version":"1.2.3"}\n');
    await verifyPublishedMetering(attachment, async (path) => {
      expect(path).toBe("accuracy/readings.json");
      return new Response(attachment);
    });
    for (const response of [
      new Response('{"version":"1.2.2"}\n'),
      new Response(attachment.toString().trim()),
      new Response(null, { status: 404 }),
    ]) {
      await expect(verifyPublishedMetering(attachment, async () => response)).rejects.toThrow(
        /measurement data/
      );
    }
  });

  it("allows evidence-based bootstrap only for a missing marker, never to override live or broken state", async () => {
    const live = { status: 200, json: async () => marker };
    await expect(resolveWebsiteBaseline(live, marker.repository)).resolves.toBe(sha);
    await expect(resolveWebsiteBaseline({ status: 404 }, marker.repository, sha)).resolves.toBe(
      sha
    );
    await expect(resolveWebsiteBaseline({ status: 404 }, marker.repository)).rejects.toThrow();
    await expect(
      resolveWebsiteBaseline({ status: 404 }, marker.repository, "main")
    ).rejects.toThrow();
    await expect(resolveWebsiteBaseline(live, marker.repository, sha)).rejects.toThrow();
    await expect(resolveWebsiteBaseline({ status: 500 }, marker.repository, sha)).rejects.toThrow();
    await expect(
      resolveWebsiteBaseline({ status: 200, json: async () => ({}) }, marker.repository)
    ).rejects.toThrow();
  });
  it("keeps website and catalogue identities distinct and rejects malformed or foreign markers", () => {
    expect(validateWebsiteMarker(marker, marker.repository)).toEqual(marker);
    for (const invalid of [
      { ...marker, schemaVersion: 2 },
      { ...marker, repository: "other/repo" },
      { ...marker, websiteSha: "main" },
      { ...marker, contentSha: null },
    ]) {
      expect(() => validateWebsiteMarker(invalid, marker.repository)).toThrow();
    }
  });
  it("requires successful completed push CI for exactly the deployed SHA", () => {
    const run = { head_sha: sha, event: "push", status: "completed", conclusion: "success" };
    expect(requireSuccessfulCI([run], sha)).toBe(run);
    for (const invalid of [
      { ...run, head_sha: "b".repeat(40) },
      { ...run, event: "pull_request" },
      { ...run, status: "in_progress" },
      { ...run, conclusion: "failure" },
      { ...run, conclusion: "cancelled" },
    ]) {
      expect(() => requireSuccessfulCI([invalid], sha)).toThrow();
    }
    expect(() => requireSuccessfulCI([], sha)).toThrow();
  });
});

describe("split website release inputs", () => {
  it("rejects drafts, mismatched commits and incomplete platform assets", () => {
    const tag = "v0.26.0";
    const assets = Object.values(releaseAssetNames("0.26.0")).map((name) => ({ name }));
    const release = { tag_name: tag, draft: false, prerelease: false, assets };
    expect(() => verifyProductRelease(release, tag, sha, sha)).not.toThrow();
    expect(() => verifyProductRelease(release, tag, sha, marker.contentSha)).toThrow();
    expect(() => verifyProductRelease({ ...release, draft: true }, tag, sha, sha)).toThrow();
    expect(() =>
      verifyProductRelease({ ...release, assets: assets.slice(1) }, tag, sha, sha)
    ).toThrow(/missing/);
  });

  it("retains independent policy updates unless the new product changes the policy", async () => {
    const previousProduct = sha;
    const productSha = "b".repeat(40);
    const livePolicy = "c".repeat(40);
    const options = { previousProduct, productSha, livePolicy, forward: true };
    await expect(selectPolicyRef({ ...options, digest: () => "same" })).resolves.toBe(livePolicy);
    const digest = (ref) => ref;
    await expect(selectPolicyRef({ ...options, digest })).rejects.toThrow(/independently/);
    await expect(selectPolicyRef({ ...options, digest, explicit: productSha })).resolves.toBe(
      productSha
    );
    await expect(selectPolicyRef({ ...options, digest, forward: false })).resolves.toBe(livePolicy);
    await expect(
      selectPolicyRef({ ...options, digest, livePolicy: previousProduct })
    ).resolves.toBe(productSha);
  });
});
