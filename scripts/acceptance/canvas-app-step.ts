// The session canvas's acceptance rows of lane CA (spec revision 20, §9.5; the `canvas-app` unit, a home of its own; lane CM's row is in canvas-step.ts): MOSS Code from source over its own home,
// `main` entry keyed `start` (lane CA's rows here use a fixture plugin, `fixtures/acceptance-canvas`, until the canvas plugin of lane CP
// has its own). Lanes CG, CM and CP add their rows to this table beside CA's.
//
// CA's rows, in order on one home (each drives MOSS Code's window through its DevTools port, with trusted clicks, and reads the engine's
// answers beside what the window shows):
//   1. the start page: on a fresh home it is the bundled canvas plugin's (the shell's own new-session page is only the fallback
//      when no plugin fills `start`, and shows nowhere), its + panel drawing each agent's mark (the nine agent plugins ship
//      theirs; MOSS's own coding agent the Shards mark); with the canvas switched off and nothing filling `start`, the shell's
//      own page (a mark on each agent row) starts a session and the sidebar's New session leads back to it; with the
//      fixture plugin installed, its entry is the start page;
//   2. a start through the app's door: the page's button starts a session with a model, an effort, a recent folder and a first message,
//      the window opens that session's tab, the engine says the session runs on that model and effort, the first message is the
//      user's own, and `agent.recent` then offers them;
//   3. the fixed canvas tab returns to the start page with the active session;
//   4. "Open in MOSS": MOSS isn't running, so the engine asks for it to start (a marker the run answers by starting its own MOSS from
//      source), and MOSS opens the bot's conversation.
//
// Lane CP's rows, after CA's, with the fixture plugin removed and the canvas switched on again (the real engine, the real
// window; MOSS started by CA's row 4 still running):
//   5. the start page is the canvas, and + creates a session with what it preselects (the last start's agent, model, effort and
//      folder): the engine says the new session runs on them, and the window opens its tab;
//   6. the fixed canvas tab returns to the canvas with that session's block in view;
//   7. a message between two code sessions (one's SendMessage to the other, scripted through the run's fake model) shows on the
//      line joining their blocks: the message's light on that line and both blocks' rings reacting are drawn when its
//      session_link is heard; the line is still there after the canvas is closed and opened again (the engine's session.links);
//   8. after a real drag of one block, one press on another opens it, and Enter on a focused block opens it; a block's composer sends as the user (a user_message in that session), and a bot's block opens "Open in MOSS" (MOSS shows
//      that bot's conversation);
//   9. the window's glass (the owner's try 21): a block panned half under the top bar passes beneath it (the bar frosts it), and a
//      vivid colour painted under the window's documents (where macOS's material is) mixes into the sidebar's pixels, in light
//      and dark, enough to read as glass, and never into the main column's.
//
// With MOSS_ACCEPT_RENDERS set, the start pages are pictured in light and dark, and a bot's face drawn by BotFace in MOSS Code beside
// MOSS's own drawing (a render, never a check).
import { readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { Cdp } from "./cdp";
import { barProblem } from "./bar-look";
import type { MossClient } from "./client";
import { Doc, type SetupUnitCtx } from "./setup-step";
import { notOnLinux, onLinux, onUnfencedOs } from "./not-on-linux";
import { readPng } from "./ui-steps";
import type { Status } from "./steps";
import { SCENE_PANEL_STEP, sceneRow } from "./scene-step";
import { typesOn } from "./types-on";

export const CANVAS_START_STEP = "the start page: on a fresh home it is the bundled canvas plugin's (the shell's own new-session page, the fallback when no plugin fills `start`, shows nowhere), its + panel drawing each agent's mark (MOSS's own agent the Shards mark, the nine agent plugins theirs, a one-colour glyph drawn in its agent's colour); with the canvas switched off and no plugin filling `start`, the shell's own new-session page, a mark on each agent row, starts a session and the sidebar's New session leads back to it; with the canvas switched off and a plugin's `main` entry keyed `start` installed, that entry is the start page, drawing the same marks and, for an agent with none, the first letter on a colour";
export const CANVAS_START_SESSION_STEP = "a start through the app's door from the start page's button: a model, an effort, a recent folder (a token, never a path) and a first message; the window opens the new session's tab, the engine says it runs on that model and effort, the first message is the user's own, and agent.recent then offers that agent, model, effort and folder";
export const CANVAS_CORNER_STEP = "the fixed canvas tab returns to the start page with the same session as the installed plugin's session.corner entry";
export const CANVAS_OPEN_IN_STEP = "\"Open in MOSS\" from a part of MOSS Code with MOSS not running: the engine is asked to start MOSS (it starts nothing itself in the run: a marker, answered by the run starting its own MOSS from source), and MOSS opens the bot's conversation";
export const CANVAS_PLUS_STEP = "the canvas is MOSS Code's start page under one frosted bar (the window's: the canvas's count of sessions in the title's place, a plain + named New session at its right end, no zoom buttons or Fit), and its + creates a session with what it preselects (the last start's agent, model, effort and folder): the engine says the session runs on them, and the window opens its tab";
export const CANVAS_BACK_STEP = "the fixed canvas tab returns to the canvas with the active session's block in view";
export const CANVAS_LINE_STEP = "a message between two code sessions shows on the line joining their blocks: the message's light on that line and both blocks' rings reacting, drawn when its session_link is heard; the line is still there after the canvas is closed and opened again (from the engine's session.links)";
export const CANVAS_BLOCK_STEP = "after a real drag of one block, one press on another opens it, and Enter on a focused block opens it; a block's composer sends as the user (a user_message in that session), and a bot's block opens \"Open in MOSS\" (MOSS shows that bot's conversation)";
export const CANVAS_GLASS_STEP = "the window's glass: a block panned half under the top bar passes beneath it, frosted, and a vivid colour under the window's documents (where the window's material is) shows through the sidebar in light and dark, enough to read as glass, and never through the main column";
// The 3D panel drawn in the real app (scene-step.ts), last: it opens row 5's session's tab and the bundled 3D plugin's panel in it.
export const CANVAS_APP_STEPS: readonly string[] = [CANVAS_START_STEP, CANVAS_START_SESSION_STEP, CANVAS_CORNER_STEP, CANVAS_OPEN_IN_STEP, CANVAS_PLUS_STEP, CANVAS_BACK_STEP, CANVAS_LINE_STEP, CANVAS_BLOCK_STEP, CANVAS_GLASS_STEP, SCENE_PANEL_STEP];

export interface CanvasAppUnitCtx extends Pick<SetupUnitCtx, "root" | "logs" | "userHome" | "driver" | "startCodeApp" | "startMossApp" | "freePort" | "endChild" | "alive" | "readLog" | "until" | "fail" | "record" | "statusOf" | "why"> {
  /** The folder the run's engine leaves its `open-moss` marker in (MOSS_ACCEPTANCE_LAUNCH_DIR). */
  launchDir: string;
  home: string;
  requests(): readonly { toolResult?: { images?: number } }[];
  /** Installs a fixture plugin (`fixtures/acceptance-canvas`, or the one named) and answers its OK card, over the run's client. */
  installFixture(c: MossClient, cdp: Cdp, appLog: string, id?: string): Promise<void>;
  /** Removes it again (its card answered), so the bundled canvas is the start page for lane CP's rows. */
  removeFixture(c: MossClient, cdp: Cdp, appLog: string, id?: string): Promise<void>;
  /** The model a session may be started on (signed in by the run's dummy key), and the one the engine defaults to. */
  keyedModel: string;
  /** run.ts's `pressInHerTab`: a card pressed with her tab open (her conversation's buttons, else the island's or the fallback
   *  card's); says where. */
  pressInHerTab(c: MossClient, cdp: Cdp, cardId: string, appLog: string): Promise<string>;
  /** MOSS Code's window in front or not (its test seam, MOSS_TEST_MAIN_FRONT_FILE); MOSS's window goes the other way. */
  setCodeFront(on: boolean): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How the window's pictures were taken in a row, when the window is one that is never shown (Windows: cdp.ts `nudgeCaptures`): said in the PASS detail. */
export function captureNote(cdp: Pick<Cdp, "captures" | "nudged" | "nudgeCaptures"> | undefined, shots0: number, nudged0: number): string {
  if (cdp === undefined || !cdp.nudgeCaptures || cdp.captures === shots0) return "";
  return `; pictures: MOSS Code's window is never shown in this run, so each of its ${cdp.captures - shots0} window capture(s) was asked for with the DevTools capture, ${cdp.nudged - nudged0} of them nudged with a small capture every 1.5 s until the window made its frame; every picture was taken and none skipped`;
}

export async function canvasAppUnit(x: CanvasAppUnitCtx): Promise<void> {
  const renders = process.env.MOSS_ACCEPT_RENDERS === undefined || process.env.MOSS_ACCEPT_RENDERS === "" ? undefined : process.env.MOSS_ACCEPT_RENDERS;
  const done = new Set<string>();
  const apps: { proc: ChildProcess; log: string }[] = [];
  const cdps: Cdp[] = [];
  let stopWatching = false;
  let code: Doc | undefined;
  const row = async (name: string, run: () => Promise<string>): Promise<void> => {
    done.add(name);
    const shots0 = cdps[0]?.captures ?? 0, nudged0 = cdps[0]?.nudged ?? 0;
    try {
      const detail = await run();
      x.record(name, "PASS", `${detail}${captureNote(cdps[0], shots0, nudged0)}`);
    } catch (err) {
      const n = CANVAS_APP_STEPS.indexOf(name) + 1;
      let shot = "";
      if (code !== undefined) {
        const s = await code.session().catch(() => undefined);
        const r = s === undefined ? undefined : await code.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, s).catch(() => undefined);
        if (r !== undefined) { writeFileSync(join(x.logs, `canvas-row-${n}.png`), Buffer.from(r.data, "base64")); shot = ` (picture: logs/canvas-row-${n}.png)`; }
      }
      x.record(name, x.statusOf(err), `${x.why(err)}${shot}`);
    }
  };
  try {
    const c = await x.driver();
    await c.request("events.subscribe", { areas: ["sessions", "approvals"] }).catch(() => undefined);
    const appearance = join(x.root, "canvas-appearance");
    const port = x.freePort();
    const app = x.startCodeApp(port, appearance);
    apps.push(app);
    const cdp = await x.until("MOSS Code's DevTools port", 120_000, async () => {
      if (!x.alive(app.proc)) x.fail(`MOSS Code exited: ${x.readLog(app.log).trim().split("\n").slice(-3).join(" | ").slice(0, 300)}`);
      try { return await Cdp.connect(port); } catch { return undefined; }
    }, 500);
    cdps.push(cdp);
    code = new Doc(x, cdp, (u) => u === "moss-core://app/", "MOSS Code's root");
    const s: Ctx = { x, c, cdp, appearance, renders, apps, cdps, startedMoss: undefined, stop: () => { stopWatching = true; } };
    await row(CANVAS_START_STEP, () => startRow(s));
    await row(CANVAS_START_SESSION_STEP, () => sessionRow(s));
    await row(CANVAS_CORNER_STEP, () => cornerRow(s));
    await row(CANVAS_OPEN_IN_STEP, () => openInRow(s));
    // Lane CP's rows: the fixture removed and the canvas switched on again, the start page once more.
    await x.removeFixture(c, cdp, app.log);
    await c.request("plugin.setEnabled", { id: "moss/canvas", enabled: true }, 60_000);
    const cp: CpState = {};
    await row(CANVAS_PLUS_STEP, () => plusRow(s, cp));
    await row(CANVAS_BACK_STEP, () => backRow(s, cp));
    await row(CANVAS_LINE_STEP, () => lineRow(s, cp));
    await row(CANVAS_BLOCK_STEP, () => blockRow(s, cp));
    await row(CANVAS_GLASS_STEP, () => glassRow(s, cp));
    await row(SCENE_PANEL_STEP, async () => sceneRow({
      c, cdp, home: x.home, requests: x.requests, until: x.until, fail: x.fail,
      openSessionTab: () => openTab(s, cp),
      picture: (name) => picture(s, rootDoc(s), name, name),
      keep: (name, png) => { writeFileSync(join(x.logs, name), png); return `logs/${name}`; },
      // The session row 5 made works in canvas-work (its preselected folder): the figure goes there.
      session: cp.made ?? "", folder: join(x.userHome, "canvas-work"), treeFolder: `home/${await computerOf(c)}/canvas-work`,
      appLog: () => x.readLog(app.log),
      pressCard: (id) => x.pressInHerTab(c, cdp, id, app.log),
      setMainFront: (on) => x.setCodeFront(on),
    }));
  } catch (err) {
    const why = `the canvas unit's app couldn't be started and driven: ${x.why(err)}`;
    for (const name of CANVAS_APP_STEPS) if (!done.has(name)) x.record(name, x.statusOf(err), why);
  } finally {
    stopWatching = true;
    for (const d of cdps) d.close();
    for (const a of apps) await x.endChild(a.proc);
  }
}

interface Ctx {
  x: CanvasAppUnitCtx;
  c: MossClient;
  cdp: Cdp;
  appearance: string;
  renders: string | undefined;
  apps: { proc: ChildProcess; log: string }[];
  cdps: Cdp[];
  startedMoss: { doc: Doc } | undefined;
  /** MOSS's DevTools, once CA's row 4 started it. */
  mossCdp?: Cdp;
  stop(): void;
}

/** A document of MOSS Code's window by its URL: the shell's own (the root, moss-core://app/) or a plugin's layer. */
const layerDoc = (s: Ctx, id: string, name: string): Doc => new Doc(s.x, s.cdp, (u) => u.startsWith(`moss-plugin://${id}/`), name);
const rootDoc = (s: Ctx): Doc => new Doc(s.x, s.cdp, (u) => u === "moss-core://app/", "MOSS Code's root");

/** Every document that has an element: the shell's parts and a plugin's are in different frames of one window. */
async function anyDoc(s: Ctx, selector: string): Promise<Doc | undefined> {
  for (const d of await s.cdp.documents()) {
    const has = await s.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false);
    if (has === true) return new Doc(s.x, s.cdp, (u) => u === d.url, `the document holding ${selector}`);
  }
  return undefined;
}
async function waitDoc(s: Ctx, what: string, selector: string, ms = 60_000): Promise<Doc> {
  return s.x.until(what, ms, () => anyDoc(s, selector), 400);
}

