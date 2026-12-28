// The SDK's two full examples (packages/plugin-sdk/examples), each a third-party plugin installed from its folder the
// user's way, in the window the UI steps drive. Together they prove what a third-party plugin gets, and what the rule
// between them costs:
//
// * example-notes stays inside (no network, no capability). Installed on the Plugins page (main's picker, which the run
//   points at its folder), its OK card names its cardless tools, its hook and nothing of a network; pressed, it runs (it
//   brings no bot: G8). In a code session on MOSS's own agent: `add_note` (contained) and `list_notes` (readOnly) run with
//   no card, and `delete_note` cards; each tool row carries its title, and a result its display; its tool.after hook
//   counts its own tools' calls only; the skill loads through Glossary; the agent definition starts a code session on
//   MOSS's own agent with no card. The composer's slash menu runs /note as the user. Its page (the sidebar's Notes entry,
//   a TSX client) reads through its host half and follows its own setting when the page's switch changes it, and when its
//   control on the Plugins page does (neither asks: the setting feeds nothing the plugin runs or reaches). Turned off
//   on the Plugins page, its frames and its layer's connection go; removed on its sealed card, its folder and its synced
//   store go.
// * example-weather reaches outside (its own host, notifications). The run copies it and points its host at a local
//   site of its own (the run never reaches the real network). Its OK card names the host and the notifications, and
//   says its readOnly and contained tools still ask; its key goes in through the app's own key dialog; each tool call
//   cards; its forecast reaches the site through its proxy with that key; /rain-alert sends a notification (a headless
//   run shows none, and the app says so); muted on the Plugins page, the next alert is refused.
//
// Nothing here opens a window or reaches the network: the app runs headless, and the weather site listens on 127.0.0.1.
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLIPPED_AWAY_JS, type Cdp } from "./cdp";
import { pluginsView } from "./plugins-page";
import type { MossClient } from "./client";
import { scaled } from "./time-scale";
import { toolNamed } from "./fake-anthropic";

export const EXAMPLE_NOTES_STEP = "example-notes (stays inside), from its folder on the Plugins page: its OK card names its cardless tools and no network; contained and readOnly tools run with no card, the other cards; its tool.after hook (its own tools only), skill, agent definition, /note, its TSX page (host.call, its own setting changed with no card from the page and from the Plugins page), locales (its page in its Japanese words when the user's language is Japanese, and back); turned off, then removed";
export const EXAMPLE_WEATHER_STEP = "example-weather (reaches outside), from its folder on the Plugins page: its OK card names its host and notifications and says its tools still ask; its key through the key dialog; each call cards; its forecast reaches its host through its proxy with that key; /rain-alert notifies and a card arriving takes the notification down, and it is refused once muted on the Plugins page";

export const EXAMPLES = resolve(import.meta.dir, "..", "..", "packages", "plugin-sdk", "examples");

type Ev = Record<string, unknown> & { type?: string; seq?: number };
interface Card { id: string; kind: string; change?: string; session?: string; pluginId?: string }

export interface ExampleCtx {
  cdp: Cdp;
  /** lane HS: the background host's DevTools when the run starts one: the island and the background parts are its documents
   *  then; without it they are the window's own (`cdp`). */
  islandCdp?: Cdp;
  rpc: MossClient;
  /** The daemon's home (the plugin stores, the plugins' folders). */
  home: string;
  /** The run's temp folder (the weather copy goes here). */
  root: string;
  /** The user's home, where an agent's folder may be. */
  userHome: string;
  /** The run's throwaway keychain file (its path is the value of the variable a test-marked core needs to start). */
  keychainFile: string;
  appLog(): string;
  /** The engine's own log (this run's `daemon-<n>.log`), when the run hands it over: a wait that runs out quotes its lines. */
  daemonLog?(): string;
  /** The fake's requests: `body` is the request as sent (its prompt, never a key). */
  requests(): { lastUserText: string; toolUse?: string; toolResult?: { text: string; isError: boolean; images?: number }; tools: string[]; body?: unknown; answered?: string; refused?: unknown }[];
  /** The user's own `moss-core app <words>` (the target's CLI), where the run has it. */
  appCli?(words: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Points main's picker (the test build's) at a folder for the next pick. */
  pick(folder: string): void;
  /** Waits for a pending card `match` picks and presses its Approve in the window; its id. */
  pressCard(what: string, match: (card: Card) => boolean): Promise<string>;
  /** Approves a pending card over RPC, as the app's sealed frame does (the clean-up after a step, which no press may
   *  hang on: a card left from a failed turn can hold the island). */
  approveCard(id: string): Promise<void>;
  /** A turn whose cards are answered with "Always allow" over RPC (the browser row's kept answer); only the runs that need it give one. */
  alwaysTurn?: (session: string, text: string, ms?: number) => ReturnType<ExampleCtx["turn"]>;
  /** A turn whose cards are pressed for real with "Always allow" where they are drawn (the browser row's first js call). */
  pressAlwaysTurn?: (session: string, text: string, ms?: number) => ReturnType<ExampleCtx["turn"]>;
  /** A turn whose cards are each answered over RPC with the option `pick` names; only the runs that need it give one. */
  answerTurn?: (session: string, text: string, ms: number, pick: (card: Card) => string) => ReturnType<ExampleCtx["turn"]>;
  /** A turn whose cards are all answered no over RPC (a plugin's own question refused); only the runs that need it give one. */
  denyTurn?: (session: string, text: string, ms?: number) => ReturnType<ExampleCtx["turn"]>;
  /** A turn that runs `inspect` while its card is pending (the island open), then presses the card as `turn` does; only the browser row's run gives one. */
  inspectTurn?: (session: string, text: string, ms: number, inspect: () => Promise<void>) => Promise<{ events: Ev[]; cards: string[]; changes: string[] }>;
  /** Answers a pending card no over RPC, as the app's sealed frame does (a step's clean-up of a card it left waiting). */
  denyCard(id: string): Promise<void>;
  /** Pictures the active editor once per appearance with the document the row just opened. */
  pictureOpenEditor?(key: string): Promise<void>;
  /** Sets the app's dark or light for a render (the run's appearance file); only a run that renders gives one. */
  setAppearance?(scheme: "dark" | "light" | "system"): void;
  /** Main presses a key chord in the window (`webContents.sendInputEvent`, from a file the build watches): down and up, or
   *  with `type` one event of a held key (its down, an auto-repeat, its up); only the runs that set the file give one. */
  pressKey?(key: string, modifiers: string[], type?: "down" | "repeat" | "up"): void;
  /** Quits the app and starts it again on the same engine; `cdp`, `rpc` and the logs of this ctx are the new app's afterwards.
   *  Only a run that owns its app gives one. `closed` runs while neither the app nor its engine does. */
  restartApp?(closed?: () => Promise<void>): Promise<void>;
  /** Says whether MOSS's window is in front (the app's test seam: a headless window is never the focused one). */
  setMainFront?(front: boolean): void;
  /** Asks the test build's window seam to say in the app's log how Electron has the main window (window-read.ts); runs that start the
   *  app with the seam give one. */
  readWindow?(): void;
  /** Lets the fake provider's turns `ACCEPTANCE-FAIL-<id>` succeed from now on (Try again, on the conversation copy). */
  healFake?(id: string): void;
  /** Sends a message in a session and waits for the turn; its events and the cards it raised (answered yes over RPC). */
  turn(session: string, text: string, ms?: number): Promise<{ events: Ev[]; cards: string[]; changes: string[] }>;
  history(session: string): Promise<Ev[]>;
  /** The report the scripted model's child agent gives (fake-anthropic.ts CHILD_REPORT). */
  childReport: string;
}

class Failed extends Error {}
export const fail = (m: string): never => { throw new Failed(m); };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, dump?: () => Promise<string>): Promise<T> {
  const long = scaled(ms);
  const end = Date.now() + long;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) fail(`${what}: not within ${Math.round(long / 1000)} s${dump === undefined ? "" : ` (${await dump().catch(() => "?")})`}`);
    await sleep(400);
  }
}

/** The moss tree's documents (the shell, the sidebar, the Plugins page), and Alpha's own frames (her controls). */
/** Deletes a session a row made, and answers the card the engine asks with: one left open lies over Settings, and over the window, in the rows after. */
export async function deleteSession(ctx: Pick<ExampleCtx, "rpc" | "approveCard">, id: string): Promise<void> {
  const { card } = await ctx.rpc.request<{ card?: string }>("session.delete", { id, confirm: true });
  if (card !== undefined) await ctx.approveCard(card);
}
export const treeDocs = async (cdp: Cdp) => (await cdp.documents()).filter((d) => d.url.startsWith("moss-plugin://moss/") || d.url.startsWith("moss-plugin://alpha"));
/** An added (plugin) panel put open or closed by its title. The side panel is one row of tabs: a panel is open when it has a tab, and the
 *  shell gives a plugin no button of its own. Opening: the tab is fronted if there is one; else the panel is shown (its button), the row's
 *  + pressed (and "More panels" in the + menu when the row is narrow) and the panel's item on the options page picked. Closing: the tab is
 *  fronted and its close mark pressed. Idempotent (a panel already as asked is left). Says which way it went ("bar": a tab pressed, "menu": the
 *  options page used, "already": nothing to do); on failure it names what it saw.
 *  `aim` is kept for the callers that pass it; the tab row's marks are read at the press and need no aim. */
export type AimTrace = { first?: { x: number; y: number }; last?: { x: number; y: number }; misses: number; under: string };

/** What one shell document shows of the panel: the tab titled `title` (and whether it is in front), whether the panel and its options page show,
 *  the + menu's "More panels" item, and the options page's item titled `title`. */
