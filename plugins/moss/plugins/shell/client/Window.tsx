// The window frame (it fills `app.root` and holds the shell's spots `sidebar`, `main` and `panel`, spec
// §5.5): the sidebar on the window's material, the main column (a translucent title bar with the open tab's
// name and the panel toggles, over the bot's or session's view, with the session column beside it), the
// right-hand panel when one is open, and a layer for dialogs. What fills the spots comes in as nodes.
//
// A bot's tab dresses only what Bots offers it (§5.5, "Whoever owns a plug sets the rules"): the bar and the right panels
// (its skin and shape). The sidebar is the app's own and is drawn the same on every tab, whatever the bot's theme says.
//
// Sealed cards (§5.5) count a click only while nothing covers them:
// - **Dialogs.** While any card this window will draw is waiting, no dialog opens (the bar says why). A dialog
//   already open when a card comes stays open, on the same page: that includes a card raised from the dialog
//   itself (pairing a device, removing one, a level change), which is never drawn under it. What waits in a conversation
//   meanwhile is said by one line over the dialog; a press on it leads there, and the dialog steps aside (`dialogAside`:
//   not drawn, all of it kept) until that is answered.
// - **The title bar.** It is translucent, and the conversation scrolls under it. The bot tab tells the
//   conversation how tall the bar is (`--cl-inset-top`), so its content starts below the bar and a card it
//   brings into view stops below it.
//
// While the session column shows, the frame also tells the bot tab how far right to move its reading
// column and composer (`--cl-axis-shift`): toward the main column's middle, as far as the column leaves
// room.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { markKeyMoves } from "./key-moves";
import { conversationChrome, ConversationEdge, UltraThinMaterial, useConversationDock, useOverWaits } from "@waifucave/moss-plugin-sdk/ui";
import { ChromeActionRow, ChromeContext, SidebarButton, type ChromeApi, type ChromePartId } from "./chrome";
import { IconChevronDown, IconPlaceBack, IconPlaceForward, IconSidebar } from "./icons";
import { usePanelResize } from "./PanelResize";
import { markScrolling } from "./scrolling";
import { SearchLayer } from "./SearchLayer";
import { useSidebarResize } from "./SidebarResize";
import { S } from "./strings";

/** The shell tokens of one bot, from the tokens the main process hands the shell (`shell.<bot>.<name>`): the groups it
 *  sets, whole, as a plain map (`bar`, `bar.text`, `accent`…); `undefined` when it sets none. */
export function skinOf(tokens: Readonly<Record<string, string | number>>, bot: string): Record<string, string> | undefined {
  const prefix = `shell.${bot.replace(/\//g, "--")}.`;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(tokens)) if (name.startsWith(prefix) && typeof value === "string") out[name.slice(prefix.length)] = value;
  return Object.keys(out).length > 0 ? out : undefined;
}

const SKIN_VARS: Record<string, string> = {
  "bar.text": "--cl-skin-bar-text",
  "bar.rule": "--cl-skin-bar-rule",
  accent: "--cl-skin-accent",
};

/** The groups a skin holds, as the attribute the stylesheet keys on (`bar accent`). */
const groupsOf = (skin: Record<string, string> | undefined): string | undefined => {
  if (!skin) return undefined;
  const g = ["bar", "accent"].filter((n) => skin[n] !== undefined);
  return g.length > 0 ? g.join(" ") : undefined;
};

/** The shape the bot's theme `shell` tokens give the chrome (`SHELL_SHAPE`: the bar and the panels), as the window draws it:
 *  data attributes the stylesheet keys on and the lengths it uses. Every value was checked by the main process; one that is
 *  missing is the standard. */
export interface ChromeShape {
  bar: "standard" | "none" | "float";
  panel: "column" | "drawer" | "float" | "sheet";
  vars: Record<string, string>;
}

const pick = <T extends string>(v: string | undefined, choices: readonly T[], fallback: T): T => (choices as readonly string[]).includes(v ?? "") ? (v as T) : fallback;

