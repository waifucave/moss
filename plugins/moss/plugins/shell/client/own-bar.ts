// Which plugins' buttons the title bar shows for the panels plugins add, and which go into "Other panels": one button per PLUGIN,
// as many as the bar has room for. Pure rules (no DOM but `roomIn`), so the rows can decide them.
import type { OwnPanel } from "./panel-types";

/** A plugin's panels on this tab. */
export interface OwnPlugin {
  id: string;
  name: string;
  panels: OwnPanel[];
}

/** What one bar button takes: its 28 px and the 4 px gap before it. */
export const OWN_SLOT = 32;
/** What the tab strip (or the title) keeps before the buttons take any room: the start tab and about two session tabs, with the
 *  gaps between. (It stays as it was when the bar held the title and the state, so the same width shows the same buttons.) */
export const OWN_RESERVE = 320;

/** The plugins that add panels on this tab, in the order their panels are listed (each plugin where its first panel is). */
export function groupOwn(own: readonly OwnPanel[]): OwnPlugin[] {
  const out: OwnPlugin[] = [];
  for (const p of own) {
    const at = out.find((g) => g.id === p.pluginId);
    if (at) at.panels.push(p);
    else out.push({ id: p.pluginId, name: p.pluginName, panels: [p] });
  }
  return out;
}

/** What the shell draws as a plugin's picture: an address the app already holds as an image, or the app's own route for a file
 *  of the plugin's folder (`/_t/<plugin id>/<relative path>`, made only by `panelIconUrl`). */
export const SAFE_ASSET = /^(?:blob:|data:image\/|moss-asset:|(?!.*(?:\/\.\.?(?:\/|$)|%2e))\/_t\/[^/?#]+\/[A-Za-z0-9._%-]+(?:\/[A-Za-z0-9._%-]+)*\.(?:png|jpe?g|webp|gif|avif|svg)$)/i;
export function iconOf(plugin: OwnPlugin): string | undefined {
  return plugin.panels.find((p) => p.icon !== undefined && SAFE_ASSET.test(p.icon))?.icon;
}

/** A relative image path inside a plugin's own folder: no `..`, no scheme, no leading slash. */
const FOLDER_IMAGE = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:png|jpe?g|webp|gif|avif|svg)$/i;

/**
 * The picture a panel entry declares (`fields.icon`, a path in the plugin's folder) as a value the shell can draw anywhere (a bar
 * button, a tab, a menu item): the app's `/_t/<plugin id>/<path>` route, which serves exactly the icons entries name. An address
 * the app already holds as an image passes as it is; a remote address, a path leaving the folder or a non-image gives `undefined`.
 */
export function panelIconUrl(pluginId: string, icon: unknown): string | undefined {
  if (typeof icon !== "string") return undefined;
  if (/^(blob:|data:image\/|moss-asset:)/i.test(icon)) return icon;
  if (!FOLDER_IMAGE.test(icon)) return undefined;
  return `/_t/${encodeURIComponent(pluginId)}/${icon.split("/").map(encodeURIComponent).join("/")}`;
}

let resolveSeam: ((url: string) => string) | undefined;
/** For the gallery, whose static page has no `/_t/` server: where an icon address is drawn from. `undefined` draws the address itself. */
export function setOwnIconResolver(fn: ((url: string) => string) | undefined): void { resolveSeam = fn; }
/** The address an icon is drawn from. */
export const drawnIcon = (url: string): string => (resolveSeam === undefined ? url : resolveSeam(url));

/** How many plugin buttons the bar shows when `fit` of them would fit: all when they all do, else one slot less, which the
 *  "Other panels" button takes. */
export function capacityFor(total: number, fit: number): number {
  return total <= fit ? total : Math.max(fit - 1, 0);
}

/**
 * The plugins shown as buttons, in their places. `prev` is what showed before: a button that stays keeps its place, a plugin
 * brought in takes the place of the one it pushes out (the least recently used with no open panel), and the plugins
 * `recent` names first (most recent first) rank above the rest, which keep the order they were listed in. A plugin
 * with a panel open always shows, whatever the room.
 */
export function reconcile(prev: readonly string[], plugins: readonly OwnPlugin[], capacity: number, recent: readonly string[], open: readonly string[]): string[] {
  const ids = plugins.map((p) => p.id);
  const rank = new Map(ids.map((id, i) => [id, recent.includes(id) ? recent.indexOf(id) : recent.length + i] as const));
  const worse = (a: string, b: string) => rank.get(b)! - rank.get(a)!;
  const pinned = new Set(plugins.filter((p) => p.panels.some((x) => open.includes(x.id))).map((p) => p.id));
  const cap = Math.max(capacity, pinned.size);
  const shown = prev.filter((id) => ids.includes(id));
  const used = recent.find((id) => ids.includes(id));
  const bring = (id: string) => {
    if (shown.includes(id)) return;
    if (shown.length < cap) { shown.push(id); return; }
    const victims = shown.filter((v) => !pinned.has(v) && v !== used).sort(worse);
    if (victims.length > 0) shown[shown.indexOf(victims[0]!)] = id;
  };
  for (const id of ids) if (pinned.has(id)) bring(id);
  if (used !== undefined) bring(used);
  // Fewer room than before: the least recently used leave first.
  while (shown.length > cap) {
    const victims = shown.filter((v) => !pinned.has(v) && v !== used).sort(worse);
    if (victims.length === 0) break;
    shown.splice(shown.indexOf(victims[0]!), 1);
  }
  // More room, or a first draw: the best ranked of the rest come in at the end.
  for (const id of [...ids].sort((a, b) => rank.get(a)! - rank.get(b)!)) {
    if (shown.length >= cap) break;
    if (!shown.includes(id)) shown.push(id);
  }
  return shown;
}

// The room the bar gives the buttons, in px. The rows have no layout, so they set it (`setOwnRoom`); the window measures its bar.
let seam: number | undefined;
/** For the rows: the room (px) every bar of added panels has, in place of measuring; `undefined` goes back to measuring. */
export function setOwnRoom(room: number | undefined): void { seam = room; }
export const ownRoomSeam = (): number | undefined => seam;

const SHRINKS = [".cl-tabs", ".cl-window__title", ".cl-window__note", ".cl-window__page-bar", ".cl-agent-tab__status", ".cl-skin-paint"];
const px = (v: string) => Number.parseFloat(v) || 0;

/**
 * The room the title bar leaves for the added panels' buttons: its inner width, less every item beside them that does not
 * shrink (the stock buttons, the sidebar's, the ⋯), the gaps between, and what the title and the state keep. `undefined` when
 * there is no layout to read (no bar around the buttons, or a bar with no width): then every plugin shows.
 */
export function roomIn(root: HTMLElement): number | undefined {
  const bar = root.closest<HTMLElement>(".cl-window__bar");
  if (bar === null || !(bar.clientWidth > 0)) return undefined;
  const style = getComputedStyle(bar);
  let fixed = 0;
  let node: HTMLElement = root;
  while (node !== bar && node.parentElement !== null) {
    const parent: HTMLElement = node.parentElement;
    const gap = px(getComputedStyle(parent).columnGap);
    for (const sib of Array.from(parent.children)) {
      if (sib === node || SHRINKS.some((s) => sib.matches(s))) continue;
      // Layout widths (`offsetWidth`), not the drawn ones: a window shown scaled (the gallery's frames) draws narrower than it lays out.
      const w = (sib as HTMLElement).offsetWidth;
      if (w > 0) fixed += w + gap;
    }
    node = parent;
  }
  return bar.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - fixed - OWN_RESERVE;
}
