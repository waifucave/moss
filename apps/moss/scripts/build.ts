import { IMPORT_MAP } from "../../desktop/src/main/ui/documents";
import { buildLayerModules } from "../../desktop/scripts/layer-modules";
import { copyReplyMath } from "../../../scripts/reply-math";
// Builds MOSS into out/ (electron-builder packages out/main and out/renderer, electron-builder.yml):
//
//   out/main/index.js        the main process, one ESM file for Electron's Node (electron stays external)
//   out/main/preload.cjs     the one preload (sandboxed preloads are CommonJS)
//   out/renderer/window/     MOSS's own window: index.html, window.js (its React app, the living-bots kit inside), window.css, pages.css
//   out/renderer/figure/     the document a bot's character is drawn in
//   out/main/native/screen.node  macOS: the screen add-on (native/input/macos/screen.mm), the overlap check's window list
//
// `--test-build`: the main process and the window are compiled with the test-build label (scripts/test-build.ts) in
// place of `false`, which turns on the UI test's smoke run, the renders and the test hooks; a real build compiles all of
// it out. `--release`: the release define, as MOSS Code's build passes it.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { startPage } from "../../../packages/plugin-sdk/src/ui/start/mark";
import { releaseBuildDefine, RELEASE_BUILD_BANNER, testBuildDefine } from "../../../scripts/test-build";

const unknown = process.argv.slice(2).filter((a) => a !== "--test-build" && a !== "--release");
if (unknown.length > 0) {
  console.error(`build: unknown argument ${unknown[0]} (usage: build [--test-build | --release])`);
  process.exit(2);
}
const testBuild = process.argv.includes("--test-build");
const releaseBuild = process.argv.includes("--release");
if (testBuild && releaseBuild) {
  console.error("build: --test-build and --release are two different builds");
  process.exit(2);
}
const root = join(import.meta.dir, "..");
const out = join(root, "out");
for (const d of ["main", "renderer"]) rmSync(join(out, d), { recursive: true, force: true });
const windowOut = join(out, "renderer", "window");
mkdirSync(windowOut, { recursive: true });

