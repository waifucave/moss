// MOSS Editor keeps the person's state over an app restart (lane CE9): their folder trust, a setting, a keybinding, the file left
// open and the side bar's width. Everything is done as a person does it, in the editor's own page inside MOSS's real panel: the
// Trust button of the editor's trust page, the editor's own settings and keybindings files typed and saved, a file opened from
// the Explorer, the side bar's edge dragged. Nothing is written for the person by the host or this row. Then the app and its
// engine are quit and started again (`ctx.restartApp`): the window's browser storage is in memory, so it starts empty, and the
// engine gives the editor's server a new port. What comes back comes from the editor's server-side user data (moss-editor's
// patch 0008, the plugin's `<home>/plugin-data/vscode/server/data`), keyed by no port.
//
// Every fact is an evidence line, `editor <os> state_<fact>=<value>`.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { createServer, type Server } from "node:net";
import { basename, dirname, join } from "node:path";
import { fail, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { scaled } from "./time-scale";
import { chord, EDITOR_FILE, frameSrc, openFile, openFrame, osName, out, PLUGIN_ID, pressInTree, workbench, workbenchFacts } from "./editor-step";
import { toCodingSession } from "./ui-steps";
import { foldedAt, NARROW_PANEL_PX } from "../../plugins/vscode/shared/look";

/** The keybinding the person adds: Ctrl+Alt+Shift+J toggles the editor's bottom panel (no default binding has that chord). */
export const STATE_KEY = { key: "ctrl+alt+shift+j", command: "workbench.action.togglePanel" } as const;
/** The setting the person adds: the breadcrumbs above the editor the other way than they stand. They are the editor's default, and MOSS's look leaves
 *  them out in a narrow panel (`foldedAt`), which a small screen gives (398 px on GitHub's Windows machines): the person's own setting wins over both. */
export const STATE_SETTING = { key: "breadcrumbs.enabled" } as const;
/** The rows' own two folders, which no earlier row opened in the editor: the one the person trusts, and one never trusted. */
export const TRUSTED_FOLDER = "alpha-editor-trusted";
export const UNTRUSTED_FOLDER = "alpha-editor-untrusted";
/** How far the side bar's edge is dragged, in CSS pixels. */
const WIDEN_BY = 80;

/** The port of a panel frame's address (`http://127.0.0.1:<port>/…`), or undefined. */
export function portOf(src: string | undefined): number | undefined {
  const m = /^http:\/\/127\.0\.0\.1:(\d+)\//.exec(src ?? "");
  return m === null ? undefined : Number(m[1]);
}

/** What the editor's trust page says of the folder: its header names Restricted Mode, or says the folder is trusted. */
export function trustPageSays(header: string): "restricted" | "trusted" | "unknown" {
  if (/restricted mode/i.test(header)) return "restricted";
  if (/\btrust(ed)?\b/i.test(header)) return "trusted";
  return "unknown";
}

/** What the editor said of its folder's trust, and where. */
export interface TrustWord { says: "restricted" | "trusted"; by: "status bar" | "trust page"; text: string }
/** The editor's first word on its folder's trust. A starting editor says nothing, in its status bar or on its trust page, until it has settled
 *  the trust, and then says it in both (a busy Linux runner's took two minutes, run 51479406635: the row had asked the one, then the other, and
 *  read their silence as "not restricted"). So both are looked at together until either speaks, and silence is never an answer: undefined,
 *  once `bound` is over, is "it said nothing". The page is opened after `quiet` without a word, and again after each `again` without one: what is
 *  opened in an editor that still starts can be closed or left empty by what is still to come. */
export async function trustWord(look: () => Promise<{ badge: boolean; header: string }>, open: () => Promise<void>,
  o: { quiet: number; again: number; bound: number; now: () => number; sleep: (ms: number) => Promise<unknown> }): Promise<TrustWord | undefined> {
  const start = o.now();
  let openAt = start + o.quiet;
  for (;;) {
    const l = await look();
    if (l.badge) return { says: "restricted", by: "status bar", text: "Restricted Mode" };
    const says = trustPageSays(l.header);
    if (says !== "unknown") return { says, by: "trust page", text: l.header };
    if (o.now() - start > o.bound) return undefined;
    if (o.now() >= openAt) {
      await open();
      openAt = o.now() + o.again;
      continue;
    }
    await o.sleep(400);
  }
}

/** Why a row that builds on an earlier one didn't run. */
export const notRun = (row: string, why: string): string => `not run: ${row} failed before it (${why.replace(/\s+/g, " ").slice(0, 200)})`;

/** A width kept within a pixel or two (the grid rounds). */
export const widthKept = (before: number, after: number): boolean => Math.abs(before - after) <= 2;

/** The rows' state, kept between them. */
const st: { breadcrumbs?: boolean; code?: string; untrusted?: string; port?: number; width?: number; widthDefault?: number; panelBefore?: boolean; failed?: string; backup?: string; restarted?: boolean } = {};

/** The text typed in an untitled file and never saved before the restart: the editor's hot-exit backup must bring it back. */
export const BACKUP_MARK = "UNSAVED-ROW-31";
/** The text typed in the named file, which the editor's default auto-save writes to disk on its own. */
export const AUTOSAVE_MARK = "AUTOSAVED-ROW-31";

/** Every file under `dir` (bounded) whose text holds `mark`. */
export function filesHolding(dir: string, mark: string, limit = 400): string[] {
  const found: string[] = [];
  const walk = (d: string, depth: number): void => {
    if (depth > 6 || found.length > 20) return;
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names.slice(0, limit)) {
      const f = join(d, n);
      let size = -1;
      try { const x = statSync(f); if (x.isDirectory()) { walk(f, depth + 1); continue; } size = x.size; } catch { continue; }
      if (size >= 0 && size < 4_000_000 && readFileSync(f, "utf8").includes(mark)) found.push(f);
    }
  };
  walk(dir, 0);
  return found;
}

const userDir = (ctx: ExampleCtx): string => join(ctx.home, "plugin-data", PLUGIN_ID, "server", "data", "User");

/** The page's facts the rows read: trust as the page shows it, and the parts a person sees. */
interface PageFacts { ready: boolean; restrictedBadge: boolean; restrictedBanner: boolean; tabs: string[]; dirty: string[]; text: string; breadcrumbs: boolean; minimap: boolean; panel: boolean; sidebar: number }
export const FACTS_JS = `JSON.stringify((() => {
  const shown = (e) => !!e && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
  const status = document.querySelector('.monaco-workbench .part.statusbar');
  const rows = document.querySelectorAll('.explorer-folders-view .monaco-list-row').length;
  const items = [...document.querySelectorAll('.monaco-workbench .part.statusbar .statusbar-item')];
  const banner = document.querySelector('.monaco-workbench .part.banner');
  const sidebar = document.querySelector('.monaco-workbench .part.sidebar');
  return {
    ready: shown(status) && rows > 0,
    // The label may be split across spans or draw outside the statusbar-item wrapper.
    restrictedBadge: shown(status) && ((status.innerText || '').split('\\n').some(line => /^restricted\\s+mode$/i.test(line.trim())) ||
      items.some(i => shown(i) && [i.innerText, i.getAttribute('aria-label')].some(t => /restricted\\s+mode/i.test(t || '')))),
    restrictedBanner: shown(banner) && /restricted mode/i.test(banner.innerText || ''),
    tabs: [...document.querySelectorAll('.monaco-workbench .tabs-container .tab')].map((t) => (t.getAttribute('aria-label') || t.innerText || '').trim().slice(0, 80)),
    dirty: [...document.querySelectorAll('.monaco-workbench .tabs-container .tab.dirty')].map((t) => (t.getAttribute('aria-label') || t.innerText || '').trim().slice(0, 80)),
    text: [...document.querySelectorAll('.monaco-workbench .editor-instance .view-lines')].map((v) => v.innerText || '').join('\\n').slice(0, 2000),
    breadcrumbs: [...document.querySelectorAll('.monaco-workbench .editor-group-container .monaco-breadcrumbs')].some(shown),
    minimap: [...document.querySelectorAll('.monaco-workbench .editor-instance .minimap')].some(shown),
    panel: shown(document.querySelector('.monaco-workbench .part.panel')),
    sidebar: shown(sidebar) ? Math.round(sidebar.getBoundingClientRect().width) : 0,
  };
})())`;

async function facts(ctx: ExampleCtx, s: string): Promise<PageFacts> {
  const v = await ctx.cdp.evaluate(s, FACTS_JS);
  return JSON.parse(String(v)) as PageFacts;
}

