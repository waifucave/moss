// The panel's row of tabs: one tab per panel the session has open, a close mark on each, and + for a new tab. It takes the model
// (`PanelTabs`) and says what the person did through callbacks; where it is drawn is the caller's choice (today a plain strip at the
// top of the panel area). Tabs drag to reorder. Each tab is a `tab` in a `tablist`; the left and right arrows move between them. A tab
// is the same pill the bar's strip of sessions draws (`TabPill`).
//
// The shortcuts (Terminal, Changes, Files, Browser) are the bar's, drawn only while the panel is closed: this row has none.
//
// + (the owner's item 2):
//   - a press opens a new tab whose page is the type picker (the options page): beside other tabs the row shows it as a "New tab" pill in
//     front, and choosing a type puts that panel in its place;
//   - resting the pointer on + opens a small menu of the tab types (after a short delay, and it stays open while the pointer crosses
//     from + into it); Enter, Space or the down arrow on + opens it from the keyboard, the arrows move in it, Escape closes it.
//
// The tab in front shows its whole name (up to 320 px: `TAB_WIDEST`); another is 134 px wide at most and a longer name fades at its end (panel-tabs.css). A small arrow right after the
// last tab, before +, lists all of them: it comes when a name is cut or a tab is its icon alone (`listComes`).
//
// The room decides (the row's own width, never the window's): a title is never cut below about six letters (`TAB_READABLE`); when the
// tabs cannot all have that, every tab is its icon alone, with the name on hover and for a screen reader (`aria-label`). What the row keeps
// free for the window's own buttons (Windows and Linux) is no room of the tabs', and + stays in view whatever the row holds. Tabs that don't fit even as
// icons scroll: the one in front is always in view, clear of + and the signs, and a wheel turned up or down moves the row, as in the bar's strip.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type WheelEvent } from "react";
import { createPortal } from "react-dom";
import { ChoiceMenu } from "@waifucave/moss-plugin-sdk/choice-menu";
import { IconChevronDown, IconCollapse, IconExpand, IconFloat, IconOtherPanels, IconPlus } from "./icons";
import type { PanelTabs, PanelTab } from "./panel-tabs";
import { PanelButton } from "./PanelToggles";
import { S } from "./strings";
import { TabPill } from "./TabPill";

/** What one readable tab takes, in px: a pill's least width (`.cl-tab` min-width): its picture, its gap, six letters, the close mark. */
export const TAB_READABLE = 120;
/** The widest the tab in front gets for its name: as a hovered tab's copy (`--cl-tab-hover-max`). */
export const TAB_WIDEST = 320;
/** What an icon-only tab takes. */
export const TAB_ICON = 44;
/** The row's gap after each tab (`.cl-panel-tabs` gap), the + with its gap, and the row's side padding. */
export const TAB_GAP = 2;
const NEW_SLOT = 36;
/** Each sign at the row's right end (float, full area, hide), with its gap. */
export const FULL_SLOT = 32;
/** The arrow that lists the open tabs: + has its size, and nothing lies between them. */
export const LIST_SLOT = 32;
/** The list's width (`.cl-panel-tabs__list`). */
const LIST_WIDTH = 280;
/** The front tab's own button before them, with its line. */
const TOOLS_SLOT = 45;
const PAD = 16;
/** The + menu opens after the pointer rests on + this long, and closes this long after it leaves both + and the menu. */
export const MENU_OPEN_DELAY_MS = 180;
export const MENU_CLOSE_DELAY_MS = 220;

/** How the room is spent, tab by tab. Names take the room first: as many tabs as fit at their readable least (TAB_READABLE: the picture,
 *  six letters, the close mark) keep their names, which shrink and fade before any goes; only the rest are drawn as their icon (TAB_ICON).
 *  The tab in front keeps its name first, and all of it where the row has the room (`whole`: what it takes), then the others from the left.
 *  `icons` lists the indexes drawn as an icon alone; `compact` is every tab an icon. Pure, so rows decide it. */