// A numbered sibling has the same stable kind as the first tab. Resolve
// the actual row once, so a close cannot hit Files or a same-named sibling.
export const panelFacts = (title: string, panelId?: string) => `(() => {
  const title = ${JSON.stringify(title)};
  const id = ${JSON.stringify(panelId ?? null)};
  const q = (s) => document.querySelector(s);
  const tabs = [...document.querySelectorAll('[data-panel-tab] [role=tab]')];
  const row = tab => tab.closest('[data-panel-tab]');
  const kind = tab => row(tab).getAttribute('data-panel-type');
  const key = tab => row(tab).getAttribute('data-panel-tab');
  const typed = tabs.filter(tab => kind(tab) === title);
  const matches = id !== null ? tabs.filter(tab => key(tab) === id || (key(tab).startsWith(id + ':') && /^\\d+$/.test(key(tab).slice(id.length + 1))))
    : typed.length ? typed : tabs.filter(tab => tab.title === title);
  const tab = matches.find(tab => tab.getAttribute('aria-selected') === 'true') ?? matches[0];
  // A row says its panel's name on a line of its own; what the panel holds and its keys may stand after it.
  const option = [...document.querySelectorAll('[data-panel-option]')].find((e) => (e.innerText || '').split('\\n').some((l) => l.trim() === title));
  return JSON.stringify({ tab: tab && key(tab), front: !!tab && tab.getAttribute('aria-selected') === 'true', panel: !!q('.cl-panel'), button: !!q('button[data-panel-button]'), options: !!q('[data-panel-options]'), more: !!q('[data-more-panels]'), plus: !!q('button[aria-label="New tab"]'), option: !!option });
})()`;
type PanelFacts = { tab?: string; front: boolean; panel: boolean; button: boolean; options: boolean; more: boolean; plus: boolean; option: boolean };

export async function setOwnPanel(cdp: Cdp, title: string, open: boolean, ms = 45_000, o: { aim?: AimTrace; panelId?: string } = {}): Promise<"bar" | "menu" | "already"> {
  // Files and the editor can both be called Budget.xlsx. Address the editor by its stable view id.
  const tried: string[] = [];
  const press = async (session: string, selector: string, text?: string): Promise<boolean> => {
    const c = await cdp.centerOf(session, selector, text).catch(() => undefined);
    if (c === undefined) return false;
    await cdp.click(session, c.x, c.y);
    await sleep(500);
    return true;
  };
  return until(`the ${title} panel ${open ? "opened" : "closed"} (its tab, else the options page)`, ms, async () => {
    for (const d of await treeDocs(cdp)) {
      const raw = await cdp.evaluate(d.session, panelFacts(title, o.panelId)).catch(() => null);
      if (typeof raw !== "string") continue;
      const f = JSON.parse(raw) as PanelFacts;
      if (!f.button) continue; // not the shell's document
      const pill = `[data-panel-tab=${JSON.stringify(f.tab)}]`;
      const tabSel = `${pill} [role=tab]`;
      const closeSel = `${pill} button.cl-panel-tabs__close`;
      if (open) {
        if (f.tab && f.front && f.panel) return "already" as const;
        if (f.tab) { if (await press(d.session, tabSel)) { tried.push("its tab"); return "bar" as const; } continue; }
        if (!f.panel) { if (await press(d.session, "button[data-panel-button]")) tried.push("the panel button"); continue; }
        if (f.option) { if (await press(d.session, "[data-panel-option]", `=${title}`)) { tried.push("the options page"); return "menu" as const; } continue; }
        if (f.more) { if (await press(d.session, "[data-more-panels]")) tried.push("More panels"); continue; }
        if (f.plus && !f.options && (await press(d.session, 'button[aria-label="New tab"]'))) tried.push("the + button");
        continue;
      }
      if (!f.tab) return "already" as const;
      // Its close mark shows on the tab in front: front it first.
      if (!f.front) { if (await press(d.session, tabSel)) tried.push("its tab"); continue; }
      if (await press(d.session, closeSel)) { tried.push("its close mark"); return "bar" as const; }
    }
    return undefined;
  }, async () => `tried: ${tried.join(", ") || "nothing found to press"}; the panel's tabs and buttons: ${(await Promise.all((await treeDocs(cdp)).map((d) => cdp.evaluate(d.session, "[...document.querySelectorAll('[data-panel-tab] [role=tab], [data-panel-option], button[data-panel-button], button[data-more-panels]')].map((b) => (b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || '').trim() + (b.getAttribute('aria-selected') !== null ? '=' + b.getAttribute('aria-selected') : '')).join(', ')").catch(() => "")))).filter(Boolean).join(" | ") || "none"}`);
}

/** One press on an added panel's tab or option as it stands: false when it is nowhere to be found. */
export async function pressOwnPanel(cdp: Cdp, title: string): Promise<boolean> {
  for (const d of await treeDocs(cdp)) {
    const raw = await cdp.evaluate(d.session, panelFacts(title)).catch(() => null);
    const id = typeof raw === "string" ? (JSON.parse(raw) as PanelFacts).tab : undefined;
    const c = id === undefined ? undefined : await cdp.centerOf(d.session, `[data-panel-tab=${JSON.stringify(id)}] [role=tab]`).catch(() => undefined);
    if (c !== undefined) { await cdp.click(d.session, c.x, c.y); return true; }
    const o = await cdp.centerOf(d.session, "[data-panel-option]", `=${title}`).catch(() => undefined);
    if (o !== undefined) { await cdp.click(d.session, o.x, o.y); return true; }
  }
  return false;
}

export const openOwnPanel = (cdp: Cdp, title: string, ms?: number, o?: { aim?: AimTrace }) => setOwnPanel(cdp, title, true, ms, o);
export const closeOwnPanel = (cdp: Cdp, title: string, ms?: number, panelId?: string) => setOwnPanel(cdp, title, false, ms, panelId === undefined ? {} : { panelId });

/** Read the shell's tab separately from the editor header. A fallback glyph has no data-own-icon. */
export async function checkEditorTab(ctx: ExampleCtx, plugin: string, key: string, file: string): Promise<void> {
  const { cdp } = ctx;
  const id = JSON.stringify(plugin + "#" + key);
  const prefix = JSON.stringify(plugin + "#" + key + ":");
  const selector = `:is([data-panel-tab=${id}], [data-panel-tab^=${prefix}]) [role=tab]`;
  const icon = `/_t/${plugin}/assets/${key}.svg`;
  await until(`${file} on the ${key} tab with ${icon}`, 10_000, async () => {
    for (const d of await treeDocs(cdp)) {
      const ok = await cdp.evaluate(d.session, `(() => {
        const tabs = [...document.querySelectorAll(${JSON.stringify(selector)})];
        const tab = tabs.find(t => t.getAttribute('aria-selected') === 'true') ?? tabs.find(t => t.title === ${JSON.stringify(file)});
        return tab?.title === ${JSON.stringify(file)} && tab.querySelector('[data-own-icon]')?.getAttribute('data-own-icon') === ${JSON.stringify(icon)};
      })()`).catch(() => false);
      if (ok === true) return true;
    }
    return undefined;
  });
  console.error(`acceptance: ${plugin}#${key} tab shows ${file} with ${icon}`);
  await ctx.pictureOpenEditor?.(key);
}

/** The window's own sidebar's items: the stock sidebar is beside every tab, Alpha's too (Bots doesn't offer a bot the sidebar). */
export const SIDEBAR_ITEMS = ".cl-sidebar button, .cl-sidebar a, .cl-sidebar [role=link]";
export const layerDocs = async (cdp: Cdp, id: string) => (await cdp.documents()).filter((d) => d.url.startsWith(`moss-plugin://${id}/`));
/** True when NO frame of the plugin's layer is drawn: none listed and none that failed to answer (a silent frame is not known to be gone). */
export const layerGone = (cdp: Cdp, id: string) => cdp.absent((u) => u.startsWith(`moss-plugin://${id}/`));
export const frames = async (cdp: Cdp) => (await cdp.documents()).map((d) => `${d.url.slice(0, 50)}: ${d.text.replace(/\s+/g, " ").slice(0, 80)}`).join(" || ");

async function clickIn(cdp: Cdp, what: string, docs: () => Promise<{ session: string }[]>, selector: string, text?: string, ms = 20_000): Promise<void> {
  // A document can load again between finding the element and pressing it (the app loads a window's document again to frame a
  // layer installed after it was served, and each install does): the session found is then gone ("Session with given id not
  // found"), and the element is found anew in the document that replaced it. Only that answer is taken for a reload.
  for (let attempt = 0; ; attempt++) {
    const at = await until(what, ms, async () => {
      for (const d of await docs()) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) return { session: d.session, c };
      }
      return undefined;
    }, () => frames(cdp));
    try {
      await cdp.click(at.session, at.c.x, at.c.y);
      return;
    } catch (err) {
      if (attempt >= 3 || !/Session with given id not found/.test(String((err as Error).message))) throw err;
      await sleep(500);
    }
  }
}
export const clickTree = (cdp: Cdp, what: string, selector: string, text?: string, ms?: number) => clickIn(cdp, what, () => treeDocs(cdp), selector, text, ms);

/** Presses the small window's own Stop, while a call uses the whole screen: once the window is small and the button stands still, as a person would. Pressed while
 *  it was still being laid out, the press landed where the button had been: on the large window's place for it (run 51888733207), or on the strip the window is
 *  dragged by (run 51911477329), and no Stop was heard. The window's size then. */
export async function pressSmallStop(cdp: Cdp): Promise<string> {
  const at = async () => {
    for (const d of await treeDocs(cdp)) {
      const seen = await cdp.evaluate(d.session, "(() => { if (document.querySelector('.cl-window')?.hasAttribute('data-small') !== true) return null; const b = document.querySelector('.cl-small__stop')?.getBoundingClientRect(); return b === undefined ? null : [innerWidth, innerHeight, b.x, b.y].join(' '); })()").catch(() => null);
      if (typeof seen === "string") return seen;
    }
    return undefined;
  };
  let last: string | undefined, same = 0;
  const place = await until("the small window's Stop to stand still", scaled(6_000), async () => { const now = await at(); same = now !== undefined && now === last ? same + 1 : 0; last = now; return same >= 2 ? now : undefined; });
  await clickTree(cdp, "the small window's Stop", ".cl-small__stop");
  return place.split(" ").slice(0, 2).join("x");
}