/** The workbench of `folder` drawn with the folder listed (the status bar shown and the Explorer's rows in): a "no badge" read is only
 *  ever made then. The panel may still hold another folder's frame, so the frame is the one whose address names `folder`. */
async function readyWorkbench(ctx: ExampleCtx, folder: string): Promise<string> {
  const s = await until(`the editor's workbench for ${folder} drawn in the panel`, 60_000, async () => {
    for (const f of ctx.cdp.frames.values()) {
      if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(f.url) || !f.url.includes(encodeURIComponent(folder))) continue;
      if ((await ctx.cdp.evaluate(f.session, "!!document.querySelector('.monaco-workbench .part.editor')").catch(() => false)) === true) return f.session;
    }
    return undefined;
  }, async () => `${await workbenchFacts(ctx)}; the workbench any frame holds: ${(await workbench(ctx)) ?? "none"}`);
  await ctx.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, s).catch(() => undefined);
  // Evidence: the workbench's width as it draws (the panel frame's), beside the side bar width the editor keeps.
  out(`state_workbench_drawn folder=${folder} width=${await ctx.cdp.evaluate(s, "Math.round(window.innerWidth)").catch(() => "?")}`);
  await until("the workbench's status bar and the folder's Explorer rows", 60_000, async () => ((await facts(ctx, s).catch(() => undefined))?.ready === true ? true : undefined), async () => JSON.stringify(await facts(ctx, s).catch(() => "unreadable")));
  return s;
}

/** The problems the editor marks in the file's editor (the one that holds the key focus), as their hover says them: the pointer moved
 *  onto each squiggle in turn, at most three. "none" when there is no squiggle. Evidence only. */
async function problemsIn(ctx: ExampleCtx, s: string, name: string): Promise<string> {
  const spots = await ctx.cdp.evaluate(s, `(() => { const a = document.activeElement; const ed = a && a.closest('.monaco-editor'); if (!ed) return '[]';
    return JSON.stringify([...ed.querySelectorAll('.squiggly-error, .squiggly-warning, .squiggly-info')].map((q) => q.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0).slice(0, 3).map((b) => ({ x: b.left + Math.min(b.width / 2, 6), y: b.top + b.height / 2 }))); })()`).catch(() => "[]");
  const at = JSON.parse(String(spots)) as { x: number; y: number }[];
  if (at.length === 0) return "none";
  const said: string[] = [];
  for (const p of at) {
    await ctx.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
    const text = await until(`${name}'s problem hover`, 4_000, async () => {
      const t = await ctx.cdp.evaluate(s, "(() => { const h = [...document.querySelectorAll('.monaco-hover')].find((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && !e.classList.contains('hidden'); }); return h ? (h.innerText || '').replace(/\\s+/g, ' ').trim() : ''; })()").catch(() => "");
      return typeof t === "string" && t !== "" ? t : undefined;
    }).catch(() => "no hover");
    said.push(String(text).slice(0, 160));
  }
  await ctx.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, s).catch(() => undefined);
  return JSON.stringify(said);
}

/** The file's editor closed as a person closes it, by the close button (X) in its title bar, then a click on the workbench's active
 *  tab: settings.json and keybindings.json open in the editor's modal editor, over the workbench, and while it was open F1 opened no
 *  command palette (run 50290546534). Before the close, one evidence line and no assertion: F1 pressed once in the modal, whether the
 *  palette opened and whether the keydown reached the editor's page (a capture listener on its window), which says whether MOSS's
 *  host or the editor drops it. */
async function closeOwnFile(ctx: ExampleCtx, s: string, name: string): Promise<void> {
  const shown = `[...document.querySelectorAll('.monaco-editor')].find((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && decodeURIComponent(e.getAttribute('data-uri') || '').endsWith('/' + ${JSON.stringify(name)}); })`;
  const paletteOpen = "!!document.querySelector('.quick-input-widget:not([style*=\"display: none\"]) input')";
  const tag = name.replace(/\W+/g, "_");
  await ctx.cdp.evaluate(s, "(() => { window.__mossF1 = { seen: 0, target: '' }; window.__mossF1Listen = (e) => { if (e.key === 'F1') { window.__mossF1.seen++; const t = e.target; window.__mossF1.target = t && t.tagName ? t.tagName + '.' + String(t.className).slice(0, 40) : ''; } }; window.addEventListener('keydown', window.__mossF1Listen, true); return true; })()").catch(() => undefined);
  await chord(ctx, s, "F1", "F1", 112, false);
  await sleep(1_500);
  const f1 = await ctx.cdp.evaluate(s, `JSON.stringify({ palette: ${paletteOpen}, keydown: window.__mossF1 ? window.__mossF1.seen : -1, target: window.__mossF1 ? window.__mossF1.target : '', focus: document.activeElement ? document.activeElement.tagName + '.' + String(document.activeElement.className).slice(0, 40) : '' })`).catch(() => "unreadable");
  await ctx.cdp.evaluate(s, "(() => { if (window.__mossF1Listen) window.removeEventListener('keydown', window.__mossF1Listen, true); return true; })()").catch(() => undefined);
  out(`state_${tag}_modal_f1=${String(f1).slice(0, 300)}`);
  // The platform's other palette shortcut (Cmd+Shift+P on a Mac, Ctrl+Shift+P elsewhere), pressed once in the modal: evidence only.
  // An open palette is dismissed with Escape (that closes only the palette) before the close button is clicked.
  if ((await ctx.cdp.evaluate(s, paletteOpen).catch(() => false)) === true) await chord(ctx, s, "Escape", "Escape", 27, false);
  const other = { key: "P", code: "KeyP", windowsVirtualKeyCode: 80, nativeVirtualKeyCode: 80, modifiers: (process.platform === "darwin" ? 4 : 2) | 8 };
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...other }, s);
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...other }, s);
  await sleep(1_500);
  const otherOpened = (await ctx.cdp.evaluate(s, paletteOpen).catch(() => false)) === true;
  out(`state_${tag}_modal_${process.platform === "darwin" ? "cmd" : "ctrl"}_shift_p=${JSON.stringify({ palette: otherOpened })}`);
  if (otherOpened) await chord(ctx, s, "Escape", "Escape", 27, false);
  // Where the file opened decides the close: in the modal editor (upstream's .monaco-modal-editor-block) its X, looked up inside that
  // block, is clicked; in an ordinary tab (keybindings.json, run 50294627724) there is nothing to close, the palette works there.
  const v = await ctx.cdp.evaluate(s, `(() => { const ed = ${shown}; if (!ed) return JSON.stringify({ seen: 'no editor shows the file' }); const modal = ed.closest('.monaco-modal-editor-block');
    if (!modal) return JSON.stringify({ where: 'tab' });
    const near = [...modal.querySelectorAll('.codicon-close, [aria-label^="Close"]')].map((e) => ({ e, c: e.getBoundingClientRect() })).filter(({ c }) => c.width > 0 && c.height > 0).sort((a, b) => a.c.top - b.c.top || b.c.left - a.c.left);
    const b = near[0];
    return JSON.stringify(b ? { where: 'modal', x: b.c.left + b.c.width / 2, y: b.c.top + b.c.height / 2 } : { where: 'modal', seen: 'no close button inside the modal; its buttons: ' + [...modal.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join(' | ').slice(0, 200) }); })()`).catch((e: unknown) => JSON.stringify({ seen: `unreadable: ${String(e).slice(0, 100)}` }));
  const at = JSON.parse(String(v)) as { where?: string; x?: number; y?: number; seen?: string };
  out(`state_${tag}_opened_in=${at.where ?? "?"}`);
  if (at.where === "tab") return;
  if (at.x === undefined || at.y === undefined) fail(`${name}'s editor: no close button (X) in its modal: ${at.seen}`);
  await ctx.cdp.click(s, at.x!, at.y!);
  await until(`${name}'s editor closed by its close button`, 10_000, async () => ((await ctx.cdp.evaluate(s, `!!(${shown})`).catch(() => true)) === false ? true : undefined));
  out(`state_${tag}_closed_by=close_button`);
  const tab = await until("the editor's active tab", 15_000, () => ctx.cdp.centerOf(s, ".tabs-container .tab.active"));
  await ctx.cdp.click(s, tab.x, tab.y);
  await sleep(500);
}

/** After the editor's trust page said Restricted Mode while its status bar did not yet: the editor is still starting (its status bar and
 *  banner follow, and some commands aren't registered yet), and what a person opens in it then can be closed again by what is still to
 *  come. In all four Mac runs whose next palette never opened (the newest 51006487472) the badge had not come 60 s after the file was
 *  opened, and it was there in the picture at the end; every run read beside them had it first. So the row waits for the badge itself. */
