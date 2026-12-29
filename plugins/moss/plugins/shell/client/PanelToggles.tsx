// The panel's buttons at the end of the window's title bar: four shortcuts (Terminal, Changes, Files, Browser) and one panel
// button that shows the whole panel. While the panel is open that button stands at the end of the panel's own row instead (PanelTabRow),
// at the same place in the window, so a second press there hides it again. A shortcut only opens its panel as a tab or fronts the tab it has, and is pressed
// while its tab is in front; every other panel is opened from the options page. Which ones show depends on the session the tab
// shows (lane B's `SessionKind`): a coding session has its column, the terminal, the changes, the browser and the
// files; a bot's tab has its slim column and the browser; an agent's has its column and the browser. The terminal,
// the changes and the files work on a coding session's folder, so no other tab offers them, whatever the host asks.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useRef, type ReactNode } from "react";
import { IconAgent, IconDiff, IconFolder, IconGlobe, IconLibrary, IconPanel, IconSession, IconSideChat, IconTasks, IconTerminal } from "./icons";
import { S } from "./strings";
import type { PanelTogglesProps, PanelView, PanelViewId, SessionKind } from "./panel-types";

/** The views each kind of tab offers, in the order their toggles show. */
export const VIEWS_BY_KIND: Readonly<Record<SessionKind, readonly PanelViewId[]>> = {
  // In the order the panel's start page and its + list them (the owner's pictures 108 and 109).
  coding: ["session", "members", "project", "diff", "browser", "files", "terminal", "side-chat", "outputs", "tasks"],
  bot: ["session", "browser"],
  agent: ["session", "browser"],
  "side-thread": ["browser"],
};

/** A coding session's views (every default panel). */
export const PANEL_VIEWS: readonly PanelViewId[] = VIEWS_BY_KIND.coding;

/** The panels that work on a coding session's folder: never anywhere else (`when.session: "coding"`). */
export const CODE_ONLY: readonly string[] = ["terminal", "diff", "files", "result", "side-chat", "outputs", "tasks", "members", "project"];

/** Whether a view may show in this kind of tab. A code-only panel shows only in a coding session, even if a plugin
 *  says otherwise; otherwise the view's own `sessions` (its entry's `when.session`) decide, and absent, it may. */
export function belongsIn(view: Pick<PanelView, "id" | "sessions">, kind: SessionKind): boolean {
  if (kind !== "coding" && CODE_ONLY.includes(view.id)) return false;
  return view.sessions === undefined || view.sessions.includes(kind);
}

export const VIEW_ICONS: Record<PanelViewId, () => ReactNode> = {
  session: IconSession,
  terminal: IconTerminal,
  diff: IconDiff,
  browser: IconGlobe,
  files: IconFolder,
  "side-chat": IconSideChat,
  outputs: IconLibrary,
  tasks: IconTasks,
  agent: IconAgent,
  members: () => <MossIcon name="chats" size={16} />,
  project: () => <MossIcon name="book" size={16} />,
};

/** One panel toggle: its glyph, whether its view is open, and the app's own press. The bar draws them in a row; a bot's layout
 *  may place any one of them (`chrome.action`, keyed `session` or `browser`). */
export function PanelToggleButton({ id, kind, open, onToggle }: { id: PanelViewId; kind: SessionKind; open: readonly string[]; onToggle: (id: PanelViewId) => void }) {
  const Icon = VIEW_ICONS[id];
  const pressed = open.includes(id);
  const label = id === "session" && kind === "bot" ? S.botColumn : S.views[id] ?? id;
  return (
    <button type="button" className="cl-panel-toggle" aria-pressed={pressed} aria-label={label} title={S.toggle(label, pressed)} onClick={() => onToggle(id)}>
      <Icon />
    </button>
  );
}

/** One shortcut's button: its glyph, whether its tab is in front, and a press that only opens or fronts it. The bar draws them only
 *  while the panel is closed. */