/** Clicks the element one of whose lines, or whose accessible name, is exactly `text` (the sidebar's Notes entry, beside
 *  Notes keeper; a bot's row, its initial on a line of its own). */
export async function clickExact(cdp: Cdp, what: string, selector: string, text: string, ms = 20_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.evaluate(d.session, `(() => {
        ${CLIPPED_AWAY_JS}
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => (e.innerText || '').split('\\n').some((l) => l.trim() === ${JSON.stringify(text)}) || e.getAttribute('aria-label') === ${JSON.stringify(text)});
        if (!el) return null;
        // A long list (the sidebar on a home with many sessions) scrolls: the entry is brought into view first, as a person does,
        // or its centre lies outside the pane and the press lands on nothing.
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        if (clippedAway(el, r.left + r.width / 2, r.top + r.height / 2)) return { clipped: true };
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`).catch(() => null) as { x: number; y: number; clipped?: boolean } | null;
      if (c !== null && c !== undefined && c.clipped === true) throw new Error(`${what}: the target is not on screen (it stays outside its pane's visible box after scrolling)`);
      if (c !== null && c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => frames(cdp));
  await cdp.click(at.session, at.c.x, at.c.y);
}

export async function escape(cdp: Cdp): Promise<void> {
  for (const d of await treeDocs(cdp)) for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, d.session).catch(() => undefined);
  await sleep(300);
}

/** The Plugins page from the sidebar, on one of its views. */
export async function pluginsPage(cdp: Cdp, view: "add" | "installed"): Promise<void> {
  await escape(cdp);
  // A Settings dialog an earlier step left open, which the key didn't close: its own close button (the sidebar is under it).
  for (const d of await treeDocs(cdp)) await cdp.evaluate(d.session, "document.querySelector('.cl-settings__close')?.click()").catch(() => undefined);
  // The window's document can load again just after a plugin with a layer is installed, which puts the route back to the
  // shell's first page: the sidebar's entry is pressed again until the page stands (the Plugins page step does the same).
  // The first press waits 30 s: the first thing a fresh app does in a shard of its own took ~20 s to open the page under load.
  let up = false;
  for (let attempt = 0; attempt < 3 && !up; attempt++) {
    await clickTree(cdp, "the sidebar's Plugins entry", SIDEBAR_ITEMS, "Plugins");
    up = await until("the Plugins page", attempt === 0 ? 30_000 : 8_000, async () => {
      for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, "!!document.querySelector('[data-plugins-view]')").catch(() => false)) === true) return true;
      return undefined;
    }).then(() => true, () => false);
  }
  if (!up) throw new Error(`the Plugins page: not after 3 presses of the sidebar's Plugins entry (frames: ${await frames(cdp)})`);
  const read = async (js: string): Promise<unknown> => {
    for (const d of await treeDocs(cdp)) { const v = await cdp.evaluate(d.session, js).catch(() => null); if (v !== null && v !== undefined) return v; }
    return undefined;
  };
  await pluginsView({ read, press: (what, selector, text) => clickTree(cdp, what, selector, text) }, view);
}

/** Installs a folder through the Plugins page (Add, Choose a folder…, Install) and returns its OK card's id and text,
 *  read before it is pressed; then presses it in the window. */
export async function installFromPage(ctx: ExampleCtx, folder: string, id: string): Promise<{ card: string; text: string }> {
  const { cdp, rpc } = ctx;
  const name = folder.split(/[\\/]/).pop()!;
  // The window's document loads again when a plugin's layer was installed after it was served ("layers: mN loads again", about a second after the
  // approval of the plugin installed just before, and a second time for its client), which drops the Add tab and what it had chosen. It can come
  // between the page opening and the picker's answer, or after the chosen folder's name stood and before the Install press landed (`cards` row 58,
  // run 44867088957: A's OK pressed 04:38:59.98, "m2 loads again" 04:39:00.97, "m20 loads again" 04:39:01.74; B's Install press never reached the
  // core and the Add page ended with nothing chosen). So the whole of it is done again, up to three times, until the chosen folder's name stands
  // AND the press reached the core (the plugin's record or its OK card exists within 15 s); a press that did not land with no reload in the app's
  // log since the attempt began is not done again: the wait below then fails as before and says what the page showed.
  const reloads = (): number => (ctx.appLog().match(/loads again/g) ?? []).length;
  const landed = async (): Promise<boolean> => (await rpc.request<{ cards: Card[] }>("card.list").then((r) => r.cards.some((c) => c.kind === "plugin-ok" && c.pluginId === id), () => false)) || (await rpc.request("plugin.get", { id }).then(() => true, () => false));
  for (let attempt = 0; ; attempt++) {
    const before = reloads();
    ctx.pick(folder);
    await pluginsPage(cdp, "add");
    await clickTree(cdp, "Choose a folder…", "button", "Choose a folder");
    const chosen = await until(`the chosen folder's name (${name})`, 15_000, async () => {
      for (const d of await treeDocs(cdp)) if (String(await cdp.evaluate(d.session, "document.body.innerText").catch(() => "")).includes(`Chosen: ${name}`)) return true;
      return undefined;
    }).then(() => true, (err) => { if (attempt >= 2) throw err; return false; });
    if (!chosen) continue;
    await clickTree(cdp, `Install ${name}`, "button", `Install ${name}`);
    const reached = await until(`${id}'s Install press reaching the core`, 15_000, async () => ((await landed()) ? true : undefined)).then(() => true, () => false);
    if (reached || attempt >= 2 || reloads() === before) break;
  }
  const card = await until(`${id}'s OK card`, 60_000, async () => (await rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === id)).catch(async (err: unknown) => {
    // A card that never came (`cards` row 57: run 44210338753 twice, run 44219354846 once): say what the core held at the end of the wait, which names
    // the cause: the plugin's record, whether its folder is in the plugins folder, the pending cards. In run 44219354846 it held none of the three: the
    // press on Install never reached the core, a lost press on the Plugins page (not a slow install), which is not retried here.
    const said = await rpc.request<{ plugin: { state: string } }>("plugin.get", { id }).then((r) => `plugin.get says ${r.plugin.state}`, (e: unknown) => `plugin.get: ${String((e as Error).message).slice(0, 120)}`);
    const cards = await rpc.request<{ cards: Card[] }>("card.list").then((r) => r.cards.map((c) => `${c.kind}${c.pluginId ? `:${c.pluginId}` : ""}`).join(", ") || "none", () => "card.list failed");
    // And what the page showed (`cards` row 58, runs 44824696229 and 44844529683, both on the second plugin: the press never reached the core and the page ended on
    // "Choose a folder…" with nothing chosen): whether the chosen folder and its Install button were still there, and what the page logged.
    const page: string[] = [];
    for (const d of await treeDocs(cdp)) {
      const t = String(await cdp.evaluate(d.session, "document.body.innerText").catch(() => ""));
      if (t.includes("the original stays as it is")) page.push(`${t.includes(`Chosen: ${name}`) ? `still says "Chosen: ${name}"` : "no longer says what was chosen"}, ${(await cdp.evaluate(d.session, `[...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes(${JSON.stringify(`Install ${name}`)}))`).catch(() => false)) === true ? `has its "Install ${name}" button` : `has no "Install ${name}" button`}`);
    }
    const logged = cdp.console.filter((e) => e.level === "exception" || e.level === "error").slice(-4).map((e) => e.text.slice(0, 140)).join(" | ");
    throw new Error(`${(err as Error).message} (at the end of the wait: ${said}; its folder ${existsSync(join(ctx.home, "plugins", id)) ? "is" : "is not"} in the plugins folder; pending cards: ${cards}; the Add page ${page.join("; ") || "was not found"}; the page logged: ${logged || "nothing"})`);
  });
  const text = JSON.stringify((await rpc.request<{ card: unknown }>("card.get", { id: card.id })).card);
  await ctx.pressCard(`${id}'s OK card`, (c) => c.id === card.id);
  await until(`${id} running after its OK`, 60_000, async () => ((await stateOf(rpc, id)) === "running" ? true : undefined));
  return { card: card.id, text };
}

const stateOf = async (rpc: MossClient, id: string) => (await rpc.request<{ plugin: { state: string } }>("plugin.get", { id }).catch(() => undefined))?.plugin.state;

/** Opens a plugin's detail on the Plugins page (Installed → its row's Open). */
export async function openDetail(cdp: Cdp, name: string): Promise<void> {
  await pluginsPage(cdp, "installed");
  await clickTree(cdp, `Open ${name}`, `button[aria-label=${JSON.stringify(`Open ${name}`)}]`);
}

/** Turns a plugin off on its detail, and removes it on its sealed card. */
async function turnOffAndRemove(ctx: ExampleCtx, id: string, name: string): Promise<string> {
  const { cdp, rpc } = ctx;
  await openDetail(cdp, name);
  await clickTree(cdp, "Turn off", "button", "Turn off");
  await until(`${id} off`, 20_000, async () => ((await stateOf(rpc, id)) === "off" ? true : undefined));
  await clickTree(cdp, "Remove…", "button", "Remove");
  const removal = await ctx.pressCard(`${id}'s removal card`, (c) => c.kind === "change" && c.change === "plugin-remove");
  await until(`${id} removed`, 30_000, async () => ((await rpc.request("plugin.get", { id }).then(() => false, () => true)) ? true : undefined));
  return removal;
}