/** The shape in a skin (`skinOf`): `standard` everywhere when the bot says nothing, so a tab with no `shell` shape looks as it always did. */
export function shapeOf(skin: Record<string, string> | undefined): ChromeShape {
  const vars: Record<string, string> = {};
  const len = (name: string, prop: string) => { const v = skin?.[name]; if (v !== undefined && /^\d{1,3}$/.test(v)) vars[prop] = `${v}px`; };
  len("bar.height", "--cl-shape-bar-height");
  len("bar.inset", "--cl-shape-bar-inset");
  len("bar.radius", "--cl-shape-bar-radius");
  len("panel.width", "--cl-shape-panel-width");
  len("panel.radius", "--cl-shape-panel-radius");
  return {
    bar: pick(skin?.["bar.mode"], ["standard", "none", "float"] as const, "standard"),
    panel: pick(skin?.["panel.mode"], ["column", "drawer", "float", "sheet"] as const, "column"),
    vars,
  };
}

/** A paint layer under a chrome surface. A new skin fades in over the one leaving (which fades out), so a switch is a
 *  cross-fade and the stock colours never show between two skins; with reduced motion the swap is instant (the CSS). */
function SkinPaint({ id, paint }: { id: string; paint: string | undefined }) {
  const [layers, setLayers] = useState<{ key: number; paint: string; out: boolean }[]>(() => (paint ? [{ key: 0, paint, out: false }] : []));
  const last = useRef<string | undefined>(paint);
  const next = useRef(1);
  useEffect(() => {
    if (last.current === paint) return;
    last.current = paint;
    setLayers((prev) => [...prev.map((l) => ({ ...l, out: true })), ...(paint ? [{ key: next.current++, paint, out: false }] : [])]);
    const t = setTimeout(() => setLayers((prev) => prev.filter((l) => !l.out)), 320);
    return () => clearTimeout(t);
  }, [paint]);
  return (
    <div className="cl-skin-paint" data-for={id} aria-hidden="true">
      {layers.map((l) => (
        <div key={l.key} className="cl-skin-paint__layer" data-out={l.out || undefined} style={{ background: l.paint }} />
      ))}
    </div>
  );
}

