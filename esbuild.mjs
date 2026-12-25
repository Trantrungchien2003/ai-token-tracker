import { build } from "esbuild";

const shared = { bundle: true, minify: true, logLevel: "info", target: "es2022" };

await Promise.all([
  // Node 20 is what the oldest supported editor (VS Code 1.90) runs extensions on.
  build({
    ...shared,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
  }),
  build({
    ...shared,
    entryPoints: { meter: "src/webview/main.ts" },
    outdir: "dist",
    platform: "browser",
    format: "iife",
  }),
  build({ ...shared, entryPoints: ["src/webview/meter.css"], outdir: "dist" }),
]);