/** The plugins that list `tool` to the bots now (the engine's own listing, the Tools tab's: `tool.permissions`). A bundled
 *  plugin's host lists its tools a moment after the engine starts, and the first turn after a start is held for that only
 *  MCP_FIRST_TURN_BUNDLED_WAIT_MS (3 s, packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts) before it goes ahead without
 *  them: on a loaded runner a row's first call of a bundled plugin's tool reached a turn that was not offered it. */
export async function pluginsListing(ctx: Pick<ExampleCtx, "rpc">, tool: string): Promise<string[]> {
  const r = await ctx.rpc.request<{ plugins: { pluginId: string; tools: { name: string }[] }[] }>("tool.permissions", {});
  return r.plugins.filter((p) => p.tools.some((t) => t.name === tool)).map((p) => p.pluginId);
}

/** Waits until a plugin lists `tool` (the real condition for a turn to be offered it), before the row's first turn that calls it. */
export async function waitToolListed(ctx: Pick<ExampleCtx, "rpc" | "daemonLog">, tool: string): Promise<void> {
  await until(`a plugin to list ${tool} to the bots (tool.permissions)`, 90_000, async () => ((await pluginsListing(ctx, tool).catch(() => [])).length > 0 ? true : undefined),
    async () => `the engine's plugin listing lines: ${pluginListingLines(ctx)}`);
}

/** The engine's own lines about its plugins' listings (`plugin MCP <plugin>/<server>: …`, which end in "; trying again in N s",
 *  "(after K tries)" or "it isn't tried again by itself now"), the lines saying a first turn went ahead without a plugin's tools
 *  (plugin-mcp.ts) and the agents' "plugins' tools changed" lines (agents/manager.ts), the last 12, for a wait on a listing that ran out
 *  or a turn that was not offered a tool. */
export function pluginListingLines(ctx: Pick<ExampleCtx, "daemonLog">): string {
  if (ctx.daemonLog === undefined) return "the run gave no engine log here";
  const lines = ctx.daemonLog().split(/\r?\n/).filter((l) => /plugin MCP \S+\/|plugin MCP: the first turn after the start went ahead without|\[agents\] .*the plugins' tools changed/.test(l)).slice(-12).map((l) => l.trim().slice(0, 300));
  return lines.length === 0 ? "none" : lines.join(" | ");
}

/** What to add to "no <tool> was called": whether the engine lists the tool now, so a tool that was not offered to the turn
 *  (listed since: the turn started before the listing) reads differently from one that was offered and not called. */
export async function listedNote(ctx: Pick<ExampleCtx, "rpc">, tool: string): Promise<string> {
  try {
    const by = await pluginsListing(ctx, tool);
    return by.length > 0 ? `${tool} is listed by ${by.join(", ")} now, so the turn started before the listing reached it` : `no plugin lists ${tool} now`;
  } catch {
    return "the engine's listing could not be read";
  }
}

/** One turn on a session: its one tool call (the fake's ACCEPTANCE-CALL) and its result, and the cards it raised. */
/** An editor tool's answer without its first line, which names the document (`In A.xlsx (the Sheets panel):`). */
export const answerOf = (text: string): string => text.replace(/^In .*?\((?:the [^)]*|without the panel)\):\s+/, "");

export async function callTurn(ctx: ExampleCtx, session: string, tool: string, input: Record<string, unknown>, opts: { always?: boolean; deny?: boolean; pressAlways?: boolean; answer?: (card: Card) => string } = {}): Promise<{ called: string; result: { text: string; isError: boolean }; cards: string[]; changes: string[]; events: Ev[] }> {
  const seen = ctx.requests().length;
  // A directive inside the input (an agent's brief, `ACCEPTANCE-CHILD …`) is written as JSON's escape, so the fake reads
  // the line's newest directive as this call, and the tool still gets the words (JSON.parse undoes it).
  const text = `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input).replace(/ACCEPTANCE-/g, "ACCEPTANCE\\u002D")}`;
  const t = opts.answer !== undefined ? await (ctx.answerTurn ?? fail("this run has no turn that picks a card's answer"))(session, text, 150_000, opts.answer) : opts.deny === true ? await (ctx.denyTurn ?? fail("this run has no turn that answers a card no"))(session, text, 150_000) : opts.pressAlways === true ? await (ctx.pressAlwaysTurn ?? ctx.alwaysTurn ?? fail("this run has no turn that answers a card with Always allow"))(session, text, 150_000) : opts.always === true ? await (ctx.alwaysTurn ?? fail("this run has no turn that answers a card with Always allow"))(session, text, 150_000) : await ctx.turn(session, text, 150_000);
  const mine = ctx.requests().slice(seen);
  const called = mine.map((r) => r.toolUse).filter((x): x is string => x !== undefined).find((x) => toolNamed(x, tool));
  const result = mine.map((r) => r.toolResult).filter((x): x is { text: string; isError: boolean } => x !== undefined).at(-1);
  const said = () => `events: ${[...new Set(t.events.map((e) => String(e.type)))].join(", ") || "none"}; notices: ${t.events.filter((e) => e.type === "hook_notice").map((e) => JSON.stringify(e).slice(0, 400)).join(" | ") || "none"}; errors: ${t.events.filter((e) => /error/.test(String(e.type)) || e.stopReason === "error").map((e) => String(e.message ?? e.error ?? e.text ?? JSON.stringify(e)).slice(0, 200)).join(" | ") || "none"}; ${mine.length} request(s) reached the model (answered ${mine.map((r) => `${r.answered}${r.refused !== undefined ? ` ${String(r.refused).slice(0, 120)}` : ""}, ${r.tools.length} tools`).join("; ") || "none"})`;
  if (called === undefined) {
    const offered = (mine.find((r) => r.tools.length > 0)?.tools ?? []).filter((x) => toolNamed(x, tool)).join(", ");
    fail(`no ${tool} was called (offered: ${offered || "not it"}${offered === "" ? `; ${await listedNote(ctx, tool)}` : ""}; ${said()})`);
  }
  if (result === undefined) fail(`${called} gave no result (cards: ${t.cards.join("; ") || "none"})`);
  return { called: called!, result: result!, cards: t.cards, changes: t.changes, events: t.events };
}

const storeOf = (home: string, id: string): Record<string, unknown> => {
  try { return JSON.parse(readFileSync(join(home, "settings", "plugin-stores", `${id}.json`), "utf8")) as Record<string, unknown>; } catch { return {}; }
};

/** The notes step. */
export async function exampleNotesStep(ctx: ExampleCtx, session: string): Promise<string> {
  try {
    return await notesSteps(ctx, session);
  } finally {
    await leave(ctx, "example-notes");
  }
}

/** Takes a plugin out after its step, whatever happened (its removal card answered over RPC), so no step after it runs
 *  with it installed. */
export async function leave(ctx: ExampleCtx, id: string): Promise<void> {
  const { rpc } = ctx;
  if ((await stateOf(rpc, id)) === undefined) return;
  const r = await rpc.request<{ card?: string }>("plugin.remove", { id }).catch(() => undefined);
  if (r?.card !== undefined) await ctx.approveCard(r.card).catch(() => undefined);
  await until(`${id} removed`, 30_000, async () => ((await stateOf(rpc, id)) === undefined ? true : undefined)).catch(() => undefined);
}