interface MarkRow { id: string; kind: string | null; src: string | null; paint: string }
/** Each agent row's mark as the window draws it: its kind (`icon` image, `mask` glyph, `letter`), and for a mask the colour it is painted in. */
async function marksIn(doc: Doc, rowSelector: string, idOf: string): Promise<MarkRow[]> {
  return doc.eval<MarkRow[]>(`[...document.querySelectorAll(${JSON.stringify(rowSelector)})].map((r) => { const m = r.querySelector('[data-agent-mark]'); return { id: ${idOf}, kind: m ? m.getAttribute('data-agent-mark') : null, src: m && m.tagName === 'IMG' ? m.getAttribute('src') : null, paint: m ? getComputedStyle(m).backgroundImage + ' ' + getComputedStyle(m).backgroundColor : '' }; })`);
}

function checkMarks(s: Ctx, where: string, marks: MarkRow[]): string {
  const by = new Map(marks.map((m) => [m.id, m]));
  const need = (id: string, kind: string): MarkRow => {
    const m = by.get(id);
    if (m === undefined) s.x.fail(`${where}: no row for ${id} (rows: ${marks.map((x) => x.id).join(", ")})`);
    if (m!.kind !== kind) s.x.fail(`${where}: ${id}'s mark is ${m!.kind}, not ${kind}`);
    return m!;
  };
  // MOSS's own agent: a face (an image: no colour in its SVG), claude-code's pixel mascot (an image), gemini's PNG (an image).
  need("moss-code", "icon");
  need("claude-code", "icon");
  const gemini = need("gemini", "icon");
  if (!(gemini.src ?? "").startsWith("data:image/png;base64,")) s.x.fail(`${where}: gemini's mark isn't its PNG`);
  // Codex's one-colour glyph is painted in its blue-violet (#484FF6 to #7893F9); Cursor's, Devin's and Grok's have no colour: the text's.
  const codex = need("codex", "mask");
  if (!/rgb\(72, 79, 246\)/.test(codex.paint)) s.x.fail(`${where}: codex's glyph isn't painted in its blue-violet (${codex.paint.slice(0, 120)})`);
  for (const id of ["cursor", "devin", "grok"]) {
    const m = need(id, "mask");
    if (/gradient/.test(m.paint)) s.x.fail(`${where}: ${id}'s glyph has a colour of its own (${m.paint.slice(0, 80)})`);
  }
  need("antigravity", "icon");
  need("deepseek", "icon");
  return `${marks.length} agent rows with marks (${marks.map((m) => `${m.id}:${m.kind}`).join(", ")})`;
}

/** The plugins switched on later while somebody types, each with a line in the status bar, are put in and switched off again first: the window loads anew for a
 *  layer it doesn't know, and one that loads while a plugin is off doesn't know that one's. No card of theirs comes then, to take the keyboard from the person. */
const TYPED_LINES = ["acceptance-line-typed", "acceptance-line-box", "acceptance-line-search", "acceptance-line-sent"] as const;

/** What a box has: its words, the selection, whether it has the focus, and the files attached (`remove`: the buttons that take one away). */
const boxHas = (field: string, remove: string) => `(() => { const f = document.querySelector(${JSON.stringify(field)}); return JSON.stringify([f?.value, f?.selectionStart, f?.selectionEnd, document.activeElement === f, [...document.querySelectorAll(${JSON.stringify(remove)})].map((b) => b.getAttribute("aria-label"))]); })()`;
const NOTES = "Remove acceptance-notes.txt";

/** Words typed into a box, a file pasted, and a piece of the words selected. */
async function beginIn(s: Ctx, page: Doc, field: string, remove: string, words: string, from: number, to: number): Promise<void> {
  await page.click(field);
  await s.cdp.send("Input.insertText", { text: words }, await page.session());
  await page.eval(`(() => {
    const field = document.querySelector(${JSON.stringify(field)});
    const files = new DataTransfer();
    files.items.add(new File(["notes"], "acceptance-notes.txt", { type: "text/plain" }));
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
    field.setSelectionRange(${from}, ${to});
    return true;
  })()`);
  await page.waitFor("the words and the file in the box", `${boxHas(field, remove)} === ${JSON.stringify(JSON.stringify([words, from, to, true, [NOTES]]))}`, 10_000);
}

/** The box in a window that loaded anew for `line`, once it has what is wanted. */
async function boxAnew(s: Ctx, old: string, line: string, field: string, remove: string, wanted: string, what: string): Promise<Doc> {
  let last = "";
  return s.x.until(what, 60_000, async () => {
    if (await anyDoc(s, `iframe[data-moss-layer="${line}"]`) === undefined) return undefined;
    const d = await anyDoc(s, field);
    if (d === undefined || (await d.session()) === old) return undefined;
    last = await d.eval<string>(boxHas(field, remove));
    return last === wanted ? d : undefined;
  }, 400).catch((err: unknown) => s.x.fail(`${err instanceof Error ? err.message : String(err)}: the box has ${last}, not ${wanted}`));
}

/** Whether somebody can type in the window here as a person does (types-on.ts), in the box that has a selection from `from` to `to`: it is really shown on CI's
 *  Linux. Elsewhere no run shows it, and it is given the focus through DevTools; a key to the window that the box then hears says whether that is enough. */
async function typesHere(s: Ctx, page: Doc, field: string, from: number, to: number): Promise<boolean> {
  if (process.platform === "linux") return process.env.MOSS_TEST_VISIBLE_ON_XVFB === "1";
  if (process.env.GITHUB_ACTIONS !== "true") return false;
  const box = `document.querySelector(${JSON.stringify(field)})`, main = s.cdp.mainPage()!;
  await s.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, main).catch(() => undefined);
  await page.eval(`(() => { window.__heard = false; ${box}.addEventListener("keydown", () => { window.__heard = true; }, { once: true }); ${box}.focus(); return true; })()`);
  for (const type of ["rawKeyDown", "keyUp"]) await s.cdp.send("Input.dispatchKeyEvent", { type, key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, main).catch(() => undefined);
  await sleep(500);
  const heard = await page.eval<boolean>("window.__heard === true");
  await page.eval(`(() => { ${box}.focus(); ${box}.setSelectionRange(${from}, ${to}); return true; })()`);
  console.error(`acceptance: the window that isn't shown ${heard ? "hears" : "doesn't hear"} the keyboard with the focus given through DevTools`);
  return heard;
}

