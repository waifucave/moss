// The window's shell as the part that fills `app.root`: the shell (Shell.tsx) with what the window's main process tells
// the part in that spot, whichever plugin's it is (F2b: no plugin id decides it, and nothing of this is the app's own
// code): the app's commands (Settings from ⌘, or the menu, a bot's tab or a session from a notification or `app.show`),
// a window act a bot's own plugin asked for through `shell.*` (`shell-act`: main checked the capability, whose tab shows
// and the user's press), which chrome parts a bot's plugin provides (`shell-provides`), the window's material behind
// its sidebar, and its title areas that move it. A command goes to its place as a press in the window would.
import { useState } from "react";
import { useKeptHere, useLayerMessage, useMountContext, useSessionWindows, useShellReport, useWindowDrag } from "@waifucave/moss-plugin-sdk/ui";
import type { EntryProps } from "@waifucave/moss-plugin-sdk";
import { Held } from "./held";
import { keptShell } from "./kept-window";
import type { ScreenShown } from "./Shell";
import { Shell, type AskedPanel, type ShellProps, type ShellRoute } from "./Shell";
import { windowUp } from "./window-up";

/** The panel's tab the app names with a session: a page of its browser, or another environment's screen (the small window's way back). */
function askedPanel(args: Readonly<Record<string, string>>): AskedPanel | undefined {
  if (args.panel === "browser" && args.page !== undefined) return { view: "browser", page: args.page };
  if (args.panel !== "screen" || args.computer === undefined) return undefined;
  try { return { view: "screen", screen: { computer: args.computer, display: JSON.parse(args.display ?? "") as ScreenShown["display"] } }; } catch { return { view: "screen" }; }
}

export function WindowShell({ props, tokens, entry }: EntryProps<ShellProps>) {
  const ctx = useMountContext();
  // The window's title areas move it: the CSS region is ignored inside a frame (see `useWindowDrag`).
  useWindowDrag();
  const [provides, setProvides] = useState({ sidebar: false, drag: false });
  const [act, setAct] = useState<ShellProps["act"]>(undefined);
  const [tabKey, setTabKey] = useState<ShellProps["tabKey"]>(undefined);
  const [project, setProject] = useState<{ model?: string; effort?: string }>();
  const [escape, setEscape] = useState(0);
  const [held] = useState(() => new Held());
  const [asked, setAsked] = useState<ShellProps["asked"]>(undefined);
  const here = useKeptHere();
  const go = (route: ShellRoute, panel?: AskedPanel) => setAsked((a) => ({ n: (a?.n ?? 0) + 1, route, ...(panel !== undefined ? { panel } : {}) }));
  useLayerMessage((m) => {
    if (m.type === "shell-act") setAct((a) => ({ n: (a?.n ?? 0) + 1, act: m.act }));
    if (m.type === "shell-provides") setProvides((p) => (p.sidebar === m.sidebar && p.drag === m.drag ? p : { sidebar: m.sidebar, drag: m.drag }));
    if (m.type !== "command") return;
    // A read first sends everything still batched in this document, then asks main for its current state.
    if (m.name === "keep-before-quit") { here.read(); return; }
    if (m.name === "setup-model") { setProject({ model: m.args?.model, effort: m.args?.effort }); return; }
    const args = m.args ?? {};
    // The app's tab chords (new, close, next, previous), asked of the shell, which acts on the row the focus is in.
    if (m.name === "tab-key" && (args.chord === "new" || args.chord === "close" || args.chord === "next" || args.chord === "prev")) {
      const chord = args.chord;
      setTabKey((k) => ({ n: (k?.n ?? 0) + 1, chord, ...(args.where === "panel" ? { where: "panel" as const } : {}) }));
      return;
    }
    // Escape pressed in a browser page of the panel (its keys never reach this document): the shell may put the split back.
    if (m.name === "panel-escape") { setEscape((n) => n + 1); return; }
    // (No state: a press draws nothing anew.)
    if (m.name === "panel-held") { held.set(args.held === "yes"); return; }
    if (m.name === "open-settings") {
      go({ route: "settings", params: { ...(args.section !== undefined ? { section: args.section } : {}), ...(args.item !== undefined ? { item: args.item } : {}) } });
    }
    if (m.name === "open-bot" && args.bot !== undefined) go({ route: "bot", params: { bot: args.bot } });
    // (Its key leaves a window over the page, and what is typed in it, alone. Things handed to a new session are the person's own asking.)
    if (m.name === "open-new-session" && (args.handed !== undefined || !windowUp())) go({ route: "new", params: args.handed !== undefined ? { handed: args.handed } : {} });
    if (m.name === "open-session" && args.session !== undefined) {
      // A bot's main conversation is its tab; any other session is an agent's or a coding session's.
      const main = /^([a-z0-9-]+):main$/.exec(args.session);
      go(main !== null ? { route: "bot", params: { bot: main[1]! } } : { route: "agent", params: { session: args.session } }, askedPanel(args));
    }
  });
  const report = useShellReport();
  // Sessions in windows of their own: which are (the app says), and the asks about them. A session window's own session is the
  // `session` prop the app gives `app.root` in that window.
  const windows = useSessionWindows();
  // What the window had open when it was last closed, there from its first frame.
  const [kept] = useState(() => keptShell(here.read().window));
  const shell: ShellProps = { ...props, ...(project ? { firstChoice: project, clearFirstChoice: () => setProject(undefined) } : {}), ...(kept === undefined ? {} : { kept }), onKeep: here.window, elsewhere: windows.elsewhere, notices: windows.notices, noticesNew: windows.noticesNew, ownCards: windows.own, ...(windows.placed !== undefined ? { placedCards: windows.placed } : {}), floating: windows.floating, ...(windows.small ? { small: true } : {}), ...(windows.waiting !== undefined ? { waiting: windows.waiting } : {}), onWindow: windows.ask, ...(escape > 0 ? { panelEscape: escape } : {}), held, report, provides, translucent: ctx.material !== "none", ...(ctx.opaque === true ? { opaque: true } : {}), ...(ctx.textFactor !== undefined ? { textFactor: ctx.textFactor } : {}), ...(asked !== undefined ? { asked } : {}), ...(act !== undefined ? { act } : {}), ...(tabKey !== undefined ? { tabKey } : {}) };
  return <Shell props={shell} tokens={tokens} entry={entry} />;
}
