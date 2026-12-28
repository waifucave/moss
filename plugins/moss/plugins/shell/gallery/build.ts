// Builds the gallery into a static page: `bun gallery/build.ts [outdir]` (default gallery/dist).
// The parts are separate workspace packages, each with its dependencies beside it, so React is pinned
// to this package's copy here: one React for every part in the bundle.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { bundledPanels } from "./bundled-icons";

const here = import.meta.dir;
const shell = join(here, "..");

const oneReact: BunPlugin = {
  name: "one-react",
  setup(build) {
    if (process.env.MEASURE === "reply-catch") {
      build.onResolve({ filter: /^\.\/math$/ }, args => args.importer.endsWith("/conversation/client/Markdown.tsx") ? { path: join(here, "throw-reader.ts") } : undefined);
    }
    // scheduler is react-dom's own dependency, not the shell's: it resolves from react-dom's folder (the root
    // workspace install keeps each package's dependencies beside it).
    const reactDom = dirname(Bun.resolveSync("react-dom/package.json", shell));
    build.onResolve({ filter: /^(react|react-dom|scheduler)(\/.*)?$/ }, (args) => ({ path: Bun.resolveSync(args.path, /^scheduler(\/|$)/.test(args.path) ? reactDom : shell) }));
  },
};

const HTML = `<!doctype html>
<html lang="en" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MOSS parts gallery</title>
    <link rel="stylesheet" href="main.css" />
  </head>
  <body>
    <div id="root"></div>
    <script src="plugin-icons.js"></script>
    <script src="main.js" defer></script>
  </body>
</html>
`;

/** `[<plugin id as the story names it>, <file, from the plugins folder>, <path after the plugin id>]`. */
const PLUGIN_ASSETS: readonly [string, string, string][] = [["moss-voice", "voice/assets/speak.svg", "assets/speak.svg"], ["moss-opensky", "opensky/assets/icon.png", "assets/icon.png"]];

export interface GalleryBuild {
  outdir: string;
  files: string[];
}

/** A classic script (not a module), so the page also opens straight from disk. */
export async function buildGallery(outdir = join(here, "dist"), options: { production?: boolean } = {}): Promise<GalleryBuild> {
  const production = options.production ?? true;
  rmSync(outdir, { recursive: true, force: true });
  mkdirSync(outdir, { recursive: true });
  const result = await Bun.build({
    entrypoints: [join(here, "main.tsx"), join(here, "guide-preview.tsx"), join(here, "chrome-preview.tsx")],
    outdir,
    target: "browser",
    format: "iife",
    // The names stay, so an error on the page says where it was thrown.
    minify: production ? { whitespace: true, syntax: true, identifiers: false } : false,
    naming: "[name].[ext]",
    define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
    plugins: [oneReact],
    // Macros off: a plugin file's `with { type: "macro" }` import would run in this process (bun-types has no field for it).
    // LAST, so nothing after it turns them back on.
    ...{ macros: false },
  });
  if (!result.success) throw new AggregateError(result.logs, "the gallery did not build");
  writeFileSync(join(outdir, "index.html"), HTML);
  const repo = resolve(here, "../../../../..");
  for (const app of ["bot", "code"]) {
    const sheets = app === "bot" ? ["plugins/moss/plugins/conversation/client/styles.css",
      "apps/moss/src/window/window.css", "packages/plugin-sdk/src/ui/ultra-thin-material.css", "apps/moss/src/window/parts.css"] : [];
    const chrome = app === "bot" ? `<style>${sheets.map(file => readFileSync(join(repo, file), "utf8")).join("\n")}</style>`
      : '<link rel="stylesheet" href="main.css">';
    writeFileSync(join(outdir, `chrome-${app}.html`), `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
      ${chrome}<style>html,body,#root {height:100%;margin:0;overflow:hidden} * {animation:none!important;transition:none!important}</style>
      <div id="root"></div><script src="plugin-icons.js"></script><script src="chrome-preview.js"></script>`);
    writeFileSync(join(outdir, `scroll-${app}.html`), `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
      <style>
        body { margin: 0; display: flex; padding: 0 16px 16px; gap: 16px; font: 16px system-ui; background: light-dark(#e9e9eb,#090909) }
        section { flex: 1; min-width: 0 } header { display: flex; justify-content: space-between; align-items: center; height: 56px }
        span { opacity: .7; font-size: 14px } iframe { display: block; width: 100%; height: calc(100vh - 72px); border: none; border-radius: 14px; color-scheme: light dark }
      </style>` + ["Neutral desktop", "Bright wallpaper"].map(label => `<section><header><b>${label}</b>
      <span>${app === "bot" ? "MOSS" : "MOSS Code"} · Simulated desktop</span></header>
      <iframe src="chrome-${app}.html" title="${label}"></iframe></section>`).join(""));
    const styles = app === "bot" ? ["apps/moss/src/window/window.css", "apps/moss/src/window/pages.css",
      "plugins/moss/plugins/settings/client/styles.css", "apps/moss/src/window/parts.css"] :
      ["plugins/moss/plugins/shell/gallery/theme.css", "plugins/moss/plugins/shell/client/styles.css",
        "plugins/moss/plugins/settings/client/styles.css", "apps/desktop/src/core/root.css"];
    styles.push("packages/plugin-sdk/src/ui/daybreak/daybreak.css", "packages/plugin-sdk/src/ui/over-waits.css");
    const css = styles.map(file => readFileSync(join(repo, file), "utf8")).join("\n");
    writeFileSync(join(outdir, `guide-${app}.html`), `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
      <style>${css} body { background:var(--moss-color-surface,Canvas); } * { animation:none!important; transition:none!important }</style>
      <div id="guide"></div><script src="guide-preview.js"></script>`);
  }
  // The plugin pictures the stories use, where main.tsx points a `/_t/<plugin>/<path>` image (the conversation story's speak button).
  for (const [plugin, from, to] of PLUGIN_ASSETS) {
    mkdirSync(join(outdir, "plugin-assets", plugin, dirname(to)), { recursive: true });
    copyFileSync(join(shell, "..", from), join(outdir, "plugin-assets", plugin, to));
  }
  // The panel icons every bundled plugin declares, as data addresses (a mask image is not drawn from a file page): `own-icons.ts` reads them.
  const icons: Record<string, string> = {};
  for (const p of bundledPanels()) {
    if (p.icon === undefined || !existsSync(join(p.folder, p.icon))) continue;
    icons[`${p.pluginId}/${p.icon}`] = `data:image/svg+xml;base64,${readFileSync(join(p.folder, p.icon)).toString("base64")}`;
  }
  // OpenSky's picture as `settings.icon` answers it, for its row in Settings.
  icons["moss/opensky/assets/icon.png"] = `data:image/png;base64,${readFileSync(join(shell, "../opensky/assets/icon.png")).toString("base64")}`;
  writeFileSync(join(outdir, "plugin-icons.js"), `window.__mossPluginIcons=${JSON.stringify(icons)};\n`);
  return { outdir, files: [...result.outputs.map((o) => o.path), join(outdir, "index.html")] };
}

if (import.meta.main) {
  const outdir = resolve(process.argv[2] ?? join(here, "dist"));
  console.log(`building the gallery into ${outdir}`);
  const build = await buildGallery(outdir);
  for (const file of build.files) console.log(`  ${file}`);
}