/** `line` is switched on while somebody types over the selection: all of it arrives, in order and once, with the cursor behind it; the file stays. */
async function typeThrough(s: Ctx, page: Doc, line: string, field: string, remove: string, words: string, from: number, to: number): Promise<{ page: Doc; typed: string; slowed: number }> {
  const old = await page.session();
  if (process.platform === "linux") await s.cdp.send("Page.bringToFront", {}, s.cdp.mainPage()!);
  const typist = typesOn(s.cdp);
  // Meanwhile the status bar stays one thin row, in the window that stands and in the new one: the line that comes never lifts what is above it.
  let over = false, tallest = 0;
  const bar = (async () => {
    for (; !over; await sleep(30)) for (const d of await s.cdp.documents().catch(() => [])) {
      const h = await s.cdp.evaluate(d.session, "document.querySelector('.cl-window__status')?.getBoundingClientRect().height ?? 0").catch(() => 0);
      if (typeof h === "number") tallest = Math.max(tallest, h);
    }
  })();
  // The new page draws its box slowly whenever words come from the old one, slower than one letter follows the other: so the next always falls into the very
  // moment in which what was typed was lost, which on a fast machine happened now and then only. The old page sees to it, beside the new one from its first
  // moment (from out here it came too late); how often it was so while the old one stood is counted.
  await page.eval(`(() => {
    const said = (m) => { const l = JSON.parse(sessionStorage.getItem("acceptance.said") ?? "[]"); if (l.length < 60) l.push(m); sessionStorage.setItem("acceptance.said", JSON.stringify(l)); };
    sessionStorage.setItem("acceptance.slow", "0"); sessionStorage.setItem("acceptance.said", "[]");
    const began = Date.now(), at = () => Date.now() - began;
    let errors = 0;
    setInterval(() => { for (let i = 0; i < parent.length; i++) try {
      const w = parent[i]; if (w === window || w.__slow || !w.document.URL.startsWith(location.origin)) continue;
      w.__slow = true;
      said(at() + " beside " + w.document.URL.slice(0, 24) + " " + w.document.readyState + " of " + parent.length);
      for (const type of ["input", "focusin", "focusout"]) w.document.addEventListener(type, (e) => {
        said(at() + " " + type + " " + e.isTrusted + " " + w.parent.length + " " + e.target.tagName);
        if (type !== "input" || e.isTrusted || w.parent.length < 2) return;
        sessionStorage.setItem("acceptance.slow", String(Number(sessionStorage.getItem("acceptance.slow")) + 1));
        for (const t = w.performance.now(); w.performance.now() - t < 150;);
      }, true);
    } catch (e) { if (errors++ === 0) said(at() + " " + e.name); } }, 2);
    return true; })()`);
  await sleep(800);
  await s.c.request("plugin.setEnabled", { id: line, enabled: true }, 60_000);
  await s.x.until(`a window that loaded anew for ${line}`, 60_000, async () => {
    if (await anyDoc(s, `iframe[data-moss-layer="${line}"]`) === undefined) return undefined;
    const d = await anyDoc(s, field);
    return d !== undefined && (await d.session()) !== old ? true : undefined;
  }, 200);
  await sleep(1_000);
  const typed = await typist.stop();
  over = true;
  await bar;
  if (tallest > 40) s.x.fail(`the status bar was ${Math.round(tallest)} px tall while the window loaded anew for ${line}`);
  const at = from + typed.length;
  const now = await boxAnew(s, old, line, field, remove, JSON.stringify([`${words.slice(0, from)}${typed}${words.slice(to)}`, at, at, true, [NOTES]]), `all ${typed.length} characters typed while the window loaded anew`);
  const slowed = await now.eval<number>("Number(sessionStorage.getItem('acceptance.slow'))");
  if (slowed === 0) s.x.fail(`the new page's box was never drawn slowly while the old one stood, so the moment this row is for never came: ${await now.eval<string>("sessionStorage.getItem('acceptance.said')")}`);
  return { typed, slowed, page: now };
}

/** The box left empty for the rows after. */
async function emptyBox(s: Ctx, page: Doc, field: string, remove: string): Promise<void> {
  await page.click(remove);
  await page.eval(`(() => { const f = document.querySelector(${JSON.stringify(field)}); f.focus(); f.select(); return true; })()`);
  for (const type of ["keyDown", "keyUp"]) await s.cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, await page.session());
  await page.waitFor("the box empty again", `document.querySelector(${JSON.stringify(field)}).value === "" && document.querySelector(${JSON.stringify(remove)}) === null`, 10_000);
}

/** Words, a selection in them and a file attached on the start page: a plugin with a line in the status bar is put in, the window loads anew, and all three are
 *  there again; then another is switched on while the person types on. */
async function startPageKeeps(s: Ctx): Promise<string> {
  const WORDS = "Half a task that isn't sent", FIELD = ".cv-start__field", REMOVE = ".cv-start__remove", log = s.apps[0]!.log;
  const withoutLine = (line: string) => s.x.until(`the start page without ${line}`, 30_000, async () => (await anyDoc(s, `iframe[data-moss-layer="${line}"]`)) === undefined && (await anyDoc(s, FIELD)) !== undefined ? true : undefined, 400);
  for (const line of TYPED_LINES) {
    await s.x.installFixture(s.c, s.cdp, log, line);
    await waitDoc(s, `${line}'s line`, `iframe[data-moss-layer="${line}"]`, 60_000);
    await s.c.request("plugin.setEnabled", { id: line, enabled: false }, 60_000);
    await withoutLine(line);
  }
  const page = await waitDoc(s, "the new session page", FIELD, 30_000);
  await beginIn(s, page, FIELD, REMOVE, WORDS, 7, 11);
  const old = await page.session();
  await s.x.installFixture(s.c, s.cdp, log, "acceptance-line-start");
  let anew = await boxAnew(s, old, "acceptance-line-start", FIELD, REMOVE, JSON.stringify([WORDS, 7, 11, true, [NOTES]]), "the start page in a window that loaded anew, with its words, their selection and the file");
  let typed = "", slowed = 0;
  if (await typesHere(s, anew, FIELD, 7, 11)) ({ page: anew, typed, slowed } = await typeThrough(s, anew, "acceptance-line-typed", FIELD, REMOVE, WORDS, 7, 11));
  await emptyBox(s, anew, FIELD, REMOVE);
  // Taking them out loads no window anew: their frames go, and the page stands.
  for (const line of ["acceptance-line-start", "acceptance-line-typed"]) { await s.x.removeFixture(s.c, s.cdp, log, line); await withoutLine(line); }
  return typed === "" ? "words, selection and attached file were there again in a window that loaded anew" : `words, selection and attached file were there again in a window that loaded anew, and ${typed.length} characters typed while the next one loaded all arrived in order (its box drawn slowly on purpose ${slowed} time(s) before the change)`;
}

/** The same in a session's message box, in the tab that shows. */
async function messageBoxKeeps(s: Ctx): Promise<string> {
  const WORDS = "Half a message that isn't sent", FIELD = ".cl-composer textarea", REMOVE = `.cl-composer [aria-label="${NOTES}"]`, line = "acceptance-line-box";
  const page = await waitDoc(s, "the session's message box", FIELD, 30_000);
  await beginIn(s, page, FIELD, REMOVE, WORDS, 7, 14);
  const old = await page.session();
  let anew: Doc, typed = "", slowed = 0;
  if (await typesHere(s, page, FIELD, 7, 14)) ({ page: anew, typed, slowed } = await typeThrough(s, page, line, FIELD, REMOVE, WORDS, 7, 14));
  else {
    await s.c.request("plugin.setEnabled", { id: line, enabled: true }, 60_000);
    anew = await boxAnew(s, old, line, FIELD, REMOVE, JSON.stringify([WORDS, 7, 14, true, [NOTES]]), "the message box in a window that loaded anew, with its words, their selection and the file");
  }
  await emptyBox(s, anew, FIELD, REMOVE);
  await s.x.removeFixture(s.c, s.cdp, s.apps[0]!.log, line);
  await s.x.until(`the session without ${line}`, 30_000, async () => (await anyDoc(s, `iframe[data-moss-layer="${line}"]`)) === undefined ? true : undefined, 400);
  return typed === "" ? "the message box's words, selection and file were there again in a window that loaded anew" : `${typed.length} characters typed into the message box while the window loaded anew all arrived in order, with the file (the new box drawn slowly on purpose ${slowed} time(s) before the change)`;
}

/** A window that is to load anew waits while somebody types, so all in it works on: the search keeps its words, a letter half put together is finished, Return
 *  sends the message whole and once. */
async function waitsForTyping(s: Ctx, session: string): Promise<string> {
  const BOX = ".cl-composer textarea", FIND = ".cl-search__field", log = () => readFileSync(s.apps[0]!.log, "utf8");
  const text = (t: string, d: Doc) => d.session().then((to) => s.cdp.send("Input.insertText", { text: t }, to));
  const press = async (key: string, code: number, d: Doc) => { for (const type of ["keyDown", "keyUp"]) await s.cdp.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }, await d.session()); };
  const on = (line: string) => s.c.request("plugin.setEnabled", { id: line, enabled: true }, 60_000);
  /** The same document stands, three seconds after a plugin was switched on that the window would load anew for, and it says what for. */
  const stands = async (d: Doc, was: string, line: string, what: string) => {
    await sleep(3_000);
    if ((await d.session()) !== was || !log().includes(`is being typed in: ${line} is placed once it lets go`)) s.x.fail(`the window loaded anew ${what}, or never had a reason to`);
  };
  const anew = (line: string, was: string) => s.x.until(`the window that loaded anew for ${line} once nobody typed`, 40_000, async () => {
    if (await anyDoc(s, `iframe[data-moss-layer="${line}"]`) === undefined) return undefined;
    const d = await anyDoc(s, BOX);
    return d !== undefined && (await d.session()) !== was ? d : undefined;
  }, 300);
  let page = await waitDoc(s, "the session's message box", BOX, 30_000);
  let was = await page.session();
  // The search.
  await page.click(".cl-sidebar__action", "Search");
  await page.waitFor("the search", `document.querySelector(${JSON.stringify(FIND)}) !== null`, 10_000);
  await page.click(FIND);
  await text("find ", page);
  await on("acceptance-line-search");
  await text("me", page);
  await stands(page, was, "acceptance-line-search", "while somebody typed in the search");
  await page.waitFor("the search with all its words", `document.querySelector(${JSON.stringify(FIND)})?.value === "find me"`, 5_000);
  await press("Escape", 27, page);
  await page.waitFor("the search closed by Escape", `document.querySelector(${JSON.stringify(FIND)}) === null`, 5_000).catch((e: unknown) => { if (log().includes("loads again")) return; throw e; });
  page = await anew("acceptance-line-search", was);
  was = await page.session();
  // A message, begun with an accent that waits for its letter.
  const WORDS = "é whole message, written while the window waits";
  await page.click(BOX);
  await page.eval("(() => { addEventListener('compositionstart', () => { window.__half = true; }, true); return true; })()");
  await s.cdp.send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 }, was).catch(() => undefined);
  await sleep(200);
  const half = await page.eval<boolean>("window.__half === true");
  if (!half) await text("é", page);
  await on("acceptance-line-sent");
  if (half) { await stands(page, was, "acceptance-line-sent", "in the middle of a letter"); await text("é", page); }
  for (const w of WORDS.slice(1).match(/.{1,4}/g)!) { await text(w, page); await sleep(150); }
  await press("Enter", 13, page);
  const sent = async () => (await s.c.request<{ events: { type: string; text?: string }[] }>("session.history", { id: session, limit: 200 })).events.filter((e) => e.type === "user_message" && (e.text ?? "").includes("written while")).map((e) => e.text);
  await s.x.until("the message Return sent", 30_000, async () => ((await sent()).length > 0 ? true : undefined), 300);
  if (!log().includes("is being typed in: acceptance-line-sent")) s.x.fail("the window didn't wait while the message was written");
  page = await anew("acceptance-line-sent", was);
  await sleep(1_500);
  const all = await sent(), left = await page.eval<string>(`document.querySelector(${JSON.stringify(BOX)}).value`);
  if (all.length !== 1 || all[0] !== WORDS || left !== "") s.x.fail(`Return sent ${JSON.stringify(all)}, and the box has ${JSON.stringify(left)}`);
  for (const line of ["acceptance-line-search", "acceptance-line-sent"]) await s.x.removeFixture(s.c, s.cdp, s.apps[0]!.log, line);
  await s.x.until("the session without the lines", 30_000, async () => (await anyDoc(s, `iframe[data-moss-layer="acceptance-line-sent"]`)) === undefined ? true : undefined, 400);
  return `the window waited with loading anew while the search and a message were typed: the search kept its words, ${half ? "an accent was finished to its letter, " : "(no accent could be left half made here) "}and Return sent the message whole and once`;
}

