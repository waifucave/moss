// A menu of choices, the one MOSS Code's composer and its new session page open: rows of one line (a title, a quiet word or a key at
// its end), some with a second menu beside it. It stands where it is put (the composer's over the word that opened it), and never while a
// sealed card waits there (review item 1). Its look is choice-menu.css.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";

const IconCheck = iconComponent("check", 20, "cl-menu__mark");
const IconChevronRight = iconComponent("chevron-right", 16, "cl-menu__mark");
const IconLeads = iconComponent("arrow-up-right", 16, "cl-menu__mark");
/** The Backspace key's sign. Drawn on Windows, where the text sign comes from a font of its own: the first time a computer needs that font, the window stood still
 *  for seconds. */
const backspaceSign = () => (typeof navigator !== "undefined" && /win/i.test(navigator.platform)
  ? <svg className="cl-menu__sign" width="15" height="12" viewBox="0 0 15 12" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.8 1.5h8.2a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H4.8L1 6ZM7.3 4.2l3.6 3.6M10.9 4.2 7.3 7.8" /></svg>
  : "\u232b");

export interface MenuItem {
  id: string;
  label: string;
  /** A quiet line under the title. */
  detail?: string;
  /** A short tag after the label ("Asked for"). */
  tag?: string;
  /** The tag asks for a look (something waits for the person, or costs more), not a plain fact. */
  tagWaits?: boolean;
  icon?: ReactNode;
  /** The value now in force, at the row's end ("High"). */
  value?: string;
  checked?: boolean;
  onPick?: () => void;
  /** A button of the menu, not one of its choices. */
  action?: boolean;
  /** The key that does it while the menu is open, shown at the row's end: a letter, or `Backspace`. */
  hotkey?: string;
  /** The keys that do it with the menu closed, written at the row's end. */
  shortcut?: string;
  /** It takes something away: its words are in that colour. */
  danger?: boolean;
  /** What it opens is a menu too, elsewhere in the window: it has a menu's arrow. */
  opens?: boolean;
  /** An action after which the menu stays. */
  stays?: boolean;
  /** Listed but not to be had now; its detail says why. */
  off?: boolean;
  /** The menu this row opens beside it. */
  submenu?: SubMenu;
  /** A switch at the row's end, on or off: a press turns it, and the menu stays. */
  on?: boolean;
  /** It leads to a page: an arrow at the row's end. */
  leads?: boolean;
}

export interface MenuSection {
  title?: string;
  items: MenuItem[];
}

export interface SubMenu {
  label: string;
  /** A line above the choices that says what they do. */
  intro?: string;
  sections: MenuSection[];
  find?: MenuFind;
  /** Rows that stay in sight under the list, which scrolls over them. */
  foot?: MenuItem[];
}

