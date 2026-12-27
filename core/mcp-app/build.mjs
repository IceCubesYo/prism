import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const requireBanner = 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);';

async function bundle(source, name, banner) {
    const outfile = path.join(here, "dist", name);
    await build({
        entryPoints: [path.join(here, source)],
        outfile,
        bundle: true,
        platform: "node",
        target: "node20",
        format: "esm",
        legalComments: "none",
        logLevel: "warning",
        banner,
    });
    console.log(`dist/${name}: ${(fs.statSync(outfile).size / 1024).toFixed(1)} KiB`);
}

await bundle("server.mjs", "server.mjs", { js: requireBanner });
await bundle("hub-rpc.mjs", "hub-rpc.mjs", { js: requireBanner });
await bundle("lib/shared.mjs", "shared.mjs");