async function startRow(s: Ctx): Promise<string> {
  // A fresh home: the bundled canvas is the start page; the shell's own new-session page (the fallback) shows nowhere.
  const canvas = await waitDoc(s, "the canvas start page", "section.cv", 90_000);
  if (await anyDoc(s, ".cl-new-session") !== undefined) s.x.fail("the shell's own new-session page shows beside the canvas");
  // Its + panel draws each agent's mark.
  await canvas.click(".cv-plus");
  await canvas.waitFor("the + panel's agent chips", "document.querySelectorAll('.cv-panel [data-agent] [data-agent-mark]').length >= 9", 60_000);
  const canvasMarks = await marksIn(canvas, ".cv-panel [data-agent]", "r.getAttribute('data-agent')");
  const canvasNote = checkMarks(s, "the canvas's + panel", canvasMarks);
  const pictures = await picture(s, canvas, "canvas-plus-panel", "moss-code-canvas-plus");
  await canvas.eval("document.querySelector('.cv-panel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) ?? true");
  // The sidebar's New session opens the page a session is started from, the canvas plugin's own too; the start tab leads back to the canvas.
  const toStart = async (what: string) => { const tabs = await waitDoc(s, what, "button.cl-tab--start", 30_000); await tabs.click("button.cl-tab--start"); };
  const list = await waitDoc(s, "the sidebar's New session", ".cl-sidebar__action", 30_000);
  await list.click(".cl-sidebar__action", "New session");
  await waitDoc(s, "the new session page", ".cv-start__field", 30_000);
  if (await anyDoc(s, "section.cv") !== undefined) s.x.fail("the canvas shows beside the new session page");
  const keeps = await startPageKeeps(s);
  await toStart("the start tab");
  await waitDoc(s, "the canvas again", "section.cv", 30_000);
  // The canvas switched off (the real plugin.setEnabled) and no other plugin filling `start`: the shell's own new-session
  // page is the start page, a mark on each agent row, and a session starts from it (a last start first, for its folder).
  const computer = await computerOf(s.c);
  mkdirSync(join(s.x.userHome, "shell-work"), { recursive: true });
  await s.c.request("agent.start", { backend: "moss-code", computer, root: `home/${computer}/shell-work`, model: s.x.keyedModel }, 60_000);
  await s.c.request("plugin.setEnabled", { id: "moss/canvas", enabled: false }, 60_000);
  const shellPage = await waitDoc(s, "the shell's own new-session page", ".cl-new-session__agent", 90_000);
  if (await anyDoc(s, "section.cv") !== undefined) s.x.fail("the canvas still shows after it was switched off");
  await shellPage.waitFor("the shell page's agent rows", "document.querySelectorAll('.cl-new-session__agent [data-agent-mark]').length >= 9", 60_000);
  const shellNote = checkMarks(s, "the shell's new-session page", await marksIn(shellPage, ".cl-new-session__agent", "r.querySelector('input').value"));
  const before = new Set((await s.c.request<{ sessions: SessionView[] }>("session.list", {})).sessions.map((v) => v.id));
  const oldDocument = await shellPage.session();
  await shellPage.click(".cl-new-session__recent-folder", "shell-work");
  await shellPage.waitFor("the folder chosen", "document.querySelector('.cl-new-session__folder-name')?.textContent === 'shell-work'", 10_000);
  // A plugin with a line in the status bar is put in meanwhile: the window loads anew for it, and what was chosen is there again.
  await s.x.installFixture(s.c, s.cdp, s.apps[0]!.log, "acceptance-line");
  const anew = await s.x.until("the shell's page in a window that loaded anew", 60_000, async () => {
    if (await anyDoc(s, `iframe[data-moss-layer="acceptance-line"]`) === undefined) return undefined;
    const d = await anyDoc(s, ".cl-new-session__agent");
    return d !== undefined && (await d.session()) !== oldDocument ? d : undefined;
  }, 400);
  await anew.waitFor("the folder chosen before the window loaded anew", "document.querySelector('.cl-new-session__folder-name')?.textContent === 'shell-work'", 10_000);
  await anew.click(".cl-new-session__start");
  const started = await s.x.until("the session the shell's page started", 60_000, async () => (await s.c.request<{ sessions: SessionView[] }>("session.list", {})).sessions.find((v) => !before.has(v.id) && v.kind === "coding"), 400);
  if (!(started.root ?? "").endsWith("/shell-work")) s.x.fail(`the shell page's session is in ${started.root}, not shell-work`);
  await waitDoc(s, "the shell page's session's tab", ".cl-agent-tab", 60_000);
  await s.x.removeFixture(s.c, s.cdp, s.apps[0]!.log, "acceptance-line");
  // The sidebar's New session: with the canvas plugin off, the shell's own page again.
  const side = await waitDoc(s, "the sidebar's New session", ".cl-sidebar__action", 30_000);
  await side.click(".cl-sidebar__action", "New session");
  await waitDoc(s, "the shell's own new-session page again", ".cl-new-session__agent", 30_000);
  // The fixture plugin installed: its entry keyed `start` is the start page (CA's rows drive it), one press on the start tab away.
  await toStart("the start tab, before the fixture");
  await s.x.installFixture(s.c, s.cdp, s.apps[0]!.log);
  const page = await waitDoc(s, "the plugin's start page", "[data-canvas-start]", 90_000);
  if (await anyDoc(s, "section.cv") !== undefined) s.x.fail("the canvas still shows beside the installed plugin's start page");
  if (await anyDoc(s, ".cl-new-session") !== undefined) s.x.fail("the shell's own new-session page shows beside the plugin's start page");
  await page.waitFor("the plugin's agent rows", "document.querySelectorAll('[data-canvas-agent] [data-agent-mark]').length >= 9", 60_000);
  const pluginMarks = await marksIn(page, "[data-canvas-agent]", "r.getAttribute('data-canvas-agent')");
  const pluginNote = checkMarks(s, "the plugin's start page", pluginMarks);
  // An agent whose plugin ships no mark: the SDK's letter on a colour (the page's own sample of one).
  const fallback = await page.eval<string | null>("document.querySelector('[data-canvas-fallback] [data-agent-mark]')?.getAttribute('data-agent-mark') ?? null");
  if (fallback !== "letter") s.x.fail(`an agent with no icon isn't drawn with the fallback letter mark (it is ${fallback})`);
  pictures.push(...await picture(s, page, "canvas-start-page", "moss-code-start-page"));
  // A bot's face drawn by BotFace in MOSS Code (its own drawing of the same name, as MOSS draws hers: a canvas).
  const face = await page.eval<boolean>("!!document.querySelector('[data-canvas-bot-face] canvas')");
  if (!face) s.x.fail("BotFace drew no face in MOSS Code");
  return `a fresh home: the canvas is the start page and the shell's own page shows nowhere, its + panel ${canvasNote}; the sidebar's New session opened the new session page, whose ${keeps}, and the start tab led back to the canvas; the canvas switched off: the shell's own new-session page, ${shellNote}, started ${started.id} in shell-work and the sidebar's New session came back to it; the fixture plugin's start entry installed: it is the start page, ${pluginNote}; an agent with no icon is the letter mark; BotFace drew a face${pictures.length > 0 ? `; pictures: ${pictures.length}` : ""}`;
}

/** A render of the window in light and dark (a picture, never a check). */
async function picture(s: Ctx, doc: Doc, _what: string, name: string): Promise<string[]> {
  if (s.renders === undefined) return [];
  const root = rootDoc(s);
  return root.picture(s.renders, name, ["light", "dark"], async (scheme) => { writeFileSync(s.appearance, scheme); await sleep(600); }).then((r) => { void doc; return r; });
}

interface SessionView { id: string; kind: string; model?: string; effort?: string; root?: string; backend?: string }

async function sessionRow(s: Ctx): Promise<string> {
  const { x, c } = s;
  const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) x.fail("computer.list lists no computer");
  // A recent folder for the page to offer: the person's own start (the app's way, over the run's `app` client) in a folder of their home.
  mkdirSync(join(x.userHome, "canvas-work"), { recursive: true });
  const first = (await c.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/canvas-work`, model: x.keyedModel }, 60_000)).session;
  const recent0 = await c.request<{ backend?: string; roots: { root: string }[] }>("agent.recent", {});
  if (recent0.backend !== "moss-code" || recent0.roots[0]?.root !== `home/${computer}/canvas-work`) x.fail(`agent.recent after a start isn't that start: ${JSON.stringify(recent0)}`);
  const options = await c.request<{ backend: string; known: boolean; source: string; models: { id: string; efforts: string[] }[]; default?: { model: string } }>("agent.options", { backend: "moss-code" });
  if (!options.known || options.models.length === 0) x.fail(`agent.options for MOSS's agent lists no model: ${JSON.stringify(options).slice(0, 300)}`);
  // The window is at the start page (the plugin's): its button starts a session through the door.
  const page = await waitDoc(s, "the plugin's start page", "[data-canvas-start]", 60_000);
  const before = new Set((await c.request<{ sessions: SessionView[] }>("session.list", {})).sessions.map((v) => v.id));
  await page.click("[data-canvas-go]");
  // The window takes the new session's tab at once, so the page is gone before it can say anything: the engine's list is the answer.
  const made = await x.until("the new session in the engine's list", 30_000, async () => (await c.request<{ sessions: SessionView[] }>("session.list", {})).sessions.find((v) => !before.has(v.id) && v.kind === "coding"), 400);
  const wantModel = options.models.find((m) => m.id !== options.default?.model && m.efforts.length > 0) ?? options.models[0]!;
  const wantEffort = wantModel.efforts[wantModel.efforts.length - 1];
  const detail = (await c.request<{ session: SessionView }>("session.get", { id: made.id })).session;
  if (detail.model !== wantModel.id) x.fail(`the session runs on ${detail.model}, not the model the page chose (${wantModel.id})`);
  if (wantEffort !== undefined && detail.effort !== wantEffort) x.fail(`the session's effort is ${detail.effort}, not the page's ${wantEffort}`);
  if (detail.root === undefined || !detail.root.endsWith("/canvas-work")) x.fail(`the session's folder isn't the recent one: ${detail.root}`);
  // The window shows that session's tab.
  await waitDoc(s, "the new session's tab", ".cl-agent-tab", 60_000);
  // The first message is the user's own.
  await c.request("session.attach", { id: made.id }).catch(() => undefined);
  const history = await x.until("the first message in the session", 60_000, async () => {
    const h = await c.request<{ events: { type: string; text?: string; from?: string; source?: string }[] }>("session.history", { id: made.id, limit: 200 });
    return h.events.find((e) => e.type === "user_message" && (e.text ?? "").includes("ACCEPTANCE-CANVAS-FIRST"));
  }, 500);
  void first;
  const recent = await c.request<{ backend?: string; model?: string; effort?: string; roots: { root: string }[] }>("agent.recent", {});
  if (recent.backend !== "moss-code" || recent.model !== wantModel.id || (wantEffort !== undefined && recent.effort !== wantEffort) || recent.roots[0]?.root !== `home/${computer}/canvas-work`) x.fail(`agent.recent doesn't offer the start: ${JSON.stringify(recent)}`);
  if (JSON.stringify(recent).includes(x.userHome)) x.fail("agent.recent carries an absolute path");
  const box = `${await messageBoxKeeps(s)}; ${await waitsForTyping(s, made.id)}`;
  return `${box}; the page's Start (model ${wantModel.id}, effort ${wantEffort ?? "none"}, a recent-folder token, a first message) started ${made.id} on ${detail.model} at ${detail.effort ?? "no effort"} in canvas-work; the window opened its tab; the first message arrived as the user's (${history.type}); agent.recent: ${recent.backend} ${recent.model} ${recent.effort ?? ""}, folders ${recent.roots.length}`;
}