async function badgeFollows(ctx: ExampleCtx, s: string, what: string): Promise<void> {
  const t0 = Date.now();
  await until(`Restricted Mode shown in ${what}'s status bar, which its trust page already says`, 60_000, async () => ((await facts(ctx, s)).restrictedBadge ? true : undefined), async () => JSON.stringify(await facts(ctx, s).catch(() => "unreadable")).slice(0, 400));
  out(`state_badge_followed_ms=${Date.now() - t0}`);
}

/** What the editor's page saw of the palette's F1: whether the key arrived, where, and how often the palette was shown and hidden since. */
const WATCH_F1 = `(() => { const w = window; if (w.__mossPalette) { w.removeEventListener('keydown', w.__mossPalette.key, true); w.__mossPalette.seen.disconnect(); }
  const open = () => !!document.querySelector('.quick-input-widget:not([style*="display: none"]) input');
  const p = { keys: 0, target: '', shown: 0, hidden: 0, was: open() };
  p.key = (e) => { if (e.key === 'F1') { p.keys++; const t = e.target; p.target = t && t.tagName ? t.tagName + '.' + String(t.className).slice(0, 40) : ''; } };
  p.seen = new MutationObserver(() => { const now = open(); if (now !== p.was) { p.was = now; if (now) p.shown++; else p.hidden++; } });
  w.addEventListener('keydown', p.key, true); p.seen.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] }); w.__mossPalette = p; return true; })()`;
const READ_F1 = "(() => { const p = window.__mossPalette, a = document.activeElement; return JSON.stringify({ keys: p ? p.keys : -1, target: p ? p.target : '', shown: p ? p.shown : -1, hidden: p ? p.hidden : -1, focus: a ? a.tagName + '.' + String(a.className).slice(0, 40) : '', page_focused: document.hasFocus() }); })()";

/** A command run from the editor's own command palette (F1, its name, a click on its row), as a person runs one. */
async function palette(ctx: ExampleCtx, s: string, command: string): Promise<void> {
  // The row whose label is exactly the command, clicked, not whatever the list puts first (the defaults' "Open Default Keyboard
  // Shortcuts (JSON)" matches the same words, run 50292701397).
  const rows = `[...document.querySelectorAll('.quick-input-widget:not([style*="display: none"]) .quick-input-list .monaco-list-row')].filter((r) => { const b = r.getBoundingClientRect(); return b.width > 0 && b.height > 0; })`;
  const label = "(r) => ((r.querySelector('.label-name') || r).textContent || '').trim()";
  const exact = async (): Promise<{ x: number; y: number } | undefined> => {
    const v = await ctx.cdp.evaluate(s, `(() => { const r = ${rows}.find((r) => (${label})(r) === ${JSON.stringify(command)}); if (!r) return null;
      const b = r.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
      if (!r.contains(document.elementFromPoint(x, y))) return null;
      return JSON.stringify({ x, y }); })()`).catch(() => null);
    return typeof v === "string" ? (JSON.parse(v) as { x: number; y: number }) : undefined;
  };
  // Right after a restart the editor may not have registered the command yet (run 50323775823 on a Mac: the full name typed, only
  // "similar commands" listed): the palette is closed and opened again until the exact row is there, all within one 30 s bound
  // (scaled like every wait). Every call logs how many reopens it took and the time to the row, so a slow start shows. No row by
  // then: the row fails and prints the rows it saw. Never Enter on whatever is first.
  const started = Date.now();
  const end = started + scaled(30_000);
  let seen = "";
  for (let reopens = 0; ; reopens++) {
    await ctx.cdp.evaluate(s, WATCH_F1).catch(() => undefined);
    await chord(ctx, s, "F1", "F1", 112, false);
    await until("the command palette open", 30_000, async () => ((await ctx.cdp.evaluate(s, "!!document.querySelector('.quick-input-widget:not([style*=\"display: none\"]) input')").catch(() => false)) === true ? true : undefined),
      async () => `its F1, as the editor's page saw it: ${String(await ctx.cdp.evaluate(s, READ_F1).catch(() => "unreadable")).slice(0, 300)}`);
    await ctx.cdp.send("Input.insertText", { text: command }, s);
    const tryEnd = Math.min(end, Date.now() + 6_000);
    let row: { x: number; y: number } | undefined;
    while (row === undefined && Date.now() <= tryEnd) {
      row = await exact();
      if (row === undefined) await sleep(400);
    }
    if (row !== undefined) {
      out(`state_palette_row command=${JSON.stringify(command)} reopens=${reopens} ms=${Date.now() - started}`);
      await ctx.cdp.click(s, row.x, row.y);
      await sleep(1_200);
      return;
    }
    seen = String(await ctx.cdp.evaluate(s, `JSON.stringify(${rows}.map(${label}).slice(0, 8))`).catch(() => "?")).slice(0, 300);
    if (Date.now() > end) break;
    await chord(ctx, s, "Escape", "Escape", 27, false);
    await sleep(1_000);
  }
  fail(`the command palette's row "${command}": not within ${Math.round(scaled(30_000) / 1000)} s (rows seen: ${seen})`);
}

/** The words of the editor's trust page, opened first when it isn't open. The page lies over the workbench as a dialog does (the editor's modal
 *  editor) and keeps the workbench's keys until it is closed, the palette's F1 among them: who has it open reads it, and asks for no palette
 *  (runs 51497328108 and 51494668167: the page was open, the status bar spoke first, and the row pressed F1 on it for 90 s). */
export async function trustPageWords(look: () => Promise<{ page: boolean; header: string }>, open: () => Promise<void>, words: (read: () => Promise<string | undefined>) => Promise<string>): Promise<string> {
  if (!(await look()).page) await open();
  return words(async () => { const { header } = await look(); return header === "" ? undefined : header; });
}

const trustLook = async (ctx: ExampleCtx, s: string): Promise<{ page: boolean; header: string }> => {
  const p = JSON.parse(String(await ctx.cdp.evaluate(s, TRUST_LOOK_JS).catch(() => "{}"))) as { page?: boolean; header?: string };
  return { page: p.page === true, header: p.header ?? "" };
};

/** The editor's trust page open and its header read (the editor's own word on the folder's trust). */
const trustPage = (ctx: ExampleCtx, s: string): Promise<string> =>
  trustPageWords(() => trustLook(ctx, s), () => palette(ctx, s, "Workspaces: Manage Workspace Trust"), (read) => until("the editor's trust page", 20_000, read));

/** The trust page closed with Escape, as a person goes back to the workbench under it. */
async function closeTrustPage(ctx: ExampleCtx, s: string): Promise<void> {
  if (!(await trustLook(ctx, s)).page) return;
  await chord(ctx, s, "Escape", "Escape", 27, false);
  await until("the trust page closed by Escape", 10_000, async () => ((await trustLook(ctx, s)).page ? undefined : true));
}

export const TRUST_LOOK_JS = "JSON.stringify((() => { const e = document.querySelector('.workspace-trust-editor'), h = e && e.querySelector('.workspace-trust-header'); return { page: !!e, header: h ? (h.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200) : '' }; })())";
/** `trustWord` on the page: the status bar alone at first (its badge comes a moment after the workbench draws, and the page takes the file's
 *  place), or the trust page at once (`page`: a folder that may be trusted, of which the status bar says nothing). Fails when the editor
 *  says nothing at all within the time the badge's wait and the trust page's two had together. */
async function trustSaid(ctx: ExampleCtx, s: string, what: string, page = false): Promise<TrustWord & { opened: number }> {
  const t0 = Date.now();
  let last = "", opened = 0, refused = "";
  const word = await trustWord(async () => {
    const f = await facts(ctx, s).catch(() => undefined);
    const p = await trustLook(ctx, s);
    last = `status bar shown ${f?.ready === true}, its Restricted Mode ${f?.restrictedBadge === true}, trust page ${p.page ? "open" : "not open"}, its words ${JSON.stringify(p.header)}`;
    return { badge: f?.restrictedBadge === true, header: p.header };
  }, async () => {
    // Open and still without a word: it is waited for, and the palette can't be asked under it.
    if ((await trustLook(ctx, s)).page) return;
    out(`state_trust_page_opened n=${++opened} after_ms=${Date.now() - t0} before: ${last}`);
    // A palette that doesn't know the command yet is the same silence: asked again.
    await palette(ctx, s, "Workspaces: Manage Workspace Trust").catch((e: unknown) => { refused = e instanceof Error ? e.message : String(e); });
  }, { quiet: page ? 0 : scaled(20_000), again: scaled(20_000), bound: scaled(60_000), now: Date.now, sleep });
  if (word === undefined) fail(`the editor said nothing of ${what}'s trust in ${Math.round((Date.now() - t0) / 1000)} s, neither in its status bar nor on its trust page (${last}${refused === "" ? "" : `; the palette: ${refused.slice(0, 160)}`})`);
  out(`state_trust_word of=${JSON.stringify(what)} says=${word!.says} by=${JSON.stringify(word!.by)} after_ms=${Date.now() - t0} page_opened=${opened}`);
  return { ...word!, opened };
}

