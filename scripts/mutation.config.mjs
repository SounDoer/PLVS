import { resolve } from "node:path";
import { normalizePath } from "vite";
import config from "../vite.config.js";
import { probes } from "./test-mutations.mjs";

const probe = probes[Number(process.env.PLVS_MUTATION_INDEX)];
// Each Vitest process sees one in-memory change. Never write to product files.
export default {
  ...config,
  test: { ...config.test, fsModuleCache: false },
  plugins: [
    ...config.plugins,
    {
      name: "plvs-mutation",
      enforce: "pre",
      transform(source, id) {
        if (!probe || normalizePath(id) !== normalizePath(resolve(probe.file))) return;
        if (source.split(probe.from).length !== 2)
          throw new Error("Update the mutation anchor in " + probe.file);
        console.log("Applied test mutation to " + probe.file);
        return { code: source.replace(probe.from, probe.to), map: null };
      },
    },
  ],
};
