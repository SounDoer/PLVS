import { build } from "vite";
import { resolve } from "node:path";

// Keep the observation hook out of every normal build, including dev builds.
let included = false;
await build({
  build: { outDir: resolve("artifacts/reader-soak/frontend"), emptyOutDir: true },
  plugins: [
    {
      name: "reader-soak",
      enforce: "pre",
      transform(code, id) {
        if (!id.endsWith("/src/dev/useDevelopmentPerformance.js")) return;
        const marker = "sampledAt: new Date()";
        if (!code.includes(marker)) throw new Error("Missing performance snapshot");
        included = true;
        return (
          'import {readerStatus} from "/scripts/reader-soak/probe.js";\n' +
          code.replace(marker, "readers: readerStatus(), " + marker)
        );
      },
    },
  ],
});
if (!included) throw new Error("Reader soak probe missing");