async function notesSteps(ctx: ExampleCtx, session: string): Promise<string> {
  const { cdp, rpc, home } = ctx;
  const id = "example-notes";
  const folder = join(EXAMPLES, id);
  if (existsSync(join(folder, "node_modules"))) fail("the example ships a node_modules; it must lean on the layer's import map");
  const done: string[] = [];
  // Installed exactly as its author wrote it: the folder as it ships, its client TSX (the registry builds it after the
  // user's OK, and the app serves the built module from the plugin's own layer, loading its frames again once built).

  // 1. Installed the user's way; its OK card read before it is pressed.
  const ok = await installFromPage(ctx, folder, id);
  // Where the plugin's host is fenced (macOS) the card says its two tools run without asking and its code reaches no host. Where it
  // is not (Linux and Windows: plugin code runs as the user, spec §5.2 item 58) the card says its host code can reach any host and
  // says nothing of cardless tools: a forecast of "contained" would be false there, so the tools ask.
  const fenced = process.platform === "darwin";
  const wantLines = fenced ? [
    "this tool only reads, so at the default approval level it runs without asking: list_notes",
    "this tool only changes its own display, so at the default level it runs without asking: add_note",
    "Its code reaches no host.",
    "Its hooks see your conversations: what each tool returns.",
  ] : [
    "Its components reach no host; its host code can reach any host.",
    "Its hooks see your conversations: what each tool returns.",
  ];
  const missing = wantLines.filter((l) => !ok.text.includes(l));
  if (missing.length > 0) fail(`its OK card lacks: ${missing.join(" | ")} (card: ${ok.text.slice(0, 600)})`);
  if (!fenced && /runs without asking/.test(ok.text)) fail("its OK card promises a tool that runs without asking, where its host code is not fenced");
  const extra = fenced ? /network|still asks|notifications|any host/i.exec(ok.text) : null;
  if (extra !== null) fail(`its OK card says "${ok.text.slice(Math.max(0, extra.index - 60), extra.index + 60)}", but the plugin stays inside`);
  done.push(`installed from its folder on the Plugins page; its OK card ${ok.card} ${fenced ? "named its cardless tools and no network" : "said its host code can reach any host and promised no cardless tool"}, pressed`);

  // 2. It brings no bot (G8): its tools reach the code session the window shows, already running before the install.
  const bots = (await rpc.request<{ bots: { id: string; name?: string }[] }>("bot.list", {})).bots;
  if (bots.some((b) => b.id.startsWith(`${id}/`) || b.name === "Notes keeper")) fail(`a bot came with it: ${JSON.stringify(bots.map((b) => b.id))}`);
  const usesNow = () => Number(storeOf(home, id).uses ?? 0);
  const usesBefore = usesNow();

  // 3. Its tools, in the code session: contained and readOnly with no card, the third with a card; the tool rows' titles
  //    and a result's display (the core's display seam).
  // (Unfenced, the two tools are not contained or read-only by the registry's own predicates, so each asks.)
  // A turn waits a few seconds at its start for a plugin just switched on (PluginMcp.settled) and then goes ahead; on a slow runner its worker
  // takes longer (run 51232156656), and this row is about the tools, not that wait.
  await waitToolListed(ctx, "add_note");
  const added = await callTurn(ctx, session, "add_note", { text: "Buy oat milk" });
  if (fenced && added.cards.length > 0) fail(`add_note (contained) raised ${added.cards.join("; ")} at the default level`);
  if (!fenced && added.cards.length === 0) fail("add_note ran with no card, where its host code is not fenced");
  if (added.result.isError || !added.result.text.includes("Noted: Buy oat milk")) fail(`add_note answered "${added.result.text.slice(0, 120)}"`);
  const second = await callTurn(ctx, session, "add_note", { text: "Water the plants" });
  if (fenced && second.cards.length > 0) fail(`the second add_note raised ${second.cards.join("; ")}`);
  const listed = await callTurn(ctx, session, "list_notes", {});
  if (fenced && listed.cards.length > 0) fail(`list_notes (readOnly) raised ${listed.cards.join("; ")} at the default level`);
  if (!fenced && listed.cards.length === 0) fail("list_notes ran with no card, where its host code is not fenced");
  if (!listed.result.text.includes("Buy oat milk") || !listed.result.text.includes("Water the plants")) fail(`list_notes answered "${listed.result.text.slice(0, 200)}"`);
  const deleted = await callTurn(ctx, session, "delete_note", { handle: "n2" });
  if (deleted.cards.length === 0) fail("delete_note (on neither list) ran with no card");
  if (deleted.result.isError || !deleted.result.text.includes("Deleted: Water the plants")) fail(`delete_note, after its card's yes, answered "${deleted.result.text.slice(0, 120)}"`);
  const notesNow = (storeOf(home, id).notes ?? []) as { text: string }[];
  if (notesNow.map((n) => n.text).join("|") !== "Buy oat milk") fail(`its store holds ${JSON.stringify(notesNow).slice(0, 200)}, not the one note left`);
  const evs = await ctx.history(session);
  const call = evs.find((e) => e.type === "tool_call" && String(e.name).endsWith("__add_note"));
  const res = evs.find((e) => e.type === "tool_result" && e.callId === call?.callId);
  if (call?.displayTitle !== "Add a note") fail(`add_note's tool_call carries displayTitle ${JSON.stringify(call?.displayTitle)}, not "Add a note"`);
  if (JSON.stringify(res?.display) !== JSON.stringify({ kind: "note", label: "Noted", value: "Buy oat milk" })) fail(`add_note's tool_result carries display ${JSON.stringify(res?.display)}`);
  done.push(`add_note and list_notes ran ${fenced ? "with no card" : "on a card each (unfenced)"}, delete_note on its card (${deleted.cards[0]}); the store holds the one note left; the row's title "Add a note" and its display {note, Noted, Buy oat milk}`);
  const ownCalls = 4;

  // 4. Its skill, through Glossary; its agent definition, on MOSS's own agent with no card, its report back.
  const skill = await callTurn(ctx, session, "Glossary", { load: `${id}:tidy-up` });
  if (!skill.result.text.includes(`<skill name="${id}:tidy-up">`)) fail(`Glossary didn't load the skill: ${skill.result.text.slice(0, 200)}`);
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) fail("computer.list lists no computer");
  mkdirSync(join(ctx.userHome, "notes-tidy"), { recursive: true });
  writeFileSync(join(ctx.userHome, "notes-tidy", "notes.md"), "Buy oat milk\nbuy oat milk\nWater the plants\n");
  // A code session started from its definition, the user's way (`agent.start` with `definition`, as New session does),
  // on the model the run's key drives (Alpha's): with none named it runs the home's default, which holds no key here.
  const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model;
  if (model === undefined) fail("Alpha has no model to give the tidier's code session");
  const tidier = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/notes-tidy`, definition: `${id}:tidier`, model, prompt: "ACCEPTANCE-CHILD: tidy the notes and say you're done." }, 60_000)).session;
  const row = await until("the tidier's session row", 30_000, async () => (await rpc.request<{ sessions: { id: string; backend?: string; definition?: string }[] }>("session.list", { kinds: ["coding", "agent"] }).catch(() => ({ sessions: [] }))).sessions.find((s) => s.id === tidier && s.definition === `${id}:tidier`), undefined);
  const tidierCards = (await rpc.request<{ cards: Card[] }>("card.list")).cards.filter((c) => c.session === tidier);
  if (tidierCards.length > 0) fail(`the tidier's session raised ${tidierCards.map((c) => c.kind).join(", ")}`);
  await until("the tidier's report in its session", 120_000, async () => (JSON.stringify(await ctx.history(tidier).catch(() => [])).includes(ctx.childReport) ? true : undefined));
  done.push(`the skill loaded through Glossary; ${id}:tidier started a code session on ${row.backend} with no card and its report came back`);

  // 5. The command from the composer's slash menu, as the user: nothing of it reaches a bot.
  const tag = `Call the plumber ${randomBytes(2).toString("hex")}`;
  const ran = await slashCommand(ctx, "note", tag, "Notes", { session });
  if (!ran.includes(`Noted: ${tag}`)) fail(`/note answered "${ran.slice(0, 120)}"`);
  if (ctx.requests().some((r) => r.lastUserText.includes(tag))) fail("the /note line reached the model");
  done.push(`/note ran from the slash menu: "${ran.slice(0, 60)}"`);

  // 6. The hook (tool.after on its own tools, an observer): one count per call of its tools in the code session (a code
  //    session runs no turn hooks, only the bridge's tool hooks); Glossary and the slash command moved nothing; one more call
  //    of its own moves it by one.
  const countNow = usesNow;
  const settled = await until("the hook's count to settle", 30_000, async () => {
    const a = countNow();
    await sleep(1_500);
    return countNow() === a ? a : undefined;
  });
  if (settled - usesBefore !== ownCalls) fail(`its tool.after hook counted ${settled - usesBefore} calls, not its tools' ${ownCalls} (Glossary and /note move nothing)`);
  await callTurn(ctx, session, "list_notes", {});
  const turns = await until("one more count for one more call of its own", 20_000, () => (countNow() === settled + 1 ? countNow() : undefined))
    .catch(() => fail(`one more list_notes moved the count from ${settled} to ${countNow()}`));
  done.push(`its tool.after hook counted its ${ownCalls} tool calls in the code session and nothing else, then one more for one more`);

  // 7. Its page: the sidebar's Notes entry; the notes read through its host half, in its locale's words, newest first;
  //    the page's switch writes its setting, and the page follows only once the core says the setting changed.
  await escape(cdp);
  await clickExact(cdp, "the sidebar's Notes entry", SIDEBAR_ITEMS, "Notes");
  const page = await until("its page in a frame of its own layer, its notes read", 30_000, async () => {
    for (const d of await layerDocs(cdp, id)) {
      const v = await cdp.evaluate(d.session, "(() => { const p = document.querySelector('[data-notes=page]'); return p && p.getAttribute('data-loaded') === 'true' ? JSON.stringify({ order: p.getAttribute('data-order'), turns: p.getAttribute('data-uses'), notes: [...p.querySelectorAll('[data-note]')].map((e) => e.getAttribute('data-note')), title: (p.querySelector('h1') || {}).textContent, text: p.innerText }) : null; })()").catch(() => null);
      if (typeof v === "string") return { session: d.session, ...(JSON.parse(v) as { order: string; turns: string; notes: string[]; title: string; text: string }) };
    }
    return undefined;
  }, () => frames(cdp));
  if (page.notes[0] !== tag || page.notes[1] !== "Buy oat milk" || page.notes.length !== 2) fail(`the page lists ${JSON.stringify(page.notes)}, not the newest first`);
  if (page.title !== "Notes" || !page.text.includes("2 notes") || /example-notes\./.test(page.text)) fail(`the page's words aren't its locale's: "${page.text.slice(0, 160)}"`);
  if (Number(page.turns) !== turns) fail(`the page shows ${page.turns} tool calls, the store ${turns}`);
  // The user's language (checklist 1.69, 2.4): set to Japanese in the app's UI settings, the page's `t` words come from
  // its ja locale file, its count's interpolation too; back to English, its English words again.
  const wordsIn = async (want: (t: { title: string; text: string }) => boolean, what: string) => until(what, 20_000, async () => {
    const v = await cdp.evaluate(page.session, "(() => { const p = document.querySelector('[data-notes=page]'); return p ? JSON.stringify({ title: (p.querySelector('h1') || {}).textContent, text: p.innerText }) : null; })()").catch(() => null);
    if (typeof v !== "string") return undefined;
    const t = JSON.parse(v) as { title: string; text: string };
    return want(t) ? t : undefined;
  }, async () => String(await cdp.evaluate(page.session, "(document.querySelector('[data-notes=page]') || document.body).innerText.slice(0, 200)").catch(() => "")));
  const langBefore = (await rpc.request<{ language?: string }>("ui.settings", {}).catch(() => ({} as { language?: string }))).language;
  // (A packaged core's CLI-role connection can't set the app's language, as in the third-party UI row: the page's
  // English words, read above, are then all this row says of its locale files.)
  const setLanguage = (language: string) => rpc.request("ui.set", { patch: { language } }).then(() => true, (e: unknown) => { if (/may not call ui\.set/.test(String((e as { message?: unknown })?.message ?? e))) return false; throw e; });
  let japanese = false;
  try {
    japanese = await setLanguage("ja");
    if (japanese) await wordsIn((t) => t.title === "ノート" && t.text.includes("ノート 2 件") && !/example-notes\./.test(t.text), "its page in its Japanese words (ノート, ノート 2 件)");
  } finally {
    if (japanese) await rpc.request("ui.set", { patch: { language: langBefore ?? "en" } }).catch(() => undefined);
  }
  if (japanese) await wordsIn((t) => t.title === "Notes" && t.text.includes("2 notes"), "its page back in its English words");
  if (!ctx.appLog().includes(`layers: ${id}'s layer connected to the core`)) fail("its layer has no connection of its own");
  const order = await cdp.centerOf(page.session, "[data-notes=order]");
  if (order === undefined) fail("the page has no order switch");
  await cdp.click(page.session, order!.x, order!.y);
  const flipped = await until("the page to follow its setting", 20_000, async () => {
    const v = JSON.parse(String(await cdp.evaluate(page.session, "JSON.stringify({ o: document.querySelector('[data-notes=page]').getAttribute('data-order'), n: [...document.querySelectorAll('[data-note]')].map((e) => e.getAttribute('data-note')) })"))) as { o: string; n: string[] };
    return v.o === "oldest" ? v : undefined;
  });
  if (flipped.n[0] !== "Buy oat milk") fail(`after the switch the page lists ${JSON.stringify(flipped.n)}, not the oldest first`);
  const stored = (await rpc.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id })).settings.find((s) => s.key === "order")?.value;
  if (stored !== "oldest") fail(`the switch didn't reach its setting (it is ${JSON.stringify(stored)})`);
  done.push(`its page (TSX, its own layer) listed the notes newest first in its locale's words with the hook's count${japanese ? ", in its Japanese words with the app in Japanese and its English ones again" : " (the app's language couldn't be set on this core: its Japanese words not read)"}; its switch set the order with no card and the page followed`);

  // 7b. The same setting from the Plugins page: its detail's control (a choice, in the manifest's words), changed by the
  //     user with no card (it feeds nothing the plugin runs or reaches); the Notes page, opened again, follows.
  const cardsBefore = new Set((await rpc.request<{ cards: Card[] }>("card.list")).cards.map((c) => c.id));
  await openDetail(cdp, "Notes");
  const control = await until("the order setting's control on its detail", 15_000, async () => {
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, "(() => { const li = document.querySelector('[data-setting=order]'); const g = li && li.querySelector('[role=radiogroup]'); return g ? JSON.stringify({ value: [...g.querySelectorAll('[role=radio][aria-checked=true]')].map((o) => o.textContent).join('|'), label: g.getAttribute('aria-label'), options: [...g.querySelectorAll('[role=radio]')].map((o) => o.textContent), select: !!li.querySelector('select'), text: li.innerText }) : null; })()").catch(() => null);
      if (typeof v === "string") return { session: d.session, ...(JSON.parse(v) as { value: string; label: string; options: string[]; select: boolean; text: string }) };
    }
    return undefined;
  }, () => frames(cdp));
  if (control.select || control.value !== "Oldest first" || control.label !== "Order on the page" || control.options.join("|") !== "Newest first|Oldest first") fail(`the detail's control reads ${JSON.stringify(control)}`);
  if (/asks you first/.test(control.text)) fail("the detail says changing the order asks first, though it feeds nothing the plugin runs");
  // The choice is a row of buttons in the page: one real press on an option is the person's own click in that frame (main's gesture
  // record), and the call leaves from that press. No retry: a refusal reads on the page's status line below.
  await clickExact(cdp, "the Newest first option", "[data-setting=order] [role=radio]", "Newest first");
  const orderNow = async () => (await rpc.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id })).settings.find((s) => s.key === "order")?.value;
  await until("the Plugins page's choice in its setting", 15_000, async () => ((await orderNow()) === "newest" ? true : undefined), async () => `it is ${JSON.stringify(await orderNow())}; the page says ${String(await cdp.evaluate(control.session, "(document.querySelector('.cl-plugin-index__status') || {}).innerText || 'nothing'").catch(() => "?"))}`);
  const carded = (await rpc.request<{ cards: Card[] }>("card.list")).cards.filter((c) => !cardsBefore.has(c.id));
  if (carded.length > 0) fail(`changing the order on the Plugins page raised ${carded.map((c) => `${c.kind}${c.change ? ` (${c.change})` : ""}`).join(", ")}`);
  await escape(cdp);
  await clickExact(cdp, "the sidebar's Notes entry", SIDEBAR_ITEMS, "Notes");
  const again = await until("its page again, newest first", 30_000, async () => {
    for (const d of await layerDocs(cdp, id)) {
      const v = await cdp.evaluate(d.session, "(() => { const p = document.querySelector('[data-notes=page]'); return p && p.getAttribute('data-loaded') === 'true' && p.getAttribute('data-order') === 'newest' ? JSON.stringify([...p.querySelectorAll('[data-note]')].map((e) => e.getAttribute('data-note'))) : null; })()").catch(() => null);
      if (typeof v === "string") return JSON.parse(v) as string[];
    }
    return undefined;
  }, () => frames(cdp));
  if (again[0] !== tag) fail(`after the Plugins page's change the page lists ${JSON.stringify(again)}, not the newest first`);
  done.push("the order changed again from its control on the Plugins page (Newest first), with no card, and its page followed");

  // 9. Turned off on the Plugins page: its frames and its layer's connection go. Removed on its sealed
  //    card: its folder and its synced store go.
  const closedBefore = (ctx.appLog().match(new RegExp(`layers: ${id}'s layer connection closed`, "g")) ?? []).length;
  await openDetail(cdp, "Notes");
  await clickTree(cdp, "Turn off", "button", "Turn off");
  await until(`${id} off`, 20_000, async () => ((await stateOf(rpc, id)) === "off" ? true : undefined));
  await until("its frames out of the window", 20_000, async () => ((await layerGone(cdp, id)) ? true : undefined), () => frames(cdp));
  await until("its layer's connection closed", 15_000, async () => ((ctx.appLog().match(new RegExp(`layers: ${id}'s layer connection closed`, "g")) ?? []).length > closedBefore ? true : undefined));
  await clickTree(cdp, "Remove…", "button", "Remove");
  const removal = await ctx.pressCard(`${id}'s removal card`, (c) => c.kind === "change" && c.change === "plugin-remove");
  await until(`${id} removed`, 30_000, async () => ((await rpc.request("plugin.get", { id }).then(() => false, () => true)) ? true : undefined));
  if (existsSync(join(home, "plugins", id))) fail(`its folder is still there after removal (${join(home, "plugins", id)})`);
  // Its store goes with it, as its removal card says, so a later plugin under the same id inherits nothing
  // (leftovers.ts `forgetRemovedPlugin`; a data folder would be set aside, and Notes keeps none).
  if (existsSync(join(home, "settings", "plugin-stores", `${id}.json`))) fail("its synced store is still there after removal (a later plugin under its id would inherit it)");
  done.push(`turned off: its frames and its layer's connection closed; removed on its sealed card ${removal}: its folder and its synced store gone`);
  return done.join("; ");
}