/** A field that narrows what a menu lists. */
export interface MenuFind {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

/** The top of a row's own menu, `h` high, beside that row and whole in the window. */
export function besideRow(row: { top: number; bottom: number }, h: number, win: { top: number; bottom: number }, place: "above" | "below"): number {
  const at = place === "below" ? row.top : row.bottom - h;
  return Math.max(win.top + 8, Math.min(at, win.bottom - 8 - h));
}

const ITEMS = '[role="menuitemradio"], [role="menuitemcheckbox"], [role="menuitem"]';

/** The left edge of a menu `w` wide that a row of the second menu opens: beside that menu, over its end where the window has no more room, and over
 *  all of it where the second one itself has none beside the first. */
export function besideMenu(from: { left: number; right: number }, w: number, room: number, fell: boolean): number {
  return fell ? from.left : Math.max(from.left + 24, Math.min(from.right + 2, room - 8 - w));
}

/** Arrow keys, Home, End and Tab move through it; Escape or a pick closes it and hands focus back to the pill that opened it. A row with
 *  a menu of its own opens it on a press, a hover or the right arrow, and a row of that menu another; the left arrow or Escape goes back to that row. `keys`: the first
 *  nine choices take the number keys, shown at their ends. */
export function ChoiceMenu({ label, side, place = "above", sections, find, note, keys = false, opener, onClose }: {
  label: string;
  /** Which edge of the composer the menu lines up with: its pill's. */
  side: "start" | "end";
  /** Above what opened it (the composer's), or below where the page has room there. */
  place?: "above" | "below";
  sections: MenuSection[];
  /** A field at the menu's top; it has the focus while the menu opens. */
  find?: MenuFind;
  /** A line under the items that says how a pick works. */
  note?: string;
  keys?: boolean;
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const both = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const second = useRef<HTMLDivElement>(null);
  const third = useRef<HTMLDivElement>(null);
  const [openId, openSecond] = useState<string | undefined>(undefined);
  const [thirdId, setThirdId] = useState<string | undefined>(undefined);
  const setOpenId = (id: string | undefined) => { openSecond(id); if (id !== openId) setThirdId(undefined); };
  const into = useRef(false);
  // The last of the three menus that had the keyboard, and the opener it last took it for.
  const inside = useRef<"first" | "second" | "third" | undefined>(undefined);
  const openedBy = useRef<typeof opener | undefined>(undefined);
  const close = useCallback((restoreFocus: boolean) => {
    onClose();
    if (restoreFocus) opener.current?.focus();
  }, [onClose, opener]);
  useEffect(() => {
    // It takes the keyboard as it opens, and once it has had it not again: a caller's new `onClose` runs this anew with every draw.
    if (inside.current === undefined || openedBy.current !== opener) (menu.current?.querySelector<HTMLElement>("input") ?? menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLElement>(ITEMS))?.focus();
    openedBy.current = opener;
    const outside = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || both.current?.contains(target) || opener.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose, opener]);
  // A second menu opened from the keyboard takes the focus.
  useEffect(() => {
    if (openId === undefined || !into.current) return;
    into.current = false;
    const box = third.current ?? second.current;
    (box?.querySelector<HTMLElement>("input") ?? box?.querySelector<HTMLElement>('[aria-checked="true"]') ?? box?.querySelector<HTMLElement>(ITEMS))?.focus();
  }, [openId, thirdId]);

  // A row's own menu stands beside that row (the owner's pictures of 2026-12-22): from the row's top down where the menu hangs, up from the row's
  // foot where it stands, and moved only as far as the window asks. Where there was no room beside the first menu it stays where it fell.
  useLayoutEffect(() => {
    const own = second.current, first = menu.current;
    const from = first?.querySelector('[aria-expanded="true"]');
    if (!own || !first || !from) return;
    own.style.marginTop = own.style.marginBottom = "";
    const a = first.getBoundingClientRect(), b = own.getBoundingClientRect();
    const fell = b.left < a.right && b.right > a.left;
    const win = first.closest(".cl-window")?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight, right: window.innerWidth };
    if (!fell) {
      const top = besideRow(from.getBoundingClientRect(), b.height, win, place);
      if (place === "below") own.style.marginTop = `${top - a.top}px`;
      else own.style.marginBottom = `${a.bottom - top - b.height}px`;
    }
    const last = third.current, of = own.querySelector('[aria-expanded="true"]');
    if (!last || !of) return;
    // Out of the flow, so the two before it stay where they are.
    last.style.width = fell ? `${b.width}px` : "";
    const at = own.getBoundingClientRect(), all = both.current!.getBoundingClientRect(), c = last.getBoundingClientRect();
    last.style.left = `${besideMenu(at, c.width, win.right, fell) - all.left}px`;
    last.style.top = `${besideRow(of.getBoundingClientRect(), c.height, win, place) - all.top}px`;
  });

  // A row that stays and changes the list (a folder opened) may be gone after it: the focus goes to the list's first row, never to the page. Only
  // where that change took it (the menu had it as this draw began, and it is nowhere after): a menu the person has let go of doesn't take the keyboard
  // back because it is drawn again.
  const held = both.current?.contains(document.activeElement) === true;
  const lost = useRef(false);
  useEffect(() => {
    if (document.activeElement !== null && document.activeElement !== document.body) { lost.current = false; return; }
    // Kept until a row is there to take it: the new list may come a draw later.
    lost.current ||= held;
    if (lost.current) (inside.current === "third" ? third : inside.current === "second" ? second : menu).current?.querySelector<HTMLElement>(ITEMS)?.focus();
  });

  const flat = sections.flatMap((s) => s.items);
  const choices = flat.filter((i) => !i.action && i.submenu === undefined && i.on === undefined);
  const opened = flat.find((i) => i.id === openId && i.submenu !== undefined);
  const inSecond = opened?.submenu === undefined ? [] : [...opened.submenu.sections.flatMap((s) => s.items), ...(opened.submenu.foot ?? [])];
  const last = inSecond.find((i) => i.id === thirdId && i.submenu !== undefined)?.submenu;
  const back = (level: number) => {
    const [box, id] = level === 2 ? [second, thirdId] : [menu, openId];
    if (level === 2) setThirdId(undefined); else setOpenId(undefined);
    box.current?.querySelector<HTMLElement>(`[data-menu-item="${CSS.escape(id ?? "")}"]`)?.focus();
  };
  const enter = (item: MenuItem, level: number) => {
    into.current = true;
    if (level === 1) setThirdId(item.id); else setOpenId(item.id);
    if ((level === 1 ? thirdId : openId) === item.id) (level === 1 ? third : second).current?.querySelector<HTMLElement>(`input, ${ITEMS}`)?.focus();
  };
  const pick = (item: MenuItem) => {
    if (item.off) return;
    item.onPick?.();
    if (!item.stays && item.on === undefined) close(true);
  };

  const move = (e: KeyboardEvent<HTMLDivElement>, box: HTMLDivElement | null, level: number) => {
    // While a Japanese or Chinese word is converted in the search field, the arrows pick its spelling and Escape cancels it.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const inner = level > 0;
    const typing = (e.target as HTMLElement).tagName === "INPUT";
    const items = [...(box?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next: number | undefined;
    if (e.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
    else if (e.key === "ArrowUp") next = at <= 0 ? items.length - 1 : at - 1;
    else if (e.key === "Home" && !typing) next = 0;
    else if (e.key === "End" && !typing) next = items.length - 1;
    else if (e.key === "Escape" || (e.key === "ArrowLeft" && inner && !typing)) {
      e.preventDefault();
      e.stopPropagation();
      if (inner) back(level);
      else close(true);
      return;
    } else if (e.key === "ArrowRight" && level < 2 && !typing) {
      const item = (inner ? inSecond : flat).find((i) => i.id === (document.activeElement as HTMLElement | null)?.dataset.menuItem);
      if (item?.submenu !== undefined) {
        e.preventDefault();
        enter(item, level);
      }
      return;
    } else if (e.key === "Tab") {
      close(false);
      return;
    } else if (keys && !inner && !typing && /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const item = choices[Number(e.key) - 1];
      if (item !== undefined) {
        e.preventDefault();
        pick(item);
      }
      return;
    }
    else if (!inner && !typing && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const item = flat.find((i) => i.hotkey !== undefined && i.hotkey.toLowerCase() === e.key.toLowerCase());
      if (item !== undefined) {
        e.preventDefault();
        pick(item);
        return;
      }
    }
    if (next !== undefined) {
      e.preventDefault();
      items[next]?.focus();
    }
  };

  const row = (item: MenuItem, level: number) => {
    const key = keys && level === 0 ? choices.indexOf(item) + 1 : 0;
    return (
      <button
        key={item.id}
        type="button"
        role={item.on !== undefined ? "menuitemcheckbox" : item.action || item.submenu ? "menuitem" : "menuitemradio"}
        aria-checked={item.on !== undefined ? item.on : item.action || item.submenu ? undefined : item.checked === true}
        aria-haspopup={item.submenu ? "menu" : undefined}
        aria-expanded={item.submenu ? (level === 0 ? openId : thirdId) === item.id : undefined}
        aria-keyshortcuts={key > 0 && key < 10 ? String(key) : item.hotkey}
        data-danger={item.danger || undefined}
        data-menu-item={item.id}
        aria-disabled={item.off || undefined}
        tabIndex={-1}
        className="cl-menu__item"
        onMouseEnter={level > 1 ? undefined : () => (level === 0 ? setOpenId : setThirdId)(item.submenu ? item.id : undefined)}
        onClick={() => (item.submenu ? enter(item, level) : pick(item))}
      >
        {item.icon && <span className="cl-menu__icon">{item.icon}</span>}
        <span className="cl-menu__words">
          <span className="cl-menu__line">
            <span className="cl-menu__label">{item.label}</span>
            {item.tag && <span className="cl-menu__tag" data-waits={item.tagWaits || undefined}>{item.tag}</span>}
          </span>
          {item.detail && <span className="cl-menu__detail">{item.detail}</span>}
        </span>
        {item.value && <span className="cl-menu__value">{item.value}</span>}
        <span className="cl-menu__end" aria-hidden="true">{item.on !== undefined ? <span className="cl-menu__switch" data-on={item.on || undefined}><span /></span> : item.submenu || item.opens ? <IconChevronRight /> : item.leads ? <IconLeads /> : item.checked ? <IconCheck /> : key > 0 && key < 10 ? key : item.hotkey === "Backspace" ? backspaceSign() : item.hotkey ?? (item.shortcut === undefined ? null : <span className="cl-menu__keys" data-signs={/^[⌃⌥⇧⌘]/.test(item.shortcut) || undefined}>{item.shortcut}</span>)}</span>
      </button>
    );
  };
  const field = (of: MenuFind, first: boolean) => (
    <input
      type="text" className="cl-menu__find" data-first={first || undefined} value={of.value} placeholder={of.label} aria-label={of.label} spellCheck={false}
      onChange={(e) => of.onChange(e.target.value)}
    />
  );
  const list = (of: MenuSection[], level: number) => of.map((section, i) => (
    <div key={section.title ?? i} className="cl-menu__section" role="group" aria-label={section.title}>
      {section.title && <div className="cl-menu__title">{section.title}</div>}
      {section.items.map((item) => row(item, level))}
    </div>
  ));

  const own = (of: SubMenu, level: number) => (
    <div ref={level === 1 ? second : third} className="cl-menu" data-second="" data-third={level === 2 || undefined} data-foot={of.foot !== undefined || undefined} role="menu" aria-label={of.label} onKeyDown={(e) => move(e, (level === 1 ? second : third).current, level)}>
      {of.find && field(of.find, level === 2)}
      {of.intro && <p className="cl-menu__intro">{of.intro}</p>}
      {of.foot === undefined ? list(of.sections, level) : (
        <>
          <div className="cl-menu__scroll">{list(of.sections, level)}</div>
          <div className="cl-menu__section" role="group">{of.foot.map((item) => row(item, level))}</div>
        </>
      )}
    </div>
  );

  return (
    <div ref={both} className="cl-menus" data-side={side} data-place={place} onFocus={(e) => { lost.current = false; inside.current = third.current?.contains(e.target) ? "third" : second.current?.contains(e.target) ? "second" : "first"; }}>
      <div ref={menu} className="cl-menu" role="menu" aria-label={label} onKeyDown={(e) => move(e, menu.current, 0)}>
        {find && field(find, true)}
        {list(sections, 0)}
        {note && <p className="cl-menu__note">{note}</p>}
      </div>
      {opened?.submenu && own(opened.submenu, 1)}
      {last && own(last, 2)}
    </div>
  );
}
