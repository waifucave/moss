// The panel's row of tabs: one tab per panel the session has open, a close mark on each, the shortcuts, and + for the options page.
// It takes the model (`PanelTabs`) and says what the person did through callbacks; where it is drawn is the caller's choice (today a
// plain strip at the top of the panel area; moving it into the window's bar changes where this mounts and nothing else).
// Tabs drag to reorder. Each tab is a `tab` in a `tablist`; the left and right arrows move between them.
//
// The room decides (the row's own width, never the window's):
//   - a title is never cut below about six letters (`TAB_READABLE`): when the tabs cannot all have that, every tab is its icon alone,
//     with the name on hover (`title`) and for a screen reader (`aria-label`);
//   - the shortcuts give way first: when the tabs would not be readable beside them, they fold into the + menu, which marks the one
//     showing. (With the panel closed the bar draws the shortcuts, always in full.)
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconTabClose, IconPlus } from "./icons";
import type { PanelTabs, PanelTab } from "./panel-tabs";
import { S } from "./strings";

/** What one readable tab takes, in px: its picture, its gap, six letters, the close mark, its padding. */
export const TAB_READABLE = 112;
/** What an icon-only tab takes. */
export const TAB_ICON = 44;
const SHORTCUT_SLOT = 32;
const NEW_SLOT = 36;
const PAD = 16;

/** How the room is spent: whether the shortcuts stay beside the tabs, and whether the tabs keep their titles. Pure, so rows decide it. */
export function layoutFor(room: number | undefined, tabs: number, shortcuts: number): { inline: boolean; compact: boolean } {
  if (room === undefined) return { inline: true, compact: false };
  const free = room - NEW_SLOT - PAD;
  const inline = tabs * TAB_READABLE + shortcuts * SHORTCUT_SLOT <= free;
  const compact = tabs * TAB_READABLE > free;
  return { inline: inline || shortcuts === 0, compact };
}

/** What the row draws for one tab: its name and its picture. */
export interface PanelTabLook {
  title: string;
  icon: ReactNode;
  /** The browser's "page is loading" mark and the like: shown after the title. */
  mark?: ReactNode;
}

export interface RowShortcut { id: string; label: string; pressed: boolean; icon: ReactNode }

export interface PanelTabRowProps {
  model: PanelTabs;
  look: (tab: PanelTab) => PanelTabLook;
  onFront: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onReorder?: (id: string, to: number) => void;
  /** The shortcuts offered (Terminal, Changes, Files, Browser), each pressed while its tab is in front; a press opens or fronts it. */
  shortcuts?: readonly RowShortcut[];
  onShortcut?: (id: string) => void;
}

export function PanelTabRow({ model, look, onFront, onClose, onNew, onReorder, shortcuts = [], onShortcut }: PanelTabRowProps) {
  const dragging = useRef<string | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
  const [menu, setMenu] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return;
    const measure = () => setRoom(el.clientWidth > 0 ? el.clientWidth : undefined);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { inline, compact } = layoutFor(room, model.tabs.length, shortcuts.length);
  const onKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const at = model.tabs.findIndex((t) => t.id === id);
    const to = model.tabs[(at + (e.key === "ArrowRight" ? 1 : -1) + model.tabs.length) % model.tabs.length];
    if (to === undefined) return;
    e.preventDefault();
    onFront(to.id);
    const row = e.currentTarget.closest("[data-panel-tab-row]");
    requestAnimationFrame(() => row?.querySelector<HTMLElement>(`[data-panel-tab="${CSS.escape(to.id)}"] [role="tab"]`)?.focus());
  };
  const folded = !inline && shortcuts.length > 0;
  return (
    <div className="cl-panel-tabs" role="tablist" aria-label={S.panelTabs} data-panel-tab-row="" data-compact={compact || undefined} data-folded={folded || undefined} ref={root}>
      {model.tabs.map((tab, i) => {
        const l = look(tab);
        const active = tab.id === model.front;
        return (
          <div
            key={tab.id}
            className="cl-panel-tabs__tab"
            data-panel-tab={tab.id}
            data-active={active || undefined}
            draggable={onReorder !== undefined}
            onDragStart={(e) => { dragging.current = tab.id; e.dataTransfer?.setData("text/plain", tab.id); }}
            onDragOver={(e) => { if (dragging.current !== undefined) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); const id = dragging.current; dragging.current = undefined; if (id !== undefined && id !== tab.id) onReorder?.(id, i); }}
            onDragEnd={() => { dragging.current = undefined; }}
          >
            <button type="button" role="tab" aria-selected={active} aria-label={compact ? l.title : undefined} tabIndex={active ? 0 : -1} className="cl-panel-tabs__select" title={l.title} onClick={() => onFront(tab.id)} onKeyDown={(e) => onKey(e, tab.id)}>
              {l.icon}
              {!compact && <span className="cl-panel-tabs__title">{l.title}</span>}
              {l.mark}
            </button>
            <button type="button" className="cl-panel-tabs__close" aria-label={S.close(l.title)} title={S.close(l.title)} onClick={() => onClose(tab.id)}>
              <IconTabClose />
            </button>
          </div>
        );
      })}
      {inline && shortcuts.map((c) => (
        <button key={c.id} type="button" className="cl-panel-toggle" data-shortcut={c.id} aria-pressed={c.pressed} aria-label={c.label} title={S.open(c.label)} onClick={() => onShortcut?.(c.id)}>
          {c.icon}
        </button>
      ))}
      <div className="cl-panel-tabs__new-wrap">
        <button type="button" className="cl-panel-tabs__new" aria-label={S.newPanelTab} title={S.newPanelTab} data-active={model.front === null || undefined} aria-haspopup={folded ? "menu" : undefined} aria-expanded={folded ? menu : undefined} onClick={() => (folded ? setMenu((m) => !m) : onNew())}>
          <IconPlus />
        </button>
        {folded && menu && (
          <div className="cl-panel-tabs__menu" role="menu" aria-label={S.newPanelTab}>
            {shortcuts.map((c) => (
              <button key={c.id} type="button" role="menuitemcheckbox" aria-checked={c.pressed} className="cl-panel-toggles__item" data-shortcut={c.id} onClick={() => { setMenu(false); onShortcut?.(c.id); }}>
                {c.icon}
                <span>{c.label}</span>
              </button>
            ))}
            <button type="button" role="menuitem" className="cl-panel-toggles__item" data-more-panels="" onClick={() => { setMenu(false); onNew(); }}>
              <span>{S.morePanels}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