/** Runs `/<name> <arg>` from the composer's slash menu (a click on its row, the user's gesture) in `bot`'s conversation, or
 *  in a code session's tab (`{ session }`: MOSS Code's window has no bots), opened from the sidebar first: the composer is a
 *  conversation's; the result row's text. */
async function slashCommand(ctx: ExampleCtx, name: string, arg: string, pluginName: string, where: string | { session: string }): Promise<string> {
  const { cdp } = ctx;
  await escape(cdp);
  let speaker: string;
  if (typeof where === "string") {
    speaker = where;
    await clickExact(cdp, `${where} in the sidebar`, SIDEBAR_ITEMS, where);
  } else {
    // A code session's composer is labelled by its agent (the shell's tab names it by its backend's display name, the id for a backend with none).
    const view = (await ctx.rpc.request<{ session: { backend?: string; title?: string } }>("session.get", { id: where.session })).session;
    const backends = (await ctx.rpc.request<{ backends: { id: string; name: unknown }[] }>("agent.backends", {})).backends;
    const shown = backends.find((b) => b.id === view.backend)?.name;
    speaker = (typeof shown === "string" && shown !== "" ? shown : undefined) ?? view.backend ?? view.title ?? where.session;
    await toSessionTab(ctx);
  }
  // The composer of that conversation (its box is labelled "Message to <speaker>"), once the switch has settled: a
  // box the old view still shows would lose what is typed into it.
  const label = `Message to ${speaker}`;
  const box = await until(`${speaker}'s composer`, 20_000, async () => {
    for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, `(document.querySelector('.cl-composer textarea') || {}).getAttribute?.('aria-label') === ${JSON.stringify(label)}`).catch(() => false)) === true) return d.session;
    return undefined;
  }, () => frames(cdp));
  await sleep(500);
  // The island folds away a moment after the card pressed just before is answered, and hiding that window takes the
  // key focus from this one (the page gets a window blur and its text box loses the focus, ~100 ms after the island's
  // `visible=false` in the app's log): text typed across that moment is lost, the "/" itself or what follows it. So type
  // only once the island's page is hidden. Bounded, and nothing fails here: an island that never reports hidden leaves
  // the step as it was.
  const islandShowing = async () => {
    for (const d of await cdp.documents()) {
      if (!d.url.includes("surface=island")) continue;
      if ((await cdp.evaluate(d.session, "document.visibilityState").catch(() => "gone")) === "visible") return true;
    }
    return false;
  };
  for (const end = Date.now() + 15_000; Date.now() < end && (await islandShowing()); ) await sleep(100);
  await sleep(300);
  // A click in the box, as the user would: after the app's own key dialog (or a hidden island) the window's focus is not
  // in the app's page, and text typed then never reaches the composer. Done again before each piece of typing, so a
  // piece never goes to a box that does not hold the focus.
  const focusBox = async () => {
    const at = await cdp.centerOf(box, ".cl-composer textarea");
    if (at === undefined) fail("the composer's text box has no place on the page");
    await cdp.click(box, at!.x, at!.y);
    await cdp.evaluate(box, "(() => { const t = document.querySelector('.cl-composer textarea'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()");
  };
  await focusBox();
  await cdp.evaluate(box, "document.querySelector('.cl-composer textarea').select()");
  await cdp.send("Input.insertText", { text: "/" }, box);
  const listShown = async () => String(await cdp.evaluate(box, "(document.querySelector('.cl-slash') || {}).innerText || 'no list'").catch(() => "gone")).replace(/\s+/g, " ").slice(0, 300);
  const listed = async () => JSON.parse(String(await cdp.evaluate(box, "JSON.stringify([...document.querySelectorAll('.cl-slash [role=option]')].map((e) => (e.innerText || '').replace(/\\s+/g, ' ').trim()))"))) as string[];
  await until("the slash menu", 15_000, async () => ((await listed()).includes("All commands") ? true : undefined), listShown);
  await focusBox();
  await cdp.send("Input.insertText", { text: `${name} ${arg}` }, box);
  await sleep(300);
  const typed = String(await cdp.evaluate(box, "document.querySelector('.cl-composer textarea').value").catch(() => "?"));
  if (typed !== `/${name} ${arg}`) fail(`the composer holds "${typed.slice(0, 80)}", not the line typed (/${name} ${arg})`);
  await until(`the slash menu's /${name}`, 15_000, async () => {
    const note = String(await cdp.evaluate(box, "(document.querySelector('.cl-slash__note, .cl-slash__foot') || {}).innerText || ''"));
    return (await listed()).includes(name) && note.includes(pluginName) ? true : undefined;
  }, listShown);
  const item = await cdp.centerOf(box, ".cl-slash__row", name);
  if (item === undefined) fail(`the menu has no /${name} row after typing (${await listShown()})`);
  await cdp.click(box, item!.x, item!.y);
  const result = await until(`/${name}'s result by the composer`, 20_000, async () => {
    const r = (await cdp.evaluate(box, "(() => { const e = document.querySelector('.cl-composer__slash-result'); return e ? { t: (e.innerText || '').replace(/\\s+/g, ' ').trim(), refused: e.hasAttribute('data-refused') } : null; })()")) as { t: string; refused: boolean } | null;
    return r !== null && r !== undefined && r.t !== "" ? r : undefined;
  }, listShown);
  if (result.refused) fail(`/${name} was refused: ${result.t}`);
  // The result row stays until the next line: clear it for the next run.
  await escape(cdp);
  return result.t;
}

