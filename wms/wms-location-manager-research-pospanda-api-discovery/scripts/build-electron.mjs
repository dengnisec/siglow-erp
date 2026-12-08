import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["electron/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: "dist-electron/main.js",
  // Native modules / CJS packages that must stay external (resolved from
  // production node_modules at runtime). Do NOT list test-only packages
  // (e.g. jsdom) — they must not be imported by Electron main.
  external: [
    "electron",
    "better-sqlite3",
    "jsbarcode",
    "qrcode",
    "exceljs",
    "xlsx",
    "pdf-lib",
    "archiver",
  ],
  packages: "bundle",
  sourcemap: true,
});

await esbuild.build({
  entryPoints: ["electron/preload.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist-electron/preload.cjs",
  external: ["electron"],
  sourcemap: true,
});

console.log("build-electron: OK");