export function layoutFor(room: number | undefined, tabs: number, front = -1, extra = 0, whole = TAB_READABLE): { compact: boolean; icons: number[] } {
  if (room === undefined || tabs === 0) return { compact: false, icons: [] };
  const avail = room - NEW_SLOT - extra - PAD - tabs * TAB_GAP;
  // What the front tab's name takes over a readable one's, of what the row has with the others as icons (past that the row scrolls).
  const more = front < 0 || front >= tabs ? 0 : Math.max(0, Math.min(whole, avail - (tabs - 1) * TAB_ICON) - TAB_READABLE);
  let named = tabs;
  while (named > 0 && named * TAB_READABLE + more + (tabs - named) * TAB_ICON > avail) named--;
  if (named === tabs) return { compact: false, icons: [] };
  const keep = new Set<number>();
  if (front >= 0 && front < tabs && named > 0) keep.add(front);
  for (let i = 0; i < tabs && keep.size < named; i++) keep.add(i);
  const icons = [...Array(tabs).keys()].filter((i) => !keep.has(i));
  return { compact: icons.length === tabs, icons };
}

/** Whether the arrow that lists the open tabs comes: with several of them, once the row doesn't say every name in full. */
export const listComes = (tabs: number, icons: number, cut: number): boolean => tabs > 1 && icons + cut > 0;

/** What a tab takes with its whole name, as it is drawn now: its width and what its name lacks. */
export function wholeWidth(tab: HTMLElement): number {
  return [...tab.querySelectorAll<HTMLElement>(".cl-tab__title:not(.cl-tab__title--split), .cl-tab__stem, .cl-tab__tail")].reduce((w, e) => w + Math.max(0, e.scrollWidth - e.clientWidth), tab.offsetWidth);
}

/** The row's room for `layoutFor`: its width, less what its side padding takes beyond its own (`--cl-safe-right`, the window's buttons). */
export function roomOf(row: HTMLElement): number {
  const css = getComputedStyle(row);
  const pads = (parseFloat(css.paddingLeft) || 0) + (parseFloat(css.paddingRight) || 0);
  return row.clientWidth - Math.max(0, pads - PAD);
}

/** Scrolls the row, and nothing around it, until the tab in front stands clear of + and the signs (`ends` wide, the list's arrow with them), which lie over the tabs at the row's end.
 *  A tab wider than what is free shows its start. */
export function revealFront(row: HTMLElement, ends: number): void {
  const tab = row.querySelector<HTMLElement>(".cl-tab:is([data-active], [data-selected])");
  if (tab === null) return;
  const css = getComputedStyle(row), r = row.getBoundingClientRect(), t = tab.getBoundingClientRect();
  const from = r.left + (parseFloat(css.paddingLeft) || 0), to = r.left + row.clientWidth - (parseFloat(css.paddingRight) || 0) - ends - NEW_SLOT;
  const by = t.left < from ? t.left - from : t.right > to ? Math.min(t.right - to, t.left - from) : 0;
  if (Math.abs(by) >= 1) row.scrollLeft += by;
}

/** What the row draws for one tab: its name and its picture. */
export interface PanelTabLook {
  /** Stable type label even when a file or page names the tab. */
  typeTitle?: string;
  title: string;
  icon: ReactNode;
  /** The browser's "page is loading" mark and the like: shown after the title. */
  mark?: ReactNode;
}

/** A type of tab + offers: the same list the picker shows. */
export interface NewTabType { id: string; title: string; icon: ReactNode }

export interface PanelTabRowProps {
  model: PanelTabs;
  look: (tab: PanelTab) => PanelTabLook;
  onFront: (id: string) => void;
  onClose: (id: string) => void;
  /** + pressed: a new tab whose page is the type picker. */
  onNew: () => void;
  /** The picker's own tab closed: back to the tab in front before it, or the panel hides when none is left. */
  onClosePicker?: () => void;
  onReorder?: (id: string, to: number) => void;
  /** The types the + menu lists (the picker's options), and a choice from it. */
  types?: readonly NewTabType[];
  onPick?: (id: string) => void;
  /** The + menu has opened: the person sees the list. */
  onList?: () => void;
  /** The tab in front has buttons of its own for the row's end (the bin of the background tasks): told the place they are drawn in. */
  onTools?: (place: HTMLElement | null) => void;
  /** The first sign at the row's right end: what the tab in front shows live floats in a small window above the other apps. Without `onPress`
   *  it is dim: nothing in the tab can float, or this system keeps no window above the others (`why`, its words). `on`: it floats now, and a
   *  press ends that. `problem`: what the last press came to when no window came. */
  float?: { on: boolean; onPress?: () => void; why?: string; problem?: string };
  /** The full-area button at the row's right end (drawn when `onFull` is given): whether the panel fills the area now, and a press. */
  full?: boolean;
  onFull?: () => void;
  /** An approval or a question is waiting in the conversation: the button is off, since the conversation must stay in view. */
  fullBlocked?: boolean;
  /** The last sign of the row: it hides the panel, at the very place the bar's own has while the panel is closed. */
  onHide?: () => void;
}