/** The panel filled with the window, or the split back, by the panel tab row's own button, as a person presses it. The editor's
 *  trust page and the modal editor its settings and keybindings files open in lay out wider than the panel a person starts with
 *  (398 px in this window: the Trust button past its right edge, not within 45 s in run 50394632771; the modal's close mark at
 *  420 px, off screen, in run 50410359792): filling the window is how a person reaches them, and the split goes back after. */
async function fillPanel(ctx: ExampleCtx, s: string, filled: boolean): Promise<void> {
  const width = async (): Promise<number> => Number(await ctx.cdp.evaluate(s, "window.innerWidth").catch(() => NaN));
  const before = await width();
  await pressInTree(ctx, filled ? "the panel's Fill button" : "the panel's Back button", "button", filled ? "=Fill the window with the panel" : "=Back to the conversation and the panel", 30_000);
  const after = await until(filled ? "the editor's frame filled wide" : "the editor's frame back in the panel", 15_000, async () => {
    const w = await width();
    return Number.isFinite(w) && (filled ? w > before + 100 : w < before) ? w : undefined;
  }).catch(() => undefined);
  out(`state_panel_${filled ? "fill" : "split_back"} width=${before}->${after ?? "unread"}`);
  if (after === undefined) fail(`the panel didn't ${filled ? "fill the window" : "split back"} (the editor's frame stayed ${before} px wide)`);
}

/** The ctrl+alt+shift+J chord pressed in the page, as the editor's keybinding service sees a key. */
async function pressStateKey(ctx: ExampleCtx, s: string): Promise<void> {
  const base = { key: "J", code: "KeyJ", windowsVirtualKeyCode: 74, nativeVirtualKeyCode: 74, modifiers: 1 | 2 | 8 };
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base }, s);
  await ctx.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, s);
  await sleep(1_000);
}

/** One of the editor's own JSON files (opened by its palette command) replaced with `text` and saved: select all, the text, Save. */
async function writeOwnFile(ctx: ExampleCtx, s: string, command: string, text: string, onDisk: string, has: string): Promise<void> {
  await palette(ctx, s, command);
  // The file open with the key focus in its text, wherever the editor put it (settings.json opens in its modal editor, over the open
  // file and outside the tab bar): the focused element is the editor's text input (a native edit context in this editor, an older
  // one's textarea.inputarea), and the editor holding it shows the user's own file (Monaco's data-uri on its .monaco-editor, ending in
  // /User/<file>: the read-only defaults, vscode://defaultsettings/keybindings.json, end in the same name, run 50292701397).
  const name = basename(onDisk);
  const tag = name.replace(/\W+/g, "_");
  const seen = `(() => { const a = document.activeElement; const typing = !!a && (a.classList.contains('native-edit-context') || a.classList.contains('inputarea')); const uri = a && a.closest('.monaco-editor') ? (a.closest('.monaco-editor').getAttribute('data-uri') || '') : ''; return JSON.stringify({ typing, uri, ok: typing && decodeURIComponent(uri).endsWith('/User/' + ${JSON.stringify(name)}), focus: a ? a.tagName + '.' + String(a.className).slice(0, 60) : '' }); })()`;
  await until(`${command}'s file open in the editor`, 20_000, async () => ((JSON.parse(String(await ctx.cdp.evaluate(s, seen).catch(() => "{}"))) as { ok?: boolean }).ok === true ? true : undefined), async () => `seen ${String(await ctx.cdp.evaluate(s, seen)).slice(0, 300)}`);
  out(`state_${command.replace(/\W+/g, "_").toLowerCase()}_opened=${String(await ctx.cdp.evaluate(s, seen).catch(() => "?")).slice(0, 300)}`);
  // Everything selected and deleted before the text goes in: typed over a selection, an opening bracket wraps the selection (the
  // editor's auto-surround) instead of replacing it, and the saved settings.json held a stray "}" (run 50290546534's picture).
  await chord(ctx, s, "a", "KeyA", 65);
  await chord(ctx, s, "Backspace", "Backspace", 8, false);
  await sleep(200);
  await ctx.cdp.send("Input.insertText", { text }, s);
  await sleep(500);
  await chord(ctx, s, "s", "KeyS", 83);
  const saved = (): boolean => existsSync(onDisk) && readFileSync(onDisk, "utf8").includes(has);
  for (let t = 0; t < 6_000 && !saved(); t += 500) await sleep(500);
  if (!saved()) {
    await palette(ctx, s, "File: Save");
    for (let t = 0; t < 8_000 && !saved(); t += 500) await sleep(500);
  }
  out(`state_${command.replace(/\W+/g, "_").toLowerCase()}_on_disk=${saved()}`);
  if (!saved()) fail(`${command}: the saved file isn't in the server's user data (${onDisk}): ${existsSync(onDisk) ? JSON.stringify(readFileSync(onDisk, "utf8").slice(0, 200)) : "no file"}`);
  // The editor's own problems in the file, read from a squiggle's hover (evidence), and the file on disk held to exactly the text
  // typed: a row that proves a broken file survives a restart proves nothing.
  out(`state_${tag}_problems=${await problemsIn(ctx, s, name)}`);
  const disk = readFileSync(onDisk, "utf8").trim();
  out(`state_${tag}_disk_exact=${disk === text.trim()}`);
  if (disk !== text.trim()) fail(`${command}: the saved file isn't the text typed: ${JSON.stringify(disk.slice(0, 200))}`);
  await closeOwnFile(ctx, s, name);
}

/** The side bar's edge dragged right by `by` pixels, as a person drags it. */
async function widenSidebar(ctx: ExampleCtx, s: string, by: number): Promise<void> {
  const at = await ctx.cdp.evaluate(s, `JSON.stringify((() => {
    const side = document.querySelector('.monaco-workbench .part.sidebar').getBoundingClientRect();
    const sash = [...document.querySelectorAll('.monaco-workbench .monaco-sash.vertical')].map((e) => e.getBoundingClientRect()).filter((b) => b.height > 100).sort((a, b) => Math.abs(a.left + a.width / 2 - side.right) - Math.abs(b.left + b.width / 2 - side.right))[0];
    return sash ? { x: sash.left + sash.width / 2, y: sash.top + sash.height / 2 } : null;
  })())`);
  const p = JSON.parse(String(at)) as { x: number; y: number } | null;
  if (p === null) fail("the side bar's edge wasn't found");
  const mouse = (type: string, x: number, buttons: number) => ctx.cdp.send("Input.dispatchMouseEvent", { type, x, y: p!.y, button: "left", buttons, clickCount: 1 }, s);
  await mouse("mouseMoved", p!.x, 0);
  await mouse("mousePressed", p!.x, 1);
  for (let i = 1; i <= 8; i++) { await mouse("mouseMoved", p!.x + (by * i) / 8, 1); await sleep(40); }
  await mouse("mouseReleased", p!.x + by, 0);
  await sleep(600);
}

/** The two halves of "no unsaved work lost" on the editor's defaults (a web build: auto-save after a delay, upstream's default).
 *  `AUTOSAVE_MARK` typed at the end of the open file is saved to disk on its own (evidence only). `BACKUP_MARK` typed in a new
 *  untitled file, which auto-save never touches, stays unsaved, and the editor's hot-exit backup of it is waited for in the server's
 *  user data (`User/Backups`). Returns "" when the untitled half held, else what didn't. */