async function build(config: Parameters<typeof Bun.build>[0], what: string): Promise<void> {
  // Macros off: a `with { type: "macro" }` import would run in this build process (bun-types has no field, hence the spread).
  const result = await Bun.build({ ...config, ...{ macros: false } });
  if (!result.success) {
    console.error(`build: ${what} failed`);
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

const defines = { ...testBuildDefine(testBuild), ...releaseBuildDefine(releaseBuild) };
await build({ entrypoints: [join(root, "src", "main", "index.ts")], outdir: join(out, "main"), target: "node", format: "esm", external: ["electron"], sourcemap: "linked", define: defines, ...(releaseBuild ? { banner: RELEASE_BUILD_BANNER } : {}) }, "the main process");
await build({ entrypoints: [join(root, "src", "main", "preload.ts")], outdir: join(out, "main"), target: "node", format: "cjs", external: ["electron"], naming: "[name].cjs" }, "the preload");
await build({
  entrypoints: [join(root, "src", "window", "App.tsx")], outdir: windowOut, naming: "window.[ext]", target: "browser", format: "esm", minify: true, sourcemap: "none",
  define: { "process.env.NODE_ENV": '"production"', ...testBuildDefine(testBuild) },
}, "the window");
// A plugin client and the frame share one React and one SDK. Keep the same
// module specifiers and import map as a MOSS Code layer.
const editorOut = join(out, "renderer", "editor");
await buildLayerModules(root, out, join(editorOut, "_moss"), join(root, "../../packages/plugin-sdk/src/ui/index.tsx"),
  { target: "browser", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' } }, Object.keys(IMPORT_MAP.imports), build);
await build({
  entrypoints: [join(root, "src/window/editor/frame.tsx")], outdir: editorOut, naming: "frame.[ext]", target: "browser", format: "esm",
  minify: true, sourcemap: "none", define: { "process.env.NODE_ENV": '"production"' },
  external: Object.keys(IMPORT_MAP.imports),
}, "the file editor");
// A bot's character has a document of its own too. The plugins' clients that draw there share its React and SDK.
const figureOut = join(out, "renderer", "figure");
await buildLayerModules(root, out, join(figureOut, "_moss"), join(root, "../../packages/plugin-sdk/src/ui/index.tsx"),
  { target: "browser", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' } }, Object.keys(IMPORT_MAP.imports), build);
await build({
  entrypoints: [join(root, "src/window/figure/frame.tsx")], outdir: figureOut, naming: "frame.[ext]", target: "browser", format: "esm",
  minify: true, sourcemap: "none", define: { "process.env.NODE_ENV": '"production"', ...testBuildDefine(testBuild) }, external: Object.keys(IMPORT_MAP.imports),
}, "a bot's character");
writeFileSync(join(figureOut, "frame.css"), [
  "../desktop/src/layer/layer.css", "src/window/figure/frame.css",
].map(file => readFileSync(join(root, file), "utf8")).join("\n"));
writeFileSync(join(editorOut, "frame.css"), [
  "../desktop/src/layer/layer.css", "../../packages/plugin-sdk/src/ui/part-lines.css", "../../packages/plugin-sdk/src/ui/choice-menu/choice-menu.css",
  "src/window/editor/frame.css",
].map(file => readFileSync(join(root, file), "utf8")).join("\n"));
cpSync(join(root, "../../packages/plugin-sdk/src/ui/daybreak/daybreak.css"), join(windowOut, "daybreak.css"));
cpSync(join(root, "../../packages/plugin-sdk/src/ui/start/start.css"), join(windowOut, "start.css"));
writeFileSync(join(windowOut, "index.html"), startPage(readFileSync(join(root, "src", "window", "index.html"), "utf8"), "MOSS"));
// MOSS's app-icon family (build/family, drawn by scripts/make-app-icons.py): shipped beside the built main
// process so the running app can wear one (src/main/app-icon.ts).
cpSync(join(root, "build", "family"), join(out, "main", "app-icons"), { recursive: true });
if (testBuild) cpSync(join(root, "../desktop/src/core/menu.css"), join(windowOut, "code-menu.css"));
writeFileSync(join(windowOut, "window.css"), [
  readFileSync(join(root, "src/window/window.css"), "utf8"),
  readFileSync(join(root, "src/window/editor/deck.css"), "utf8"),
  readFileSync(join(root, "../../packages/plugin-sdk/src/ui/ultra-thin-material.css"), "utf8"),
  readFileSync(join(root, "../../packages/plugin-sdk/src/ui/over-waits.css"), "utf8"),
  readFileSync(join(root, "../../packages/plugin-sdk/src/ui/tool-groups/tool-groups.css"), "utf8"),
].join("\n"));
// The pages' own styles (lane MA2's: the side panel, Plugins and Settings), after the window's.
cpSync(join(root, "src", "window", "pages.css"), join(windowOut, "pages.css"));
// The conversation parts MOSS reuses from MOSS Code's conversation (a reply's Markdown, a bot's question): its own stylesheet, copied
// as it is, and the tokens it wears given MOSS's colours (parts.css, last).
cpSync(join(root, "..", "..", "plugins", "moss", "plugins", "conversation", "client", "styles.css"), join(windowOut, "conversation.css"));
copyReplyMath(windowOut);
const shellCss = (file: string) => readFileSync(join(root, "../../plugins/moss/plugins/shell/client", file), "utf8");
// The shared row floats its menu and hovered pill into the body. Keep
// unrelated shell rules away from the rest of the bots window.
writeFileSync(join(windowOut, "panel-tabs.css"), `@scope (.bot-tabs, .cl-tab-float, .cl-panel-tabs__menu) {
${shellCss("styles.css")}
${shellCss("panel-tabs.css")}
}`);
// MOSS's Settings is MOSS Code's settings dialog (the settings plugin's SettingsModal): its stylesheet, copied as it is (settings.css),
// before parts.css, which gives its tokens MOSS's values.
cpSync(join(root, "..", "..", "plugins", "moss", "plugins", "settings", "client", "styles.css"), join(windowOut, "settings.css"));
// Who writes down what the person says, on the Voice page, is MOSS Voice's own list: its stylesheet, copied as it is.
cpSync(join(root, "..", "..", "plugins", "moss", "plugins", "voice", "client", "styles.css"), join(windowOut, "voice.css"));
// Another environment's screen is MOSS Code's own view (the screen-view plugin's ScreenView): its stylesheet, copied as it is.
cpSync(join(root, "..", "..", "plugins", "moss", "plugins", "screen-view", "client", "styles.css"), join(windowOut, "screen.css"));
// The Library is MOSS Code's own page (the panel plugin's): its sheet, and the page frame's, the menus' and the answers' of the SDK, on that page alone.
writeFileSync(join(windowOut, "library.css"), `@scope (.library-page) {
${["packages/plugin-sdk/src/ui/choice-menu/choice-menu.css", "packages/plugin-sdk/src/ui/page/page.css", "packages/plugin-sdk/src/ui/answers/answers.css", "plugins/moss/plugins/panel/client/styles.css"].map((f) => readFileSync(join(root, "../..", f), "utf8")).join("\n")}
}`);
cpSync(join(root, "src", "window", "parts.css"), join(windowOut, "parts.css"));

// The screen add-on (macOS; native/input/macos/screen.mm, lane RT's): the overlap check's window list (`windowsAbove`,
// `bundleOf`), built as MOSS Code's build does, with clang alone. Where it can't be built (no Xcode tools) MOSS runs
// without it: the in-page reading stands alone. Its install name is a fixed `@rpath/screen.node`, so no machine's build
// folder is written into the app. (Packaging it, `asarUnpack` and signing, is the packaging lane's.)
if (process.platform === "darwin") {
  const repo = join(root, "..", "..");
  const source = join(repo, "native", "input", "macos", "screen.mm");
  const dest = join(out, "main", "native", "screen.node");
  mkdirSync(dirname(dest), { recursive: true });
  const r = spawnSync("xcrun", ["clang++", "-x", "objective-c++", "-std=c++17", "-fobjc-arc", "-O2", "-arch", "arm64", "-mmacosx-version-min=14.0", "-shared", "-undefined", "dynamic_lookup", "-Wl,-install_name,@rpath/screen.node", "-framework", "AppKit", "-o", dest, source], { encoding: "utf8" });
  const places = spawnSync("xcrun", ["clang++", "-std=c++17", "-fobjc-arc", "-O2", "-mmacosx-version-min=14.0",
    "-shared", "-undefined", "dynamic_lookup", "-Wl,-install_name,@rpath/places.node", "-framework", "AppKit",
    "-framework", "MapKit", "-framework", "CoreLocation", "-o", join(dirname(dest), "places.node"), join(root, "src/main/places.mm")], { encoding: "utf8" });
  if (places.status !== 0) console.warn("build: native places unavailable", places.stderr?.slice(0, 500));
  if (r.status !== 0) console.warn(`build: the screen add-on wasn't built (${(r.stderr || r.error?.message || "clang failed").trim().split("\n")[0]}); MOSS runs without it`);
}

console.log(`built ${relative(root, join(out, "main"))} and ${relative(root, windowOut)}${testBuild ? " (test build)" : ""}`);