/** A local site standing in for the weather service: answers a forecast only with the run's key. */
export function weatherSite(key: string): { port: number; hits: { place: string; keyed: boolean }[]; stop(): void } {
  const hits: { place: string; keyed: boolean }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (req) => {
      const u = new URL(req.url);
      if (u.pathname !== "/v1/forecast") return new Response("not here", { status: 404 });
      const keyed = req.headers.get("x-api-key") === key;
      hits.push({ place: u.searchParams.get("place") ?? "", keyed });
      if (!keyed) return new Response("no", { status: 401 });
      return Response.json({ summary: "Light rain", tempC: 14 });
    },
  });
  return { port: server.port!, hits, stop: () => server.stop(true) };
}

/** The weather step. */
export async function exampleWeatherStep(ctx: ExampleCtx, session: string): Promise<string> {
  const { cdp, rpc, root } = ctx;
  const id = "example-weather";
  const key = `weather-key-${randomBytes(8).toString("hex")}`;
  const site = weatherSite(key);
  const done: string[] = [];
  try {
    // Its copy, pointed at the run's site instead of api.example.com (the run never reaches the real network).
    const folder = join(root, "examples", id);
    cpSync(join(EXAMPLES, id), folder, { recursive: true });
    const manifest = readFileSync(join(folder, "moss.json"), "utf8");
    writeFileSync(join(folder, "moss.json"), manifest.replace("https://api.example.com/v1", `http://localhost:${site.port}/v1`).replace("network:api.example.com", `network:localhost:${site.port}`));

    // 1. Installed the user's way; its card names the host and the notifications, and says its two lists still ask.
    const ok = await installFromPage(ctx, folder, id);
    const wantLines = [
      `localhost:${site.port}`,
      "It sends you notifications",
      "Its server forecast says one tool only reads, but it can reach the network, so it still asks before running",
      "Its server forecast says one tool only changes its own display, but it can reach the network or do more than read MOSS's state, so it still asks before running",
    ];
    const missing = wantLines.filter((l) => !ok.text.includes(l));
    if (missing.length > 0) fail(`its OK card lacks: ${missing.join(" | ")} (card: ${ok.text.slice(0, 600)})`);
    if (ok.text.includes("runs without asking")) fail("its OK card says a tool runs without asking, though the plugin reaches the network");
    done.push(`installed from its folder on the Plugins page; its OK card ${ok.card} named localhost:${site.port}, its notifications and that its readOnly and contained tools still ask, pressed`);

    // 2. Its key, through the app's own key dialog (Plugins page → Weather → Enter key…), never a field of a page.
    await openDetail(cdp, "Weather");
    await clickTree(cdp, "its key's Enter key…", "button", "Enter key");
    const appRoot = await until("the app's key dialog", 15_000, async () => {
      for (const d of await cdp.documents()) if (d.url === "moss-core://app/" && (await cdp.evaluate(d.session, "!!document.querySelector('[data-moss-key-field]')").catch(() => false)) === true) return d;
      return undefined;
    });
    await cdp.evaluate(appRoot.session, "(() => { const f = document.querySelector('[data-moss-key-field]'); f.focus(); return true; })()");
    await cdp.send("Input.insertText", { text: key }, appRoot.session);
    await sleep(700); // the dialog takes a press only once it has been seen a moment
    const save = await cdp.centerOf(appRoot.session, "[data-moss-key-save]");
    if (save === undefined) fail("the key dialog has no Save");
    await cdp.click(appRoot.session, save!.x, save!.y);
    await until("the key dialog to say the key is set", 15_000, async () => ((await cdp.evaluate(appRoot.session, "(document.querySelector('[data-moss-key-state]') || {}).getAttribute?.('data-moss-key-state')").catch(() => "")) === "set" ? true : undefined));
    const close = await cdp.centerOf(appRoot.session, ".moss-page__close");
    if (close !== undefined) await cdp.click(appRoot.session, close.x, close.y);
    await sleep(600);
    const keySet = (await rpc.request<{ settings: { key: string; set?: boolean; value?: unknown }[] }>("plugin.settings.get", { id })).settings.find((s) => s.key === "WEATHER_KEY");
    if (keySet?.set !== true) fail(`the key dialog's Save didn't set WEATHER_KEY (${JSON.stringify(keySet)})`);
    if (JSON.stringify(keySet).includes(key)) fail("plugin.settings.get handed the key back");
    done.push("its key went in through the app's key dialog");

    // 3. Each call cards (readOnly and contained don't hold for a plugin that reaches the network); the forecast reaches
    //    its host through its proxy, with the key, which never shows in an answer.
    // Its tools in the code session already running before its install: the new tools reach it at its next turn.
    const saved = await callTurn(ctx, session, "save_place", { place: "Lisbon" });
    if (saved.cards.length === 0) fail("save_place (contained, on a networked plugin) ran with no card");
    if (saved.result.isError || !saved.result.text.includes("Saved your place: Lisbon")) fail(`save_place answered "${saved.result.text.slice(0, 120)}"`);
    const fc = await callTurn(ctx, session, "forecast", {});
    if (fc.cards.length === 0) fail("forecast (readOnly, on a networked plugin) ran with no card");
    if (fc.result.isError || !fc.result.text.includes("Forecast for Lisbon: Light rain, 14°C")) fail(`forecast answered "${fc.result.text.slice(0, 160)}" (the site saw ${JSON.stringify(site.hits)})`);
    if (!site.hits.some((h) => h.place === "Lisbon" && h.keyed)) fail(`the site saw no keyed forecast for Lisbon (${JSON.stringify(site.hits)})`);
    if (ctx.requests().some((r) => (r.toolResult?.text ?? "").includes(key))) fail("the key reached the model in a tool's answer");
    done.push(`save_place and forecast each raised a card (${saved.cards[0]}; ${fc.cards[0]}); the forecast reached localhost:${site.port} through its proxy with the key (${site.hits.length} hit(s)), and the key reached no answer`);

    // 4. /rain-alert from the slash menu: a notification, which a headless run doesn't show (the app says so).
    const shownLine = /notify: a headless run shows no notification \(([^)]*)\)/g;
    const before = [...ctx.appLog().matchAll(shownLine)].length;
    const sent = await slashCommand(ctx, "rain-alert", "Lisbon", "Weather", { session });
    if (!sent.includes("Rain alert sent for Lisbon")) fail(`/rain-alert answered "${sent.slice(0, 160)}"`);
    // On a miss, what the desktop notifier said of it (its own log: never the notification's words).
    const notifierLog = async () => `the desktop notifier's log: ${((await rpc.request<{ lines: string[] }>("plugin.logs", { id: "moss/notifications", lines: 12 }).catch(() => ({ lines: ["(unreadable)"] }))).lines.join(" | ") || "empty")}`;
    await until("the app to be asked to show the alert", 15_000, async () => ([...ctx.appLog().matchAll(shownLine)].length > before ? true : undefined), notifierLog);
    const alertId = [...ctx.appLog().matchAll(shownLine)].at(-1)![1]!;
    // A card arriving takes a plugin's banner down (the core's notify service, `desktop.close`; checklist 2.41): the
    // next forecast raises its tool card, and the app is asked to close that very notification.
    const closedLine = `notify: closed (${alertId})`;
    await callTurn(ctx, session, "forecast", {});
    await until("the app to be asked to close the alert once a card came", 15_000, () => (ctx.appLog().includes(closedLine) ? true : undefined), notifierLog);
    done.push(`/rain-alert sent a notification (the headless app showed none and said so); a card arriving closed it (desktop.close, ${alertId})`);

    // 5. Muted on its detail, the next alert is refused and nothing reaches the app.
    await openDetail(cdp, "Weather");
    await clickTree(cdp, "its notifications switch", `button[role=switch][aria-label=${JSON.stringify("Weather's notifications")}]`);
    await until(`${id} muted`, 15_000, async () => ((await rpc.request<{ muted: string[] }>("notify.mutes", {}).catch(() => ({ muted: [] as string[] }))).muted.includes(id) ? true : undefined));
    const mutedAt = [...ctx.appLog().matchAll(shownLine)].length;
    const refused = await slashCommand(ctx, "rain-alert", "Lisbon", "Weather", { session });
    if (!/muted/.test(refused)) fail(`/rain-alert while muted answered "${refused.slice(0, 160)}"`);
    await sleep(1_500);
    if ([...ctx.appLog().matchAll(shownLine)].length > mutedAt) fail("a muted plugin's notification still reached the app");
    done.push(`muted on the Plugins page, the next alert was refused ("${refused.slice(0, 80)}")`);

    // 6. Removed (its card), for the steps after.
    const removal = await turnOffAndRemove(ctx, id, "Weather");
    done.push(`turned off and removed on its sealed card ${removal}`);
    return done.join("; ");
  } finally {
    site.stop();
    await rpc.request("notify.setMuted", { pluginId: id, muted: false }).catch(() => undefined);
    await leave(ctx, id);
  }
}