async function typeUnsaved(ctx: ExampleCtx, s: string): Promise<string> {
  const text = await until("the file's text in the editor", 20_000, async () => ctx.cdp.centerOf(s, ".editor-instance .monaco-editor .view-lines"));
  await ctx.cdp.click(s, text.x, text.y);
  await sleep(300);
  const inEditor = await ctx.cdp.evaluate(s, "(() => { const a = document.activeElement; return !!a && (a.classList.contains('native-edit-context') || a.classList.contains('inputarea')); })()").catch(() => false);
  if (inEditor !== true) await ctx.cdp.evaluate(s, "(() => { const t = document.querySelector('.editor-instance .native-edit-context, .editor-instance textarea.inputarea'); if (t) t.focus(); return !!t; })()").catch(() => undefined);
  await chord(ctx, s, "End", "End", 35);
  await ctx.cdp.send("Input.insertText", { text: ` ${AUTOSAVE_MARK}` }, s);
  const named = join(dirname(ctx.home), TRUSTED_FOLDER, EDITOR_FILE);
  const autosaved = await until(`${EDITOR_FILE} saved on its own`, 15_000, async () => (existsSync(named) && readFileSync(named, "utf8").includes(AUTOSAVE_MARK) ? true : undefined)).then(() => true, () => false);
  out(`state_named_file_typed on_disk_has_mark=${autosaved}`);
  // The untitled file: the editor's own command, the mark typed, never saved.
  await palette(ctx, s, "File: New Untitled Text File");
  await until("the untitled file open with the key focus in it", 20_000, async () => ((await ctx.cdp.evaluate(s, "(() => { const a = document.activeElement; const ed = a && a.closest('.monaco-editor'); return !!ed && (ed.getAttribute('data-uri') || '').startsWith('untitled:'); })()").catch(() => false)) === true ? true : undefined));
  await ctx.cdp.send("Input.insertText", { text: BACKUP_MARK }, s);
  const dirty = await until("the untitled tab marked unsaved", 10_000, async () => ((await facts(ctx, s)).dirty.some((t) => /untitled/i.test(t)) ? true : undefined)).then(() => true, () => false);
  const backups = join(userDir(ctx), "Backups");
  const kept = await until("the editor's backup in the server's user data", 20_000, async () => { const f = filesHolding(backups, BACKUP_MARK); return f.length > 0 ? f : undefined; }).catch(() => [] as string[]);
  out(`state_untitled_typed dirty=${dirty} backup_files=${kept.length} (${kept.map((f) => f.slice(backups.length)).join(", ").slice(0, 200)})`);
  const why: string[] = [];
  if (!dirty) why.push("the untitled tab wasn't marked unsaved");
  if (kept.length === 0) why.push("no backup holding the untitled text in the server's User/Backups");
  return why.join("; ");
}

/** The newest change time of the server's UI state databases (application and workspace storage). */
/** Each state database of the server's user data and its last write, in ms from `since` (negative: before it). Evidence only. */
function stateAges(ctx: ExampleCtx, since: number): string {
  const dbs = [join(userDir(ctx), "globalStorage", "state.vscdb")];
  const ws = join(userDir(ctx), "workspaceStorage");
  try { for (const d of readdirSync(ws)) dbs.push(join(ws, d, "state.vscdb")); } catch { /* none yet */ }
  return JSON.stringify(dbs.filter((f) => existsSync(f)).map((f) => `${f.slice(userDir(ctx).length + 1)}:${Math.round(statSync(f).mtimeMs - since)}`));
}

function stateWritten(ctx: ExampleCtx): number {
  const dbs = [join(userDir(ctx), "globalStorage", "state.vscdb")];
  const ws = join(userDir(ctx), "workspaceStorage");
  try { for (const d of readdirSync(ws)) dbs.push(join(ws, d, "state.vscdb")); } catch { /* none yet */ }
  return Math.max(0, ...dbs.filter((f) => existsSync(f)).map((f) => statSync(f).mtimeMs));
}

/** A coding session in one of the rows' own folders (under the run's root, beside the files folder), made once; the folder holds
 *  `EDITOR_FILE`, so the Explorer has a row to open. */
async function sessionIn(ctx: ExampleCtx, folder: string): Promise<string> {
  const list = async () => (await ctx.rpc.request<{ sessions: { id: string; kind?: string; root?: string }[] }>("session.list", { kinds: ["agent", "coding"] })).sessions.find((x) => x.kind === "coding" && (x.root ?? "").endsWith(`/${folder}`));
  const have = await list();
  if (have !== undefined) return have.id;
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  const dir = join(dirname(ctx.home), folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, EDITOR_FILE), "first line\n");
  const started = await ctx.rpc.request<{ session?: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}` }, 60_000);
  return started.session ?? (await until(`the coding session in ${folder}`, 30_000, list)).id;
}

/** The state rows' two sessions, started early (from the open row, before the editor's panel is ever open: a session started from
 *  outside right after the panel closed has hung the window on a runner). A failure here is the state rows' alone: they start them again. */
export async function prepareStateSessions(ctx: ExampleCtx): Promise<void> {
  try {
    st.code = await sessionIn(ctx, TRUSTED_FOLDER);
    st.untrusted = await sessionIn(ctx, UNTRUSTED_FOLDER);
    out(`state_sessions_started=${st.code},${st.untrusted}`);
  } catch (e) {
    out(`state_sessions_early_failed=${(e as Error).message.slice(0, 200)}`);
  }
}

/** The editor's startup trust question for a folder opened the first time, if it is asked: its buttons printed, and "No" pressed, as a
 *  person who decides later does (the folder stays in Restricted Mode). Never "Yes": trust is given on the trust page. */
async function declineStartupQuestion(ctx: ExampleCtx, s: string, label: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const buttons = await ctx.cdp.evaluate(s, "JSON.stringify([...document.querySelectorAll('.monaco-dialog-box .monaco-button')].map((b) => (b.innerText || '').trim()))").catch(() => "[]");
    const list = JSON.parse(String(buttons)) as string[];
    const no = list.find((b) => /^no\b|don.t trust|do not trust/i.test(b));
    if (no !== undefined) {
      out(`state_startup_question_${label} buttons=${JSON.stringify(list)} pressed=${JSON.stringify(no)}`);
      const c = await ctx.cdp.centerOf(s, ".monaco-dialog-box .monaco-button", `=${no}`);
      if (c === undefined) fail(`the startup question's ${no} button can't be pressed`);
      await ctx.cdp.click(s, c!.x, c!.y);
      await sleep(800);
      return;
    }
    await sleep(500);
  }
  out(`state_startup_question_${label}=not asked`);
}

const pressIn = (ctx: ExampleCtx) => (what: string, selector: string, text?: string, ms?: number): Promise<void> => pressInTree(ctx, what, selector, text, ms);

/** The window's sidebar to a coding session: its row looked for again and again (a session just started reaches the list a moment
 *  later, and its project group may come folded: each look opens folded groups), pressed, and then the sidebar's current row. */
/** Whether MOSS must ask before leaving a session while its editor holds unsaved work that hot exit already keeps ("Leave this tab?
 *  MOSS Editor has changes that aren't saved."). It must not: the vscode plugin holds with `useHoldAwake(dirty, { survivesQuit:
 *  true })` (the work is on disk and comes back by itself), so no switch and no quit meets a card. Before that it showed now and
 *  then (runs 50302388349, 50305118496), also on sessions whose own editor held nothing (the hold counted the whole server). */
export const LEAVE_CARD_EXPECTED: boolean | "evidence" = false;

/** MOSS's leave card in the window now (not pressed). */
async function leaveCardShown(ctx: ExampleCtx): Promise<boolean> {
  for (const d of await treeDocs(ctx.cdp).catch(() => [])) {
    if ((await ctx.cdp.centerOf(d.session, "button", "=Leave anyway").catch(() => undefined)) !== undefined) return true;
  }
  return false;
}

/** A switch away from a session after the untitled file's work: the card held to `LEAVE_CARD_EXPECTED` (logged only while it is
 *  "evidence"); shown, it is pressed "Leave anyway" as a person does. */
async function leaveCard(ctx: ExampleCtx, tag: string): Promise<void> {
  const shown = LEAVE_CARD_EXPECTED === false
    ? await until("MOSS's leave card", 5_000, async () => ((await leaveCardShown(ctx)) ? true : undefined)).then(() => true, () => false)
    : await pressInTree(ctx, "MOSS's leave card", "button", "=Leave anyway", 10_000).then(() => true, () => false);
  out(`state_leave_card_${tag} card_shown=${shown} expected=${LEAVE_CARD_EXPECTED}`);
  if (LEAVE_CARD_EXPECTED !== "evidence" && shown !== LEAVE_CARD_EXPECTED) fail(LEAVE_CARD_EXPECTED ? "MOSS didn't ask before leaving the session with unsaved editor work" : "MOSS asked before leaving the session though hot exit keeps the unsaved work");
  if (shown && LEAVE_CARD_EXPECTED === false) await pressInTree(ctx, "MOSS's leave card", "button", "=Leave anyway", 5_000);
}

async function toSession(ctx: ExampleCtx, session: string, leaving?: string): Promise<void> {
  const at = await until(`the coding session ${session}'s row in the sidebar`, 90_000, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.sessionRowCenter(d.session, session).catch(() => undefined);
      if (c !== undefined) return { d: d.session, c };
    }
    return undefined;
  }, async () => {
    const rows: string[] = [];
    for (const d of await treeDocs(ctx.cdp)) {
      const v = await ctx.cdp.evaluate(d.session, "JSON.stringify([...document.querySelectorAll('.cl-sidebar .cl-sidebar__row')].map((e) => (e.getAttribute('data-session') || '-') + ':' + (e.textContent || '').trim().slice(0, 30)))").catch(() => "");
      if (typeof v === "string" && v !== "" && v !== "[]") rows.push(v);
    }
    const listed = (await ctx.rpc.request<{ sessions: { id: string; kind?: string; root?: string }[] }>("session.list", { kinds: ["agent", "coding"] }).catch(() => ({ sessions: [] }))).sessions.map((x) => `${x.id}:${x.kind}:${x.root}`);
    return `the sidebar's rows: ${rows.join(" ").slice(0, 600)}; the engine lists: ${listed.join(", ").slice(0, 400)}`;
  });
  await ctx.cdp.click(at.d, at.c.x, at.c.y);
  await sleep(700);
  // Leaving a session whose editor holds unsaved work (the backup row's untitled file): MOSS asks first (run 50299595520).
  if (leaving !== undefined) await leaveCard(ctx, leaving);
  await toCodingSession(ctx.cdp, session, pressIn(ctx));
}

