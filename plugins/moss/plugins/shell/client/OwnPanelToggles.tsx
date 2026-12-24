// The buttons of the panels plugins add (§5.5, a `panel` entry whose key isn't a stock panel's): one button per PLUGIN, after the stock
// buttons. A plugin with one panel has a button that toggles it; a plugin with several has a button, named for the plugin, that opens a
// small menu of its panels. How many plugins show is decided by the room the title bar leaves (measured; the rest are in one
// "Other panels" menu, a several-panel plugin's panels grouped under its name). The buttons already shown keep their places: using a
// plugin from the menu brings it into the bar in the place of the least recently used one, which has no panel open; a plugin with a
// panel open always shows. A button says whether its panel is open (`aria-pressed`), as the stock ones do. The press is the app's own.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { IconMenuMark, IconOtherPanels, IconOwnPanel } from "./icons";
import { capacityFor, drawnIcon, groupOwn, iconOf, OWN_SLOT, ownRoomSeam, reconcile, roomIn, SAFE_ASSET, type OwnPlugin } from "./own-bar";
import type { OwnPanel } from "./panel-types";
import { S } from "./strings";

/** A plugin's picture (only an address `panelIconUrl` made or one the app already holds as an image), else the stock glyph. It is
 *  drawn as a mask in the text colour, so every icon follows the bar's ink, light and dark, whatever colours its file has.
 *  Exported so a tab or a menu item draws the same picture from the same value. */
export function OwnGlyph({ icon }: { icon: string | undefined }) {
  const src = icon !== undefined && SAFE_ASSET.test(icon) ? drawnIcon(icon) : undefined;
  const [bad, setBad] = useState(src !== undefined && failedIcons.has(src));
  // A mask paints nothing (or a solid square) when its file does not load, so the file is probed once: a failed one shows the stock glyph.
  useEffect(() => {
    if (src === undefined) return;
    if (failedIcons.has(src)) { setBad(true); return; }
    setBad(false);
    let live = true;
    const probe = new Image();
    probe.onerror = () => { failedIcons.add(src); if (live) setBad(true); };
    probe.src = src;
    return () => { live = false; probe.onerror = null; };
  }, [src]);
  if (icon === undefined || src === undefined || bad) return <IconOwnPanel />;
  return <span className="cl-panel-toggle__image" data-own-icon={icon} aria-hidden="true" style={{ "--cl-own-icon": `url("${src}")` } as CSSProperties} />;
}
/** The pictures that failed to load this session, so a re-drawn button shows the stock glyph at once. */
const failedIcons = new Set<string>();

/** The room (px) the bar gives these buttons: the seam's when a row sets one, else measured on the bar, again whenever it or what
 *  stands beside the buttons changes size. `undefined` is "no layout to read": every plugin shows. */
function useRoom(root: RefObject<HTMLDivElement | null>, present: boolean): number | undefined {
  const [room, setRoom] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = root.current;
    if (!present || el === null || ownRoomSeam() !== undefined || typeof ResizeObserver === "undefined") return;
    const bar = el.closest<HTMLElement>(".cl-window__bar");
    const measure = () => setRoom(roomIn(el));
    measure();
    const ro = new ResizeObserver(measure);
    if (bar !== null) ro.observe(bar);
    if (el.parentElement !== null && el.parentElement !== bar) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [root, present]);
  return ownRoomSeam() ?? room;
}