/** Press the fixed first tab while this exact session is selected. */
async function pressCanvasTab(s: Ctx, session: string): Promise<void> {
  const selector = ".cl-window__bar .cl-tabs .cl-tab--start";
  const bar = await waitDoc(s, "the fixed canvas tab", selector);
  await bar.waitFor("the expected session tab selected", `document.querySelector('.cl-tabs [data-tab][data-selected]')?.getAttribute('data-tab') === ${JSON.stringify(session)}`, 30_000);
  await bar.click(selector);
}

async function cornerRow(s: Ctx): Promise<string> {
  const { x } = s;
  const tab = await waitDoc(s, "the session tab's corner control", "[data-canvas-corner]", 60_000);
  const info = await tab.eval<{ session: string; kind: string }>("(() => { const b = document.querySelector('[data-canvas-corner]'); return { session: b.getAttribute('data-canvas-corner'), kind: b.getAttribute('data-canvas-kind') }; })()");
  if (info.session === "") x.fail("the corner control wasn't given its session");
  if (info.kind !== "coding") x.fail(`the corner control was given kind ${info.kind}, not coding`);
  await pressCanvasTab(s, info.session);
  const page = await waitDoc(s, "the start page again", "[data-canvas-start]", 60_000);
  await page.waitFor("the start page given the active session", `document.querySelector('[data-canvas-start]')?.getAttribute('data-canvas-focus') === ${JSON.stringify(info.session)}`, 10_000);
  const tabGone = (await anyDoc(s, ".cl-agent-tab")) === undefined;
  if (!tabGone) x.fail("the session's tab still shows after pressing the canvas tab");
  return `the installed plugin received ${info.session} of kind ${info.kind}; the fixed canvas tab opened its start page with that same session`;
}

async function openInRow(s: Ctx): Promise<string> {
  const { x } = s;
  const marker = join(x.launchDir, "open-moss");
  rmSync(marker, { force: true });
  const page = await waitDoc(s, "the plugin's start page", "[data-canvas-start]", 60_000);
  // The run answers the engine's request to start MOSS: it starts its own MOSS from source when the marker appears.
  let moss: { proc: ChildProcess; log: string } | undefined;
  let mossCdp: Cdp | undefined;
  const watch = (async () => {
    while (!existsSync(marker)) await sleep(150);
    const port = x.freePort();
    moss = x.startMossApp(port);
    s.apps.push(moss);
    mossCdp = await x.until("MOSS's DevTools port", 120_000, async () => { try { return await Cdp.connect(port); } catch { return undefined; } }, 400);
    s.cdps.push(mossCdp);
    s.mossCdp = mossCdp;
  })();
  watch.catch(() => undefined);
  await page.click("[data-canvas-openin]");
  const result = await page.waitFor<string>("the page's answer to Open in MOSS", "document.querySelector('[data-canvas-opened]')?.textContent || null", 180_000);
  if (!existsSync(marker)) x.fail(`the engine never asked for MOSS to start (the page says: ${result})`);
  if (!/^opened started/.test(result)) x.fail(`Open in MOSS answered "${result}", not that it opened after starting MOSS`);
  await watch;
  const mossDoc = new Doc(x, mossCdp!, (u) => u.startsWith("moss-app://app/"), "MOSS's window");
  const shown = await mossDoc.waitFor<string>("MOSS showing the bot's conversation", "document.querySelector('[data-bot-row=alpha][aria-current=true]') ? 'alpha' : null", 60_000);
  const pictures: string[] = [];
  if (s.renders !== undefined) pictures.push(...await mossDoc.picture(s.renders, "moss-bot-face-and-conversation", ["light", "dark"]));
  return `with MOSS not running, the page's Open in MOSS made the engine ask for it (marker open-moss), the run started MOSS from source, and the engine's app.show opened the bot's conversation (${shown} selected); the page was told "${result}"${pictures.length > 0 ? `; pictures: ${pictures.length}` : ""}`;
}

export type { Status };

// -------------------------------------------------------------------------------------------------
// Lane CP's rows: the canvas plugin itself, on the real engine
// -------------------------------------------------------------------------------------------------

interface CpState { made?: string; other?: string }

const canvasDoc = (s: Ctx, what = "the canvas start page") => waitDoc(s, what, "section.cv", 60_000);
// In view: inside the viewport and below the window's bar (the canvas runs up under the bar; nothing counts as shown under it).
const inView = (id: string) => `(() => { const v = document.querySelector('.cv-viewport')?.getBoundingClientRect(); const bar = document.querySelector('.cl-window__bar')?.getBoundingClientRect(); const b = document.querySelector(${JSON.stringify(`[data-block="${id}"]`)})?.getBoundingClientRect(); const top = Math.max(v?.top ?? 0, bar?.bottom ?? 0); return !!v && !!b && b.left >= v.left && b.right <= v.right && b.top >= top && b.bottom <= v.bottom; })()`;

/** Brings a block into view the person's way: the wheel pans the canvas toward it (there is no Fit control). */
async function bringIntoView(s: Ctx, canvas: Doc, id: string): Promise<void> {
  const doc = await canvas.session();
  const vp = await s.cdp.centerOf(doc, ".cv-viewport");
  if (vp === undefined) s.x.fail("no canvas viewport");
  for (let i = 0; i < 20 && !(await canvas.eval<boolean>(inView(id))); i++) {
    const d = await canvas.eval<{ dx: number; dy: number }>(`(() => { const v = document.querySelector('.cv-viewport').getBoundingClientRect(); const bar = document.querySelector('.cl-window__bar')?.getBoundingClientRect(); const top = Math.max(v.top, bar?.bottom ?? 0); const b = document.querySelector(${JSON.stringify(`[data-block="${id}"]`)}).getBoundingClientRect(); return { dx: (b.left + b.width / 2) - (v.left + v.width / 2), dy: (b.top + b.height / 2) - (top + (v.bottom - top) / 2) }; })()`);
    await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: vp!.x, y: vp!.y, deltaX: Math.max(-400, Math.min(400, d.dx)), deltaY: Math.max(-400, Math.min(400, d.dy)) }, doc);
    await sleep(150);
  }
  await canvas.waitFor(`${id}'s block in view`, inView(id), 10_000);
}

async function computerOf(c: MossClient): Promise<string> {
  const computer = (await c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) throw new Error("computer.list lists no computer");
  return computer;
}

/** Row 5: the canvas is the start page; + creates a session with what it preselects and opens its tab. */
// A macOS VM can start with Reduce Transparency enabled. Check its opaque
// fallback first, then exercise the window's normal material in the same frame.
async function canvasMaterial(s: Ctx, canvas: Doc, reduced: boolean) {
  const features = [
    { name: "prefers-reduced-transparency", value: reduced ? "reduce" : "no-preference" },
    { name: "prefers-contrast", value: reduced ? "more" : "no-preference" },
    { name: "forced-colors", value: "none" },
  ];
  await s.cdp.send("Emulation.setEmulatedMedia", { features }, await canvas.session());
  const state = await canvas.eval<{ bar: string; side: string }>(`(() => ({
    bar: getComputedStyle(document.querySelector(".cl-window__bar")).backdropFilter,
    side: getComputedStyle(document.querySelector(".cl-window__sidebar")).backgroundColor
  }))()`);
  console.log("CODE_MATERIAL " + (reduced ? "solid " : "normal ") + JSON.stringify(state));
  if (reduced && (state.bar !== "none" || !state.side.startsWith("rgb("))) s.x.fail("reduced transparency must give the sidebar a solid fill and turn off the bar blur");
}

/** The window's own buttons where the system draws them over the page: the width of the page, and where the free part of its title bar ends. */
async function windowButtons(s: Ctx): Promise<{ page: number; free: number | null; window: number }> {
  return rootDoc(s).eval(`(() => { const o = navigator.windowControlsOverlay, r = o?.visible ? o.getTitlebarAreaRect() : null; return { page: innerWidth, free: r === null ? null : r.x + r.width, window: outerWidth }; })()`);
}