/** The panel open on a coding session's folder (one of the rows' own), and its workbench ready. */
async function editorOn(ctx: ExampleCtx, session: string, folder: string, leaving?: string): Promise<{ s: string; port: number | undefined }> {
  await toSession(ctx, session, leaving);
  await openFrame(ctx);
  const src = await until(`the panel's frame on ${folder}`, 60_000, async () => { const v = await frameSrc(ctx); return v !== undefined && v.includes(encodeURIComponent(folder)) ? v : undefined; }, async () => `the frame is on ${(await frameSrc(ctx)) ?? "nothing"}`);
  return { s: await readyWorkbench(ctx, folder), port: portOf(src) };
}

export async function editorStateSetStep(ctx: ExampleCtx): Promise<string> {
  try {
    if (ctx.restartApp === undefined) fail("this run's app can't be quit and started again (no restartApp: only a unit's own window can), so the restart rows can't run");
    const code = await sessionIn(ctx, TRUSTED_FOLDER);
    st.code = code;
    const { s, port } = await editorOn(ctx, code, TRUSTED_FOLDER);
    st.port = port;
    out(`state_port_before=${port}`);
    await declineStartupQuestion(ctx, s, "trusted_folder");
    // Before: the folder isn't trusted (the badge shown on a drawn workbench), the file has breadcrumbs, the chord does nothing.
    out(`state_file_opened_by=${await openFile(ctx, s)}`);
    await until(`${EDITOR_FILE}'s tab`, 20_000, async () => ((await facts(ctx, s)).tabs.some((t) => t.includes(EDITOR_FILE)) ? true : undefined));
    // The editor says Restricted Mode once it has settled the folder's trust: its status bar or its own trust page, whichever comes first.
    const word = await trustSaid(ctx, s, "the folder");
    if (word.says !== "restricted") fail(`the folder is trusted before anybody trusted it (the editor's ${word.by}: ${word.text.slice(0, 160)}): the row can't show trust coming back`);
    if (word.by !== "status bar") await badgeFollows(ctx, s, "the folder");
    // The trust page lies over the file, whose breadcrumbs are read: closed, and back to the file.
    if (word.opened > 0) await closeTrustPage(ctx, s);
    if (word.opened > 0) out(`state_file_back_by=${await openFile(ctx, s)}`);
    const f0 = await facts(ctx, s);
    out(`state_before restricted_badge=${f0.restrictedBadge} banner=${f0.restrictedBanner} breadcrumbs=${f0.breadcrumbs} minimap=${f0.minimap} panel=${f0.panel} sidebar=${f0.sidebar}`);
    const panelWidth = Number(await ctx.cdp.evaluate(s, "window.innerWidth").catch(() => NaN));
    if (f0.breadcrumbs === foldedAt(panelWidth)) fail(`before the setting the file showed ${f0.breadcrumbs ? "" : "no "}breadcrumbs in a panel of ${panelWidth} px: MOSS's look leaves them out below ${NARROW_PANEL_PX} px only`);
    st.breadcrumbs = !f0.breadcrumbs;
    await pressStateKey(ctx, s);
    const f0k = await facts(ctx, s);
    out(`state_key_before_binding panel=${f0k.panel} (was ${f0.panel})`);
    if (f0k.panel !== f0.panel) fail("Ctrl+Alt+Shift+J already did something before the person bound it");
    st.panelBefore = f0k.panel;
    const header0 = await trustPage(ctx, s);
    out(`state_trust_page_before=${JSON.stringify(header0)} says=${trustPageSays(header0)}`);
    if (trustPageSays(header0) !== "restricted") fail(`the editor's trust page doesn't say Restricted Mode before the trust: ${header0}`);
    // The person trusts the folder: first the panel fills the window (its own button), since the trust page's Trust button and
    // the modal its settings files open in sit past the 398 px panel's right edge; the split goes back below, after both files.
    await fillPanel(ctx, s, true);
    // The trust page's own "Trust" button (never "Trust Parent"), pressed at its centre while the page still says Restricted
    // and that centre is really the button (elementFromPoint says so, after scrolling it into view as a person scrolls):
    // a press that lands while the workbench is still laying out after the fill takes no effect (windows, run 50415067068:
    // filled 398->758, pressed, the page still Restricted 60 s later), and centerOf found no pressable centre at all in run
    // 50455967587 at the same width. Each attempt logs the button's rect and what is at its centre; the page saying trusted
    // is the only pass.
    const trustedHeader = async (): Promise<string | undefined> => {
      const t = await ctx.cdp.evaluate(s, "(() => { const h = document.querySelector('.workspace-trust-editor .workspace-trust-header'); return h ? (h.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200) : ''; })()").catch(() => "");
      return typeof t === "string" && trustPageSays(t) === "trusted" ? t : undefined;
    };
    const trustButton = `(() => { const btns = [...document.querySelectorAll('.workspace-trust-editor .workspace-trust-buttons-row .monaco-button')];
      const el = btns.find((b) => (b.innerText || '').split('\\n').some((l) => l.trim() === 'Trust') || b.getAttribute('aria-label') === 'Trust');
      if (!el) return JSON.stringify({ seen: 'no Trust button', buttons: btns.map((b) => (b.innerText || '').trim().slice(0, 40)) });
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return JSON.stringify({ x: Math.round(x), y: Math.round(y), left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), iw: window.innerWidth, ih: window.innerHeight, hit: hit ? hit.tagName + '.' + String(hit.className).slice(0, 60) : 'null', on: !!hit && (hit === el || el.contains(hit)) }); })()`;
    let header1: string | undefined;
    let seen = "";
    for (let press = 1; press <= 10 && header1 === undefined; press++) {
      const at = JSON.parse(String(await ctx.cdp.evaluate(s, trustButton).catch(() => "{}"))) as { x?: number; y?: number; on?: boolean; hit?: string; seen?: string };
      seen = JSON.stringify(at).slice(0, 300);
      out(`state_trust_press n=${press} ${seen}`);
      if (at.on === true && at.x !== undefined && at.y !== undefined) {
        await ctx.cdp.click(s, at.x, at.y).catch(() => undefined);
        header1 = await until("the trust page saying the folder is trusted", 5_000, trustedHeader).catch(() => undefined);
      } else {
        await sleep(1_000);
      }
    }
    if (header1 === undefined) fail(`the trust page doesn't say the folder is trusted after presses on its Trust button (last look: ${seen})`);
    out(`state_trust_page_after_press=${JSON.stringify(header1)}`);
    // The person clicks back into the editor, on its active tab, before the next command: the press left the key focus on the trust
    // page's button, which keeps F1 (run 50283161501).
    const tab = await until("the editor's active tab", 15_000, () => ctx.cdp.centerOf(s, ".tabs-container .tab.active"));
    await ctx.cdp.click(s, tab.x, tab.y);
    await sleep(500);
    // A setting and a keybinding, in the editor's own files.
    await writeOwnFile(ctx, s, "Preferences: Open User Settings (JSON)", `{ "${STATE_SETTING.key}": ${st.breadcrumbs}, "editor.minimap.enabled": true }`, join(userDir(ctx), "settings.json"), STATE_SETTING.key);
    await writeOwnFile(ctx, s, "Preferences: Open Keyboard Shortcuts (JSON)", `[{ "key": "${STATE_KEY.key}", "command": "${STATE_KEY.command}" }]`, join(userDir(ctx), "keybindings.json"), STATE_KEY.command);
    // The editors closed but the file, left open; then the side bar widened (still filled: below).
    await palette(ctx, s, "View: Close All Editors");
    out(`state_file_reopened_by=${await openFile(ctx, s)}`);
    await until(`${EDITOR_FILE}'s tab`, 20_000, async () => ((await facts(ctx, s)).tabs.some((t) => t.includes(EDITOR_FILE)) ? true : undefined));
    const w0 = (await facts(ctx, s)).sidebar;
    // The mark is taken just before the last change to the UI state (the widen), so a quick write of it can't land before the mark;
    // run 50296737940 marked it after the backup row's own waits and missed the write made during them.
    const changed = Date.now();
    await widenSidebar(ctx, s, WIDEN_BY);
    const f1 = await facts(ctx, s);
    st.widthDefault = w0;
    st.width = f1.sidebar;
    out(`state_set tabs=${JSON.stringify(f1.tabs)} breadcrumbs=${f1.breadcrumbs} minimap=${f1.minimap} restricted_badge=${f1.restrictedBadge} sidebar=${w0}->${f1.sidebar}`);
    if (f1.sidebar - w0 < WIDEN_BY / 2) fail(`the side bar didn't widen (${w0} px, then ${f1.sidebar} px)`);
    if (f1.restrictedBadge) fail("the folder still shows Restricted Mode after the Trust button");
    if (f1.breadcrumbs !== st.breadcrumbs) fail(`the breadcrumbs are ${f1.breadcrumbs ? "still shown" : "still not shown"} after the setting`);
    // The split back, as the person leaves the panel: the widening above was done filled because at the panel's own width the
    // workbench's grid squeezes the side bar back to its minimum (the editor pane keeps its minimum width; windows, run
    // 50458636650: filled 398->758 for the trust, split back, then the drag left it at 170 px).
    await fillPanel(ctx, s, false);
    // Text typed in the open file and NOT saved (the backup row's; its failure is that row's alone).
    st.backup = await typeUnsaved(ctx, s).catch((e: Error) => `not typed: ${e.message.slice(0, 200)}`);
    out(`state_unsaved=${st.backup}`);
    // The UI state reaches the server's databases (it is flushed every 5 s): written after the last change, the widen.
    const flushed = await until("the UI state written to the server's databases", 30_000, async () => (stateWritten(ctx) >= changed ? stateWritten(ctx) : undefined)).then(() => true, () => false);
    out(`state_ui_state_flushed=${flushed} waited_ms=${Date.now() - changed} dbs=${stateAges(ctx, changed)}`);
    // A second folder, opened in the editor and left untrusted.
    const other = await sessionIn(ctx, UNTRUSTED_FOLDER);
    st.untrusted = other;
    const o = await editorOn(ctx, other, UNTRUSTED_FOLDER, "to_untrusted");
    await declineStartupQuestion(ctx, o.s, "untrusted_folder");
    // As on the first folder: the editor's own first word.
    const second = await trustSaid(ctx, o.s, "the second folder");
    if (second.says !== "restricted") fail(`the second folder isn't in Restricted Mode though no one trusted it (the editor's ${second.by}: ${second.text.slice(0, 160)})`);
    // Back to the first session, as the person leaves it (the session left holds nothing unsaved).
    await toSession(ctx, code, "back_to_trusted");
    return `editor ${osName()}: the session's folder showed Restricted Mode and was trusted with the trust page's Trust button; ${STATE_SETTING.key}: ${st.breadcrumbs} and the ${STATE_KEY.key} keybinding were typed into the editor's own settings and keybindings files and saved (both in the server's user data); ${EDITOR_FILE} was left open and the side bar widened ${w0}→${f1.sidebar} px; a second folder was opened and left in Restricted Mode (the editor's server on port ${port})`;
  } catch (e) {
    st.failed = e instanceof Error ? e.message : String(e);
    throw e;
  }
}

