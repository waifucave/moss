// The panels every bundled plugin adds beside a session (a `panel` entry whose key isn't a stock panel's), read from the plugins' own
// manifests: what the gallery's bar draws and what the rows check, so neither keeps a list of its own. Node only (build.ts and the rows).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const PLUGINS = join(import.meta.dir, "..", "..", "..", "..");
/** The panel keys the shell draws itself. */
export const STOCK_PANEL_KEYS: readonly string[] = ["session", "terminal", "diff", "browser", "files", "tasks", "agent", "members", "project"];

export interface BundledPanel {
  /** The id the app gives the plugin: `moss/<folder>` for a plugin under `plugins/moss/plugins`, else the manifest's `id`. */
  pluginId: string;
  pluginName: string;
  key: string;
  title: string;
  /** The entry's `icon`, as written (a path in the plugin's folder). */
  icon: string | undefined;
  /** The plugin's folder. */
  folder: string;
}

function* manifests(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "test" || name === "fixtures" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (!statSync(path).isDirectory()) continue;
    if (existsSync(join(path, "moss.json"))) yield join(path, "moss.json");
    yield* manifests(path);
  }
}

export function bundledPanels(): BundledPanel[] {
  const out: BundledPanel[] = [];
  for (const file of manifests(PLUGINS)) {
    const m = JSON.parse(readFileSync(file, "utf8")) as { id?: string; name?: string; contributes?: { ui?: Record<string, unknown>[] } };
    const folder = dirname(file);
    const rel = relative(join(PLUGINS, "moss", "plugins"), folder);
    const pluginId = !rel.startsWith("..") && !rel.includes(sep) ? `moss/${rel}` : m.id;
    if (pluginId === undefined) continue;
    for (const e of m.contributes?.ui ?? []) {
      if (e.spot !== "panel" || typeof e.key !== "string" || STOCK_PANEL_KEYS.includes(e.key) || typeof e.title !== "string") continue;
      out.push({ pluginId, pluginName: m.name ?? pluginId, key: e.key, title: e.title, icon: typeof e.icon === "string" ? e.icon : undefined, folder });
    }
  }
  return out;
}
