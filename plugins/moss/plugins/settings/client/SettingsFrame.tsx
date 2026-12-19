// The settings window's frame, shared by every dialog drawn as Settings is (MOSS Code's and MOSS's Settings, a bot's own panel in
// MOSS): the header with its title and close button, the list of tabs on the left (each an icon and a name, groups split by a thin
// line) and the chosen tab's page on the right. The list is a tablist: the arrow keys (and Home, End) move to the next tab and open it.
import { useId, useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { IconClose } from "./icons";

/** One tab in the list: its id (the page it opens), its name and icon; `groupEnd` draws the thin line under it. */
export interface SettingsTab {
  id: string;
  title: string;
  icon: ReactNode;
  groupEnd?: boolean;
}

type DataAttrs = { [k: `data-${string}`]: string | boolean | undefined };

/** The list of tabs. Only the open tab is in the Tab order (or the first, while a search hides the open one); the arrow keys
 *  move between the tabs and open the one they reach, as the pointer's press does. */
export function SettingsTabs({ tabs, current, onPick, label, panelId, idOf }: { tabs: readonly SettingsTab[]; current: string; onPick: (id: string) => void; label: string; panelId: string; idOf: (id: string) => string }) {
  const list = useRef<HTMLUListElement>(null);
  const focusable = tabs.some((t) => t.id === current) ? current : tabs[0]?.id;
  const move = (e: KeyboardEvent<HTMLUListElement>): void => {
    const all = [...(list.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (all.length === 0 || at < 0) return;
    const to = e.key === "ArrowDown" || e.key === "ArrowRight" ? (at + 1) % all.length
      : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (at - 1 + all.length) % all.length
      : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const tab = all[to]!;
    tab.focus();
    const id = tab.dataset.section;
    if (id !== undefined && id !== current) onPick(id);
  };
  return (
    <ul className="cl-settings__sections" role="tablist" aria-orientation="vertical" aria-label={label} ref={list} onKeyDown={move}>
      {tabs.map((t) => (
        <li key={t.id} role="presentation" data-group-end={t.groupEnd || undefined}>
          <button
            type="button" role="tab" id={idOf(t.id)} className="cl-settings__section" data-section={t.id}
            aria-selected={t.id === current} aria-current={t.id === current ? "page" : undefined} aria-controls={panelId} tabIndex={t.id === focusable ? 0 : -1}
            onClick={() => onPick(t.id)}
          >
            {t.icon}
            <span>{t.title}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface SettingsFrameProps {
  /** The dialog's title, in its header. */
  title: string;
  closeLabel: string;
  onClose: () => void;
  /** The dialog's classes (default: the settings window's). */
  className?: string;
  root?: HTMLAttributes<HTMLDivElement> & DataAttrs;
  rootRef?: Ref<HTMLDivElement>;
  close?: DataAttrs;
  /** Drawn under the header, over both columns (the cards a host shows there). */
  above?: ReactNode;
  /** Drawn in the list's column above the tabs (Settings' search box). */
  navTop?: ReactNode;
  /** The list's name for assistive tech. */
  navLabel: string;
  tabs: readonly SettingsTab[];
  current: string;
  onPick: (id: string) => void;
  /** In the list's column when no tab is listed (a search that matches nothing). */
  empty?: ReactNode;
  /** The open page's title (its words, and a question mark beside them), and its name for assistive tech. */
  pageTitle: ReactNode;
  pageLabel: string;
  pageRef?: Ref<HTMLElement>;
  children: ReactNode;
}

export function SettingsFrame(props: SettingsFrameProps) {
  const titleId = useId();
  const base = useId();
  const panelId = `${base}-page`;
  const idOf = (id: string): string => `${base}-tab-${id}`;
  return (
    <div
      {...props.root}
      ref={props.rootRef}
      className={props.className ?? "cl-settings"}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        props.root?.onKeyDown?.(e);
        if (e.key === "Escape") {
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <header className="cl-settings__head">
        <h2 className="cl-settings__title" id={titleId}>
          {props.title}
        </h2>
        <button type="button" className="cl-settings__close" aria-label={props.closeLabel} onClick={props.onClose} {...props.close}>
          <IconClose />
        </button>
      </header>
      {props.above}
      <div className="cl-settings__body">
        <nav className="cl-settings__nav" aria-label={props.navLabel}>
          {props.navTop}
          <SettingsTabs tabs={props.tabs} current={props.current} onPick={props.onPick} label={props.navLabel} panelId={panelId} idOf={idOf} />
          {props.tabs.length === 0 ? props.empty : null}
        </nav>
        <section className="cl-settings__page" role="tabpanel" id={panelId} aria-label={props.pageLabel} ref={props.pageRef}>
          <h3 className="cl-settings__page-title">{props.pageTitle}</h3>
          {props.children}
        </section>
      </div>
    </div>
  );
}