/** The side bar width the editor keeps ('workbench.sideBar.size', profile scope: the server's global state database), read only.
 *  Evidence: "none" when the key isn't there, the reason when the database can't be read. */
function sideBarStored(ctx: ExampleCtx): string {
  const file = join(userDir(ctx), "globalStorage", "state.vscdb");
  if (!existsSync(file)) return "no database";
  try {
    const db = new Database(file, { readonly: true });
    try {
      const row = db.query("SELECT value FROM ItemTable WHERE key = 'workbench.sideBar.size'").get() as { value?: unknown } | null;
      return row?.value === undefined ? "none" : String(row.value).slice(0, 20);
    } finally {
      db.close();
    }
  } catch (e) {
    return `unreadable: ${String(e).slice(0, 80)}`;
  }
}

/** A loopback listener on `port`, held by the row (exclusive); the reason as a string when it can't be had. */
function holdPort(port: number): Promise<Server | string> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", (e: Error) => resolve(e.message));
    srv.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve(srv));
  });
}

/** `EDITOR_FILE`'s tab chosen, as a person looks at the file; the answer is the tab that was in front. */
async function fileInFront(ctx: ExampleCtx, s: string): Promise<string> {
  const front = async (): Promise<string> => String(await ctx.cdp.evaluate(s, "(() => { const t = document.querySelector('.monaco-workbench .tabs-container .tab.active'); return t ? (t.getAttribute('aria-label') || t.innerText || '').trim().slice(0, 80) : ''; })()").catch(() => ""));
  const was = await front();
  if (was.startsWith(EDITOR_FILE)) return was;
  const tab = await until(`${EDITOR_FILE}'s tab`, 15_000, () => ctx.cdp.centerOf(s, ".monaco-workbench .tabs-container .tab", EDITOR_FILE));
  await ctx.cdp.click(s, tab.x, tab.y);
  await until(`${EDITOR_FILE} in front`, 15_000, async () => ((await front()).startsWith(EDITOR_FILE) ? true : undefined), front);
  return was;
}