export function PanelTabRow({ model, look, onFront, onClose, onNew, onClosePicker, onReorder, types = [], onPick, onList, onTools, float, full = false, onFull, fullBlocked = false, onHide }: PanelTabRowProps) {
  const dragging = useRef<string | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
  /** What the signs at the row's end take: + sticks before them. */
  const [ends, setEnds] = useState(0);
  useLayoutEffect(() => {
    const el = root.current;
    if (el === null) return;
    const measure = () => {
      setRoom(el.clientWidth > 0 ? roomOf(el) : undefined);
      setEnds(end.current?.offsetWidth ?? 0);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    // (The row's content box: a change of what is kept free for the window's buttons is told too.)
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (end.current !== null) ro.observe(end.current);
    return () => ro.disconnect();
  }, []);
  /** The tabs whose name is cut, and what the one in front takes with its whole name. */
  const [cut, setCut] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState(TAB_READABLE);
  const onCut = (id: string, on: boolean) => setCut((was) => {
    if (was.has(id) === on) return was;
    const now = new Set(was);
    if (on) now.add(id); else now.delete(id);
    return now;
  });
  // (Its icon alone says nothing of its name. A pixel's rounding is no change.)
  useLayoutEffect(() => {
    const tab = root.current?.querySelector<HTMLElement>(".cl-tab[data-active]:not([data-compact])");
    if (tab == null) return;
    const w = Math.min(TAB_WIDEST, wholeWidth(tab));
    if (Math.abs(w - whole) > 1) setWhole(w);
  });
  // The picker's own tab is last and in front while it shows. With no other tab there is nothing to tell it from: the + stands alone.
  const picker = model.shown && model.front === null && model.tabs.length > 0;
  const count = model.tabs.length + (picker ? 1 : 0);
  const frontAt = picker ? count - 1 : model.tabs.findIndex((t) => t.id === model.front);
  // What the signs at the row's end really take, once that is measured: a place for the front tab's own button only while it has one.
  const signs = ends > 0 ? ends : (onFull !== undefined ? FULL_SLOT : 0) + (onTools !== undefined ? TOOLS_SLOT : 0) + (float !== undefined ? FULL_SLOT : 0) + (onHide !== undefined ? FULL_SLOT : 0);
  const plain = layoutFor(room, count, frontAt, signs, whole);
  const list = listComes(model.tabs.length, plain.icons.length, model.tabs.filter((t) => cut.has(t.id)).length);
  const { icons } = list ? layoutFor(room, count, frontAt, signs + LIST_SLOT, whole) : plain;
  const listed = list ? LIST_SLOT : 0;
  const iconAt = (i: number) => icons.includes(i);
  useLayoutEffect(() => { if (root.current !== null) revealFront(root.current, ends + listed); }, [model.front, count, room, ends, listed, icons.length, whole]);
  // A wheel that only turns up and down scrolls the row sideways (a trackpad's own sideways swipe is left alone).
  const onWheel = (e: WheelEvent<HTMLDivElement>) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY; };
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
  const looks = model.tabs.map((t) => look(t));
  const titles = looks.map((l) => l.title);
  return (
    <div className="cl-panel-tabs" role="tablist" aria-label={S.panelTabs} data-panel-tab-row="" ref={root} onWheel={onWheel} style={{ "--cl-row-end": `${ends}px`, "--cl-row-list": `${listed}px` } as CSSProperties}>
      {model.tabs.map((tab, i) => {
        const l = looks[i]!;
        const active = tab.id === model.front;
        return (
          <TabPill
            key={tab.id}
            row="panel"
            title={l.title}
            others={titles}
            selected={active}
            icon={l.icon}
            mark={l.mark}
            compact={iconAt(i)}
            onCut={(on) => onCut(tab.id, on)}
            closeLabel={S.close(l.title)}
            tabIndex={active ? 0 : -1}
            onSelect={() => onFront(tab.id)}
            onClose={() => onClose(tab.id)}
            onKeyDown={(e) => onKey(e, tab.id)}
            outer={{
              "data-panel-tab": tab.id,
              "data-panel-type": l.typeTitle,
              draggable: onReorder !== undefined,
              onDragStart: (e) => { dragging.current = tab.id; e.dataTransfer?.setData("text/plain", tab.id); },
              onDragOver: (e) => { if (dragging.current !== undefined) e.preventDefault(); },
              onDrop: (e) => { e.preventDefault(); const id = dragging.current; dragging.current = undefined; if (id !== undefined && id !== tab.id) onReorder?.(id, i); },
              onDragEnd: () => { dragging.current = undefined; },
            }}
          />
        );
      })}
      {picker && (
        <TabPill
          row="panel"
          title={S.pickerTab}
          others={[]}
          selected
          icon={<IconPlus />}
          compact={iconAt(count - 1)}
          closeLabel={S.close(S.pickerTab)}
          tabIndex={0}
          onSelect={() => undefined}
          {...(onClosePicker !== undefined ? { onClose: onClosePicker } : {})}
          outer={{ "data-panel-picker": "" }}
        />
      )}
      <div className="cl-panel-tabs__new-wrap">
        {list && <OpenTabs model={model} looks={looks} onFront={onFront} />}
        <NewTabButton types={types} onNew={onNew} onPick={(id) => onPick?.(id)} {...(onList === undefined ? {} : { onList })} active={picker} />
      </div>
      <span className="cl-panel-tabs__end" ref={end}>
        {float?.problem !== undefined && <p className="cl-panel-tabs__problem" role="status">{float.problem}</p>}
        {onTools !== undefined && <span className="cl-panel-tabs__tools" data-panel-tools="" ref={onTools} />}
        {float !== undefined && (
          <button
            type="button"
            className="cl-panel-tabs__expand cl-panel-tabs__float"
            data-panel-float=""
            aria-label={float.on ? S.unfloat : S.float}
            title={float.problem ?? float.why ?? (float.on ? S.unfloat : float.onPress === undefined ? S.floatNothing : S.float)}
            aria-pressed={float.on}
            disabled={float.onPress === undefined}
            onClick={float.onPress}
          >
            <IconFloat />
          </button>
        )}
        {onFull !== undefined && (
          <button
            type="button"
            className="cl-panel-tabs__expand"
            data-panel-expand=""
            data-full={full || undefined}
            aria-label={full ? S.panelSplit : fullBlocked ? S.panelFillBlocked : S.panelFill}
            title={full ? S.panelSplit : fullBlocked ? S.panelFillBlocked : S.panelFill}
            aria-pressed={full}
            disabled={fullBlocked && !full}
            onClick={onFull}
          >
            {full ? <IconCollapse /> : <IconExpand />}
          </button>
        )}
        {onHide !== undefined && <PanelButton shown onPress={onHide} />}
      </span>
    </div>
  );
}

