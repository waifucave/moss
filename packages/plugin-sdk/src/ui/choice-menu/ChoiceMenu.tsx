// A menu of choices, the one MOSS Code's composer and its new session page open: rows of one line (a title, a quiet word or a key at
// its end), some with a second menu beside it. It stands where it is put (the composer's over the word that opened it), and never while a
// sealed card waits there (review item 1). Its look is choice-menu.css.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";

const IconCheck = iconComponent("check", 14, "cl-menu__mark");
const IconChevronRight = iconComponent("chevron-right", 14, "cl-menu__mark");
const IconLeads = iconComponent("arrow-up-right", 14, "cl-menu__mark");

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

/** Arrow keys, Home, End and Tab move through it; Escape or a pick closes it and hands focus back to the pill that opened it. A row with
 *  a menu of its own opens it on a press, a hover or the right arrow; the left arrow or Escape goes back to that row. `keys`: the first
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
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const into = useRef(false);
  const close = useCallback((restoreFocus: boolean) => {
    onClose();
    if (restoreFocus) opener.current?.focus();
  }, [onClose, opener]);
  useEffect(() => {
    (menu.current?.querySelector<HTMLElement>("input") ?? menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLElement>(ITEMS))?.focus();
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
    (second.current?.querySelector<HTMLElement>("input") ?? second.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? second.current?.querySelector<HTMLElement>(ITEMS))?.focus();
  }, [openId]);

  // A row's own menu stands beside that row (the owner's pictures of 2026-12-22): from the row's top down where the menu hangs, up from the row's
  // foot where it stands, and moved only as far as the window asks. Where there was no room beside the first menu it stays where it fell.
  useLayoutEffect(() => {
    const own = second.current, first = menu.current;
    const from = first?.querySelector('[aria-expanded="true"]');
    if (!own || !first || !from) return;
    own.style.marginTop = own.style.marginBottom = "";
    const a = first.getBoundingClientRect(), b = own.getBoundingClientRect();
    if (b.left < a.right && b.right > a.left) return;
    const win = first.closest(".cl-window")?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const top = besideRow(from.getBoundingClientRect(), b.height, win, place);
    if (place === "below") own.style.marginTop = `${top - a.top}px`;
    else own.style.marginBottom = `${a.bottom - top - b.height}px`;
  });

  // A row that stays and changes the list (a folder opened) may be gone after it: the focus goes to the list's first row, never to the page.
  const inside = useRef<"first" | "second" | undefined>(undefined);
  useEffect(() => {
    if (inside.current === undefined || (document.activeElement !== null && document.activeElement !== document.body)) return;
    (inside.current === "second" ? second : menu).current?.querySelector<HTMLElement>(ITEMS)?.focus();
  });

  const flat = sections.flatMap((s) => s.items);
  const choices = flat.filter((i) => !i.action && i.submenu === undefined && i.on === undefined);
  const opened = flat.find((i) => i.id === openId && i.submenu !== undefined);
  const back = () => {
    setOpenId(undefined);
    menu.current?.querySelector<HTMLElement>(`[data-menu-item="${CSS.escape(openId ?? "")}"]`)?.focus();
  };
  const enter = (item: MenuItem) => {
    into.current = true;
    setOpenId(item.id);
    if (openId === item.id) second.current?.querySelector<HTMLElement>(ITEMS)?.focus();
  };
  const pick = (item: MenuItem) => {
    if (item.off) return;
    item.onPick?.();
    if (!item.stays && item.on === undefined) close(true);
  };

  const move = (e: KeyboardEvent<HTMLDivElement>, box: HTMLDivElement | null, inner: boolean) => {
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
      if (inner) back();
      else close(true);
      return;
    } else if (e.key === "ArrowRight" && !inner && !typing) {
      const item = flat.find((i) => i.id === (document.activeElement as HTMLElement | null)?.dataset.menuItem);
      if (item?.submenu !== undefined) {
        e.preventDefault();
        enter(item);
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

  const row = (item: MenuItem, inner: boolean) => {
    const key = keys && !inner ? choices.indexOf(item) + 1 : 0;
    return (
      <button
        key={item.id}
        type="button"
        role={item.on !== undefined ? "menuitemcheckbox" : item.action || item.submenu ? "menuitem" : "menuitemradio"}
        aria-checked={item.on !== undefined ? item.on : item.action || item.submenu ? undefined : item.checked === true}
        aria-haspopup={item.submenu ? "menu" : undefined}
        aria-expanded={item.submenu ? openId === item.id : undefined}
        aria-keyshortcuts={key > 0 && key < 10 ? String(key) : item.hotkey}
        data-danger={item.danger || undefined}
        data-menu-item={item.id}
        aria-disabled={item.off || undefined}
        tabIndex={-1}
        className="cl-menu__item"
        onMouseEnter={inner ? undefined : () => setOpenId(item.submenu ? item.id : undefined)}
        onClick={() => (item.submenu ? enter(item) : pick(item))}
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
        <span className="cl-menu__end" aria-hidden="true">{item.on !== undefined ? <span className="cl-menu__switch" data-on={item.on || undefined}><span /></span> : item.submenu || item.opens ? <IconChevronRight /> : item.leads ? <IconLeads /> : item.checked ? <IconCheck /> : key > 0 && key < 10 ? key : item.hotkey === "Backspace" ? "⌫" : item.hotkey ?? item.shortcut ?? null}</span>
      </button>
    );
  };
  const field = (of: MenuFind, first: boolean) => (
    <input
      type="text" className="cl-menu__find" data-first={first || undefined} value={of.value} placeholder={of.label} aria-label={of.label} spellCheck={false}
      onChange={(e) => of.onChange(e.target.value)}
    />
  );
  const list = (of: MenuSection[], inner: boolean) => of.map((section, i) => (
    <div key={section.title ?? i} className="cl-menu__section" role="group" aria-label={section.title}>
      {section.title && <div className="cl-menu__title">{section.title}</div>}
      {section.items.map((item) => row(item, inner))}
    </div>
  ));

  return (
    <div ref={both} className="cl-menus" data-side={side} data-place={place} onFocus={(e) => { inside.current = second.current?.contains(e.target) ? "second" : "first"; }}>
      <div ref={menu} className="cl-menu" role="menu" aria-label={label} onKeyDown={(e) => move(e, menu.current, false)}>
        {find && field(find, true)}
        {list(sections, false)}
        {note && <p className="cl-menu__note">{note}</p>}
      </div>
      {opened?.submenu && (
        <div ref={second} className="cl-menu" data-second="" data-foot={opened.submenu.foot !== undefined || undefined} role="menu" aria-label={opened.submenu.label} onKeyDown={(e) => move(e, second.current, true)}>
          {opened.submenu.find && field(opened.submenu.find, false)}
          {opened.submenu.intro && <p className="cl-menu__intro">{opened.submenu.intro}</p>}
          {opened.submenu.foot === undefined ? list(opened.submenu.sections, true) : (
            <>
              <div className="cl-menu__scroll">{list(opened.submenu.sections, true)}</div>
              <div className="cl-menu__section" role="group">{opened.submenu.foot.map((item) => row(item, true))}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