export function OwnPanelToggles({ own, open, onToggle, recent = [], onUsed }: { own: readonly OwnPanel[]; open: readonly string[]; onToggle: (id: string) => void; recent?: readonly string[]; onUsed?: (pluginId: string) => void }) {
  const [menu, setMenu] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const shownRef = useRef<string[]>([]);
  const room = useRoom(root, own.length > 0);
  useEffect(() => {
    if (menu === null) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  if (own.length === 0) return null;
  const plugins = groupOwn(own);
  const fit = room === undefined ? Infinity : Math.floor(room / OWN_SLOT);
  const shownIds = reconcile(shownRef.current, plugins, capacityFor(plugins.length, fit), recent, open);
  shownRef.current = shownIds;
  const byId = new Map(plugins.map((p) => [p.id, p] as const));
  const shown = shownIds.map((id) => byId.get(id)!);
  const rest = plugins.filter((p) => !shownIds.includes(p.id)).sort((a, b) => rank(recent, plugins, a) - rank(recent, plugins, b));
  const press = (p: OwnPanel) => { onUsed?.(p.pluginId); onToggle(p.id); };
  const isOpen = (p: OwnPlugin) => p.panels.some((x) => open.includes(x.id));
  const restOpen = rest.some(isOpen);
  const items = (p: OwnPlugin) => p.panels.map((x) => {
    const pressed = open.includes(x.id);
    return (
      <button key={x.id} type="button" role="menuitemcheckbox" aria-checked={pressed} className="cl-panel-toggles__item" data-own-panel={x.id} onClick={() => { press(x); setMenu(null); }}>
        <OwnGlyph icon={x.icon} />
        <span>{x.title}</span>
      </button>
    );
  });
  return (
    <div className="cl-panel-toggles cl-panel-toggles--own" data-own-panels={own.length} ref={root}>
      {shown.map((p) => {
        const only = p.panels[0]!;
        if (p.panels.length === 1) {
          const pressed = open.includes(only.id);
          return (
            <button key={p.id} type="button" className="cl-panel-toggle" data-own-panel={only.id} aria-pressed={pressed} aria-label={only.title} title={S.toggle(only.title, pressed)} onClick={() => press(only)}>
              <OwnGlyph icon={iconOf(p)} />
            </button>
          );
        }
        const pressed = isOpen(p);
        const expanded = menu === p.id;
        return (
          <div key={p.id} className="cl-panel-toggles__menu-wrap">
            <button type="button" className="cl-panel-toggle cl-panel-toggle--menu" data-own-plugin={p.id} data-own-menu="" aria-haspopup="menu" aria-expanded={expanded} aria-pressed={pressed} aria-label={p.name} title={p.name} onClick={() => setMenu(expanded ? null : p.id)}>
              <OwnGlyph icon={iconOf(p)} />
              <IconMenuMark />
            </button>
            {expanded && <div className="cl-panel-toggles__menu cl-menu-shadow" role="menu" aria-label={p.name}>{items(p)}</div>}
          </div>
        );
      })}
      {rest.length > 0 && (
        <div className="cl-panel-toggles__menu-wrap">
          <button type="button" className="cl-panel-toggle" data-own-menu="" aria-haspopup="menu" aria-expanded={menu === "other"} aria-pressed={restOpen} aria-label={S.otherPanels} title={S.otherPanels} onClick={() => setMenu(menu === "other" ? null : "other")}>
            <IconOtherPanels />
          </button>
          {menu === "other" && (
            <div className="cl-panel-toggles__menu cl-menu-shadow" role="menu" aria-label={S.otherPanels}>
              {/* The single-panel plugins' items first, ungrouped; then each several-panel plugin under its heading, so no item reads as one of a group's. */}
              {rest.filter((p) => p.panels.length === 1).map(items)}
              {rest.filter((p) => p.panels.length > 1).map((p) => (
                <div key={p.id} role="group" aria-label={p.name} className="cl-panel-toggles__group">
                  <div className="cl-panel-toggles__group-name" aria-hidden="true">{p.name}</div>
                  {items(p)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** How recently a plugin was used (lower is sooner); the unused keep the order they were listed in, after the used. */
function rank(recent: readonly string[], plugins: readonly OwnPlugin[], p: OwnPlugin): number {
  return recent.includes(p.id) ? recent.indexOf(p.id) : recent.length + plugins.indexOf(p);
}
