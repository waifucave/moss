// The panel host's props contract: plain data and callbacks the host routes back (spec §5.5).
import type { ReactNode } from "react";

/** The kind of session the tab shows (lane B's `SessionKind`). A coding session works in a folder on one computer, so
 *  it has every panel: its column, the terminal, the changes, the files and the browser. A bot's tab has a slim column
 *  (its agents and tasks, context and outputs) and the browser, and nothing that works on a folder. */
export type SessionKind = "bot" | "side-thread" | "agent" | "coding";

/** The panels the default plugins are (each fills `panel`, keyed by these). A third-party plugin may
 *  fill any of them instead, or add its own key. */
export type PanelViewId = "session" | "terminal" | "diff" | "browser" | "files" | "side-chat" | "outputs" | "tasks" | "agent" | "members" | "project";

/** A panel a plugin adds (a `panel` entry whose key isn't a stock panel's): its id in the window is `<plugin id>#<key>`. */
export interface OwnPanel {
  id: string;
  title: string;
  /** The plugin that adds it, and the name its bar button carries when it adds several. */
  pluginId: string;
  pluginName: string;
  /** The plugin's icon, when the shell can draw it; else the stock glyph. */
  icon?: string;
  /** Under "More" in a long list of panels (its entry's `order` doesn't put it beside the app's own). */
  later?: boolean;
}

export interface PanelTogglesProps {
  /** The tab's kind: it decides which shortcuts are offered at all. */
  kind: SessionKind;
  /** The shortcuts offered, in the order they show (a kind's own, of those something fills). */
  shortcuts: readonly PanelViewId[];
  /** Whether the panel shows at all, and the one button that toggles it. While it is closed the bar draws the shortcuts; open, the panel's row does. */
  shown: boolean;
  /** A shortcut only opens or fronts its tab. */
  onShortcut: (id: PanelViewId) => void;
  onPanel: () => void;
  /** The session's agent put something in the panel the person hasn't seen: the panel's button wears a sign. */
  news?: boolean;
  /** The session column beside the conversation (not a panel, so not a tab): its own button, when this kind of session has one. */
  column?: { open: boolean; onToggle: () => void };
  /** Some panel has not said yet whether anything fills it (a switch to a session, a plugin still loading): the buttons still to come keep their room, so the ones drawn never move. */
  loading?: boolean;
  /** What the buttons belong to (the session tab): the room held for a button that never came is kept until this changes, so nothing moves when the last answer lands. */
  roomKey?: string;
  /** A chat's bar: without the terminal and the changes. */
  quiet?: boolean;
}

/** One view the panel holds: a tab. Its header row is the view's own (a terminal's list, the changes' base), drawn only when
 *  the view brings one; its contents. */
export interface PanelView {
  /** The tab's id (the kind for a kind with one tab). */
  id: string;
  title: string;
  /** Its contents, or a function of its header row (a view that draws its own head portals it there, inside
   *  `.cl-panel__head-own`; absent, the row stays hidden) and of whether the tab is the one in front (of two showing the
   *  same live thing, a browser tab, only the one in front shows it live: the controller's R8). Absent: no installed plugin
   *  fills the key, and the host says so in its place. */
  content?: ReactNode | ((header: HTMLElement | null, usedLast: boolean) => ReactNode);
  /** The tab kinds the view belongs in: its plugin's manifest says so, once lane B's catalog has the field
   *  (`sessions`). Absent: any. The terminal, the changes and the files are code-only whatever it says. */
  sessions?: readonly SessionKind[];
  /** Drawn only while in front: a tab whose contents hold a native view that two tabs must not share (a browser page). Any
   *  other tab stays drawn, hidden, so what it holds (a terminal, unsaved work) is not lost on a switch. */
  onlyFront?: boolean;
  /** The ids of the tabs this one view serves, when it serves several (the browser's pages share one view); it is in front when any is. Absent: its own id. */
  covers?: readonly string[];
}

export interface PanelHostProps {
  hidden?: boolean;
  /** The tab's kind: a view that doesn't belong in it is never drawn. */
  kind: SessionKind;
  /** The open tabs' views, in the row's order. */
  views: readonly PanelView[];
  /** The tab in front; `null`: the options page. */
  front: string | null;
  /** The row of tabs, drawn at the top of the panel area (`PanelTabRow`), and the options page. */
  row: ReactNode;
  options: ReactNode;
  /** Look for a plugin that fills an empty panel (the plugin manager). */
  onFindPlugin?: (id: string) => void;
}
