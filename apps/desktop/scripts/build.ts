import { copyReplyMath } from "../../../scripts/reply-math";
// Builds the app into out/ (electron-builder packages out/main and out/renderer, electron-builder.yml):
//
//   out/main/index.js            the main process, one ESM file for Electron's Node (electron stays external)
//   out/main/preload.cjs         the one preload (sandboxed preloads are CommonJS)
//   out/main/browser-viewport-preload.cjs, out/renderer/browser-viewport.html
//                                the MOSS Browser's viewport page and its preload (lane L's `BROWSER_ASSETS`)
//   out/main/icons/              the tray's and MOSS Code Dev's icons (resources/icons, drawn by scripts/brand-icons.ts)
//   out/main/native/screen.node  macOS: the screen add-on (native/input/macos/screen.mm), built with clang alone
//   out/renderer/core/           the window's core root: index.html, root.css, root.js
//   out/renderer/layer/          what every plugin layer serves under /_moss/: React (vendor/), the UI API
//                                (sdk-ui.js), the boot, the base styles, and the `moss` tree's bundle and styles
//
// The `moss` tree's children are found by their manifests under plugins/moss (wherever lane M's layout puts them),
// so no script names a child's path. `bun run dev:app` runs the result unpackaged.
//
// `--test-build` (scripts/release/build.ts --test-build only): the main process is compiled with the test-build label
// (scripts/test-build.ts) in place of `false`, so it uses Chromium's mock keychain and an answer key in memory. The
// define is compile-time only: nothing at run time can set it.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { prepareDockIcons } from "../../../scripts/mac-dock-icons";
import { startPage } from "../../../packages/plugin-sdk/src/ui/start/mark";
import { CLIENT_BARE_IMPORTS } from "../../../packages/plugin-sdk/src/manifest/schema";
import { acceptanceBuildDefine, previewBuildDefine, RELEASE_BUILD_BANNER, releaseBuildDefine, testBuildDefine } from "../../../scripts/test-build";

const unknown = process.argv.slice(2).filter((a) => a !== "--test-build" && a !== "--acceptance" && a !== "--release" && a !== "--preview");
if (unknown.length > 0) {
  console.error(`build: unknown argument ${unknown[0]} (usage: build [--test-build | --acceptance | --release | --preview])`);
  process.exit(2);
}
const testBuild = process.argv.includes("--test-build");
// `--acceptance` (scripts/acceptance/run.ts's source target only): the source acceptance's own build, whose label
// guards what only that run uses (the kept test answer key, the offscreen press). A release never passes it.
const acceptanceBuild = process.argv.includes("--acceptance");
if (testBuild && acceptanceBuild) {
  console.error("build: --test-build and --acceptance are two different builds");
  process.exit(2);
}
// `--release` (scripts/release/build.ts, every build but the test twin): the main process is compiled with the release
// define (scripts/test-build.ts RELEASE_BUILD_DEFINE_NAME) and starts with its label, which the release build's gate
// checks in app.asar. A dev build, the test twin and the acceptance build never pass it.
const releaseBuild = process.argv.includes("--release");
if (releaseBuild && (testBuild || acceptanceBuild)) {
  console.error("build: --release is a build of its own (not with --test-build or --acceptance)");
  process.exit(2);
}
// `--preview` (scripts/preview/run.ts only): the live preview's own build of the app, whose label guards the one-window
// preview on a throwaway home (a window of its own kind, no tray, no updater, nothing else on the screen). It is a build
// of its own: never with a release, the test twin or the acceptance build.
const previewBuild = process.argv.includes("--preview");
if (previewBuild && (testBuild || acceptanceBuild || releaseBuild)) {
  console.error("build: --preview is a build of its own (not with --test-build, --acceptance or --release)");
  process.exit(2);
}
const root = join(import.meta.dir, "..");
const repo = join(root, "..", "..");
const out = join(root, "out");
const layerOut = join(out, "renderer", "layer");
const coreOut = join(out, "renderer", "core");
for (const d of ["main", "renderer"]) rmSync(join(out, d), { recursive: true, force: true });
mkdirSync(join(layerOut, "vendor"), { recursive: true });
mkdirSync(coreOut, { recursive: true });