export async function editorStateBackStep(ctx: ExampleCtx): Promise<string> {
  if (st.failed !== undefined) fail(notRun("the row that trusts the folder and sets the setting", st.failed));
  if (st.code === undefined || st.untrusted === undefined) fail("not run: it needs the row that trusts the folder and sets the setting, which wasn't run");
  const restart = ctx.restartApp ?? fail("this run's app can't be quit and started again");
  out(`state_sidebar_stored before_quit=${sideBarStored(ctx)} (left at ${st.width} px)`);
  let opened = { s: "", port: undefined as number | undefined };
  for (let round = 1; round <= 2; round++) {
    // Whether MOSS's card shows while the app quits (the untitled file's work is unsaved): held to LEAVE_CARD_EXPECTED.
    let quitCard = false;
    let quitting = true;
    const watching = (async () => { while (quitting && !quitCard) { quitCard = await leaveCardShown(ctx).catch(() => false); await sleep(300); } })();
    // Round 2: the port the server had is held by the row, as another program would hold it, from while the app is closed (the window comes back with the
    // editor's panel open, whose server starts at once) until the editor is up, so the server must start on another; everything the person had must come back
    // on it (the editor's user data is on the server, patch 0008, not in the page's origin). Released in a finally, failed or not.
    const old = opened.port ?? st.port!;
    let held: Server | string | undefined;
    const release = async (): Promise<void> => { const h = held; held = undefined; if (typeof h === "object") await new Promise<void>((r) => h.close(() => r())); };
    try { await restart(round === 2 ? async () => { held = await holdPort(old); } : undefined); } catch (err) { await release(); throw err; } finally { quitting = false; }
    await watching;
    out(`state_app_restarted=true round=${round} leave_card_at_quit=${quitCard}`);
    if (LEAVE_CARD_EXPECTED === false && quitCard) { await release(); fail("MOSS asked before quitting though hot exit keeps the editor's unsaved work"); }
    if (round === 1) {
      // Round 1, a clean restart: the engine starts the server again on its last port when that port is free (831e665c41).
      opened = await editorOn(ctx, st.code!, TRUSTED_FOLDER);
      out(`state_port_after round=1 port=${opened.port} before=${st.port} (a clean restart keeps a free port)`);
      out(`state_sidebar_stored after_round1=${sideBarStored(ctx)}`);
      continue;
    }
    if (typeof held !== "object") fail(`port ${old} couldn't be held by the row while the app was closed: ${held ?? "never tried"}`);
    out(`state_port_held port ${old} held by the row, as another program would; the server must start on another`);
    try {
      opened = await editorOn(ctx, st.code!, TRUSTED_FOLDER);
    } finally {
      await release();
    }
    out(`state_port_after round=2 port=${opened.port} before=${old} (held)`);
    out(`state_sidebar_stored after_restart=${sideBarStored(ctx)}`);
    if (opened.port === undefined || opened.port === old) fail(`the editor's server didn't start on another port though port ${old} was held: ${opened.port}`);
  }
  const s = opened.s;
  await declineStartupQuestion(ctx, s, "trusted_folder_after_restart");
  const tabs = await until(`${EDITOR_FILE}'s tab back`, 20_000, async () => { const f = await facts(ctx, s); return f.tabs.some((t) => t.includes(EDITOR_FILE)) ? f.tabs : undefined; }, async () => JSON.stringify((await facts(ctx, s)).tabs)).catch(() => undefined);
  // The person left with the untitled file in front, and the editor brings that tab back in front. The setting is of the file, so its tab is chosen first:
  // an untitled file shows no breadcrumbs whatever the setting says (`breadcrumbs.showInUntitledFiles`, off by default; run 51513789700).
  if (tabs !== undefined) out(`state_front_after=${JSON.stringify(await fileInFront(ctx, s))} then ${EDITOR_FILE}`);
  const f = await facts(ctx, s);
  out(`state_after tabs=${JSON.stringify(f.tabs)} breadcrumbs=${f.breadcrumbs} minimap=${f.minimap} restricted_badge=${f.restrictedBadge} banner=${f.restrictedBanner} panel=${f.panel} sidebar=${f.sidebar} (set ${st.width}, default ${st.widthDefault})`);
  // A key MOSS's look also writes (the minimap): the person's own setting wins (CE14), held to below.
  out(`state_person_setting_over_moss_look minimap_shown=${f.minimap} (the person set it on; MOSS's look sets it off)`);
  const problems: string[] = [];
  if (tabs === undefined) problems.push(`${EDITOR_FILE} isn't open again (tabs: ${JSON.stringify(f.tabs)})`);
  if ((await until("the minimap the person turned on drawn (their setting over MOSS's look)", 15_000, async () => ((await facts(ctx, s)).minimap ? true : undefined)).catch(() => false)) !== true) problems.push("the minimap the person turned on in their own settings isn't shown: MOSS's look won over it");
  // Evidence only (ruled): the side bar's width is saved squeezed to its minimum before the quit (run 50313906964: 170 stored though
  // left at 250, the workbench 608 px wide), a fit of the editor's grid in the panel, not a value the restart loses.
  out(`state_sidebar_width_kept=${widthKept(st.width!, f.sidebar)} (${f.sidebar} px, left at ${st.width}, default ${st.widthDefault}; evidence only)`);
  if (f.breadcrumbs !== st.breadcrumbs) problems.push(`the setting ${STATE_SETTING.key}: ${st.breadcrumbs} didn't come back (breadcrumbs ${f.breadcrumbs ? "shown" : "not shown"})`);
  if (f.restrictedBadge || f.restrictedBanner) problems.push("the trusted folder shows Restricted Mode again");
  await pressStateKey(ctx, s);
  const fk = await facts(ctx, s);
  out(`state_key_after panel=${fk.panel} (was ${f.panel})`);
  if (fk.panel === f.panel) problems.push(`the keybinding ${STATE_KEY.key} didn't come back (the panel stayed ${f.panel ? "shown" : "hidden"})`);
  const header = (await trustSaid(ctx, s, "the trusted folder after the restart", true)).text;
  out(`state_trust_page_after=${JSON.stringify(header)} says=${trustPageSays(header)}`);
  if (trustPageSays(header) !== "trusted") problems.push(`the editor's trust page says ${trustPageSays(header)}: ${header}`);
  // The folder no one trusted: still in Restricted Mode (no trust invented).
  // The untitled file is back unsaved, so the editor holds again: the switch is checked for MOSS's leave card (LEAVE_CARD_EXPECTED: none).
  const o = await editorOn(ctx, st.untrusted!, UNTRUSTED_FOLDER, "after_restart_to_untrusted");
  await declineStartupQuestion(ctx, o.s, "untrusted_folder_after_restart");
  const said = await trustSaid(ctx, o.s, "the second folder after the restart");
  const headerO = said.by === "trust page" ? said.text : await trustPage(ctx, o.s);
  out(`state_untrusted_after by=${JSON.stringify(said.by)} trust_page=${JSON.stringify(headerO)} says=${trustPageSays(headerO)}`);
  // The editor's own trust page is the source of truth; the badge is logged.
  if (trustPageSays(headerO) !== "restricted") problems.push(`the folder no one trusted isn't in Restricted Mode after the restart (its trust page: ${JSON.stringify(headerO.slice(0, 120))})`);
  st.restarted = true;
  if (problems.length > 0) fail(problems.join("; "));
  return `editor ${osName()}: after the app and its engine were quit and started again, the editor's server on port ${opened.port} (it was ${st.port}) and the window's browser storage new, the trusted folder had no Restricted Mode and its trust page said "${header.slice(0, 60)}", ${STATE_SETTING.key} was off, ${STATE_KEY.key} toggled the panel, ${EDITOR_FILE} was open again and the side bar was ${f.sidebar} px (left at ${st.width}; logged, not asserted); the folder no one trusted was still in Restricted Mode`;
}

/** The backup row: the text typed in an untitled file and never saved before the restart is back after it, in its tab, still unsaved,
 *  with nothing done by the person. Read after the back row's restart (no second restart). */
export async function editorStateBackupStep(ctx: ExampleCtx): Promise<string> {
  if (st.failed !== undefined) fail(notRun("the row that trusts the folder and types the text", st.failed));
  if (st.code === undefined || st.backup === undefined) fail("not run: it needs the row that trusts the folder and types the text, which wasn't run");
  if (st.backup !== "") fail(`before the restart: ${st.backup}`);
  if (st.restarted !== true) fail("not run: the row before it, whose restart it reads after, didn't come to its end");
  // Back from the untrusted folder's session (left last by the back row): checked for MOSS's leave card (LEAVE_CARD_EXPECTED: none).
  const { s, port } = await editorOn(ctx, st.code!, TRUSTED_FOLDER, "backup_row_to_trusted");
  // The untitled tab back, still unsaved; its text shown with the tab chosen, as a person looks at it.
  const tabBack = await until("the untitled tab back, marked unsaved", 30_000, async () => ((await facts(ctx, s)).dirty.some((t) => /untitled/i.test(t)) ? true : undefined), async () => JSON.stringify((await facts(ctx, s)).tabs)).then(() => true, () => false);
  if (tabBack) {
    const tab = await ctx.cdp.centerOf(s, ".monaco-workbench .tabs-container .tab.dirty").catch(() => undefined);
    if (tab !== undefined) await ctx.cdp.click(s, tab.x, tab.y);
  }
  const f = await until("the untitled text back in the editor", 20_000, async () => { const x = await facts(ctx, s); return x.text.includes(BACKUP_MARK) ? x : undefined; }, async () => JSON.stringify(await facts(ctx, s))).catch(() => undefined);
  const now = f ?? (await facts(ctx, s));
  const disk = readFileSync(join(dirname(ctx.home), TRUSTED_FOLDER, EDITOR_FILE), "utf8");
  out(`state_backup_after port=${port} untitled_tab_back=${tabBack} text_has_mark=${now.text.includes(BACKUP_MARK)} dirty=${JSON.stringify(now.dirty)} named_file_has_autosaved_mark=${disk.includes(AUTOSAVE_MARK)}`);
  const problems: string[] = [];
  if (!tabBack) problems.push(`the untitled tab isn't back marked unsaved (tabs: ${JSON.stringify(now.tabs)})`);
  if (!now.text.includes(BACKUP_MARK)) problems.push(`the untitled text isn't back in the editor (its text: ${JSON.stringify(now.text.slice(0, 160))})`);
  if (problems.length > 0) fail(problems.join("; "));
  return `editor ${osName()}: ${BACKUP_MARK}, typed in an untitled file and never saved before the app and engine were quit, was back in its tab after the restart (server on port ${port}, not ${st.port}), still marked unsaved; the text typed in ${EDITOR_FILE} had been saved on its own (the editor's default auto-save)`;
}
