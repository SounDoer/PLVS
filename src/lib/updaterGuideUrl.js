// The installed app opens the notes before it updates. Its opener allows the PLVS
// docs site but rejects GitHub file URLs. Use the same destinations in new manifests
// for older clients and in the renderer for already published notes.
const taggedGuide =
  /^https:\/\/github\.com\/SounDoer\/PLVS\/blob\/v\d+\.\d+\.\d+\/docs\/user\/([a-z0-9-]+)\.md(?:#([a-z0-9-]+))?$/;
const docs = "https://plvs.soundoer.com/docs/";

/** @param {string} href */
export function updaterGuideUrl(href) {
  const match = taggedGuide.exec(href);
  if (!match) return href;
  const [, chapter, heading] = match;
  // The CLI Reference is linked from Agent Control. Troubleshooting has its own page.
  if (chapter === "cli") return docs + "#agent-control-use-the-command-line";
  if (chapter === "troubleshooting")
    return docs + "troubleshooting/" + (heading ? "#" + heading : "");
  return docs + "#" + chapter + (heading ? "-" + heading : "");
}