async function plusRow(s: Ctx, cp: CpState): Promise<string> {
  const { x, c } = s;
  const canvas = await canvasDoc(s);
  if (await anyDoc(s, ".cl-new-session") !== undefined) x.fail("the shell's own new-session page shows beside the canvas");
  // What + preselects is the last start (agent.recent): the agent, its model and effort, the folder.
  const recent = await c.request<{ backend?: string; model?: string; effort?: string; roots: { root: string }[] }>("agent.recent", {});
  if (recent.backend === undefined || recent.roots[0] === undefined) x.fail(`agent.recent offers no last start to preselect: ${JSON.stringify(recent)}`);
  // The bar's line and + come once the canvas has loaded its sessions (the page tells its line; until then nothing to press).
  await canvas.waitFor("the canvas's line and + on the window's bar", "!!document.querySelector('.cl-window__bar .cv-plus')", 60_000);
  await canvasMaterial(s, canvas, true);
  await canvasMaterial(s, canvas, false);
  // One bar: the window's own, its title the canvas's count of sessions, a plain + at its right end named New session; the canvas has no
  // bar of its own, no zoom buttons and no Fit, and runs up under the window's bar (frosted).
  const bar = await canvas.eval<{ bars: number; title: boolean; plus: { name: string | null; tip: string | null; text: string; right: number; barRight: number; kept: number } | null; line: string | null; zoom: number; under: number | null; frost: string; tint: string; plain: boolean }>(`(() => {
    const bar = document.querySelector('.cl-window__bar'); const plus = bar?.querySelector('.cv-plus'); const line = bar?.querySelector('.cv-barline [role=status]');
    const cv = document.querySelector('section.cv'); const main = document.querySelector('.cl-window__main');
    return { bars: document.querySelectorAll('.cl-window__bar, .cv-bar').length, title: !!bar?.querySelector('.cl-window__title'),
      plus: plus ? { name: plus.getAttribute('aria-label'), tip: plus.getAttribute('title'), text: plus.textContent.trim(), right: plus.getBoundingClientRect().right, barRight: bar.getBoundingClientRect().right, kept: parseFloat(getComputedStyle(bar).getPropertyValue('--cl-safe-right')) || 0 } : null,
      line: line ? line.textContent : null, zoom: [...document.querySelectorAll('button')].filter((b) => /zoom|^fit/i.test(b.getAttribute('aria-label') || b.textContent.trim())).length,
      under: cv && main ? Math.round(cv.getBoundingClientRect().top - main.getBoundingClientRect().top) : null, frost: bar ? getComputedStyle(bar).backdropFilter : '', tint: bar ? getComputedStyle(bar).backgroundColor : '', plain: document.querySelector('.cl-window')?.getAttribute('data-opaque') === 'true' }; })()`);
  if (bar.bars !== 1) x.fail(`the start page has ${bar.bars} bars, not one`);
  if (bar.title) x.fail("the window's bar still shows the shell's own title on the canvas");
  if (bar.plus === null) x.fail("no + on the window's bar");
  if (bar.plus!.name !== "New session" || bar.plus!.tip !== "New session" || bar.plus!.text !== "") x.fail(`the bar's + isn't a plain + named New session: ${JSON.stringify(bar.plus)}`);
  // Its right end is the window's edge on a Mac, and the window's own buttons where the system draws them over the page (Windows, Linux).
  const buttons = await windowButtons(s);
  const { barRight, right, kept } = bar.plus!;
  console.log(`CODE_BAR ${JSON.stringify({ barRight, right, kept, ...buttons })}`);
  // (Three buttons of 46. The page's own width can be a pretended one here, after the pictures, so the room kept may be more; never less.)
  if (process.platform === "win32" && (buttons.free === null || kept < 130)) x.fail(`the bar keeps ${Math.round(kept)} px free for the window's own buttons, which are drawn over it (${JSON.stringify(buttons)})`);
  if (barRight - kept - right > 24 || right > barRight - kept) x.fail(`the bar's + isn't at its right end (${Math.round(barRight - right)} px from the window's edge, where ${Math.round(kept)} are kept for the window's own buttons)`);
  if (bar.line === null || !/^(No sessions|\d+ sessions?)$/.test(bar.line)) x.fail(`the bar's line isn't the canvas's count: ${JSON.stringify(bar.line)}`);
  if (bar.zoom !== 0) x.fail(`${bar.zoom} zoom or Fit buttons still show`);
  if (bar.under !== 0) x.fail(`the canvas starts ${bar.under} px below the main column's top, not under the bar`);
  const look = barProblem("the window's bar", { plain: bar.plain, filter: bar.frost, ground: bar.tint });
  if (look !== undefined) x.fail(look);
  const before = new Set((await c.request<{ sessions: SessionView[] }>("session.list", {})).sessions.map((v) => v.id));
  await canvas.click(".cv-plus");
  // Every step preselected: Create is ready at once, with nothing picked by hand.
  await canvas.waitFor("the + panel ready to create", "(() => { const b = document.querySelector('.cv-panel .cv-create'); return !!b && !b.disabled; })()", 60_000);
  const picked = await canvas.eval<string>("document.querySelector('.cv-panel [data-agent][aria-checked=true]')?.getAttribute('data-agent') ?? ''");
  if (picked !== recent.backend) x.fail(`+ preselected ${picked || "no agent"}, not the last start's ${recent.backend}`);
  await canvas.click(".cv-panel .cv-create");
  const made = await x.until("the new session in the engine's list", 60_000, async () => (await c.request<{ sessions: SessionView[] }>("session.list", {})).sessions.find((v) => !before.has(v.id) && v.kind === "coding"), 400);
  const detail = (await c.request<{ session: SessionView }>("session.get", { id: made.id })).session;
  if (detail.backend !== recent.backend) x.fail(`the new session runs ${detail.backend}, not ${recent.backend}`);
  if (recent.model !== undefined && detail.model !== recent.model) x.fail(`the new session runs on ${detail.model}, not the preselected ${recent.model}`);
  if (recent.effort !== undefined && detail.effort !== recent.effort) x.fail(`the new session's effort is ${detail.effort}, not the preselected ${recent.effort}`);
  if (detail.root !== recent.roots[0]!.root) x.fail(`the new session's folder is ${detail.root}, not the preselected ${recent.roots[0]!.root}`);
  await waitDoc(s, "the new session's tab", ".cl-agent-tab", 60_000);
  if (await anyDoc(s, "section.cv") !== undefined) x.fail("the canvas still shows: the window didn't open the new session's tab");
  cp.made = made.id;
  return `the canvas was the start page with one bar (the window's, frosted, the canvas under it): its line "${bar.line}" and a plain + at its right end; + preselected ${picked} (the last start), and Create started ${made.id} on ${detail.backend} ${detail.model ?? "(default model)"} at ${detail.effort ?? "no effort"} in ${detail.root}; the window opened its tab`;
}

/** Row 6: the fixed canvas tab returns to the canvas with that session's block in view. */
async function backRow(s: Ctx, cp: CpState): Promise<string> {
  const { x } = s;
  if (cp.made === undefined) x.fail("row 5 made no session to come back from");
  await pressCanvasTab(s, cp.made!);
  const canvas = await canvasDoc(s, "the canvas again");
  await canvas.waitFor("the session's block on the canvas", `!!document.querySelector('[data-block="${cp.made}"]')`, 30_000);
  await canvas.waitFor("the session's block in view", inView(cp.made!), 10_000);
  if (await anyDoc(s, ".cl-agent-tab") !== undefined) x.fail("the session's tab still shows after pressing the canvas tab");
  return `the fixed canvas tab opened the canvas with ${cp.made}'s block in view`;
}

/** Row 7: a message between two code sessions on their line; the line survives the canvas closing. */
async function lineRow(s: Ctx, cp: CpState): Promise<string> {
  const { x, c } = s;
  if (cp.made === undefined) x.fail("row 5 made no session");
  const computer = await computerOf(c);
  mkdirSync(join(x.userHome, "canvas-line"), { recursive: true });
  const other = (await c.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/canvas-line`, model: x.keyedModel }, 60_000)).session;
  cp.other = other;
  const canvas = await canvasDoc(s);
  await canvas.waitFor("both blocks on the canvas", `!!document.querySelector('[data-block="${cp.made}"]') && !!document.querySelector('[data-block="${other}"]')`, 60_000);
  // Watch the canvas for the message as it is drawn (it lasts about a second): the light on the line, both rings reacting.
  await canvas.eval(`(() => { const seen = window.__cpSeen = { msg: false, from: false, to: false, line: false };
    const look = () => {
      if (document.querySelector('.cv-msg .cv-mlight')) seen.msg = true;
      if (document.querySelector('[data-block="${cp.made}"] .cv-react')) seen.from = true;
      if (document.querySelector('[data-block="${other}"] .cv-react[data-morph]')) seen.to = true;
      if (document.querySelector('.cv-line[data-kind="peer"]')) seen.line = true;
    };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true }); look(); return true; })()`);
  // The first session messages the second (its model scripted to call SendMessage), as the user asks it to.
  await c.request("session.attach", { id: cp.made }).catch(() => undefined);
  await c.request("session.send", { id: cp.made, message: { text: `ACCEPTANCE-CALL SendMessage ${JSON.stringify({ to: other, message: "CANVAS-LINE: the API moved to v2." })}`, clientMessageId: randomUUID() } }, 30_000);
  const seen = await canvas.waitFor<{ msg: boolean; from: boolean; to: boolean; line: boolean }>("the message drawn on the canvas", "(() => { const s = window.__cpSeen; return s && s.msg && s.from && s.to && s.line ? s : null; })()", 150_000)
    .catch(async (err: unknown) => { x.fail(`the message wasn't drawn: ${JSON.stringify(await canvas.eval("window.__cpSeen").catch(() => null))} (${x.why(err)})`); throw err; });
  const pairs = (await c.request<{ pairs: { from: { session?: string }; to: { session: string } }[] }>("session.links", {})).pairs;
  if (!pairs.some((p) => p.from.session === cp.made && p.to.session === other)) x.fail(`session.links keeps no pair from ${cp.made} to ${other}`);
  // Closed and opened again: into a session's tab and back by the fixed canvas tab. The line is drawn from the record.
  await canvas.click(`[data-block="${other}"] .cv-head`);
  await canvas.click(`[data-block="${other}"] .cv-button`, "Open tab");
  await waitDoc(s, "the other session's tab", ".cl-agent-tab", 60_000);
  await pressCanvasTab(s, other);
  const again = await canvasDoc(s, "the canvas, opened again");
  await again.waitFor("the other session's block in view", inView(other), 10_000);
  await again.waitFor("the line between them, from the engine's record", `!!document.querySelector('.cv-line[data-kind="peer"]')`, 30_000);
  return `${cp.made}'s SendMessage to ${other} was drawn: the light on their line (${seen.msg}), ${cp.made}'s ring (${seen.from}) and ${other}'s ring turning from the sender's colour (${seen.to}); session.links keeps the pair, and the line was there again after the canvas was closed and opened`;
}

/** The wheel with the control key, about the canvas's middle: `delta` above 0 zooms out. */
async function zoom(s: Ctx, canvas: Doc, delta: number): Promise<void> {
  const doc = await canvas.session();
  const vp = await s.cdp.centerOf(doc, ".cv-viewport");
  if (vp === undefined) s.x.fail("no canvas viewport");
  await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: vp!.x, y: vp!.y, deltaX: 0, deltaY: delta, modifiers: 2 }, doc);
  await sleep(150);
}

/** The blocks' boxes in the window, and what the canvas's own box is scrolled by: the browser's doing, never the canvas's. */
const whereItStands = (canvas: Doc) => canvas.eval<string>(`(() => { const v = document.querySelector('.cv-viewport'); const r = v.getBoundingClientRect(); const t = document.querySelector('.cv-world').style.transform;
  return 'the box ' + [r.left, r.top, r.right, r.bottom].map(Math.round) + ' scrolled by ' + Math.round(v.scrollLeft) + ',' + Math.round(v.scrollTop) + ', the canvas at ' + t + ', blocks at ' + [...document.querySelectorAll('.cv-node')].map((n) => { const b = n.getBoundingClientRect(); return Math.round(b.left) + ',' + Math.round(b.top); }).join(' '); })()`);

/** The keyboard goes to a block below the window, and the canvas is zoomed out: the block is shown, and the sessions stay in view (they once
 *  all left it: the browser had scrolled the canvas's box to the block, which the canvas knew nothing of). Then the zoom as it was. */