export interface WindowProps {
  /** The active bot's shell skin (`skinOf`): the title bar and the accent (on the bar and the right panels) in the bot's palette. */
  skin?: Record<string, string>;
  /** The `sidebar` spot. */
  sidebar: ReactNode;
  /** The sidebar is hidden: the window draws no sidebar at all (no strip), the content takes the whole width, and a button in the
   *  bar, after the window's own controls, shows it again (`onShowSidebar`). The spot stays mounted, unseen, so what it keeps
   *  (its list, its place, what it is watching) is there when it comes back. */
  sidebarHidden?: boolean;
  onShowSidebar?: () => void;
  /** The window is small in a corner: one line at the top, the conversation and its box. The panel and the column beside it stay, unseen. */
  small?: boolean;
  /** The places before and after the one shown: two buttons after the sidebar's, here while the sidebar is hidden (it has them at its own top).
   *  Without them there are none; one with nowhere to go is grey. */
  places?: { back?: () => void; forward?: () => void };
  /** The search window, over everything else. `cards`: something sealed waits in the window, so the search lies over none of it. */
  search?: { content: (beside: boolean) => ReactNode; cards: boolean; onClose: () => void };
  /** Something the sidebar would be telling the person waits (a session that needs an answer): a small neutral mark on the show button. */
  sidebarNotice?: boolean;
  /** The engine has notices for the person: the app draws their bell in the first row, and the bar leaves it room. */
  notices?: boolean;
  /** That bell drawn by the shell, while the app's own is away. */
  bell?: ReactNode;
  /** The open tab's name: a bot's, an agent's or a session's. */
  title: string;
  /** Opens the tab's menu (rename, fork, archive…) when the host has one. */
  onTitleMenu?: () => void;
  /** The strip of open sessions (`SessionTabs`): it takes the title's place at the bar's start, and a page's own line follows it. */
  tabs?: ReactNode;
  /** Right after the tabs, and before the panel toggles: what belongs to the session shown (a project's menu; its tools). */
  afterTabs?: ReactNode;
  barTools?: ReactNode;
  /** The conversation is the wide side of the split, the panel the narrow one. */
  wideConversation?: boolean;
  /** The panel toggles, at the title bar's end. */
  toggles?: ReactNode;
  /** The `main` spot: the bot tab (conversation and composer), a settings page, or an app. */
  children: ReactNode;
  /** The column beside the conversation: a code session's (where it runs, context, outputs, changes) or a
   *  bot's slim one (agents and tasks, context, outputs). */
  side?: ReactNode;
  /** The `panel` spot, when a panel is open. */
  panel?: ReactNode;
  /** The panel takes the whole area right of the sidebar and the conversation is hidden, kept as it was (its place, draft and
   *  running turn stay): only in the standard column, so a drawer or a layout's own panels ignore it, and the caller turns it
   *  off while a card waits (the conversation holds the sealed card, and a hidden frame cannot be pressed). */
  panelFull?: boolean;
  /** The shape the bot's theme gives the chrome (`shapeOf`); the standard when absent. */
  shape?: ChromeShape;
  /** What the chrome's parts need (`chrome.tsx`): the window adds where the panels show and which parts a layout placed. */
  chrome?: Omit<ChromeApi, "place" | "panels">;
  /** The bar's content, given the standard one as `stock` (the shell passes a bot-scoped `bar` spot whose fallback it is): a bot's own plugin may fill it. */
  barFill?: (stock: ReactNode) => ReactNode;
  /** The handles the bot's own plugin says its controls offer (`shell.provide`): the sidebar's toggle and a drag region. With no bar, the window adds
   *  a minimal one for each nothing offers. Neither ever drops the window's sidebar. */
  provides?: { sidebar: boolean; drag: boolean };
  /** Told the sidebar's drawn width (its rule included, whole CSS pixels) when the window first lays it out and whenever it
   *  changes (a fold, a sidebar plugin's own width): the shell says it in `shell.state`, where a tab learns where it starts. */
  onSidebarWidth?: (px: number) => void;
  /** A page's own line and controls on the bar (the `page.bar` spot, filled by the plugin whose page `main` shows), in
   *  place of the title; the window's own controls (the toggles) stay. The page then runs up under the bar. */
  pageBar?: ReactNode;
  /** The page has no line under the bar: the bar and the page are one ground (the page a session is started from). */
  plainBar?: boolean;
  /** Told the bar's drawn height (whole CSS pixels) when the window first lays it out and whenever it changes. */
  onBarHeight?: (px: number) => void;
  /** How far the window's own controls reach (window coordinates, `shell.state`'s `safeArea`): a layout's CSS reads it as
   *  `--cl-safe-left` / `--cl-safe-top`. The macOS traffic lights by default. */
  safeArea?: { left: number; top: number };
  /** What the window's own buttons take at the other end (Windows and Linux), where the bar's last controls would stand. */
  controlsEnd?: number;
  /** A dialog over the window: settings, the language chooser. */
  dialog?: ReactNode;
  /** The dialog stands aside while the person looks at what waited under it. */
  dialogAside?: boolean;
  /** Any card (an approval or a question) this window will draw is waiting: the shown session's, an agent's
   *  in the panel, or one raised from a dialog (Settings asking for a level change or to remove a device).
   *  No dialog opens while one does, and an open one closes through `onCloseDialog`. */
  cardPending?: boolean;
  /** Closes the dialog: on Escape, and when a card arrives or is already waiting. */
  onCloseDialog?: () => void;
  /** The `status` bar at the bottom of the main column, when anything fills it (the inherited tiles, §12). */
  status?: ReactNode;
  /** The window has a system material behind it (sidebar vibrancy on macOS, acrylic on Windows 11; lane E):
   *  the sidebar lets it through. Without one (Linux), the sidebar is a solid colour. */
  translucent?: boolean;
  /** The app draws without graphics, where a blur lets the sharp page through: the bars are opaque. */
  opaque?: boolean;
  /** How much larger than usual the window's pages are drawn (its text size): what is measured in the window's own points goes by it. */
  textFactor?: number;
  /** The person's own colour as this window's variables (`person-colour.ts`): what this look accents wears it. */
  person?: Readonly<Record<string, string>>;
  /** The width the person kept for the side panel (one for the whole app), or none for the drawn default. */
  panelWidth?: number;
  /** Told the width when a drag or key press on the panel's edge ends, and `undefined` when a double click puts the default back. */
  onPanelWidth?: (px: number | undefined) => void;
  /** The width the person kept for the stock sidebar (one for the whole app), or none for the default (`SIDEBAR_DEFAULT`). */
  sidebarKept?: number;
  /** Told the width when a drag or key press on the sidebar's edge ends, and `undefined` when a double click puts the default back. */
  onSidebarKept?: (px: number | undefined) => void;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The dialog layer: it takes the focus in, keeps Tab inside, closes on Escape, and gives the focus back
 *  to whatever had it when the dialog opened. `aside`: it is not drawn and takes no key, and all it holds stays. */
function DialogLayer({ children, aside, onClose }: { children: ReactNode; aside: boolean; onClose?: () => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const { line } = useOverWaits(layer);
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = layer.current;
    if (el && !el.contains(document.activeElement)) {
      const first = el.querySelector<HTMLElement>("[autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el;
      first.focus();
    }
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);
  // Escape with the focus outside the dialog closes it too. The focus leaves it without the user moving it when what held
  // it goes away (a plugin's own section in Settings, removed with its plugin): the key then lands on the document, and the
  // dialog stayed open until something in it was pressed.
  const close = useRef(onClose);
  // Something typed in it and not kept yet: the dialog stays for it.
  close.current = aside ? undefined : onClose && (() => {
    const typed = layer.current?.querySelector<HTMLElement>("[data-unsaved]");
    if (typed) typed.focus(); else onClose();
  });
  useEffect(() => {
    const onDocKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || close.current === undefined) return;
      if (e.target instanceof Node && layer.current?.contains(e.target)) return;
      e.preventDefault();
      close.current();
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The dialog handled it itself (an inner menu closing, say).
    if (e.defaultPrevented) return;
    if (e.key === "Escape" && close.current) {
      e.preventDefault();
      close.current();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...(layer.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      e.preventDefault();
      return;
    }
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <div className="cl-window__dialog" ref={layer} hidden={aside} tabIndex={-1} onKeyDown={onKeyDown}>
      {children}
      {line}
    </div>
  );
}

const STANDARD_SHAPE: ChromeShape = { bar: "standard", panel: "column", vars: {} };

export function Window({ controlsEnd = 0, sidebar, sidebarHidden = false, small = false, onShowSidebar, places, search, sidebarNotice = false, notices = false, bell, person, title, onTitleMenu, afterTabs, barTools, wideConversation = false, tabs, toggles, children, side, panel, panelFull = false, dialog, dialogAside = false, cardPending = false, onCloseDialog, opaque, textFactor, translucent = false, status, skin, shape = STANDARD_SHAPE, chrome, barFill, provides, onSidebarWidth, safeArea, pageBar, plainBar = false, onBarHeight, panelWidth, onPanelWidth, sidebarKept, onSidebarKept }: WindowProps) {
  // The colours stay as the last skin left them while the paint fades out, so text never jumps ahead of its ground.
  const [shown, setShown] = useState(skin);
  useEffect(() => { if (skin) setShown(skin); }, [skin]);
  const vars: Record<string, string> = {};
  for (const [name, prop] of Object.entries(SKIN_VARS)) { const v = (skin ?? shown)?.[name]; if (v) vars[prop] = v; }
  // A dialog asked for while a card waits stays shut, the bar saying so until the card is answered. A dialog that was open when a card
  // came stays open, on the same page: the card is the engine's, placed outside the dialog (Settings reports no tab it shows, so the
  // router never puts a card under it), and what the person started in Settings is confirmed where they did it. The ref is set while
  // drawing so the first frame of a dialog opened with no card waiting is not held back.
  const [held, setHeld] = useState(false);
  const wantsDialog = dialog !== undefined && dialog !== null && dialog !== false;
  const openedFree = useRef(false);
  if (!wantsDialog) openedFree.current = false;
  else if (!cardPending) openedFree.current = true;
  useEffect(() => {
    if (cardPending && wantsDialog && !openedFree.current) {
      setHeld(true);
      onCloseDialog?.();
    }
  }, [cardPending, wantsDialog, onCloseDialog]);
  useEffect(() => {
    if (!cardPending) setHeld(false);
  }, [cardPending]);
  const showDialog = wantsDialog && openedFree.current;

  // The parts a bot's layout placed (`chrome.*`): counted while mounted. They leave the standard bar; with no bar, a part nothing
  // placed is not shown, but the sidebar's button and a place to drag the window always are (a small fallback).
  const counts = useRef(new Map<ChromePartId, number>());
  const [placed, setPlaced] = useState<ReadonlySet<ChromePartId>>(new Set());
  const place = useCallback((id: ChromePartId) => {
    counts.current.set(id, (counts.current.get(id) ?? 0) + 1);
    setPlaced(new Set(counts.current.keys()));
    return () => {
      const n = (counts.current.get(id) ?? 1) - 1;
      if (n <= 0) counts.current.delete(id);
      else counts.current.set(id, n);
      setPlaced(new Set(counts.current.keys()));
    };
  }, []);
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  const panelsPlaced = placed.has("panels");
  const api = useMemo<ChromeApi | null>(() => (chrome ? { ...chrome, panels: panel, place } : null), [chrome, panel, place]);
  // With no bar, the sidebar's toggle and a drag region come from the bot's own controls when they say so (`shell.provide`),
  // else from the shell's own small fallback. The sidebar itself is always the window's own, drawn as on every tab.
  const noBar = shape.bar === "none";
  const needSidebarButton = noBar && settled && !placed.has("sidebar") && provides?.sidebar !== true;
  // The button that brings a hidden sidebar back: the window's own, unless the bot's controls or its layout offer one.
  const reveal = sidebarHidden && settled && onShowSidebar !== undefined && !placed.has("sidebar") && provides?.sidebar !== true;
  const needDrag = noBar && settled && !placed.has("drag") && provides?.drag !== true;

  // The window controls' reach (the macOS buttons the sidebar already leaves 80 px for): nothing of a layout's may sit under them.
  const chromeVars: Record<string, string> = { ...shape.vars, "--cl-safe-left": safeArea ? `${safeArea.left}px` : "var(--cl-window-controls, 80px)", "--cl-safe-top": `${safeArea?.top ?? 44}px`, "--cl-safe-right": `${controlsEnd}px` };

  // The sidebar's drawn width, measured: said once laid out and again only when it changes (no width animates, so a fold is one report).
  const sidebarBox = useRef<HTMLDivElement>(null);
  const rootBox = useRef<HTMLDivElement>(null);
  useEffect(() => (rootBox.current ? markScrolling(rootBox.current) : undefined), []);
  useEffect(() => (rootBox.current ? markKeyMoves(rootBox.current) : undefined), []);
  const panelBox = useRef<HTMLElement>(null);
  const barBox = useRef<HTMLElement>(null);
  const toldBar = useRef<((px: number) => void) | undefined>(onBarHeight);
  toldBar.current = onBarHeight;
  useLayoutEffect(() => {
    const el = barBox.current;
    if (el === null) return;
    let last = -1;
    const measure = () => {
      const px = Math.round(el.getBoundingClientRect().height);
      if (px !== last) { last = px; toldBar.current?.(px); }
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [noBar]);
  const toldWidth = useRef<((px: number) => void) | undefined>(onSidebarWidth);
  toldWidth.current = onSidebarWidth;
  useLayoutEffect(() => {
    const el = sidebarBox.current;
    // Hidden, the sidebar has no element and no width: a tab learns that the content starts at the window's edge.
    if (el === null) { toldWidth.current?.(0); return; }
    let last = -1;
    const measure = () => {
      const px = Math.round(el.getBoundingClientRect().width);
      if (px !== last) { last = px; toldWidth.current?.(px); }
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sidebarHidden]);
  // The panel's edge: a handle, and the width a kept value (clamped to the room) gives it; a narrow window shows the column as a drawer.
  const resize = usePanelResize({ shapePanel: shape.panel, asideShown: Boolean(panel) && !panelsPlaced, kept: panelWidth, onKeep: onPanelWidth, root: rootBox, sidebar: sidebarBox, panel: panelBox, rev: sidebarHidden, textFactor });
  if (resize.width !== undefined) chromeVars["--cl-panel-w"] = `${resize.width}px`;
  // The sidebar's edge, the same: the stock sidebar is drawn at the kept width (held to the room) or the default.
  const sideResize = useSidebarResize({ kept: sidebarKept, onKeep: onSidebarKept, root: rootBox, sidebar: sidebarBox, rev: sidebarHidden });
  chromeVars["--cl-sidebar-w"] = `${sideResize.width}px`;
  const full = panelFull && Boolean(panel) && !panelsPlaced && resize.mode === "column";
  if (shape.bar === "standard" && shape.vars["--cl-shape-bar-height"] !== undefined) chromeVars["--moss-plugin-moss-bar-height"] = shape.vars["--cl-shape-bar-height"];

  const stockBar = (
    <>
          {tabs}
          {afterTabs}
          {pageBar !== undefined ? (
            <div className="cl-window__page-bar">{pageBar}</div>
          ) : tabs !== undefined || placed.has("title") ? null : onTitleMenu ? (
            <button type="button" className="cl-window__title" aria-haspopup="menu" aria-label={S.sessionMenu(title)} onClick={onTitleMenu}>
              <span className="cl-window__title-text" title={title}>{title}</span>
              <IconChevronDown />
            </button>
          ) : (
            <h1 className="cl-window__title">
              <span className="cl-window__title-text" title={title}>{title}</span>
            </h1>
          )}
          <span className="cl-window__note" role="status">
            {cardPending && held ? S.dialogHeld : ""}
          </span>
          {barTools}
          {toggles ? (
            <div className="cl-window__toggles" role="toolbar" aria-label={small ? S.smallTools : S.panelToggles}>
              {toggles}
            </div>
          ) : chrome?.bot && !placed.has("actions") ? (
            <ChromeActionRow skip={[...placed]} />
          ) : null}
    </>
  );

  return (
    <ChromeContext.Provider value={api}>
    <div className="cl-window" data-small={small || undefined} data-panel={panel ? "open" : undefined} data-panel-full={full || undefined} data-side={side ? "open" : undefined} data-split={wideConversation ? "conversation" : undefined} data-translucent={translucent || undefined} data-opaque={opaque || undefined} data-under-bar={pageBar !== undefined || undefined} data-plain-bar={plainBar || undefined} data-skin={groupsOf(skin)}
      data-bar-mode={shape.bar} data-collapsed={sidebarHidden || chrome?.sidebarCollapsed || undefined} data-sidebar={sidebarHidden ? "hidden" : undefined} data-notices={notices || undefined} data-reveal={reveal || undefined} data-places={places !== undefined || undefined} data-panel-mode={resize.mode} data-panel-over={resize.mode !== "column" || undefined} data-panel-sized={resize.width !== undefined || undefined} data-resizing={resize.resizing || sideResize.resizing || undefined} data-sidebar-sized={sidebarKept !== undefined || undefined}
      ref={rootBox} style={{ ...conversationChrome(), ...person, ...vars, ...chromeVars } as CSSProperties}>
      {sidebarHidden ? (
        <div className="cl-window__sidebar-held" hidden>{sidebar}</div>
      ) : (
        <UltraThinMaterial surface="sidebar" className="cl-window__sidebar" ref={sidebarBox}>
          <div className="cl-window__sidebar-content">{sidebar}</div>
          {sideResize.handle}
        </UltraThinMaterial>
      )}
      {bell}
      <section className="cl-window__main" aria-label={title}>
        {reveal && (
          <button type="button" className="cl-window__reveal" aria-label={sidebarNotice ? S.showSidebarWaiting : S.showSidebar} title={sidebarNotice ? S.showSidebarWaiting : S.showSidebar} aria-expanded={false} data-notice={sidebarNotice || undefined} onClick={onShowSidebar}>
            <IconSidebar />
            {sidebarNotice && <span className="cl-window__reveal-mark" aria-hidden="true" />}
          </button>
        )}
        {reveal && places !== undefined && (
          <div className="cl-window__places">
            <button type="button" className="cl-window__place" aria-label={S.back} title={S.back} disabled={places.back === undefined} onClick={places.back}><IconPlaceBack /></button>
            <button type="button" className="cl-window__place" aria-label={S.forward} title={S.forward} disabled={places.forward === undefined} onClick={places.forward}><IconPlaceForward /></button>
          </div>
        )}
        {!noBar && (
        <UltraThinMaterial as="header" surface="bar" className="cl-window__bar" ref={barBox}>
          <SkinPaint id="bar" paint={skin?.["bar"]} />
          {barFill ? barFill(stockBar) : stockBar}
        </UltraThinMaterial>
        )}
        {needDrag && <div className="cl-chrome-drag cl-chrome-drag--fallback" aria-hidden="true" />}
        {needSidebarButton && <SidebarButton className="cl-chrome-fallback" />}
        <div className="cl-window__body">
          <div className="cl-window__content">{children}</div>
          {side && <aside className="cl-window__side">{side}</aside>}
        </div>
        {status && (
          <footer className="cl-window__status" role="status" aria-label={S.statusBar}>
            {status}
          </footer>
        )}
      </section>
      {panel && !panelsPlaced && <aside className="cl-window__panel" ref={panelBox}>{full ? null : resize.handle}{panel}</aside>}
      {showDialog && <DialogLayer aside={dialogAside} onClose={onCloseDialog}>{dialog}</DialogLayer>}
      {search && <SearchLayer cards={search.cards} onClose={search.onClose}>{search.content}</SearchLayer>}
    </div>
    </ChromeContext.Provider>
  );
}

/** A bot tab's or a session's own layout: the stage when something stands on it, then the conversation over the
 *  composer. In `main`, the conversation runs up under the title bar (`--cl-inset-top` tells it how far down its content
 *  starts) and both follow the axis shift; with a stage, the stage takes the top instead. In the panel (an agent opened
 *  from a bot's slim column), neither applies. */
export function BotTab({ header, stage, conversation, controls, composer }: { header?: ReactNode; stage?: ReactNode; conversation: ReactNode; controls?: ReactNode; composer: ReactNode }) {
  const dock = useConversationDock();
  return (
    <div className="cl-bot-tab">
      {header && <div className="cl-bot-tab__header">{header}</div>}
      {stage && <div className="cl-bot-tab__stage">{stage}</div>}
      <div className="cl-bot-tab__conversation">{conversation}</div>
      {controls && <div className="cl-bot-tab__controls">{controls}</div>}
      <ConversationEdge />
      <div className="cl-bot-tab__composer" ref={dock}>{composer}</div>
    </div>
  );
}