export { Failed as ExampleFailed };

/** A tab brought up and there to stay: `bring` presses for it (three times at most, `waitMs` each) until `drawn` sees it, and a look after that one must
 *  see it still. A plugin put in, switched on or off makes the window load anew, and it can do so between those two looks: the window that came is then
 *  given `waitMs` to show the tab, by itself, with nothing pressed (it keeps its place, so a press here would hide one that lost it). Undefined when the
 *  tab is up; else what was seen. */
export async function broughtUp(drawn: () => Promise<boolean>, bring: () => Promise<void>, waitMs = 15_000): Promise<"never" | "lost" | undefined> {
  const comes = () => until("the tab", waitMs, async () => ((await drawn()) ? true : undefined)).catch(() => false);
  let up = await drawn();
  for (let attempt = 0; attempt < 3 && !up; attempt++) { await bring(); up = await comes(); }
  if (!up) return "never";
  return (await drawn()) || (await comes()) ? undefined : "lost";
}

/** Puts MOSS Code's window where a row of the shared plugin-app window needs it (lane MC: no bot's tab in it): any plugin OK
 *  card an earlier row left waiting answered no, dialogs closed (Escape), and a code session's tab shown (its `.cl-agent-tab`
 *  in main), through the sidebar's first session row when another page is up, or the row `rowText` names (a session's id, matched on
 *  the row's `data-session`, which a title landing later never changes; or a text it shows): a row that sends its turns to one
 *  session names it, so the tab it looks at is that session's. */
export async function toSessionTab(ctx: ExampleCtx, rowText?: string): Promise<void> {
  const { cdp, rpc } = ctx;
  const left = (await rpc.request<{ cards: { id: string; kind: string }[] }>("card.list", {}).catch(() => ({ cards: [] }))).cards.filter((c) => c.kind === "plugin-ok");
  for (const c of left) await ctx.denyCard(c.id).catch(() => undefined);
  const drawn = async (): Promise<boolean> => {
    for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, `!!document.querySelector('.cl-window__content .cl-agent-tab[data-place=main]')${rowText === undefined ? "" : ` && [...document.querySelectorAll('.cl-sidebar [aria-current]')].some((e) => e.getAttribute('data-session') === ${JSON.stringify(rowText)} || (e.textContent || '').includes(${JSON.stringify(rowText)}))`}`).catch(() => false)) === true) return true;
    return false;
  };
  const missing = await broughtUp(drawn, async () => {
    for (const d of await treeDocs(cdp)) for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, d.session).catch(() => undefined);
    await sleep(300);
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.sessionRowCenter(d.session, rowText).catch(() => undefined);
      if (c !== undefined) { await cdp.click(d.session, c.x, c.y); break; }
    }
  });
  if (missing !== undefined) {
    const seen: string[] = [];
    for (const d of await treeDocs(cdp)) seen.push(String(await cdp.evaluate(d.session, `(() => { const cur = [...document.querySelectorAll('.cl-sidebar [aria-current]')].map((e) => (e.textContent || '').trim().slice(0, 30)); const rows = document.querySelectorAll('.cl-sidebar .cl-sidebar__agent .cl-sidebar__row').length; const tabs = [...document.querySelectorAll('.cl-window__content [class*=tab]')].map((e) => e.className).slice(0, 3); const r0 = document.querySelector('.cl-sidebar .cl-sidebar__agent .cl-sidebar__row'); let at = ''; if (r0) { const b = r0.getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); at = ' first row at ' + Math.round(b.left + b.width / 2) + ',' + Math.round(b.top + b.height / 2) + ' (' + innerWidth + 'x' + innerHeight + ') under the point: ' + (e ? e.tagName + '.' + String(e.className).slice(0, 40) + ' ' + (e.textContent || '').slice(0, 30) : 'nothing') + ' main: ' + (document.querySelector('.cl-window__content')?.textContent || '').slice(0, 60); } return 'current=' + JSON.stringify(cur) + ' rows=' + rows + ' tabs=' + JSON.stringify(tabs) + at; })()`).catch(() => "?")));
    // Every document the window has (not only the tree's), whether it holds the sidebar, how many sessions the engine lists, and the window's own load lines.
    const all = await Promise.all((await cdp.documents()).map(async (d) => `${d.url.split("?")[0]!.slice(0, 50)} sidebar=${String(await cdp.evaluate(d.session, "document.querySelectorAll('.cl-sidebar').length").catch(() => "unreadable"))}`));
    const listed = await rpc.request<{ sessions: unknown[] }>("session.list", {}).then((r) => String(r.sessions.length)).catch(() => "unreadable");
    const loads = ctx.appLog().split("\n").filter((l) => /window: .*(load|reload|crash|gone)|layers: .* loads again|render-process-gone|did-fail-load/i.test(l)).slice(-4).map((l) => l.replace(/^\S+\s+/, "").slice(0, 140)).join(" | ") || "none";
    // The sidebar documents' own console (errors and warnings since the window opened) and what each draws in place of session rows.
    const sidebarSessions = new Set<string>();
    const drawn: string[] = [];
    for (const d of await cdp.documents()) {
      const t = await cdp.evaluate(d.session, "(() => { const e = document.querySelector('.cl-sidebar'); if (!e) return null; return JSON.stringify({ text: (e.innerText || '').replace(/\\s+/g, ' ').slice(0, 200), agents: e.querySelectorAll('.cl-sidebar__agent').length, projects: e.querySelectorAll('.cl-sidebar__project-toggle').length, empty: [...e.querySelectorAll('[class*=empty],[class*=loading],[aria-busy=true]')].map((x) => (x.className + ': ' + (x.textContent || '').trim()).slice(0, 60)) }); })()").catch(() => "unreadable");
      if (t === null) continue;
      sidebarSessions.add(d.session);
      drawn.push(String(t));
    }
    const consoleOf = cdp.console.filter((c) => sidebarSessions.has(c.session) && /^(error|warning|warn|exception|log\.(error|warning))/.test(c.level)).slice(-8).map((c) => `${c.level}: ${c.text.slice(0, 160)}`).join(" | ") || "none";
    fail(`${missing === "lost" ? "the code session's tab was up, then the window came without it and didn't show it again by itself" : "no code session's tab is up, and the sidebar's session row didn't bring one back"} (${seen.join(" || ")}; the row asked for: ${rowText ?? "the first"}) [documents: ${all.join(" ; ")}; session.list: ${listed}; the window's load lines: ${loads}; what the sidebar draws: ${drawn.join(" ; ") || "no sidebar"}; the sidebar's console errors and warnings: ${consoleOf}]`);
  }
}

/** Puts the app where a row of the shared plugin-app window needs it: any plugin OK card an earlier row left waiting answered
 *  no, dialogs closed (Escape), and Alpha's own tab shown (her controls `.ac` drawn), through the stock sidebar's Alpha row
 *  when another page (the Plugins page an earlier row opened) is up. */
export async function toAlphasTab(ctx: ExampleCtx): Promise<void> {
  const { cdp, rpc } = ctx;
  const left = (await rpc.request<{ cards: { id: string; kind: string }[] }>("card.list", {}).catch(() => ({ cards: [] }))).cards.filter((c) => c.kind === "plugin-ok");
  for (const c of left) await ctx.denyCard(c.id).catch(() => undefined);
  const drawn = async (): Promise<boolean> => {
    for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, "!!document.querySelector('.ac')").catch(() => false)) === true) return true;
    return false;
  };
  const missing = await broughtUp(drawn, async () => {
    for (const d of await treeDocs(cdp)) for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, d.session).catch(() => undefined);
    await sleep(300);
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.evaluate(d.session, `(() => {
        const el = [...document.querySelectorAll(".cl-sidebar button, .cl-sidebar a, .cl-sidebar [role=link]")].find((e) => (e.innerText || "").split("\\n").some((l) => l.trim() === "MOSS") || e.getAttribute("aria-label") === "MOSS");
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`).catch(() => null) as { x: number; y: number } | null;
      if (c !== null && c !== undefined) { await cdp.click(d.session, c.x, c.y); break; }
    }
  });
  if (missing !== undefined) fail(missing === "lost" ? "Alpha's own tab (her controls) was up, then the window came without it and didn't show it again by itself" : "Alpha's own tab (her controls) isn't up, and the stock sidebar's Alpha row didn't bring it back");
}