async function focusFarBlock(s: Ctx, canvas: Doc): Promise<string> {
  const { x } = s;
  const ends = () => canvas.eval<{ first: string; last: string; top: number; rows: number }>(`(() => { const n = [...document.querySelectorAll('.cv-node')].map((e) => ({ id: e.dataset.block, top: e.getBoundingClientRect().top })).sort((a, b) => a.top - b.top);
    return { first: n[0].id, last: n[n.length - 1].id, top: n[0].top, rows: n[n.length - 1].top - n[0].top }; })()`);
  const doc = await canvas.session();
  const vp = (await s.cdp.centerOf(doc, ".cv-viewport"))!;
  const height = await canvas.eval<number>("innerHeight");
  // The first block low in the window, every other one below it.
  for (let i = 0; i < 20; i++) {
    const { top } = await ends();
    if (Math.abs(top - (height - 170)) <= 2) break;
    await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: vp.x, y: vp.y, deltaX: 0, deltaY: Math.max(-400, Math.min(400, Math.round(top - (height - 170)))) }, doc);
    await sleep(150);
  }
  const { last, rows } = await ends();
  if (rows < 400) x.fail(`the blocks stand too close for one to be out of view below (${Math.round(rows)} px)`);
  const key = async (name: string, code: number, text?: string) => { for (const type of ["keyDown", "keyUp"]) await s.cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, ...(type === "keyDown" && text !== undefined ? { text } : {}) }, doc); await sleep(300); };
  // Shown as the keyboard comes to it, as it opens (its box for a message takes the focus), and once it is shut again.
  await canvas.eval(`document.querySelector('[data-block="${last}"] .cv-head').focus()`);
  await canvas.waitFor("the block the keyboard is on, brought into view", inView(last), 5_000).catch(async () => x.fail(`the block the keyboard went to isn't in view (${await whereItStands(canvas)})`));
  await key("Enter", 13, "\r");
  await canvas.waitFor("Enter opening it", `document.querySelector('[data-block="${last}"]')?.hasAttribute('data-open') || null`, 5_000);
  await key("Escape", 27);
  for (let i = 0; i < 12; i++) await zoom(s, canvas, 15);
  if (!(await canvas.eval<boolean>(inView(last)))) x.fail(`the canvas zoomed out shows nothing of the block the keyboard is on (${await whereItStands(canvas)})`);
  for (let i = 0; i < 8; i++) await zoom(s, canvas, -15);
  return "the keyboard on a block below the window brought it into view, and opened, shut and zoomed out it stayed there";
}

/** Drags `upper` to a place free of every other block, with room above for its open card, and `lower` right under it (14 of the
 *  canvas's own pixels between them). Both are in view first (zoomed out as far as that takes), and where each came to rest is read. */