export function ShortcutButton({ id, pressed, onPress }: { id: PanelViewId; pressed: boolean; onPress: (id: PanelViewId) => void }) {
  const Icon = VIEW_ICONS[id];
  const label = S.views[id] ?? id;
  return (
    <button type="button" className="cl-panel-toggle" data-shortcut={id} aria-pressed={pressed} aria-label={label} title={S.open(label)} onClick={() => onPress(id)}>
      <Icon />
    </button>
  );
}

/** The shortcuts a kind offers, of those something fills, in the bar's order. */
export const offeredShortcuts = (kind: SessionKind, shortcuts: readonly PanelViewId[]): PanelViewId[] => SHORTCUTS.filter((id) => VIEWS_BY_KIND[kind].includes(id) && shortcuts.includes(id));

/** A button's room, held while its panel has not said yet whether anything fills it. */
const Slot = ({ what }: { what: string }) => <span className="cl-panel-toggle cl-panel-toggle--slot" data-slot={what} aria-hidden="true" />;

/** The one sign that shows and hides the side panel: at the bar's end while the panel is closed, at the end of the panel's row while it is open. */
export function PanelButton({ shown, news = false, onPress }: { shown: boolean; news?: boolean; onPress: () => void }) {
  return (
    <button type="button" className="cl-panel-toggle" data-panel-button="" aria-pressed={shown} aria-label={S.panel} title={news ? S.panelNews : S.panelButton(shown)} {...(news ? { "data-news": "", "aria-description": S.panelNews } : {})} onClick={onPress}>
      <IconPanel />
      {news && <span className="cl-panel-toggle__news" aria-hidden="true" />}
    </button>
  );
}

export function PanelToggles({ kind, shortcuts, shown, onShortcut, onPanel, column, loading = false, roomKey = "", quiet = false, news = false }: PanelTogglesProps) {
  const have = offeredShortcuts(kind, shortcuts);
  const bar = SHORTCUTS.filter((id) => VIEWS_BY_KIND[kind].includes(id) && !(quiet && NOT_FOR_CHATS.includes(id)));
  // The room held while loading stays held for a button that never comes, until the session changes: a gap closing later would move every button to its right.
  const held = useRef<{ key: string; ids: Set<string> }>({ key: roomKey, ids: new Set() });
  if (held.current.key !== roomKey) held.current = { key: roomKey, ids: new Set() };
  if (loading) for (const id of SHORTCUTS) if (!have.includes(id)) held.current.ids.add(id);
  if (loading && column === undefined) held.current.ids.add("session");
  return (
    <div className="cl-panel-toggles" data-kind={kind}>
      {/* A button that arrives late takes the room held for it, in its own place: nothing drawn moves under the pointer. */}
      {column !== undefined ? <PanelToggleButton id="session" kind={kind} open={column.open ? ["session"] : []} onToggle={column.onToggle} /> : (loading || held.current.ids.has("session")) && VIEWS_BY_KIND[kind].includes("session") ? <Slot what="session" /> : null}
      {/* With the panel closed the shortcuts show in full; open, they are not drawn (the panel's + offers every tab type). */}
      {!shown && bar.map((id) => (have.includes(id) ? <ShortcutButton key={id} id={id} pressed={false} onPress={onShortcut} /> : loading || held.current.ids.has(id) ? <Slot key={id} what={id} /> : null))}
      {!shown && <PanelButton shown={false} news={news} onPress={onPanel} />}
    </div>
  );
}

/** The shortcuts a chat's bar leaves out: the panel's + still has them. */
export const NOT_FOR_CHATS: readonly PanelViewId[] = ["terminal", "diff"];

/** The bar's four shortcuts, in their order: each only opens its panel as a tab, or brings the tab it has to the front. */
export const SHORTCUTS: readonly PanelViewId[] = ["terminal", "diff", "files", "browser"];