async function build(config: Parameters<typeof Bun.build>[0], what: string): Promise<void> {
  // Macros off: a `with { type: "macro" }` import would run in this build process (bun-types has no field, hence the spread).
  const result = await Bun.build({ ...config, ...{ macros: false } });
  if (!result.success) {
    console.error(`build: ${what} failed`);
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

const browser = { target: "browser" as const, format: "esm" as const, minify: true, sourcemap: "none" as const, define: { "process.env.NODE_ENV": '"production"' } };
// The names each layer's import map serves (one shared list with the map and the loader check).
const LAYER_EXTERNALS: string[] = [...CLIENT_BARE_IMPORTS];

// ---- The main process and the preload ----
await build({ entrypoints: [join(root, "src", "main", "index.ts")], outdir: join(out, "main"), target: "node", format: "esm", external: ["electron"], sourcemap: "linked", define: { ...testBuildDefine(testBuild), ...acceptanceBuildDefine(acceptanceBuild), ...releaseBuildDefine(releaseBuild), ...previewBuildDefine(previewBuild) }, ...(releaseBuild ? { banner: RELEASE_BUILD_BANNER } : {}) }, "the main process");
await build({ entrypoints: [join(root, "src", "main", "preload.ts")], outdir: join(out, "main"), target: "node", format: "cjs", external: ["electron"], naming: "[name].cjs" }, "the preload");

// ---- The MOSS Browser's viewport page and its preload (lane L's `BROWSER_ASSETS`) ----
{
  const { BROWSER_ASSETS } = await import("../src/main/browser/assets");
  const preloadOut = join(root, BROWSER_ASSETS.preload.out);
  const built = await Bun.build({ entrypoints: [join(root, BROWSER_ASSETS.preload.entry)], target: "node", format: "cjs", external: ["electron"], minify: false, ...{ macros: false } });
  if (!built.success || built.outputs.length !== 1) {
    for (const l of built.logs) console.error(l);
    console.error("build: the browser viewport's preload failed");
    process.exit(1);
  }
  mkdirSync(dirname(preloadOut), { recursive: true });
  writeFileSync(preloadOut, await built.outputs[0]!.text());
  const htmlOut = join(root, BROWSER_ASSETS.html.out);
  mkdirSync(dirname(htmlOut), { recursive: true });
  cpSync(join(root, BROWSER_ASSETS.html.from), htmlOut);
}

// ---- The app's own icons: the tray's (macOS's template, the Windows and Linux themes') and MOSS Code Dev's ----
// Drawn from assets/brand/moss-code/ by scripts/brand-icons.ts and committed; copied as they are.
cpSync(join(root, "resources", "icons"), join(out, "main", "icons"), { recursive: true });
prepareDockIcons(root, join(out, "main", "icons"));

// ---- The core root ----
cpSync(join(root, "../../packages/plugin-sdk/src/ui/daybreak/daybreak.css"), join(coreOut, "daybreak.css"));
cpSync(join(root, "../../packages/plugin-sdk/src/ui/start/start.css"), join(coreOut, "start.css"));
for (const f of ["root.css", "menu.html", "menu.css", "float.html", "float.css"]) cpSync(join(root, "src", "core", f), join(coreOut, f));
{
  // An app window opens on the start page. A surface (the island, the pill) and a render window are the same document without it.
  const html = readFileSync(join(root, "src", "core", "index.html"), "utf8");
  writeFileSync(join(coreOut, "index.html"), startPage(html, "MOSS Code"));
  writeFileSync(join(coreOut, "surface.html"), html.replace("<!-- start -->", ""));
}
await build({ ...browser, entrypoints: [join(root, "src", "core", "root.ts")], outdir: coreOut }, "the core root");

cpSync(join(root, "..", "moss", "src", "window", "window.css"), join(coreOut, "panel.css"));
await build({ ...browser, entrypoints: [join(root, "src", "core", "menu.ts")], outdir: coreOut }, "the Code menu");
await build({ ...browser, entrypoints: [join(root, "src", "core", "float.ts")], outdir: coreOut }, "the floating picture");

// ---- React, once per layer: one bundle, and a module per specifier with React's own export names ----
const vendorTmp = join(out, "vendor-src");
mkdirSync(vendorTmp, { recursive: true });
writeFileSync(join(vendorTmp, "react-all.ts"), [
  'import * as React from "react";',
  'import * as JSX from "react/jsx-runtime";',
  'import * as ReactDOM from "react-dom";',
  'import * as Client from "react-dom/client";',
  "export { React, JSX, ReactDOM, Client };",
].join("\n"));
await build({ ...browser, entrypoints: [join(vendorTmp, "react-all.ts")], outdir: join(layerOut, "vendor"), root: vendorTmp }, "React");
const require = (await import("node:module")).createRequire(join(root, "package.json"));
const VENDOR: Record<string, [string, string]> = {
  "react.js": ["React", "react"],
  "react-jsx-runtime.js": ["JSX", "react/jsx-runtime"],
  "react-dom.js": ["ReactDOM", "react-dom"],
  "react-dom-client.js": ["Client", "react-dom/client"],
};
for (const [file, [name, spec]] of Object.entries(VENDOR)) {
  process.env.NODE_ENV = "production";
  const keys = Object.keys(require(spec) as object).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default");
  writeFileSync(join(layerOut, "vendor", file), [
    `import { ${name} as M } from "./react-all.js";`,
    "const R = M.default ?? M;",
    "export default R;",
    `export const { ${keys.join(", ")} } = R;`,
  ].join("\n") + "\n");
}
rmSync(vendorTmp, { recursive: true, force: true });

// ---- The UI API, the boot and the base styles ----
const sdkUi = join(repo, "packages", "plugin-sdk", "src", "ui", "index.tsx");
await build({ ...browser, entrypoints: [sdkUi], outdir: layerOut, naming: "sdk-ui.[ext]", external: LAYER_EXTERNALS.filter((n) => n !== "@waifucave/moss-plugin-sdk/ui") }, "the UI API");
await build({ ...browser, entrypoints: [join(root, "src", "layer", "boot.tsx")], outdir: layerOut, external: LAYER_EXTERNALS }, "the layer boot");
writeFileSync(join(layerOut, "layer.css"), [
  readFileSync(join(root, "src/layer/layer.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "part-lines.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "ultra-thin-material.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "choice-menu", "choice-menu.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "page", "page.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "window-over", "window-over.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "tool-groups", "tool-groups.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "over-waits.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "answers", "answers.css"), "utf8"),
  readFileSync(join(dirname(sdkUi), "move", "move.css"), "utf8"),
].join("\n"));

// ---- The `moss` tree: every child's client entry, found by its manifest ----
interface Child {
  name: string;
  dir: string;
  entry: string;
  css: string[];
}
function findChildren(dir: string, depth = 0): Child[] {
  const found: Child[] = [];
  if (depth > 3 || !existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const sub = join(dir, name);
    if (!statSync(sub).isDirectory()) continue;
    const manifest = join(sub, "moss.json");
    if (existsSync(manifest)) {
      const m = JSON.parse(readFileSync(manifest, "utf8")) as { client?: { entry?: string; css?: string[] } };
      if (m.client?.entry !== undefined) found.push({ name, dir: sub, entry: join(sub, m.client.entry), css: (m.client.css ?? []).map((c) => join(sub, c)) });
    }
    found.push(...findChildren(sub, depth + 1));
  }
  return found;
}
const children = findChildren(join(repo, "plugins", "moss"));
const byName = new Map(children.map((c) => [c.name, c]));
// The tree carries the build marks too (compile-time only, `false` in a real build): MOSS Voice's player shows its counters in a test or acceptance build.
await build({ ...browser, define: { ...browser.define, ...testBuildDefine(testBuild), ...acceptanceBuildDefine(acceptanceBuild) }, entrypoints: [join(root, "src", "layer", "moss", "index.ts")], outdir: layerOut, naming: "moss.[ext]", external: LAYER_EXTERNALS }, "the moss tree");
// Its styles: each child's `client.css`, in the bindings' order (lane E-M2's cleaner wraps them in @scope).
const { modules } = (await import(join(root, "src", "layer", "moss", "ids.ts"))) as { modules: readonly string[] };
const css: string[] = [];
for (const id of modules) {
  const child = byName.get(id.slice("moss/".length));
  for (const file of child?.css ?? []) css.push(`/* ${relative(repo, file)} */\n${readFileSync(file, "utf8")}`);
}
writeFileSync(join(layerOut, "moss.css"), css.join("\n"));
copyReplyMath(layerOut);

// ---- The screen add-on (macOS; native/input) ----
// Built with clang alone: the few Node-API calls it makes are declared in its own source. Where it can't be built (no
// Xcode tools), the app does without it: no housing is known, as on Windows and Linux. Its install name is a fixed
// `@rpath/screen.node`: by default a shared library's is the path it was linked to, which would put this machine's
// build folder (and the account name in it) into every shipped app (the release's identity scan refuses that).
if (process.platform === "darwin") {
  const source = join(repo, "native", "input", "macos", "screen.mm");
  const dest = join(out, "main", "native", "screen.node");
  mkdirSync(dirname(dest), { recursive: true });
  const r = spawnSync("xcrun", ["clang++", "-x", "objective-c++", "-std=c++17", "-fobjc-arc", "-O2", "-arch", "arm64", "-mmacosx-version-min=14.0", "-shared", "-undefined", "dynamic_lookup", "-Wl,-install_name,@rpath/screen.node", "-framework", "AppKit", "-o", dest, source], { encoding: "utf8" });
  if (r.status !== 0) console.warn(`build: the screen add-on wasn't built (${(r.stderr || r.error?.message || "clang failed").trim().split("\n")[0]}); the app runs without it`);
}

// ---- The trackpad-touch add-on (macOS; native/input): the four-finger tap's touches, nothing else. Built the same way, and
// the app does without it (no gesture) where it can't be built. Nothing is read from the trackpad until the app asks.
if (process.platform === "darwin") {
  const source = join(repo, "native", "input", "macos", "touches.mm");
  const dest = join(out, "main", "native", "touches.node");
  mkdirSync(dirname(dest), { recursive: true });
  const r = spawnSync("xcrun", ["clang++", "-x", "objective-c++", "-std=c++17", "-fobjc-arc", "-O2", "-arch", "arm64", "-mmacosx-version-min=14.0", "-shared", "-undefined", "dynamic_lookup", "-Wl,-install_name,@rpath/touches.node", "-framework", "Foundation", "-o", dest, source], { encoding: "utf8" });
  if (r.status !== 0) console.warn(`build: the touch add-on wasn't built (${(r.stderr || r.error?.message || "clang failed").trim().split("\n")[0]}); the app runs without the four-finger tap`);
}

console.log(`built ${relative(root, join(out, "main"))} and ${relative(root, join(out, "renderer"))}: ${children.length} moss children found, ${modules.length} bound`);