async function stack(s: Ctx, canvas: Doc, upper: string, lower: string): Promise<void> {
  const doc = await canvas.session();
  const mouse = (type: string, px: number, py: number, buttons: number) => s.cdp.send("Input.dispatchMouseEvent", { type, x: px, y: py, button: type === "mouseMoved" ? (buttons === 1 ? "left" : "none") : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 }, doc);
  const boxOf = (id: string) => canvas.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector(${JSON.stringify(`[data-block="${id}"]`)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const drag = async (id: string, left: number, top: number) => {
    const b = await boxOf(id);
    const [fx, fy, tx, ty] = [b.x + b.w / 2, b.y + b.h / 2, left + b.w / 2, top + b.h / 2];
    await mouse("mouseMoved", fx, fy, 0);
    await mouse("mousePressed", fx, fy, 1);
    for (const t of [0.1, 0.4, 0.7, 1]) {
      await mouse("mouseMoved", fx + (tx - fx) * t, fy + (ty - fy) * t, 1);
      await sleep(60);
    }
    await mouse("mouseReleased", tx, ty, 0);
    await sleep(200);
  };
  // A free place in the view for the two and the open card's room: the canvas's own size at this zoom.
  const free = () => canvas.eval<{ x: number; y: number } | null>(`(() => {
    const v = document.querySelector('.cv-viewport').getBoundingClientRect(); const bar = document.querySelector('.cl-window__bar')?.getBoundingClientRect(); const top = Math.max(v.top, bar?.bottom ?? 0);
    const nodes = [...document.querySelectorAll('.cv-node')]; const rects = nodes.map((n) => n.getBoundingClientRect());
    const k = document.querySelector(${JSON.stringify(`[data-block="${upper}"]`)}).getBoundingClientRect().width / 252;
    const w = 340 * k, above = 260 * k, below = (86 + 14 + 64 + 30) * k;
    for (let y = top + above + 10; y + below < v.bottom - 10; y += 10) for (let x = v.left + 40; x + w < v.right - 20; x += 10)
      if (!rects.some((r) => r.left < x + w && x - 30 * k < r.right && r.top < y + below && y - above < r.bottom)) return { x, y };
    return null; })()`);
  let at: { x: number; y: number } | null = null;
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    out.length = 0;
    for (const id of [upper, lower]) if (!(await canvas.eval<boolean>(inView(id)))) out.push(id);
    if (out.length === 0 && (at = await free()) !== null) break;
    await zoom(s, canvas, 15);
  }
  if (at === null) s.x.fail(`${out.length > 0 ? `${out.join(" and ")} not in view` : "both blocks in view, but no free place for them"}, however far the canvas is zoomed out (${await whereItStands(canvas)})`);
  await drag(upper, at!.x, at!.y);
  const u = await boxOf(upper);
  const k = u.w / 252;
  await drag(lower, u.x, u.y + u.h + 14 * k);
  const l = await boxOf(lower);
  if (Math.abs(l.x - u.x) > 2 || Math.abs(l.y - (u.y + u.h + 14 * k)) > 2) s.x.fail(`${lower}'s block didn't rest right under ${upper}'s: ${JSON.stringify({ u, l, k })}`);
}

/** Row 8: a block's composer sends as the user; a bot's block opens "Open in MOSS". */
/** One plain line about the element a click is about to aim at: where its box is, and what is at its centre (the element itself, or
 *  what covers it). Printed before each press of the block row, so a run that cannot press says what stood in the way. */
async function aimNote(canvas: Doc, selector: string, label: string): Promise<void> {
  const note = await canvas.eval<string>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return 'no such element'; const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const t = document.elementFromPoint(x, y); const mine = !!t && !!t.closest(${JSON.stringify(selector)}); const over = t ? ((t.closest('[data-block]')?.getAttribute('data-block') ?? t.tagName.toLowerCase()) + (t.className && typeof t.className === 'string' ? '.' + t.className.split(' ')[0] : '')) : 'nothing'; return 'its box is ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' at ' + Math.round(r.left) + ',' + Math.round(r.top) + '; at its centre is ' + (mine ? 'itself' : 'something else: ' + over); })()`).catch((e: unknown) => `could not be read (${String(e).slice(0, 80)})`);
  console.error(`canvas-app: before the press on ${label}: ${note}`);
}

async function blockRow(s: Ctx, cp: CpState): Promise<string> {
  const { x, c } = s;
  if (cp.other === undefined) x.fail("row 7 made no second session");
  const canvas = await canvasDoc(s);
  await bringIntoView(s, canvas, cp.made!);
  // Real pointer events: a drag of one block a little past the drag's threshold, then one press on another opens it.
  const doc = await canvas.session();
  const from = await s.cdp.centerOf(doc, `[data-block="${cp.made}"] .cv-head`);
  if (from === undefined) x.fail("no head to drag");
  const mouse = (type: string, px: number, py: number, buttons: number) => s.cdp.send("Input.dispatchMouseEvent", { type, x: px, y: py, button: type === "mouseMoved" ? (buttons === 1 ? "left" : "none") : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 }, doc);
  await mouse("mouseMoved", from!.x, from!.y, 0);
  await mouse("mousePressed", from!.x, from!.y, 1);
  for (const d of [3, 6, 10, 14]) await mouse("mouseMoved", from!.x + d, from!.y + d / 2, 1);
  await mouse("mouseReleased", from!.x + 14, from!.y + 7, 0);
  await sleep(300);
  // The other block brought into view by the wheel (no press in between), then one press opens it.
  await bringIntoView(s, canvas, cp.other!);
  await aimNote(canvas, `[data-block="${cp.other}"] .cv-head`, `${cp.other}'s head`);
  await canvas.click(`[data-block="${cp.other}"] .cv-head`);
  await canvas.waitFor("one press after a drag opening another block", `document.querySelector('[data-block="${cp.other}"]')?.hasAttribute('data-open') || null`, 5_000);
  const closeAll = () => canvas.eval("document.querySelector('section.cv').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await closeAll();
  // Enter on a focused block opens it (the keyboard's press: real key events).
  await canvas.eval(`document.querySelector('[data-block="${cp.made}"] .cv-head').focus()`);
  for (const type of ["keyDown", "keyUp"]) await s.cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, doc);
  await canvas.waitFor("Enter on a focused block opening it", `document.querySelector('[data-block="${cp.made}"]')?.hasAttribute('data-open') || null`, 5_000);
  await closeAll();
  // The bot's block right under the other one, both dragged there: the open card then has no room below and rises, and the block
  // under it must still take its press.
  const bot = await canvas.waitFor<string>("a bot's block", "document.querySelector('.cv-node[data-type=bot]')?.getAttribute('data-block') ?? null", 30_000);
  const far = await focusFarBlock(s, canvas);
  await bringIntoView(s, canvas, cp.other!);
  await stack(s, canvas, cp.other!, bot);
  await canvas.click(`[data-block="${cp.other}"] .cv-head`);
  await canvas.type(`[data-block="${cp.other}"] .cv-composer__field`, "CANVAS-COMPOSER: from the canvas");
  await canvas.click(`[data-block="${cp.other}"] .cv-send`);
  await c.request("session.attach", { id: cp.other }).catch(() => undefined);
  const said = await x.until("the composer's words in the session as the user's", 60_000, async () => {
    const h = await c.request<{ events: { type: string; text?: string }[] }>("session.history", { id: cp.other, limit: 200 });
    return h.events.find((e) => (e.text ?? "").includes("CANVAS-COMPOSER"));
  }, 500);
  if (said.type !== "user_message") x.fail(`the composer's words arrived as ${said.type}, not the user's`);
  // A bot's block: Open in MOSS (MOSS runs: CA's row 4 started it).
  if (s.mossCdp === undefined) x.fail("MOSS isn't running (CA's row 4 starts it)");
  const lift = await canvas.eval<{ fit?: string; gap: number }>(`(() => { const c = document.querySelector('[data-block="${cp.other}"] .cv-card'); const b = document.querySelector('[data-block="${bot}"] .cv-head').getBoundingClientRect(); return { fit: c.dataset.fit, gap: Math.round(b.top - c.getBoundingClientRect().bottom) }; })()`);
  if (lift.fit !== "up" || lift.gap < 0) x.fail(`the open card over ${bot}'s block didn't rise clear of it: ${JSON.stringify(lift)}`);
  const mossDoc = new Doc(x, s.mossCdp!, (u) => u.startsWith("moss-app://app/"), "MOSS's window");
  const botId = bot.replace(/^bot:/, "");
  // MOSS shows another bot before the press: row 4 left it at this one, and then the press would have nothing to show for itself.
  const { bot: { id: elsewhere } } = await c.request<{ bot: { id: string } }>("bot.create", { name: "Bramble" });
  await mossDoc.waitFor("the other bot in MOSS's list", `!!document.querySelector('[data-bot-row="${elsewhere}"]')`, 60_000);
  await mossDoc.click(`[data-bot-row="${elsewhere}"]`);
  await mossDoc.waitFor("MOSS showing the other bot", `!!document.querySelector('[data-bot-row="${elsewhere}"][aria-current=true]') && !document.querySelector('[data-bot-row="${botId}"][aria-current=true]')`, 30_000);
  await bringIntoView(s, canvas, bot);
  await aimNote(canvas, `[data-block="${bot}"] .cv-head`, `${bot}'s head`);
  await canvas.click(`[data-block="${bot}"] .cv-head`);
  await canvas.click(`[data-block="${bot}"] .cv-button`, "Open in MOSS");
  // What the person reads after the press: MOSS at that bot, or the block's own line of why not.
  await x.until("MOSS showing the bot's conversation", 60_000, async () => {
    const no = await canvas.eval<string | null>(`document.querySelector('[data-block="${bot}"] .cv-error')?.textContent ?? null`);
    if (no !== null) x.fail(`${bot}'s block's Open in MOSS was refused: "${no}"`);
    return await mossDoc.eval<boolean>(`!!document.querySelector('[data-bot-row="${botId}"][aria-current=true]')`).catch(() => false) || undefined;
  }, 250);
  return `after a real drag of ${cp.made}'s block one press opened ${cp.other}'s, and Enter on a focused block opened it; ${far}; the composer of ${cp.other}'s block sent as the user (${said.type}); ${bot}'s block's Open in MOSS took MOSS from ${elsewhere} to ${botId}'s conversation`;
}

/** The sidebar's glass must let at least this much of a magenta ground through (the mean of R−G and B−G, 0 to 255): a 70%
 *  tint (the base theme's before the owner's try 21, which read as solid) gives about 76; the 40% and 35% tints read 113 to
 *  166 (a source run here, a headless probe), so the bar sits between. */
export const GLASS_MIN = 95;
/** And the main column none of it (it paints its own surface). */
export const MAIN_MAX = 8;
/** With nothing painted, the sidebar's alpha where the capture keeps it: at most this (a 70% tint is 179; 40% is 102, 35% 89). */
export const GLASS_ALPHA_MAX = 150;

/** The magenta in one pixel: the mean of R−G and B−G. */
export const magentaOf = (p: readonly number[]): number => ((p[0]! - p[1]!) + (p[2]! - p[1]!)) / 2;

/** Row 10's way into row 5's session: its block on the canvas, then the block's Open tab. */
async function openTab(s: Ctx, cp: CpState): Promise<void> {
  if (cp.made === undefined) s.x.fail("row 5 made no session to open");
  if (await anyDoc(s, ".cl-agent-tab") !== undefined && await anyDoc(s, "section.cv") === undefined) return;
  const canvas = await canvasDoc(s);
  await bringIntoView(s, canvas, cp.made!);
  await canvas.click(`[data-block="${cp.made}"] .cv-head`);
  await canvas.click(`[data-block="${cp.made}"] .cv-button`, "Open tab");
  await waitDoc(s, "the session's tab", ".cl-agent-tab", 60_000);
}

/** Row 9: a block half under the bar passes beneath it, frosted; what is behind the window shows through the sidebar, never the main column. */
async function glassRow(s: Ctx, cp: CpState): Promise<string> {
  const { x } = s;
  if (cp.made === undefined) x.fail("row 5 made no session");
  // Back on the canvas (row 8 ended in MOSS's window; MOSS Code's still shows the canvas).
  const canvas = await canvasDoc(s);
  await canvasMaterial(s, canvas, false);
  await bringIntoView(s, canvas, cp.made!);
  // The block panned up until it is half under the bar: the bar's own box lies over it, and the block runs on beneath.
  const doc = await canvas.session();
  const vp = await s.cdp.centerOf(doc, ".cv-viewport");
  const under = async () => canvas.eval<{ over: number; topElement: string; frost: string; tint: string; plain: boolean } | null>(`(() => {
    const bar = document.querySelector('.cl-window__bar').getBoundingClientRect(); const b = document.querySelector('[data-block="${cp.made}"]').getBoundingClientRect();
    const over = Math.min(b.bottom, bar.bottom) - Math.max(b.top, bar.top);
    const at = document.elementsFromPoint(b.left + b.width / 2, bar.top + bar.height / 2);
    const bs = getComputedStyle(document.querySelector('.cl-window__bar'));
    return { over: Math.round(over / b.height * 100), topElement: at.map((e) => e.closest('.cl-window__bar') ? 'bar' : e.closest('[data-block="${cp.made}"]') ? 'block' : '').filter(Boolean).join(','), frost: bs.backdropFilter, tint: bs.backgroundColor, plain: document.querySelector('.cl-window').getAttribute('data-opaque') === 'true' }; })()`);
  for (let i = 0; i < 20; i++) {
    const u = await under();
    if (u !== null && u.over >= 30 && u.over <= 70) break;
    const dy = await canvas.eval<number>(`(() => { const bar = document.querySelector('.cl-window__bar').getBoundingClientRect(); const b = document.querySelector('[data-block="${cp.made}"]').getBoundingClientRect(); return (b.top + b.height / 2) - bar.bottom; })()`);
    await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: vp!.x, y: vp!.y, deltaX: 0, deltaY: Math.max(-400, Math.min(400, dy)) }, doc);
    await sleep(150);
  }
  const u = await under();
  if (u === null || u.over < 30 || u.over > 70) x.fail(`the block couldn't be panned half under the bar (${JSON.stringify(u)})`);
  if (!u!.topElement.startsWith("bar,") || !u!.topElement.includes("block")) x.fail(`the block isn't beneath the bar where they meet (what is there, top first: ${u!.topElement})`);
  const look = barProblem("the bar over the block", { plain: u!.plain, filter: u!.frost, ground: u!.tint });
  if (look !== undefined) x.fail(look);
  if (!u!.plain && !/rgba\(.*, 0?\.\d+\)/.test(u!.tint)) x.fail(`the bar's tint is opaque (${u!.tint}): nothing beneath could show`);
  // The window's material (the see-through sidebar over the desktop) is macOS's vibrancy; Linux has none (spec: no window material off
  // macOS), so there the row ends here, with the bar's frost and tint, which are CSS and checked above, said as what was checked.
  if (onUnfencedOs()) return notOnLinux("the window's glass (a see-through sidebar over what is behind the window, in light and dark) is macOS's window material, which Linux has no counterpart of", `${cp.made}'s block panned ${u!.over}% under the bar ran on beneath it (the bar on top, ${u!.frost}, ${u!.tint})`);
    // The sidebar: magenta painted on the window's root document (the layer right above macOS's material, in place of the
  // clear one), in light and dark; sampled in the sidebar's empty margin and in the main column.
  const root = rootDoc(s);
  const rootSession = await root.session();
  const notes: string[] = [];
  try {
    // First with nothing painted: where the capture keeps the window's clear backing (alpha), the sidebar is see-through
    // (an opaque layer anywhere under it, in either scheme, shows as alpha 255) and the main column opaque.
    for (const scheme of ["light", "dark"] as const) {
      writeFileSync(s.appearance, scheme);
      await canvas.waitFor(`the window in ${scheme}`, `matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`, 10_000);
      await sleep(600);
      const box = await canvas.eval<{ sidebar: { x: number; y: number; w: number; h: number }; main: { x: number; y: number; w: number; h: number }; dpr: number }>(`(() => { const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }; return { sidebar: r('.cl-window__sidebar'), main: r('.cl-window__main'), dpr: devicePixelRatio }; })()`);
      const img = readPng(Buffer.from((await s.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, rootSession)).data, "base64"));
      if (img.bpp !== 4) { notes.push(`${scheme} unpainted: the capture keeps no alpha here`); continue; }
      const alpha = (px0: number, py0: number) => img.rows[Math.round(py0 * box.dpr)]![Math.round(px0 * box.dpr) * 4 + 3]!;
      const side = alpha(box.sidebar.x + 3, box.sidebar.y + box.sidebar.h * 0.6);
      const main = alpha(box.main.x + box.main.w - 6, box.main.y + box.main.h * 0.5);
      if (side > GLASS_ALPHA_MAX) x.fail(`in ${scheme}, with nothing painted, the sidebar is ${side === 255 ? "opaque" : "too nearly opaque"} (alpha ${side}, at most ${GLASS_ALPHA_MAX}): something under it hides the window's material`);
      if (main !== 255) x.fail(`in ${scheme}, the main column isn't opaque (alpha ${main})`);
      notes.push(`${scheme} unpainted: sidebar alpha ${side}, main column ${main}`);
    }
    await root.eval("(() => { document.body.style.setProperty('background', '#FF00FF', 'important'); return true; })()");
    for (const scheme of ["light", "dark"] as const) {
      writeFileSync(s.appearance, scheme);
      await canvas.waitFor(`the window in ${scheme}`, `matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`, 10_000);
      await sleep(600);
      const box = await canvas.eval<{ sidebar: { x: number; y: number; w: number; h: number }; main: { x: number; y: number; w: number; h: number }; translucent: boolean; dpr: number }>(`(() => { const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }; return { sidebar: r('.cl-window__sidebar'), main: r('.cl-window__main'), translucent: document.querySelector('.cl-window').hasAttribute('data-translucent'), dpr: devicePixelRatio }; })()`);
      if (!box.translucent) x.fail(`the window has no material in ${scheme} (data-translucent isn't set)`);
      const shot = await s.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, rootSession);
      const png = Buffer.from(shot.data, "base64");
      writeFileSync(join(x.logs, `canvas-glass-${scheme}.png`), png);
      const img = readPng(png);
      const px = (px0: number, py0: number) => { const row = img.rows[Math.round(py0 * box.dpr)]!; const i = Math.round(px0 * box.dpr) * img.bpp; return [row[i]!, row[i + 1]!, row[i + 2]!]; };
      const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
      // The sidebar's left margin (no row is drawn there), down its lower two thirds; the main column at its right edge, mid-height.
      const side = median(Array.from({ length: 15 }, (_, i) => magentaOf(px(box.sidebar.x + 3, box.sidebar.y + box.sidebar.h * (0.33 + i * 0.04)))));
      const main = median(Array.from({ length: 9 }, (_, i) => Math.abs(magentaOf(px(box.main.x + box.main.w - 6, box.main.y + box.main.h * (0.3 + i * 0.05))))));
      if (side < GLASS_MIN) x.fail(`in ${scheme}, the sidebar lets too little of what is behind the window through (magenta ${side.toFixed(0)}, at least ${GLASS_MIN}; picture: logs/canvas-glass-${scheme}.png)`);
      if (main > MAIN_MAX) x.fail(`in ${scheme}, what is behind the window shows through the main column (magenta ${main.toFixed(0)}; picture: logs/canvas-glass-${scheme}.png)`);
      notes.push(`${scheme}: sidebar ${side.toFixed(0)}, main column ${main.toFixed(0)}`);
    }
  } finally {
    await root.eval("(() => { document.body.style.removeProperty('background'); return true; })()").catch(() => undefined);
    writeFileSync(s.appearance, "");
  }
  return `${cp.made}'s block panned ${u!.over}% under the bar ran on beneath it (the bar on top, ${u!.frost}, ${u!.tint}); a magenta ground under the window's documents showed through the sidebar and not the main column (${notes.join("; ")}; at least ${GLASS_MIN} and at most ${MAIN_MAX})`;
}
