// Builds the exit page into docs/exit/, which GitHub Pages serves apart from
// Clainova's own host: https://darkfallx.github.io/Clainova/exit/
//   node scripts/build-exit.mjs
import fs from "node:fs";
import { build } from "esbuild";

fs.mkdirSync("docs/exit", { recursive: true });
fs.copyFileSync("web/exit.html", "docs/exit/index.html");
// No Jekyll: serve the files as they are.
fs.writeFileSync("docs/.nojekyll", "");
await build({
  entryPoints: ["web/exit.js"],
  outfile: "docs/exit/exit.js",
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
});
console.log("Built docs/exit/.");