/** All the open tabs, by name and in row order, including ones scrolled out of sight. */
function OpenTabs({ model, looks, onFront }: { model: PanelTabs; looks: PanelTabLook[]; onFront: (id: string) => void }) {
  const opener = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ host: Element; right: number; top: number }>();
  const show = () => {
    const b = opener.current!;
    const host = b.closest(".cl-window") ?? document.body, r = b.getBoundingClientRect(), h = host.getBoundingClientRect();
    // Under the arrow, its end at the arrow's, and never past the window's start (the panel may fill the window).
    setAt({ host, right: Math.max(0, Math.min(h.right - r.right, h.width - LIST_WIDTH - 8)), top: r.bottom - h.top + 4 });
  };
  return <>
    <button ref={opener} type="button" className="cl-panel-tabs__new" data-open-tabs="" aria-label={S.panelTabs} title={S.panelTabs} aria-haspopup="menu" aria-expanded={!!at}
      onClick={() => at ? setAt(undefined) : show()} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); show(); } }}>
      <IconChevronDown />
    </button>
    {at && createPortal(<div className="cl-panel-tabs__list" style={{ right: at.right, top: at.top }}>
      <ChoiceMenu opener={opener} label={S.panelTabs} place="below" side="end" keys onClose={() => setAt(undefined)} sections={[{ items: model.tabs.map((t, i) => ({
        id: t.id, label: looks[i]!.title, icon: looks[i]!.icon, checked: t.id === model.front, onPick: () => onFront(t.id),
      })) }]} />
    </div>, at.host)}
  </>;
}

