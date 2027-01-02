import { showLanguage, windowText } from "./window-text";
// MOSS's window (spec §6.10, the owner's picture of 2026-11-16): the bots on the left, the selected bot's one
// conversation in the middle, its screen and routines on the right when asked for. Built in and fixed: no plugin part is
// mounted in the chat document. Editors are separate frames on their own origins.
import { followView } from "../shared/view-pictures";
import { followBattery, live } from "./faces/live";
import { PortraitMaker } from "./faces/PortraitMaker";
import { MenuPreview } from "./MenuPreview";
import { MenuPanel } from "./MenuPanel";
import { startConnection, startStill, type StartState } from "@waifucave/moss-plugin-sdk/start";
import { startNotice } from "./start-notice";
import { autoOpenBot } from "./auto-open";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CARD_SEEN_MS } from "@waifucave/moss-plugin-sdk/card-starter";
import { createRoot } from "react-dom/client";
import { onCaughtError } from "../../../../packages/app-release/src/reply-log";
import { bridge, receiveFiles } from "./bridge";
import { BotList, needsYou, type Page } from "./list/BotList";
import { Conversation } from "./conversation/Conversation";
import { Strip } from "./cards/CardFrame";
import { MossIcon, OverWaitsLine, UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { EnvironmentScreen, HostSlot } from "./panel/EnvironmentScreen";
import { BesideEditor, useEditorWidth } from "./editor/layout";
import { Catalogue, useCatalogue, EditorDeck, OpenEditor, useEditorOpen, editing } from "./editor/Deck";
import { FilePreview, FilesOf, useFileDrops } from "./drags";
import { FilePage, FileTabs, sentFile, shownFile, useFileTabs } from "./FileTabs";
import { SideButton, SideStrip, type SideEntry } from "./SideStrip";
import { Bell } from "./Bell";
import { PluginsPage } from "./plugins/PluginsPage";
import { SettingsPage } from "./settings/SettingsPage";
import { BotLook } from "./bots/BotLook";
import { BotPanel } from "./bots/BotPanel";
import { SetupGuide, SignedOutLine, type SetupStep } from "./setup/SetupGuide";
import { faceMotion } from "./faces/Face";
import { useEdges } from "./edges";
import { MAC, messageBox, useWindowKeys } from "./keys";
import type { Attached, Attachment, MossView, ShowWhat } from "../shared/view";
import { markThinBars } from "@waifucave/moss-plugin-sdk/scroll-bars";
import { keptOpen } from "../../../../plugins/moss/plugins/settings/client/unsaved";

declare const __MOSS_TEST_BUILD__: string | false;

const EMPTY: MossView = { connection: { kind: "connecting" }, pieces: {}, botsLoading: true, bots: [], cards: [] };

const CONNECTION_WORDS: Record<MossView["connection"]["kind"], string> = {
  get connecting() { return windowText("moss.bots.connection.connecting"); },
  get "starting-engine"() { return windowText("moss.bots.connection.starting-engine"); },
  connected: "",
  get reconnecting() { return windowText("moss.bots.connection.reconnecting"); },
  get behind() { return windowText("moss.bots.connection.behind"); },
  get refused() { return windowText("moss.bots.connection.refused"); },
  get unavailable() { return windowText("moss.bots.connection.unavailable"); },
  get stopped() { return windowText("moss.bots.connection.stopped"); },
};

export function App() {
  const [view, setView] = useState<MossView>(EMPTY);
  const [listeningBot, setListeningBot] = useState<string | undefined>(undefined);
  const [page, setPage] = useState<Page | undefined>(undefined);
  const [replyFiles, setReplyFiles] = useState<{ bot: string; files: Attachment[] }>();
  const [panel, setPanel] = useState(false);
  /** The strip on the right, and what it shows. */
  const [side, setSide] = useState<{ open: boolean; at?: SideEntry; file?: Attachment; owner?: string; wide?: boolean }>({ open: false });
  /** The Library stands there: always as wide as the window. */
  const library = side.open && side.at === "files" && side.file === undefined;
  /** Files from conversations stay in the window bar, independent of the sidebar Library. */
  const tabs = useFileTabs();
  // A bot or a page that is chosen comes to the front, before the files.
  const ofFile = useRef(false);
  useEffect(() => { if (ofFile.current) ofFile.current = false; else tabs.show(undefined); }, [page, tabs.show]);
  // A file that comes to the front brings its bot: the small message box on its page writes to the one the file is from.
  useEffect(() => {
    const of = tabs.front?.bot;
    if (of === undefined || (page !== undefined && "bot" in page && page.bot === of)) return;
    ofFile.current = true;
    setPage({ bot: of });
  }, [tabs.front?.key]);
  /** Files on their way into a bot's message box: dropped on its face, on the page or on MOSS's icon, or opened with MOSS. Heard before `pendingShow`
   *  asks, which is when main brings what it held for a window that wasn't there yet. */
  const [brought, setBrought] = useState<{ bot: string; items: Attached[]; why?: string }>();
  useEffect(() => bridge().onHanded?.((to, items, why) => { setPage({ bot: to }); setBrought({ bot: to, items, ...(why !== undefined ? { why } : {}) }); }), []);
  /** Another environment's screen, the side panel's Screen tab: one for the window, whichever bot is open. `computer`: the one asked for in Settings,
   *  `asked`: how often one was. */
  const [environment, setEnvironment] = useState<{ open: boolean; front: boolean; asked: number; computer?: string }>({ open: false, front: false, asked: 0 });
  const environmentHost = useRef<HTMLDivElement>(undefined);
  if (environmentHost.current === undefined) {
    environmentHost.current = document.createElement("div");
    environmentHost.current.className = "environment-screen";
  }
  const onEnvironment = useCallback((to: { open: boolean; front: boolean }) => setEnvironment((e) =>
    e.open === to.open && e.front === to.front ? e : to.open ? { ...e, ...to } : { open: false, front: false, asked: e.asked }), []);
  /** Settings, open over the window (MOSS Code's dialog), at a section and a row; undefined: closed. */
  const [settings, setSettings] = useState<{ section?: string; item?: string } | undefined>(undefined);
  /** The bot whose own settings panel is open (its menu in the list, the top of its conversation, the side panel), if any. */
  // The person's look (MOSS Code's Settings sets the same one): main applies it to this window as it answers.
  useEffect(() => { void bridge().appearance?.().catch(() => undefined); }, []);
  const startup = useRef<ReturnType<typeof startConnection> | undefined>(undefined);
  const entered = useRef(false);
  const localName = useRef<string | undefined>(undefined);
  localName.current = view.localEnvironment;
  const waiting = !entered.current && view.connection.kind !== "connected" &&
    view.bots.length === 0 && !view.cards.length;
  const told = startNotice(view, () => void bridge().installUpdate());
  useEffect(() => {
    if (!waiting) entered.current = true;
    if (!waiting || settings) {
      startup.current?.stop(!waiting);
      startup.current = undefined;
      return;
    }
    if (!startup.current) {
      // The page the window opened on, or, back from Settings before the engine came, a new one.
      const host = document.getElementById("moss-start") ?? document.body.appendChild(document.createElement("div"));
      startup.current = startConnection(host, "MOSS", {
        environment: () => localName.current,
        retry: () => { void bridge().retryEngine(); },
        settings: (devices) => setSettings(devices ? { section: "devices" } : {}),
      });
    }
    // Not its engine's release: the same card says what MOSS does about it.
    startup.current.say(told);
    if (["unavailable", "stopped", "refused"].includes(view.connection.kind)) {
      // Main says why, and what helps, in the window's language.
      startup.current.fail(view.connection.reason ?? (view.connection.kind === "refused" ? windowText("moss.bots.dynamic.engineDenied") : undefined));
    }
  }, [waiting, settings, view.connection.kind, view.connection.reason, told?.title, told?.line, told?.action?.label]);
  useEffect(() => () => startup.current?.stop(), []);
  /** "Not now" on the update they went back from: its line goes until MOSS opens again. */
  const [updateLater, setUpdateLater] = useState(false);
  const installButton = view.update?.button !== undefined ? <> <button type="button" className="text-button" onClick={() => void bridge().installUpdate()}>{view.update.button}</button></> : null;
  const [botPanel, setBotPanel] = useState<string | undefined>(undefined);
  /** The bot whose look is being changed: its page opens from its name. */
  const [look, setLook] = useState<string | undefined>(undefined);
  /** It was opened from the bot's menu: its face in the strip has the focus back. */
  const fromMenu = useRef(false);
  /** Counts the asks for a new bot from the menu on MOSS's icon. */
  const [newAsked, setNewAsked] = useState(0);
  /** The test build's renders only: the bot panel's tab a scene opens it at (`botTab`), and a count of the scenes' opens, so each
   *  scene's open draws the panel afresh, on its face unless the scene names a tab (as a person's open always starts there). */
  const [botTab, setBotTab] = useState<string | undefined>(undefined);
  const [botOpens, setBotOpens] = useState(0);
  // Archiving here or elsewhere takes the dialog's bot away. Close it for good, so shortcuts
  // still work and bringing the bot back cannot also bring back an old edit.
  useEffect(() => {
    if (view.botsLoading || view.connection.kind !== "connected") return;
    if (botPanel && !view.bots.some(b => b.id === botPanel)) { setBotPanel(undefined); setBotTab(undefined); }
    if (look && !view.bots.some(b => b.id === look)) setLook(undefined);
  }, [botPanel, look, view.bots, view.botsLoading, view.connection.kind]);
  // Counts the closes of the bot panel and of Settings: the side panel under them stayed open, and reads its routines again on each (one written
  // meanwhile is listed once the dialog is gone, and a service connected meanwhile can start one).
  const [panelCloses, setPanelCloses] = useState(0);
  const hadPanel = useRef(false);
  useEffect(() => {
    const open = botPanel !== undefined || settings !== undefined;
    if (hadPanel.current && !open) setPanelCloses((n) => n + 1);
    hadPanel.current = open;
  }, [botPanel, settings]);
  /** The cards already waiting when Settings or a bot's panel opened (those don't move it aside). */
  const cardsAtOpen = useRef<Set<string> | undefined>(undefined);
  /** The person's own cards they put aside, by a press beside them or Escape: they wait behind the bell. */
  const [putAside, setPutAside] = useState<ReadonlySet<string>>(new Set());
  /** The bot whose request the person went to from Settings or a bot's panel, which stands aside until it is answered. */
  const [looked, setLooked] = useState<string | undefined>(undefined);
  const openPage = (p: Page): void => {
    if ("page" in p && p.page === "settings") { setLooked(undefined); setBotPanel(undefined); if (settings === undefined) setSettings({}); return; }
    setPage(p);
  };
  /** The setup guide: `auto` until the engine's setup says whether it opens by itself; `open` once shown (it stays
   *  until the person finishes or skips it, even as the setup gets ready under it); `closed` after. Settings opens it. */
  const [guide, setGuide] = useState<"auto" | "open" | "closed">("auto");
  const resume = useRef<SetupStep | undefined>(undefined);
  const [guideStep, setGuideStep] = useState<SetupStep | undefined>(undefined);
  useEffect(() => {
    if (guide !== "auto" || !view.setup || view.setup.dismissed) return;
    // A previous step is for Resume in Settings, never a reason to interrupt an update.
    if (!view.setup.ready && view.checkpoint !== "finished") {
      setGuideStep(view.firstRun && !view.setup.signedOut ? "welcome" : "providers");
      setGuide("open");
    }
  }, [guide, view.setup?.ready, view.setup?.dismissed, view.checkpoint]);
  /** The test build's renders may draw a page without the strip, so the page itself shows whole. */
  const [menuScene, setMenuScene] = useState<string>();
  const [stripShown, setStripShown] = useState(true);
  /** The test build's renders only: so many bots, the engine's own and as many made-up ones as it takes. */
  const [crowd, setCrowd] = useState<number | undefined>(undefined);
  const edges = useEdges();
  const [, setTick] = useState(0);
  useEffect(() => {
    return followView(bridge(), (v) => { showLanguage(v.language); setView(v); });
  }, []);
  // A bot's conversation the engine asked this window to show ("Open in MOSS" from MOSS Code): the one waiting at load, then each.
  useEffect(() => {
    const show = (w: ShowWhat) => {
      // (One that waited before Settings were opened stands over them now: they came for it.)
      if ("card" in w) { cardsAtOpen.current?.delete(w.card); setPutAside((was) => new Set([...was].filter((id) => id !== w.card))); setTick((n) => n + 1); return; }
      setBotPanel(undefined);
      if ("page" in w && w.page === "new-bot") { setSettings(undefined); setNewAsked((n) => n + 1); }
      else if ("page" in w) setSettings({ ...(w.section !== undefined ? { section: w.section } : {}), ...(w.item !== undefined ? { item: w.item } : {}) });
      else {
        setSettings(undefined);
        setPage({ bot: w.bot });
      }
    };
    void bridge().pendingShow().then((w) => { if (w !== undefined) show(w); });
    return bridge().onShow(show);
  }, []);
  // The times beside the rows move on.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  // The default bot opens by itself (else the first);  a removed bot's page goes back to the first.
  const shown: Page | undefined = page !== undefined && ("page" in page || view.bots.some((b) => b.id === page.bot)) ? page : autoOpenBot(view.bots) !== undefined ? { bot: autoOpenBot(view.bots)!.id } : undefined;
  const showingKey = shown === undefined ? "none" : "bot" in shown ? `bot:${shown.bot}` : `page:${shown.page}`;
  useEffect(() => {
    // Presence: main checks the bot against the ones it knows and reports it with the window's focus (§3.5).
    bridge().showing(shown === undefined ? { page: "none" } : "bot" in shown ? { bot: shown.bot } : { page: shown.page });
  }, [showingKey]);
  if (typeof __MOSS_TEST_BUILD__ === "string") {
    // The test build's hook for the UI test and the renders: open a bot, its panel or a page, and hold the faces still.
    (window as unknown as { __mossTest: unknown }).__mossTest = {
      go: (g: { menu?: string; bot?: string; /** The strip on the right, at `side` (its screen). */ panel?: boolean; side?: SideEntry; page?: "plugins" | "settings"; section?: string; item?: string; botPanel?: string | false; botTab?: string; calm?: boolean; strip?: boolean; guide?: SetupStep | false; start?: StartState | "live"; /** The page as another system draws it. */ os?: "mac" | "other"; crowd?: number }) => {
        setCrowd(g.crowd);
        if (g.os !== undefined) document.documentElement.dataset.os = g.os;
        document.getElementById("moss-start-still")?.remove();
        if (g.start !== undefined) {
          const still = document.body.appendChild(document.createElement("div"));
          still.id = "moss-start-still";
          if (g.start === "live") startConnection(still, "MOSS", { retry() {}, settings() {} });
          else startStill(still, "MOSS", g.start, "Studio");
        }
        setMenuScene(g.menu);
        setBotTab(g.botTab);
        if (typeof g.botPanel === "string" || (g.page === "settings" && g.bot !== undefined && g.bot !== "")) setBotOpens((n) => n + 1);
        if (g.calm !== undefined) faceMotion.calm = g.calm;
        if (g.guide !== undefined) { setGuideStep(g.guide === false ? undefined : g.guide); setGuide(g.guide === false ? "closed" : "open"); }
        setStripShown(g.strip !== false);
        // A scene names what is open: Settings and a bot's panel close unless it opens one.
        if (g.page === undefined && g.botPanel === undefined) { setSettings(undefined); setBotPanel(undefined); }
        // An old scene's `page: settings` with a bot opens that bot's panel (over its conversation).
        if (g.page === "settings" && g.bot !== undefined && g.bot !== "") { setSettings(undefined); setPage({ bot: g.bot }); setBotPanel(g.bot); }
        else if (g.page === "settings") { setBotPanel(undefined); setSettings({ ...(g.section !== undefined ? { section: g.section } : {}), ...(g.item !== undefined ? { item: g.item } : {}) }); }
        else if (g.page !== undefined) { setSettings(undefined); setBotPanel(undefined); setPage({ page: g.page }); }
        else if (g.bot !== undefined && g.bot !== "") setPage({ bot: g.bot });
        if (g.botPanel !== undefined) { setSettings(undefined); setBotPanel(g.botPanel === false ? undefined : g.botPanel); if (g.botPanel !== false && g.bot === undefined) setPage({ bot: g.botPanel }); }
        if (g.panel !== undefined) { setPanel(false); setSide(g.panel ? { open: true, at: g.side ?? "screen" } : { open: false }); const there = g.panel && g.side === "environment"; setEnvironment((e) => there ? { ...e, open: true, front: true } : { open: false, front: false, asked: e.asked }); }
      },
    };
  }
  const shownView = useMemo<MossView>(() => {
    if (listeningBot === undefined) return view;
    return {
      ...view,
      bots: view.bots.map((b) => (b.id === listeningBot && (b.mood === "idle" || b.mood === "done") ? { ...b, mood: "listening" as const } : b)),
    };
  }, [view, listeningBot]);
  const listView = useMemo<MossView>(() => (typeof __MOSS_TEST_BUILD__ !== "string" || crowd === undefined ? shownView : {
    ...shownView, bots: Array.from({ length: crowd }, (_, i) => shownView.bots[i] ?? { id: `bot-${i}`, name: `Bot ${i}`, mood: i % 5 === 0 ? "working" as const : "idle" as const, unread: i % 7 === 0, last: { text: "All quiet.", from: "bot" as const, at: Date.now() - i * 3_600_000 } }),
  }), [shownView, crowd]);
  const bot = shown !== undefined && "bot" in shown ? shownView.bots.find((b) => b.id === shown.bot) : undefined;
  /** The default bot (MOSS, id alpha, `default-bot.ts`), else the first: where the finished setup guide lands. */
  const defaultBot = shownView.bots.find((b) => b.id === "alpha") ?? shownView.bots[0];
  const names = useMemo(() => new Map(shownView.bots.map((b) => [b.id, b.name])), [shownView.bots]);
  const pairing = bot && view.pairing?.bot === bot.id ? view.pairing : bot && view.chatPairResult?.bot === bot.id ? view.chatPairResult : undefined;
  // A device confirmation has no session. Use the same sealed frame in the
  // initiating chat, or keep it in the window strip when that chat is away.
  // While Settings or a bot's panel is open, what the person starts is asked in it, as in MOSS Code: it was most often started there. One that waited
  // already when they opened it waits behind the bell and is back over the window when they close it: they came for something else.
  const dialogOpen = settings !== undefined || botPanel !== undefined;
  if (!dialogOpen) cardsAtOpen.current = undefined;
  else if (cardsAtOpen.current === undefined) cardsAtOpen.current = new Set(shownView.cards.map((c) => c.id));
  const inDialog = !dialogOpen ? [] : shownView.cards.filter((c) => (c.own === true || c.mine === true) && !cardsAtOpen.current!.has(c.id));
  const inConversation = bot === undefined ? [] : shownView.cards.filter(c => !inDialog.includes(c)).filter(c =>
    (c.place === "conversation" && c.bot === bot.id) || (c.own && view.pairing?.bot === bot.id));
  const secret = bot === undefined ? undefined : view.secretPrompts?.find((p) => p.bot === bot.id);
  // Every bot's waiting cards go behind the bell. Keep the person's own confirmations in reach, even without a chat.
  // What the person started stands over the window as it does over Settings: the card alone in the middle, the window dimmed under it.
  const overWindow = dialogOpen || !stripShown ? [] : shownView.cards.filter((c) => (c.own === true || (c.mine === true && !putAside.has(c.id))) && !inConversation.includes(c));
  const laysAside = overWindow.some((c) => c.own !== true);
  const overSince = useRef(0), overNow = overWindow.map((c) => c.id).join();
  useLayoutEffect(() => { overSince.current = performance.now(); }, [overNow]);
  const layAside = () => setPutAside(new Set([...putAside, ...overWindow.map((c) => c.id)]));
  const stripCards = shownView.cards.filter((c) => !inConversation.includes(c) && !inDialog.includes(c) && !overWindow.includes(c) && !(c.mine === true && c.own !== true) && (c.own === true || c.bot === undefined || (MAC && bot === undefined)));
  // The bell has what waits and stands nowhere on the page: not the card in the message box, which asks one at a time. What the person started is there as
  // well while it stands in the strip, so it is found however they come back.
  const boxed = inConversation.find((c) => c.own !== true);
  const bellCards = shownView.cards.filter((c) => c !== boxed && c.own !== true && !inDialog.includes(c) && !overWindow.includes(c) && (c.mine === true || !stripCards.includes(c)));
  const guideAside = shownView.cards.length > 0 || shownView.setupWaits === true;
  // Settings and a bot's panel step aside only for another's card that arrived while they were open, never for the cards already waiting when the
  // person opened them, nor for what the person started themselves (a level, a device, a deletion), which they show.
  // A bot's question, a private entry it needs and a card from before are no card that came: one line over the dialog says that they wait, and a
  // press on it leads to that bot with the dialog aside.
  const asking = needsYou(shownView);
  const waits = shownView.bots.filter((b) => asking.has(b.id));
  const looking = looked !== undefined && asking.has(looked);
  useEffect(() => { if (looked !== undefined && (!looking || !dialogOpen)) setLooked(undefined); }, [looked, looking, dialogOpen]);
  const dialogAside = dialogOpen && (looking || shownView.cards.some((c) => !cardsAtOpen.current!.has(c.id) && !inDialog.includes(c)));
  const waitsLine = waits.length === 0 ? undefined : <OverWaitsLine who={waits[0]!.name} more={waits.length - 1} go={() => { setPage({ bot: waits[0]!.id }); setLooked(waits[0]!.id); }} />;
  const strip = !stripShown ? null : <Strip cards={stripCards} botName={(id) => names.get(id)} onOpen={(id) => setPage({ bot: id })} />;
  const dialogCards = inDialog.length === 0 ? undefined : <div className="dialog-cards" data-dialog-cards><Strip newest cards={inDialog} botName={(id) => names.get(id)} onOpen={(id) => { setSettings(undefined); setBotPanel(undefined); setPage({ bot: id }); }} /></div>;
  useEffect(() => {
    if (!laysAside) return;
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) { e.preventDefault(); layAside(); } };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });
  const windowCards = overWindow.length === 0 ? null : <div className="dialog-cards dialog-cards--window" data-dialog-cards="window" onPointerDown={(e) => { if (laysAside && e.target === e.currentTarget && performance.now() - overSince.current >= CARD_SEEN_MS) layAside(); }}><Strip newest cards={overWindow} botName={(id) => names.get(id)} onOpen={(id) => setPage({ bot: id })} /></div>;
  const banner = CONNECTION_WORDS[shownView.connection.kind];
  // Watch in Settings with no bot open (the Plugins page, or no bot yet): the screen has the panel for itself.
  const screenAlone = environment.open && environment.front && bot === undefined && panel;
  const panelShown = screenAlone;
  const botId = bot?.id;
  const catalogue = useCatalogue(view.settingsRev ?? 0, view.connection.kind);
  useEffect(() => live.changed(view.settingsRev ?? 0), [view.settingsRev]);
  useEffect(() => followBattery(), []);
  const openEditor = useEditorOpen(tabs.open, botId, setSide);
  const editorWidth = useEditorWidth();
  /** The strip's own cards, asked for by a key: which, and how often. */
  const [asked, setAsked] = useState<{ what: "new" | "find"; n: number }>();
  const ask = (what: "new" | "find"): void => setAsked((a) => ({ what, n: (a?.n ?? 0) + 1 }));
  /** The message the search found last. */
  const [seek, setSeek] = useState<{ bot: string; message: string }>();
  const busy = waiting || dialogOpen || overWindow.length > 0 || (guide === "open" && !guideAside);
  const keysHeld = useWindowKeys({
    away: busy, bots: listView.bots.map((b) => b.id), bot: botId,
    onBot: (id) => setPage({ bot: id }), onNew: () => { setSide({ open: false }); ask("new"); }, onFind: () => { setSide({ open: false }); ask("find"); }, onSettings: () => openPage({ page: "settings" }),
    onCloseTab: tabs.front !== undefined ? () => tabs.close(tabs.front!.key) : undefined,
    onNextTab: tabs.files.length === 0 ? undefined : (by) => { const all = tabs.files.map((f) => f.key), at = tabs.front === undefined ? (by > 0 ? -1 : 0) : all.indexOf(tabs.front.key); tabs.show(all[(at + by + all.length) % all.length]); },
    onClose: library ? () => setSide({ open: true }) : side.wide === true ? () => setSide((s) => ({ ...s, wide: false })) : side.open ? () => {
      // Escape doesn't throw away what is typed and not saved (a new routine's words): the panel stays, at that field.
      if (keptOpen(document.getElementById("bot-sidebar"))) return;
      if (document.activeElement?.closest("#bot-sidebar")) document.querySelector<HTMLElement>('[aria-controls="bot-sidebar"]')?.focus({ preventScroll: true });
      setSide({ open: false });
    } : tabs.front !== undefined ? () => tabs.show(undefined) : undefined,
  });
  const toBot = useCallback((id: string) => { setSide({ open: false }); setPage({ bot: id }); }, []);
  const openFile = useCallback((file: Attachment) => { if (botId !== undefined) tabs.open(sentFile(botId, file)); }, [botId, tabs.open]);
  const front = tabs.front;
  useEffect(() => { bridge().fileInFront?.(front === undefined ? undefined : () => tabs.close(front.key)); }, [front, tabs.close]);
  // A bot that is opened is ready to be written to, unless the person is writing somewhere else.
  useEffect(() => {
    if (busy || botId === undefined || document.activeElement?.matches("input, textarea, select, iframe") === true) return;
    messageBox()?.focus({ preventScroll: true });
  }, [botId, page, busy, front]);
  const drops = useFileDrops((what, on) => {
    const to = on ?? botId;
    if (to === undefined || busy) return;
    if (on !== undefined) setPage({ bot: on });
    if ("file" in what) void bridge().handFile?.(to, what.file); else void receiveFiles(what.files).then((got) => setBrought({ bot: to, ...got }));
  });
  const onListening = useCallback((on: boolean) => {
    setListeningBot((cur) => (on ? botId : cur === botId ? undefined : cur));
  }, [botId]);
  const small = view.small === true && bot !== undefined;
  const smallStop = useRef<(() => void) | undefined>(undefined);
  const corner = small ? <>
    <button type="button" className="small-stop" onClick={() => smallStop.current?.()}><MossIcon name="stop" size={14} selected />{windowText("moss.bots.stop")}</button>
    <button type="button" className="icon-button" aria-label={windowText("moss.bots.makeTheWindowLargeAgain")} title={windowText("moss.bots.makeTheWindowLargeAgain")} onClick={() => bridge().enlarge?.()}><MossIcon name="expand" size={17} /></button>
  </> : <><Bell notices={shownView.notices} cards={bellCards} bots={shownView.bots} />{bot !== undefined && <SideButton open={side.open} onOpen={() => setSide((s) => ({ open: !s.open }))} />}</>;
  if (typeof __MOSS_TEST_BUILD__ === "string" && menuScene) {
    return <MenuPreview key={menuScene} scene={menuScene} />;
  }
  return (
    <div inert={waiting && !settings} {...drops} onMouseDown={(e) => {
      // A press with the mouse on the strips, the bar or the bottom row does its work and leaves the keyboard where it was (the message
      // box): a button that kept it wore the keyboard's ring once the window was left and came back.
      if (e.target instanceof Element && e.target.closest(".rail-button, .round-button, .top-tab__close, .row") !== null) e.preventDefault();
    }} data-keys={keysHeld ? "" : undefined} data-small={small ? "" : undefined} data-side={bot !== undefined && side.open ? side.at === undefined ? "thin" : "wide" : undefined} data-side-full={side.open && (side.wide === true || library) ? "" : undefined} className={`window${panelShown ? " has-panel" : ""}`} style={edges.style} data-resizing={edges.resizing || undefined}>
      {edges.handles(panelShown)}
      {!MAC && <div className="conversation__actions">{corner}</div>}
      <BotList {...(asked !== undefined ? { asked } : {})} view={listView} page={settings !== undefined ? { page: "settings" } : shown ?? { page: "plugins" }} onPage={openPage} newAsked={newAsked} onFound={(id, message) => { setSeek({ bot: id, message }); }} onCustomize={(id) => { setSettings(undefined); setBotPanel(undefined); fromMenu.current = true; setLook(id); }} onBotSettings={(id) => { setSettings(undefined); setBotPanel(id); }} />
      <Catalogue.Provider value={catalogue}>
      <BesideEditor.Provider value={editorWidth.wide && !!front && editing(front, catalogue)}>
      <div className="middle" ref={editorWidth.page}>
        <FileTabs tabs={tabs} />
        <EditorDeck tabs={tabs} />
        {!waiting && banner !== "" ? <p className="banner" role="status">{shownView.connection.reason ?? banner}{shownView.connection.kind === "behind" ? installButton : null}</p> : null}
        {/* The default model's provider is signed out and the guide isn't up (skipped before): one plain line, with the way in. */}
        {shownView.setup?.signedOut !== undefined && guide !== "open" ? <div className="banner" data-signed-out-banner><SignedOutLine tag={shownView.setup.signedOut} notRunning={shownView.setup.signedOutWhy === "not-running"} {...(shownView.setup.localNotHere !== undefined ? { localNotHere: shownView.setup.localNotHere } : {})} onSignIn={() => { setGuideStep("providers"); setGuide("open"); }} /></div> : null}
        {shownView.update?.text !== undefined && shownView.connection.kind === "connected" && !(updateLater && shownView.update.button !== undefined) ? <p className="banner banner--notice" role="status" data-update>{shownView.update.text}{installButton}{installButton !== null ? <> <button type="button" className="text-button" onClick={() => setUpdateLater(true)}>{windowText("moss.bots.release.later")}</button></> : null}</p> : null}
        {shownView.notice !== undefined ? <p className="banner banner--notice" role="status" data-notice>{shownView.notice}</p> : null}
        {front !== undefined ? <FilePage key={front.key} open={front} {...(MAC && bot !== undefined ? { corner } : {})} strip={strip} /> : null}
        {shown !== undefined && "page" in shown && shown.page === "plugins" ? front !== undefined ? null : <PluginsPage strip={strip} rev={view.settingsRev ?? 0} />
          : bot !== undefined ? <>
            <FilePreview.Provider value={openFile}><FilesOf.Provider value={bot.id}><Conversation settingsRev={view.settingsRev ?? 0} {...(small ? { smallStop } : {})} onScreen={() => setSide((s) => ({ ...s, open: true, at: "screen" }))} onCustomize={() => { fromMenu.current = false; setLook(bot.id); }} away={front !== undefined} {...(front?.bot === bot.id ? { about: shownFile(front) } : {})} {...(brought?.bot === bot.id ? { brought } : {})} onBrought={() => setBrought(undefined)} corner={MAC && front === undefined ? corner : undefined}
            pairing={pairing}
            {...(seek?.bot === bot.id ? { seek } : {})} onFiles={setReplyFiles} bot={bot} onNeedModel={guide !== "open" && shownView.setup?.ready === false && bot.id === defaultBot?.id && !shownView.setup.signedOut ?
            () => { setGuideStep("providers"); setGuide("open"); } : undefined} {...(shownView.setup?.localModel !== undefined ? { localModel: shownView.setup.localModel.name } : {})} {...(shownView.setup?.localNotHere !== undefined ? { localNotHere: shownView.setup.localNotHere } : {})} cards={inConversation} {...(secret !== undefined && (!dialogOpen || dialogAside) ? { secret } : {})} strip={strip} onVoiceSettings={() => setSettings({ section: "voice" })} panelOpen={side.open} onPanel={() => setSide((s) => ({ open: !s.open }))} onSettings={() => setBotPanel(bot.id)} onListening={onListening} {...(shownView.talk !== undefined ? { talk: shownView.talk } : {})} /></FilesOf.Provider></FilePreview.Provider>
          </>
          : <main className="conversation conversation--empty" data-col="conversation">{strip}<p className="muted">{shownView.pieces.bots === "waiting" ? windowText("moss.bots.waitingForTheEngineSBots") : shownView.botsLoading === true ? windowText("moss.bots.loadingYourBots") : windowText("moss.bots.makeABotWithToStart")}</p></main>}
      </div>
      </BesideEditor.Provider>
      </Catalogue.Provider>
      {guide === "open" ? (
        // A card waiting in this window (an approval, a plugin's OK, the old home's copy) comes first: the guide, which
        // covers the whole window, steps aside (kept as it is, its step too) and is back once no card waits.
        <div className="setup-holder" hidden={guideAside} data-setup-aside={guideAside ? "yes" : "no"}>
        <SetupGuide
          onStep={(step) => {
            resume.current = step;
            if (view.firstRun) void bridge().guideStep?.(step);
          }}
          botId={defaultBot?.id} botFace={defaultBot?.face} pairing={view.pairing} setup={view.setup} rev={view.devicesRev ?? 0} botName={defaultBot?.name ?? "MOSS"} {...(guideStep !== undefined ? { initialStep: guideStep } : {})}
          onClose={() => { setGuide("closed"); if (defaultBot) setPage({ bot: defaultBot.id }); }}
          onDone={(created) => {
            resume.current = undefined;
            void bridge().guideStep?.("finished");
            setGuide("closed");
            if (created) setPage({ bot: created });
            else if (defaultBot !== undefined) setPage({ bot: defaultBot.id });
            // Ready to type: the composer takes the focus once her conversation is drawn.
            setTimeout(() => document.querySelector<HTMLTextAreaElement>("[data-composer] textarea")?.focus(), 50);
          }}
        />
        </div>
      ) : null}
      {environment.open ? <EnvironmentScreen host={environmentHost.current} hidden={!environment.front || !(panelShown || side.at === "environment")} {...(environment.computer !== undefined ? { pick: { computer: environment.computer, n: environment.asked } } : {})} /> : null}
      {screenAlone ? (
        <aside className="panel bot-tabs" data-col="panel" aria-label={windowText("moss.bots.screen")}>
          <UltraThinMaterial as="header" surface="bar" className="panel__head">
            <h2>{windowText("moss.bots.screen")}</h2>
            <button type="button" className="icon-button" aria-label={windowText("moss.bots.closeTheScreen")} title={windowText("moss.bots.close")} onClick={() => onEnvironment({ open: false, front: false })}><MossIcon name="close" size={17} /></button>
          </UltraThinMaterial>
          <HostSlot host={environmentHost.current} />
        </aside>
      ) : null}
      <Catalogue.Provider value={catalogue}><OpenEditor.Provider value={openEditor}>
      {bot !== undefined ? <SideStrip bots={view.bots} open={side.open} readAgain={panelCloses + (view.routinesRev ?? 0)} pluginsRev={view.settingsRev ?? 0} {...(side.file !== undefined ? { file: side.file } : {})} {...(side.owner !== undefined ? { owner: side.owner } : {})} wide={side.wide === true} onFile={(file, owner) => { if (file !== undefined) tabs.open(sentFile(owner ?? bot.id, file)); else setSide((s) => ({ ...s, file, owner })); }} onBot={toBot} onWide={(wide) => setSide((s) => ({ ...s, wide }))} {...(side.at !== undefined ? { at: side.at } : {})} bot={bot} onPlugin={(id) => setSettings({ section: "plugins", item: id })} onSettings={() => setBotPanel(bot.id)}
        environment={{ open: environment.open, front: environment.front, asked: environment.asked, host: environmentHost.current, onChange: onEnvironment }}
        onAt={(at) => { setSide((s) => ({ open: true, ...(at !== undefined ? { at, wide: s.wide } : {}) })); setEnvironment((e) => at === "environment" ? { ...e, open: true, front: true } : { open: false, front: false, asked: e.asked }); }} /> : null}
      </OpenEditor.Provider></Catalogue.Provider>
      {view.connection.kind === "connected" ? <PortraitMaker bots={view.bots} {...(bot !== undefined ? { open: bot.id } : {})} rev={view.settingsRev ?? 0} /> : null}
      {/* Settings and a bot's panel are dialogs over the window, as in MOSS Code. A card waiting in the window comes first: they step
          aside (kept as they are) and are back once no card waits. */}
      {settings !== undefined ? (
        <SettingsPage
          bots={view.bots} botsRun={view.botsRun} pairing={view.pairing} devicesRev={view.devicesRev ?? 0} settingsRev={view.settingsRev ?? 0} botsRev={view.botsRev ?? 0} aside={dialogAside} waits={waitsLine} asks={dialogCards}
          {...(settings.section !== undefined ? { section: settings.section } : {})} {...(settings.item !== undefined ? { item: settings.item } : {})}
          onClose={() => setSettings(undefined)}
          onSetupGuide={() => {
            setSettings(undefined);
            const saved = resume.current ?? view.checkpoint;
            setGuideStep(view.setup?.ready && (saved === "face" || saved === "model") ? saved : "providers");
            setGuide("open");
          }}
          onWatchScreen={(c) => { setSettings(undefined); if (bot !== undefined) setSide({ open: true, at: "environment" }); else setPanel(true); setEnvironment((e) => ({ open: true, front: true, computer: c, asked: e.asked + 1 })); }}
        />
      ) : null}
      {windowCards}
      {look !== undefined && view.bots.some((b) => b.id === look) ? (
        <BotLook key={look} bot={view.bots.find((b) => b.id === look)!} aside={dialogAside} rev={view.settingsRev ?? 0} onClose={() => { setLook(undefined); if (fromMenu.current) document.querySelector<HTMLElement>(`[data-bot-row="${CSS.escape(look)}"]`)?.focus(); }} />
      ) : null}
      {botPanel !== undefined && settings === undefined && view.bots.some((b) => b.id === botPanel) ? (
        <BotPanel
          key={botOpens} bot={view.bots.find((b) => b.id === botPanel)!} aside={dialogAside} waits={waitsLine} asks={dialogCards} rev={(view.settingsRev ?? 0) + (view.botsRev ?? 0)} {...(botTab !== undefined ? { tab: botTab } : {})}
          onClose={() => { const id = botPanel; setBotPanel(undefined); setBotTab(undefined); document.querySelector<HTMLElement>(`[data-bot-row="${CSS.escape(id)}"]`)?.focus(); }}
        />
      ) : null}
    </div>
  );
}

const root = document.getElementById("moss");
// MOSS's thin scroll bars where the OS draws classic ones (Linux, Windows; window.css holds the rule): every list, page and panel here.
markThinBars(document.documentElement, navigator.platform);
// Native caption controls can be on either side. Their free rectangle changes with DPI, maximization and full screen.
document.documentElement.dataset.os = MAC ? "mac" : navigator.platform.startsWith("Win") ? "windows" : "linux";
if (root !== null) {
  const menu = window.location.hash === "#menu";
  if (menu) {
    document.documentElement.classList.add("menu-window");
    document.getElementById("moss-start")?.remove();
  }
  createRoot(root, { onCaughtError }).render(menu ? <MenuPanel /> : <App />);
}
