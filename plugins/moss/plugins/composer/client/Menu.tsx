// The composer's menu: rows of one line (a title, a quiet word or a key at its end), some with a second menu beside it. It opens in the
// flow above the box, never over the conversation, where a sealed card's buttons sit (review item 1).
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { IconCheck, IconChevronRight } from "./icons";
import { S } from "./strings";

export interface MenuItem {
  id: string;
  label: string;
  /** A quiet line under the title. */
  detail?: string;
  /** A short tag after the label ("Asked for"). */
  tag?: string;
  /** The tag is about something that waits for the person, not a plain fact. */
  tagWaits?: boolean;
  icon?: ReactNode;
  /** The value now in force, at the row's end ("High"). */
  value?: string;
  checked?: boolean;
  onPick?: () => void;
  /** A button of the menu, not one of its choices. */
  action?: boolean;
  /** An action after which the menu stays. */
  stays?: boolean;
  /** The menu this row opens beside it. */
  submenu?: SubMenu;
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
  /** A field that narrows the choices. */
  find?: { value: string; onChange: (value: string) => void };
}

const ITEMS = '[role="menuitemradio"], [role="menuitem"]';

/** Arrow keys, Home, End and Tab move through it; Escape or a pick closes it and hands focus back to the pill that opened it. A row with
 *  a menu of its own opens it on a press, a hover or the right arrow; the left arrow or Escape goes back to that row. `keys`: the first
 *  nine choices take the number keys, shown at their ends. */
export function Menu({ label, side, sections, note, keys = false, opener, onClose }: {
  label: string;
  /** Which edge of the composer the menu lines up with: its pill's. */
  side: "start" | "end";
  sections: MenuSection[];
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
    (menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLElement>(ITEMS))?.focus();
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

  const flat = sections.flatMap((s) => s.items);
  const choices = flat.filter((i) => !i.action && i.submenu === undefined);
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
    item.onPick?.();
    if (!item.stays) close(true);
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
    } else if (e.key === "ArrowRight" && !inner) {
      const item = flat.find((i) => i.id === (document.activeElement as HTMLElement | null)?.dataset.menuItem);
      if (item?.submenu !== undefined) {
        e.preventDefault();
        enter(item);
      }
      return;
    } else if (e.key === "Tab") {
      close(false);
      return;
    } else if (keys && !inner && /^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const item = choices[Number(e.key) - 1];
      if (item !== undefined) {
        e.preventDefault();
        pick(item);
      }
      return;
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
        role={item.action || item.submenu ? "menuitem" : "menuitemradio"}
        aria-checked={item.action || item.submenu ? undefined : item.checked === true}
        aria-haspopup={item.submenu ? "menu" : undefined}
        aria-expanded={item.submenu ? openId === item.id : undefined}
        aria-keyshortcuts={key > 0 && key < 10 ? String(key) : undefined}
        data-menu-item={item.id}
        tabIndex={-1}
        className="cl-composer__menu-item"
        onMouseEnter={inner ? undefined : () => setOpenId(item.submenu ? item.id : undefined)}
        onClick={() => (item.submenu ? enter(item) : pick(item))}
      >
        {item.icon && <span className="cl-composer__menu-icon">{item.icon}</span>}
        <span className="cl-composer__menu-words">
          <span className="cl-composer__menu-line">
            <span className="cl-composer__menu-label">{item.label}</span>
            {item.tag && <span className="cl-composer__menu-tag" data-waits={item.tagWaits || undefined}>{item.tag}</span>}
          </span>
          {item.detail && <span className="cl-composer__menu-detail">{item.detail}</span>}
        </span>
        {item.value && <span className="cl-composer__menu-value">{item.value}</span>}
        <span className="cl-composer__menu-end" aria-hidden="true">{item.submenu ? <IconChevronRight /> : item.checked ? <IconCheck /> : key > 0 && key < 10 ? key : null}</span>
      </button>
    );
  };
  const list = (of: MenuSection[], inner: boolean) => of.map((section, i) => (
    <div key={section.title ?? i} className="cl-composer__menu-section" role="group" aria-label={section.title}>
      {section.title && <div className="cl-composer__menu-title">{section.title}</div>}
      {section.items.map((item) => row(item, inner))}
    </div>
  ));

  return (
    <div ref={both} className="cl-composer__menus" data-side={side}>
      <div ref={menu} className="cl-composer__menu" role="menu" aria-label={label} onKeyDown={(e) => move(e, menu.current, false)}>
        {list(sections, false)}
        {note && <p className="cl-composer__menu-note">{note}</p>}
      </div>
      {opened?.submenu && (
        <div ref={second} className="cl-composer__menu" data-second="" role="menu" aria-label={opened.submenu.label} onKeyDown={(e) => move(e, second.current, true)}>
          {opened.submenu.find && (
            <input
              type="text" className="cl-composer__menu-find" value={opened.submenu.find.value} placeholder={S.findModel} aria-label={S.findModel} spellCheck={false}
              onChange={(e) => opened.submenu!.find!.onChange(e.target.value)}
            />
          )}
          {opened.submenu.intro && <p className="cl-composer__menu-intro">{opened.submenu.intro}</p>}
          {list(opened.submenu.sections, true)}
        </div>
      )}
    </div>
  );
}
