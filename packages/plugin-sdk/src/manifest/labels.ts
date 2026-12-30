// The small labels a plugin shows for what it brings (the Plugins page's rows and detail, `moss plugin validate`'s
// report): derived from its contributions in this one place. A plugin is a box of things (spec §5.5): the labels name
// the things, never a kind of plugin, so no label says "plugin", "type" or "kind".
import { UNSHOWN_POINTS } from "../catalogs/retired";

/** A `ui` spot's label, or none for spots a person wouldn't name (a composer button is not a thing to list). */
const UI_SPOT_LABELS: Readonly<Record<string, string>> = {
  "settings.section": "Settings section",
  "sidebar.app": "App page",
  "pill.target": "Pill target",
  "app.background": "Background",
  status: "Status line",
  "bot.editor.section": "Editor section",
  "file.preview": "File preview",
  "file.open": "Open files",
  "file.view": "Show files",
  "file.edit": "Edit files",
  "conversation.message": "Message look",
  "conversation.message.extra": "Message look",
  "conversation.message.action": "Message action",
  "tool.result": "Tool result look",
};

/** The stock right panels (the same list as `STOCK_PANEL_KEYS` in the spot catalog; kept here so the labels import nothing). */
const STOCK_PANELS: readonly string[] = ["session", "terminal", "diff", "browser", "files", "tasks", "agent", "members", "project"];

/** The order the labels appear in, so a row reads the same everywhere. */
export const CONTRIBUTION_LABEL_ORDER = [
  "Bot", "Tools", "Skills", "Agent", "Agent backend", "Model", "Theme", "Panel", "App page", "Background", "Pill target", "Settings section",
  "Editor section", "Status line", "File preview", "Message look", "Message action", "Tool result look", "Commands", "Hooks",
  "Trigger", "Notifier", "Relay", "Companion", "Computer", "Open files", "Show files", "Edit files", "Translation",
] as const;

const nonEmpty = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== null && typeof v === "object" ? Object.keys(v).length > 0 : v !== undefined && v !== null && v !== false);

/** The owner of a point can supply a shorter label than its title. The wire
 * uses the English word as the stable key for the apps' translated chips. */
export interface PointWords {
  title?: string | { en: string; [lang: string]: string };
  label?: string | { en: string; [lang: string]: string };
}

/** For offline validation: read only actual declaration sites, never a
 * filler claiming a label in its data. The registry passes its own winners. */
export function declaredPointWords(manifests: readonly unknown[]): Map<string, PointWords> {
  const out = new Map<string, PointWords>();
  const collect = (entry: unknown) => {
    const declarations = (entry as { declares?: unknown } | null)?.declares;
    if (!declarations || typeof declarations !== "object") return;
    for (const [name, decl] of Object.entries(declarations)) {
      if (!out.has(name) && decl && typeof decl === "object") out.set(name, decl);
    }
  };
  for (const raw of manifests) {
    const m = raw as { host?: unknown; contributes?: Record<string, unknown> } | undefined;
    collect(m?.host);
    for (const [key, entries] of Object.entries(m?.contributes ?? {})) {
      if (key.includes(".")) continue;
      if (Array.isArray(entries)) entries.forEach(collect);
      else if (key === "mcpServers") Object.values(entries ?? {}).forEach(collect);
      else collect(entries);
    }
  }
  return out;
}

/** The labels for the contributions of these manifests (a plugin and, when wanted, its children), without repeats, in
 *  `CONTRIBUTION_LABEL_ORDER`. Anything unrecognised adds nothing. */
export function contributionLabels(manifests: readonly unknown[], points: ReadonlyMap<string, PointWords> = declaredPointWords(manifests)): string[] {
  const found = new Set<string>(), added = new Set<string>();
  const include = (name: string) => {
    const decl = points.get(name);
    const word = decl?.label ?? decl?.title;
    const label = typeof word === "string" ? word : word?.en;
    if (typeof label !== "string") return;
    const clean = label.trim().replace(/\s+/g, " ");
    if (clean && clean.length <= 40) added.add(clean);
  };
  for (const manifest of manifests) {
    const c = (manifest as { contributes?: Record<string, unknown> } | null | undefined)?.contributes;
    if (c === undefined || c === null || typeof c !== "object") continue;
    if (nonEmpty(c.bot)) found.add("Bot");
    if (nonEmpty(c.mcpServers)) found.add("Tools");
    if (nonEmpty(c.skills)) found.add("Skills");
    if (nonEmpty(c.agents)) found.add("Agent");
    if (nonEmpty(c.agentBackends)) found.add("Agent backend");
    if (nonEmpty(c.models)) found.add("Model");
    if (nonEmpty(c.themes)) found.add("Theme");
    if (nonEmpty(c.commands)) found.add("Commands");
    if (nonEmpty(c.hooks)) found.add("Hooks");
    if (nonEmpty(c.triggers)) found.add("Trigger");
    if (nonEmpty(c.notifiers)) found.add("Notifier");
    if (nonEmpty(c.relays)) found.add("Relay");
    if (nonEmpty(c.companions)) found.add("Companion");
    if (nonEmpty(c.computerProviders) || nonEmpty(c.computer)) found.add("Computer");
    for (const [name, value] of Object.entries(c)) if (name.includes(".") && !UNSHOWN_POINTS.has(name) && nonEmpty(value)) include(name);
    if (nonEmpty(c.locales)) found.add("Translation");
    if (Array.isArray(c.ui)) {
      for (const e of c.ui) {
        const spot = (e as { spot?: unknown } | null)?.spot;
        // A `panel` entry with a key that isn't a stock panel's adds a panel of its own.
        const key = (e as { key?: unknown } | null)?.key;
        if (spot === "panel" && typeof key === "string" && !STOCK_PANELS.includes(key)) found.add("Panel");
        const label = typeof spot === "string" ? UI_SPOT_LABELS[spot] : undefined;
        if (label !== undefined) found.add(label);
        else if (typeof spot === "string" && !UNSHOWN_POINTS.has(spot) && !(e as { hide?: boolean }).hide) include(spot);
      }
    }
  }
  // Keep the platform order, then the owners' words in one stable order,
  // with Translation last. The protocol allows forty labels per row.
  const ordered = CONTRIBUTION_LABEL_ORDER.filter(l => found.has(l));
  const extra = [...added].filter(l => !found.has(l)).sort().slice(0, 40 - ordered.length);
  const at = ordered.indexOf("Translation");
  return at < 0 ? [...ordered, ...extra] : [...ordered.slice(0, at), ...extra, ...ordered.slice(at)];
}