/** + and its menu of tab types. The menu is drawn into the window (it would be cut off inside the row, which scrolls sideways). */
function NewTabButton({ types, onNew, onPick, onList, active }: { types: readonly NewTabType[]; onNew: () => void; onPick: (id: string) => void; onList?: () => void; active: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const menuEl = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ host: HTMLElement; right: number; top: number; by: "pointer" | "keys" } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = () => { if (timer.current !== undefined) clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => stop, []);
  const place = (by: "pointer" | "keys") => {
    const b = button.current;
    const host = (b?.closest(".cl-window") as HTMLElement | null) ?? null;
    if (b === null || host === null) {
      // No window around it (a test that mounts the row alone): the menu is drawn after the button.
      setMenu({ host: b?.parentElement ?? document.body, right: 0, top: 0, by });
      return;
    }
    const r = b.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    setMenu({ host, right: h.right - r.right, top: r.bottom - h.top + 4, by });
  };
  const open = (by: "pointer" | "keys") => { stop(); if (types.length > 0) { place(by); onList?.(); } };
  const close = (focusBack = false) => {
    stop();
    setMenu(null);
    if (focusBack) button.current?.focus();
  };
  // The pointer: open after a short rest; leaving + or the menu closes it after a short delay, cancelled by entering the other.
  const enter = () => { stop(); if (menu === null) timer.current = setTimeout(() => open("pointer"), MENU_OPEN_DELAY_MS); };
  const leave = (to: EventTarget | null) => {
    stop();
    if (to instanceof Node && (menuEl.current?.contains(to) || button.current?.contains(to))) return;
    if (menu !== null) timer.current = setTimeout(() => setMenu(null), MENU_CLOSE_DELAY_MS);
  };
  // Opened from the keyboard: the first item takes the focus.
  useEffect(() => {
    if (menu?.by === "keys") menuEl.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [menu]);
  const items = () => [...(menuEl.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "ArrowDown") { e.preventDefault(); list[(at + 1) % list.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); list[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); list[list.length - 1]?.focus(); }
    else if (e.key === "Tab") close();
  };
  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault();
      if (menu === null) open("keys");
      else items()[0]?.focus();
    } else if (e.key === "Escape" && menu !== null) {
      e.preventDefault();
      close(true);
    }
  };
  const choose = (f: () => void) => { close(); f(); };
  const menuNode = menu === null ? null : (
    <div
      ref={menuEl}
      className="cl-panel-tabs__menu cl-menu-shadow"
      role="menu"
      aria-label={S.newTabTypes}
      data-new-tab-menu=""
      style={menu.host.classList.contains("cl-window") ? { right: `${menu.right}px`, top: `${menu.top}px` } : undefined}
      onKeyDown={onMenuKey}
      onPointerEnter={stop}
      onPointerLeave={(e) => leave(e.relatedTarget)}
    >
      {types.map((t) => (
        <button key={t.id} type="button" role="menuitem" tabIndex={-1} className="cl-panel-toggles__item" data-new-tab-type={t.id} onClick={() => choose(() => onPick(t.id))}>
          {t.icon}
          <span>{t.title}</span>
        </button>
      ))}
      <button type="button" role="menuitem" tabIndex={-1} className="cl-panel-toggles__item" data-new-tab-picker="" onClick={() => choose(onNew)}>
        <IconOtherPanels />
        <span>{S.allTabTypes}</span>
      </button>
    </div>
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        className="cl-panel-tabs__new"
        aria-label={S.newPanelTab}
        title={S.newPanelTab}
        data-active={active || undefined}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        // A press opens the picker's tab (and closes the menu the pointer's rest may have opened).
        onClick={() => choose(onNew)}
        onKeyDown={onButtonKey}
        onKeyUp={(e) => { if (e.key === " ") e.preventDefault(); }}
        onPointerEnter={enter}
        onPointerLeave={(e) => leave(e.relatedTarget)}
      >
        <IconPlus />
      </button>
      {menuNode !== null && (menu!.host.classList.contains("cl-window") ? createPortal(menuNode, menu!.host) : menuNode)}
    </>
  );
}
