import { describe, expect, it } from "vitest";
import { updaterNotes, unwrapReleaseListProse } from "./release-markdown.mjs";

it("rewrites titled and reference guide destinations without changing the link text or title", () => {
  const tagged = "https://github.com/SounDoer/PLVS/blob/v0.30.0/docs/user/hardware-display.md";
  const website = "https://plvs.soundoer.com/docs/#hardware-display";
  const notes = (url) =>
    [
      "[Guide](" + url + ' "Installation")',
      "[Guide][board]",
      "",
      "[board]: <" + url + "> 'Board guide'",
      "[other]: " + url + "#update-plvs-firmware",
      "[unrelated](" + tagged + "?plain=1)",
      "Original URL " + tagged,
    ].join("\n");
  expect(updaterNotes(notes(tagged))).toBe(
    notes(website).replace("#hardware-display#", "#hardware-display-")
  );
});

describe("release list prose", () => {
  it("unwraps links and emphasis without joining separate items or headings", () => {
    expect(
      unwrapReleaseListProse(
        "### Added\n\n- [Link](https://example.com) curated\n  Themes and **Dialogue\n  Loudness**.\n- Another item.\n\n### Fixed\n"
      )
    ).toBe(
      "### Added\n\n- [Link](https://example.com) curated Themes and **Dialogue Loudness**.\n- Another item.\n\n### Fixed\n"
    );
  });

  it("preserves nested lists, paragraphs, code blocks and explicit hard breaks", () => {
    const markdown = [
      "- Parent:",
      "  - Child",
      "    continued.",
      "",
      "  Second paragraph.",
      "",
      "  ```md",
      "- Literal",
      "  continuation",
      "  ```",
      "",
      "- Hard break  ",
      "  next line.",
      "- Another hard break\\",
      "  next line.",
      "",
      "- Code:",
      "",
      "      const x = 1;",
      "      const y = 2;",
      "",
      "- Quote:",
      "  > quoted",
      "  > text",
      "",
      "1. Numbered",
      "   continued.",
    ].join("\n");
    expect(unwrapReleaseListProse(markdown)).toBe(
      markdown
        .replace("Child\n    continued.", "Child continued.")
        .replace("Numbered\n   continued.", "Numbered continued.")
    );
  });
});
