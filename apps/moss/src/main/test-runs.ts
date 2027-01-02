// Test build only (scripts/build.ts --test-build, the compile-time __MOSS_TEST_BUILD__ in index.ts).
// Only the hosted native window checks use a visible window.
import { awaitMenuComposite, cardFits, cardInk, cardLayout } from "./menu-card-probe";
import { edgeStudy, watchPaint } from "./edge-cost";
import { dismissContrast } from "../../scripts/dismiss-contrast";
import { app, nativeTheme, type BrowserWindow, type NativeImage } from "electron";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EngineConnection } from "./connection";
import type { MossEngine } from "./engine";
import { releaseBanner, updateLine } from "./release";
import { windowText } from "../shared/window-words";
import { SMALL_MIN, SMALL_SIZE } from "@waifucave/moss-app-release/small-window";
import { type CardSet, PAIR_SCAN_FILE, ACCOUNT_SIGNED_OUT_FILE, CARD_SET_FILE, COMPUTER_FILE, type ComputerScene, IDLE_WORK_FILE, LEASE_FILE, LOCAL_FILES, LOCAL_FILES_FILE, type LocalFiles, LONG_MODELS_FILE, REPLIES_FILE, TALK_FILE, type TalkScene, TURN_FILE } from "./render-marker";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The hosted Mac's visible-window run. Keep its usual capture first, then ask macOS for its own
 * full-screen transition. No debugging port on a visible window. */
export async function nativeDay(win: BrowserWindow, home: string): Promise<void> {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") return;
  if (process.env.MOSS_EDITOR_PICTURES === "1") {
    const { pictureEditors } = await import("./editor-pictures");
    await pictureEditors(win, home, renderTheme).catch(e => writeFileSync(join(home, "editor-failure"), String(e).slice(0, 400)));
    return;
  }
  if (process.platform !== "darwin") return;
  const mark = (name: string) => join(home, "native-" + name);
  const telemetry = process.env.MOSS_TELEMETRY_PICTURE;
  if (telemetry === "light" || telemetry === "dark") {
    if (!await until(() => win.webContents.executeJavaScript("Boolean(window.__mossTest && !document.querySelector('.start-page') && document.querySelector('[data-bot-row]'))").catch(() => false), 30_000)) return;
    win.setBounds({ x: 0, y: 33, width: 1512, height: 949 });
    await win.webContents.executeJavaScript('window.__mossTest.go({ page: "settings", section: "telemetry", strip: false })');
    if (!await until(async () => nativeTheme.shouldUseDarkColors === (telemetry === "dark") && await win.webContents.executeJavaScript(`(() => {
      const controls = document.querySelectorAll('[data-item^="telemetry."] [role=switch]');
      const preview = document.querySelector('[data-item="telemetry.preview"]')?.getBoundingClientRect();
      return controls.length === 4 && [...controls].every(c => c.disabled && c.getAttribute("aria-checked") === "false")
        && preview && preview.width > 0 && preview.bottom <= innerHeight && devicePixelRatio === 2;
    })()`), 20_000)) return;
    await win.webContents.capturePage();
    writeFileSync(mark("telemetry"), JSON.stringify(win.getBounds()));
    return;
  }
  const picture = process.env.MOSS_PROVIDER_PICTURE;
  if (picture === "light" || picture === "dark") {
    const long = process.env.MOSS_PROVIDER_LONG === "1";
    if (!await until(() => win.webContents.executeJavaScript("Boolean(window.__mossTest && !document.querySelector('.start-page') && document.querySelector('[data-bot-row]'))").catch(() => false), 30_000)) return;
    win.setBounds({ x: 0, y: 33, width: 1512, height: 949 });
    await win.webContents.executeJavaScript('window.__mossTest.go({ bot: "luna", panel: false })');
    if (!await until(async () => nativeTheme.shouldUseDarkColors === (picture === "dark") && await win.webContents.executeJavaScript(`(() => {
      const b = document.querySelector('${long ? ".error-card__words" : "[data-shorten]"}'), r = b?.getBoundingClientRect();
      return !document.querySelector('.start-page') && r && r.width > 0 && b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        && document.querySelectorAll(".error-card").length === 1 && document.querySelector(".error-card").getBoundingClientRect().width === 340
        && document.querySelectorAll(".error-card [role=alert]").length === 1
        && document.body.innerText.includes("${long ? "monthly spending limit" : "Nothing was lost"}") && !document.body.innerText.includes("tool_result") && devicePixelRatio === 2;
    })()`), 20_000)) return;
    await win.webContents.executeJavaScript("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    await win.webContents.capturePage();
    writeFileSync(mark("words"), JSON.stringify(win.getBounds()));
    return;
  }
  if (!await until(() => existsSync(mark("start")), 120_000)) return;
  const entered = new Promise<void>(resolve => win.once("enter-full-screen", () => resolve()));
  win.setFullScreen(true);
  await entered;
  for (const [name, scale] of [["full", 1], ["large", 1.5]] as const) {
    win.webContents.setZoomFactor(scale);
    // setZoomFactor returns before the renderer reflows. A snapshot of the old frame would
    // also fit, and the two pictures would show the same text size.
    const [width, height] = win.getContentSize();
    const fits = await until(async () => win.isFullScreen() && await win.webContents.executeJavaScript(`(() => {
      if (Math.abs(innerWidth * ${scale} - ${width}) > 2 || Math.abs(innerHeight * ${scale} - ${height}) > 2) return false;
      const fits = sel => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; };
      return document.documentElement.scrollWidth <= innerWidth + 1 && ['[data-bot-row]', '[data-composer] textarea', '[data-talk]', '[data-find-open]', '.bell > button'].every(fits);
    })()`), 10_000);
    await win.webContents.executeJavaScript("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    await win.webContents.capturePage();
    writeFileSync(mark(name), fits ? "fits" : "overflow");
    if (!await until(() => existsSync(mark(name + "-taken")), 30_000)) return;
  }
}

async function until(what: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await what()) return true;
    await sleep(100);
  }
  return false;
}

/** How many wait behind the bell, as its button says it. */
const BEHIND_BELL = `Number(/, (\\d+) new/.exec(document.querySelector(".bell > button")?.getAttribute("aria-label") ?? "")?.[1] ?? 0)`;
/** Opens the bell and its first line, as a person does, and says which card its line shows once that card is painted (none in time: null). */
const FROM_BELL = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (what) => { for (let i = 0; i < 100; i++) { const v = what(); if (v) return v; await sleep(100); } return null; };
  document.querySelector(".bell > button").click();
  const line = await wait(() => document.querySelector(".bell .notification__line"));
  if (!line) return null;
  line.click();
  const card = await wait(() => document.querySelector(".bell [data-card][data-card-painted] iframe[data-card-frame]"));
  document.querySelector(".bell > button").click();
  return card && { says: line.getAttribute("aria-label"), place: card.closest("[data-card]").getAttribute("data-card-place") };
})()`;

/** What the page drew, read from its own DOM (names and counts only). */
const PROBE = `(() => {
  const q = (s) => document.querySelectorAll(s);
  return {
    origin: location.origin,
    node: typeof require !== "undefined" || typeof process !== "undefined",
    bridge: typeof window.moss,
    columns: [...q("[data-col]")].map((e) => e.getAttribute("data-col")),
    rows: q("[data-bot-row]").length,
    faces: q("canvas[data-face]").length,
    moods: [...q("[data-mood-words]")].map((e) => e.textContent),
    bubbles: q("[data-bubble]").length,
    attachments: q("[data-attachment]").length,
    cards: [...q("[data-card]")].map((e) => e.getAttribute("data-card-place")),
    cardFrames: q("iframe[data-card-frame]").length,
    composer: (q("[data-composer] textarea")[0] || {}).placeholder || null,
    panel: q(".side [data-routine]").length,
    picture: q("[data-picture] .screen__view > img").length,
    pictureLogo: q("[data-picture] .cl-use-screen__foot > img").length,
    scripts: q("script").length,
  };
})()`;

export async function runSmoke(o: { win: BrowserWindow; engine: MossEngine; file: string; log: (l: string) => void; logLines: string[]; connection: EngineConnection }): Promise<void> {
  const { win, engine } = o;
  const drew = await until(async () => {
    const v = engine.view();
    if (v.connection.kind !== "connected" || v.bots.length === 0) return false;
    const n = await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number;
    return n > 0;
  }, 30_000);
  // Open a bot and its side panel, as a person would: the three columns.
  await win.webContents.executeJavaScript(`window.__mossTest && window.__mossTest.go({ bot: ${JSON.stringify(process.env.MOSS_TEST_BOT ?? "")}, panel: true })`).catch(() => undefined);
  await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bubble]").length`).catch(() => 0) as number) > 0, 10_000);
  // The router's placements come after the presence report: wait until every card placed in this window is drawn with its
  // frame (a slow runner draws them a beat after the conversation).
  // Every card MOSS knows is placed (one placed early must not end the wait while another's placement is on its way), and
  // the window draws as many as are placed here, the same for two looks in a row. On a Mac another bot's card waits behind the bell, which says how many.
  // The test may say how many cards its fixture places here (MOSS_TEST_CARDS): the wait holds for that many.
  const want = Number.parseInt(process.env.MOSS_TEST_CARDS ?? "1", 10) || 1;
  let last = -1;
  await until(async () => {
    const placed = engine.view().cards.length;
    if (placed < want) return false;
    const drawn = await win.webContents.executeJavaScript(`document.querySelectorAll("iframe[data-card-frame]").length + ${BEHIND_BELL}`).catch(() => -1) as number;
    const settled = placed > 0 && drawn === placed && engine.unplacedCards() === 0 && placed === last;
    last = drawn === placed && engine.unplacedCards() === 0 ? placed : -1;
    return settled;
  }, 15_000);
  await sleep(800);
  const probe = async (): Promise<Record<string, unknown>> => await win.webContents.executeJavaScript(PROBE).catch((err: unknown) => ({ error: String(err) })) as Record<string, unknown>;
  const facts = await probe();
  const behindBell = await win.webContents.executeJavaScript(BEHIND_BELL).catch(() => -1) as number;
  const fromBell = behindBell > 0 ? await win.webContents.executeJavaScript(FROM_BELL).catch((err: unknown) => String(err)) as unknown : null;
  // The strip shows one thing at a time: its routines after its picture. And a bot no card waits for has its message box.
  const go = async (to: Record<string, unknown>): Promise<Record<string, unknown>> => { await win.webContents.executeJavaScript(`window.__mossTest && window.__mossTest.go(${JSON.stringify(to)})`).catch(() => undefined); await sleep(1_500); return probe(); };
  const routines = await go({ bot: process.env.MOSS_TEST_BOT ?? "", panel: true, side: "routines" });
  const free = process.env.MOSS_TEST_FREE_BOT === undefined ? {} : await go({ bot: process.env.MOSS_TEST_FREE_BOT, panel: false });
  const state = o.connection.state;
  const out = {
    ok: drew, ...facts, behindBell, fromBell, panel: routines.panel, freeComposer: free.composer ?? null,
    hello: state.kind === "connected" ? { surface: state.hello.surface ?? null, mountPoints: state.hello.mount?.points ?? null, release: state.hello.release ?? null } : { state: state.kind },
    view: engine.view(),
    placements: engine.placementsNow(),
    visibleWindows: win.isVisible() ? 1 : 0,
    name: app.getName(),
    log: o.logLines.slice(-80),
  };
  writeFileSync(o.file, JSON.stringify(out, null, 2));
  app.exit(0);
}

/** The pairing scenes' checks, after the real press that starts the pairing: the page's one line and the card's frame, then (`line`) the pairing block in view
 *  or (otherwise) the card at the top of the window. */
const PAIR_WAIT = (line: boolean): string => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 80 && !document.querySelector("[data-pair-checking]"); i++) await sleep(100);
  if (!document.querySelector("[data-pair-checking]")) throw new Error("no line for the card on the Devices page");
  for (let i = 0; i < 80 && !document.querySelector("iframe[data-card-frame]"); i++) await sleep(100);
  if (!document.querySelector("iframe[data-card-frame]")) throw new Error("the card's frame is not in the window");
  await sleep(1500);
  ${line ? `document.querySelector("[data-pairing]").scrollIntoView({ block: "center" });` : `document.querySelector("iframe[data-card-frame]").scrollIntoView({ block: "start" });`}
  await sleep(300);
})()`;
/** The person's own card stands in the open dialog, which is not hidden, or the render fails. */
const OWN_CARD = (layer: string): string => `(async () => {
  for (let i = 0; i < 100 && !document.querySelector("${layer} [data-dialog-cards] iframe[data-card-frame]"); i++) await new Promise((r) => setTimeout(r, 100));
  const l = document.querySelector("${layer}");
  if (!l || l.hidden) throw new Error("the dialog stepped aside for the person's own card");
  if (!l.querySelector("[data-dialog-cards] iframe[data-card-frame]")) throw new Error("the card is not in the dialog");
  await new Promise((r) => setTimeout(r, 1500));
})()`;
/** Types a code into the Join field (the page's own input event). */
const PAIR_CODE = (code: string): string => `(async () => { await new Promise((r) => setTimeout(r, 600)); const i = document.querySelector("[data-pair-code]"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${JSON.stringify(code)}); i.dispatchEvent(new Event("input", { bubbles: true })); await new Promise((r) => setTimeout(r, 200)); })()`;
/** Settings once a device is paired: the page says so and the list holds the device. */
const PAIR_DONE = `(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  document.querySelector("[data-pairing]").scrollIntoView({ block: "center" });
  await new Promise((r) => setTimeout(r, 300));
})()`;

/** A bot's panel is Settings' own frame and fills the window as Settings does, under the top bar; and `inside(name, el)`: an element lies within the panel's box, or the render fails. */
const PANEL_BOX = `
  const layer = p.parentElement, cs = getComputedStyle(layer);
  const roomW = layer.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const roomH = layer.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const box = p.getBoundingClientRect();
  const wantW = roomW, wantH = roomH;
  if (Math.abs(box.width - wantW) > 1 || Math.abs(box.height - wantH) > 1) throw new Error("the panel is " + Math.round(box.width) + " by " + Math.round(box.height) + " px, not Settings' " + Math.round(wantW) + " by " + Math.round(wantH));
  if (!p.querySelector(".cl-settings__back") || !p.querySelector(".ma2-bot-panel__who canvas, .ma2-bot-panel__who svg")) throw new Error("the way back or the bot's face is not over the list");
  if (!p.classList.contains("cl-settings") || !p.querySelector(".cl-settings__nav [role=tablist].cl-settings__sections")) throw new Error("the panel is not drawn in Settings' frame and list of tabs");
  const inside = (name, el) => {
    if (!el) throw new Error("no " + name);
    const r = el.getBoundingClientRect();
    if (r.left < box.left - 1 || r.right > box.right + 1) throw new Error(name + " lies past the panel's edge (" + Math.round(r.left) + " to " + Math.round(r.right) + " px; the panel " + Math.round(box.left) + " to " + Math.round(box.right) + " px)");
  };
  const open = p.querySelector("[role=tab][aria-selected=true]");
`;

/** A plain open of a bot's panel: on its Model tab, the first one (never the tab last used), its controls inside the panel. The bot's face and its
 *  name are no tab of it: they are a page of their own (LOOK_CHECK). */
const PANEL_CHECK = `(async () => {
  await new Promise((r) => setTimeout(r, 600));
  const p = document.querySelector("[data-bot-panel]");
  if (!p) throw new Error("no bot panel");
  ${PANEL_BOX}
  if (!open || open.getAttribute("data-section") !== "model") throw new Error("a plain open is on " + (open ? open.getAttribute("data-section") : "no tab") + ", not the Model tab");
  if (p.querySelector("[role=tab][data-section=face], [role=radiogroup][aria-label=Shape]")) throw new Error("the panel still has the bot's look, which is a page of its own");
  inside("the model's menu", p.querySelector("[data-model-picker]"));
  inside("the effort's menu", p.querySelector("[data-effort-picker]"));
})()`;

/** A bot's look and its name, opened by the name over its conversation: the bot drawn over its name, every trait with the bot's one choice, all of it inside
 *  the page's box and the box inside the window. */
const LOOK_CHECK = `(async () => {
  const until = async (s) => { for (let i = 0; i < 100; i++) { const e = document.querySelector(s); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + s); };
  (await until(".conversation__capsule")).click();
  const p = await until("[data-bot-look]");
  await until("[data-bot-look] [role=radiogroup][aria-label=Shape]");
  await new Promise((r) => setTimeout(r, 600));
  const box = p.getBoundingClientRect();
  if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) throw new Error("the look's page is not inside the window");
  const inside = (name, el) => {
    if (!el) throw new Error("no " + name);
    const r = el.getBoundingClientRect();
    if (r.left < box.left - 1 || r.right > box.right + 1) throw new Error(name + " lies past the page's edge (" + Math.round(r.left) + " to " + Math.round(r.right) + " px; the page " + Math.round(box.left) + " to " + Math.round(box.right) + " px)");
  };
  if (!p.querySelector(".bot-look__page > canvas[data-face], .bot-look__page > * canvas[data-face]")) throw new Error("the bot is not drawn on its look's page");
  if (!p.querySelector(".bot-look__name")?.value) throw new Error("the bot's name is not in its field");
  inside("the name", p.querySelector(".bot-look__name"));
  inside("Done", p.querySelector("button[aria-label=Done]"));
  inside("the colours", p.querySelector("[data-color]"));
  for (const g of ["Shape", "Colour", "Eyes", "Temper"]) { const on = p.querySelectorAll("[role=radiogroup][aria-label=" + g + "] [aria-checked=true]").length; if (on !== 1) throw new Error(g + " has " + on + " options selected, not the bot's one"); }
  if ((p.textContent || "").includes("From the name")) throw new Error("the look's page still offers From the name");
})()`;

/** A plugin's tab (MOSS Voice's, the fake engine's one plugin with settings for a bot): under the thin line below MOSS's own tabs, its
 *  rows in one label style, every switch at its row's right edge, every control inside the panel. */
const PLUGIN_TAB_CHECK = `(async () => {
  await new Promise((r) => setTimeout(r, 600));
  const p = document.querySelector("[data-bot-panel]");
  if (!p) throw new Error("no bot panel");
  ${PANEL_BOX}
  if (!open || open.getAttribute("data-section") !== "plugin:moss/voice") throw new Error("the panel is not on MOSS Voice's tab");
  const line = [...p.querySelectorAll("[role=tablist] > li")].filter((li) => li.hasAttribute("data-group-end")).map((li) => li.querySelector("[role=tab]").getAttribute("data-section"));
  if (line.join() !== "archive") throw new Error("the thin line is under " + (line.join() || "no tab") + ", not under Archive and delete");
  if (!p.querySelector("[data-plugin-settings='moss/voice'] [data-bot-setting]")) throw new Error("no MOSS Voice rows on its tab");
  const fonts = new Set([...p.querySelectorAll(".ma2-row__label")].map((e) => { const c = getComputedStyle(e); return c.fontSize + " " + c.fontWeight + " " + c.color; }));
  if (fonts.size !== 1) throw new Error("row labels in " + fonts.size + " styles: " + [...fonts].join(" | "));
  for (const sw of p.querySelectorAll(".ma2-switch")) { const row = sw.closest(".ma2-row"); if (!row) throw new Error("a switch outside a row"); const a = sw.getBoundingClientRect(), b = row.getBoundingClientRect(); if (Math.abs(a.right - b.right) > 2) throw new Error("a switch not at its row's right (" + Math.round(b.right - a.right) + "px)"); }
  for (const c of p.querySelectorAll("[data-plugin-settings] select, [data-plugin-settings] .ma2-switch")) inside("a MOSS Voice control", c);
})()`;

/** The long-model scene's check, on the Model tab: the menus inside the panel's box (Settings' size), "Runs on" on one line; any miss
 *  throws, and the render fails. */
const LONG_MODEL_CHECK = `(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const p = document.querySelector("[data-bot-panel]");
  if (!p) throw new Error("no bot panel");
  ${PANEL_BOX}
  if (!open || open.getAttribute("data-section") !== "model") throw new Error("the panel is not on its Model tab");
  const model = p.querySelector("[data-model-picker]");
  if (!model) throw new Error("no Runs on menu");
  if (![...model.options].some((o) => (o.textContent || "").length >= 130)) throw new Error("the model list holds no title of about 140 characters");
  inside("the Runs on menu", model);
  inside("the Speed menu", p.querySelector("[data-speed-picker]"));
  inside("the Effort menu", p.querySelector("[data-effort-picker]"));
  const label = p.querySelector("[data-settings=model] .ma2-row__label");
  if (!label) throw new Error("no Runs on label");
  const range = document.createRange();
  range.selectNodeContents(label);
  const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  if (lines !== 1) throw new Error("Runs on is drawn on " + lines + " lines");
})()`;

/** Waits for this element, and a beat for the picture in it. */
const NEED = (selector: string): string => `(async () => { for (let i = 0; i < 100; i++) { if (document.querySelector(${JSON.stringify(selector)})) { await new Promise((r) => setTimeout(r, 300)); return; } await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + ${JSON.stringify(selector)}); })()`;

/** Juniper's thinking bubble closes round the screen: one rim, and only with a picture; the line on top, the picture under it to the foot, and all of it is the button. */
const IN_BUBBLE = (computer: ComputerScene): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), picture = ${computer !== "waiting"};
  for (let i = 0; i < 100 && !document.querySelector(picture ? ".cl-use-bubble__view img" : "[data-computer-card]"); i++) await wait(100);
  await wait(900);
  const line = document.querySelector("[data-status-line]"), card = line && line.querySelector("[data-computer-card]");
  if (!card) throw new Error("no computer in the thinking bubble");
  const box = (e) => e.getBoundingClientRect(), words = line.querySelector(".bubble"), rim = getComputedStyle(line, "::after"), rimmed = rim.content !== "none" && parseFloat(rim.borderTopWidth) > 0;
  if (!words || !words.textContent.trim()) throw new Error("no words on the line");
  if (rimmed !== picture) throw new Error("the rim is " + rim.borderTopWidth + (picture ? " with a picture" : " without one"));
  if (/Studio/.test(words.textContent) !== ${computer === "held" || computer === "other"}) throw new Error("the line says " + words.textContent);
  const all = box(line), on = box(card);
  if (Math.abs(all.width - on.width) > 1 || Math.abs(all.height - on.height) > 1) throw new Error("not all of it can be pressed");
  for (let n = line.nextElementSibling; n; n = n.nextElementSibling) if (box(n).height > 0) throw new Error("it isn't the last thing in the chat");
  if (!picture) return;
  const view = box(line.querySelector(".cl-use-bubble__view")), logo = box(line.querySelector(".cl-use-bubble__logo")), said = box(words);
  if (Math.abs(said.top - all.top) > 1 || Math.abs(view.top - said.bottom) > 1 || Math.abs(view.bottom - all.bottom) > 1 || Math.abs(view.width - all.width) > 1) throw new Error("the line and the screen aren't one: " + JSON.stringify({ all, said, view }));
  if (logo.right > all.right || logo.left < all.right - 48 || logo.bottom > view.top) throw new Error("the logo isn't at the line's right");
})()`;

/** How far apart two things in the chat stand: the foot of the one to the top of the other (the line over a reply that says what it answers belongs to it). */
const APART = `((a, b) => { const on = b.matches("[data-status-line]") ? b.querySelector(".bubble") ?? b : b; return Math.round((on.getBoundingClientRect().top - a.getBoundingClientRect().bottom) * 10) / 10; })`;

/** Under the person's last message: the thinking bubble, or the question, 16 below it, in one block and at the edge of two. */
const UNDER = (talk: TalkScene): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), next = () => document.querySelector(${JSON.stringify(talk === "asks-edge" ? ".messages .question" : "[data-status-line]")});
  for (let i = 0; i < 100 && !next(); i++) await wait(100);
  await wait(900);
  const last = [...document.querySelectorAll(".messages .bubble-row--user")].at(-1), b = next(), apart = ${APART}(last, b);
  const edge = last === last.parentElement.lastElementChild && !last.parentElement.contains(b);
  if (${talk === "asks-edge"} && !edge) throw new Error("the question isn't at the edge of two blocks");
  if (Math.abs(apart - 16) > 0.6) throw new Error("it stands " + apart + " under the message, not 16");
})()`;

/** Picks what the person picks before the press that ends it (or writes their own words), and keeps where everything in the chat is, picture by picture. */
const ANSWER_READY = (talk: TalkScene, calm: boolean): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 100 && !document.querySelector(".question .ask__option"); i++) await wait(100);
  await wait(600);
  if (${talk === "several"}) for (const b of [...document.querySelectorAll(".question .ask__option")].slice(0, 2)) { b.click(); await wait(100); }
  if (${talk === "own"}) {
    const t = document.querySelector("[data-composer] textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "Somewhere quiet, with a balcony.");
    t.dispatchEvent(new Event("input", { bubbles: true }));
  }
  await wait(600);
  const was = new Map(), jumps = [], way = [], began = performance.now();
  let at = performance.now(), fastest = 0, stood, away = 0;
  window.__moves = { jumps, way, get fastest() { return fastest; }, get away() { return away; } };
  const look = (now) => {
    const ms = Math.max(1, now - at);
    at = now;
    // (What a bot says moves bubble by bubble, the rest row by row.)
    for (const e of document.querySelectorAll(".messages .bubble-row--user, .messages .bubble-row--bot > *, .messages .question, .messages [data-status-line]")) {
      const top = e.getBoundingClientRect().top, before = was.get(e);
      was.set(e, top);
      if (before === undefined) continue;
      const by = Math.abs(top - before);
      if (by > 1) fastest = Math.max(fastest, by / ms);
      if (by > 1) way.push(Math.round(now - began) + " " + (e.textContent || e.className).slice(0, 14) + " " + Math.round(top));
      // (With less motion everything is in its place at once, and is not asked how it got there.)
      if (${!calm} && by > 12 && by / ms > 2.5) jumps.push((e.dataset.key ?? e.className) + ": " + Math.round(before) + " to " + Math.round(top) + " in " + Math.round(ms) + " ms");
    }
    // The reply takes the thinking bubble's place: its bubble stands on the same foot from its first picture on, where the chat is followed to its end.
    const m = document.querySelector(".messages"), line = document.querySelector("[data-status-line] > .bubble"), reply = [...document.querySelectorAll(".messages .bubble-row--bot .bubble")].find((b) => b.textContent.includes("book it that way"));
    const foot = (e) => e.getBoundingClientRect().bottom;
    if (line) stood = foot(line);
    if (${!calm} && reply && stood !== undefined && m.scrollHeight > m.clientHeight + 1) away = Math.max(away, Math.abs(foot(reply) - stood));
    window.__look = requestAnimationFrame(look);
  };
  window.__look = requestAnimationFrame(look);
})()`;

/** After the answer: the thinking bubble 16 under the person's word, and then her message in the very same place; nothing jumped on the way. */
const ANSWERED = (talk: TalkScene): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), apart = ${APART};
  const word = () => ${talk === "own" ? `[...document.querySelectorAll(".messages .bubble-row--user")].at(-1)` : `document.querySelector(".messages .question")`};
  const line = () => document.querySelector("[data-status-line]"), reply = () => [...document.querySelectorAll(".messages .bubble-row--bot")].find((r) => r.textContent.includes("book it that way"));
  const thinks = async () => { for (let i = 0; i < 100 && !(line() && !document.querySelector(".ask__option:enabled")); i++) await wait(50); await wait(700); return line() && apart(word(), line()); };
  const bubble = await thinks();
  for (let i = 0; i < 100 && !reply(); i++) await wait(100);
  await wait(1200);
  cancelAnimationFrame(window.__look);
  const said = reply() && apart(word(), reply());
  const { jumps, way, fastest, away } = window.__moves;
  if (${talk === "own"} && !word().textContent.includes("balcony")) throw new Error("the person's own words aren't a message");
  if (!(Math.abs(bubble - 16) <= 0.6) || !(Math.abs(said - 16) <= 0.6)) throw new Error("the bubble stands " + bubble + " under it and the message " + said + ", not 16");
  if (jumps.length) throw new Error("it jumped: " + jumps.slice(0, 6).join("; ") + " | " + way.slice(0, 80).join("; "));
  if (away > 6) throw new Error("the reply came " + away + " away from the thinking bubble it takes the place of");
  return { bubble, said, fastest, away };
})()`;

export interface Scene {
  name: string;
  go: Record<string, unknown>;
  history?: "end" | "busy" | "answer";
  /** Page script run once the scene has loaded (a press on Edit, a folder opened), then a beat for it to draw. */
  run?: string;
  /** A real press (the window's own input events, as a person's click) on this element once `run` has run, then `after` runs: a page that only a person's own press may act on. */
  press?: string;
  after?: string;
  /** A person's press on this element inside the connector's page that stands in the conversation, and what the page says after it. */
  inPage?: { press: string; says: string };
  /** The rows the press opens, each with a face and a name: every frame the window paints is looked at, and the first that has a row has its face. */
  opens?: { row: string; name: string };
  /** Another screen's bright picture fills the page: the window's own ground is looked for in its top bar alone. */
  bright?: true;
  /** Pressed first, when it is there (a pairing the last scene left is cancelled or closed). */
  clear?: string;
  /** The engine answers `account.status` signed out for this scene (the fake engine reads the marker file in the render folder). */
  account?: "signed-out";
  /** Who runs the bots for this scene (the fake engine's `main.get` reads the marker file in the render folder):
   *  `running`: another computer runs them; `paused`: it can't be reached. With the question mark open in `paused`. */
  lease?: "running" | "paused";
  /** Juniper uses a computer in this scene (the marker file, as `lease`'s). */
  computer?: ComputerScene;
  /** Juniper's conversation is this one while the scene is drawn (`TALK_FILE`). */
  talk?: TalkScene;
  /** Frames of what the press (or `run`'s own) starts are kept side by side beside the scene's picture, as its film. */
  film?: true;
  /** Where the local model's files stand in this scene's Settings (the render script has the fake engine follow the marker). */
  localFiles?: LocalFiles;
  /** The engine's `models.list` names Juniper's model with a title of about 140 characters, with a fast mode (the marker file, as `account`'s). */
  models?: "long";
  /** Cobalt's conversation holds replies, reactions, a corrected message and one the bot took back while this scene is drawn (`REPLIES_FILE`). */
  replies?: true | "report";
  /** The waiting cards this scene draws (the render script has the fake engine raise and resolve cards to match): Cobalt's third beside the two, or Juniper's with one long one. Default: the two. */
  cards?: Exclude<CardSet, "default">;
  /** Those cards come once the scene's page is open, not before. */
  cardsLater?: true;
  /** Page script run in the showing card's own page (its "More options" opened), before the picture. */
  card?: string;
  /** A refusal line under this card, as main sends one when a press is refused. */
  said?: { card: string; words: string };
  /** A line is drawn under the top bar and the picture of the bar is read: nothing of it may show through (see BAR_PROBE). */
  barProbe?: boolean;
  /** The pointer rests on this handle (real input from main) and drags it 48 px; the picture is taken mid-drag, then the drag ends and
   *  a double click puts the default back (see POINTER). Skipped, with a line in the log, where the handle is not drawn (narrow). */
  pointer?: "panel";
  /** The pointer rests on this element (real input from main) while the picture is taken. */
  hover?: string;
  /** The person's own display choices as the page hears them (`prefers-contrast`, `forced-colors`). */
  media?: Record<string, string>;
  /** Everything drawn this much larger, as a person's larger text makes it. */
  zoom?: number;
}

type Box = { x: number; y: number; w: number; h: number };
type RowAt = { face: Box; name: Box };

/** Where the rows that stand whole in the window have their face and their name, in pixels of the page. */
const ROWS_AT = (o: { row: string; name: string }): string => `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.floor(r.width), h: Math.floor(r.height) }; };
  const end = document.querySelector(${JSON.stringify(o.row)}).parentElement.getBoundingClientRect().bottom;
  return [...document.querySelectorAll(${JSON.stringify(o.row)})].filter((r) => r.getBoundingClientRect().bottom < end)
    .map((r) => ({ face: box(r.querySelector("canvas[data-face]")), name: box(r.querySelector(${JSON.stringify(o.name)})) }));
})()`;

/** The first painted frame in which every row's name stands as it does in the picture, and how many of the rows have a face there. */
function firstWithRows(frames: readonly NativeImage[], last: NativeImage, rows: readonly RowAt[]): { at: number; rows: number; faces: number } {
  if (rows.length === 0) return { at: -1, rows: 0, faces: 0 };
  const width = last.getSize().width;
  const end = last.toBitmap();
  const far = (a: Buffer, i: number, b: Buffer, j: number): boolean => Math.max(Math.abs(a[i]! - b[j]!), Math.abs(a[i + 1]! - b[j + 1]!), Math.abs(a[i + 2]! - b[j + 2]!)) > 40;
  const share = (b: Box, of: (i: number) => boolean): number => {
    let n = 0;
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (of((y * width + x) * 4)) n++;
    return n / (b.w * b.h);
  };
  const ground = (b: Box): number => ((b.y + Math.floor(b.h / 2)) * width + b.x - 2) * 4;
  // A picture taken before the list was painted has no names in their places: nothing to hold a frame to yet.
  if (!rows.every((r) => share(r.name, (i) => far(end, i, end, ground(r.name))) > 0.02)) return { at: -1, rows: 0, faces: 0 };
  for (const [at, frame] of frames.entries()) {
    if (frame.getSize().width !== width) continue;
    const now = frame.toBitmap();
    if (!rows.every((r) => share(r.name, (i) => far(now, i, end, i)) < 0.02)) continue;
    // A face is a body that stands off the row's own ground, just left of it.
    const faces = rows.filter((r) => share(r.face, (i) => far(now, i, now, ground(r.face))) > 0.15);
    return { at, rows: rows.length, faces: faces.length };
  }
  return { at: -1, rows: 0, faces: 0 };
}

/** The scenes for the owner's renders (the brief's list). */
/** Once the layout has settled, the first open question card is scrolled to the middle of the conversation and asserted to lie inside the viewport (light and
 *  dark then show the same place); a card that is not there or not in view throws, and the render fails. */
const SHOW_OPEN_QUESTION = `(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const card = document.querySelector('.messages .ask:not([data-over]):not([data-ended])');
  if (!card) throw new Error('no open question card in the conversation');
  if (![...card.querySelectorAll('.ask__option')].some((b) => !b.disabled)) throw new Error('the open question has no choice to press');
  card.scrollIntoView({ block: 'center' });
  await new Promise((r) => setTimeout(r, 600));
  const box = card.getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight || box.height === 0) throw new Error('the open question card is not inside the viewport: ' + JSON.stringify({ top: box.top, bottom: box.bottom, height: window.innerHeight }));
})()`;

/** Compare actual frames, so a still canvas carrying the right mood label cannot pass. */
function turnMotion(name: string, mood: "thinking" | "working" | "asking"): string {
  return `(async () => {
    const line = document.querySelector(".messages [data-status-line]");
    const faces = [".conversation__head", ...("${mood}" === "asking" ? [".messages [data-status-line]"] : [])].map((where) => {
      const c = document.querySelector(where + ' canvas[data-face="${name}"][data-mood="${mood}"]');
      if (!c) throw new Error("Missing ${mood} face at " + where);
      const b = c.getBoundingClientRect();
      if (!b.width || b.top < 0 || b.bottom > innerHeight) throw new Error("Face outside the window at " + where);
      return c;
    });
    if (!line?.querySelector(".visually-hidden[role=status]")?.textContent || line.children.length !== 2)
      throw new Error("Expected one line and its spoken status");
    if (line.querySelector("[data-moss-icon]")) throw new Error("A bot's turn shows no tool");
    const first = faces.map((c) => c.toDataURL());
    const moved = faces.map(() => false);
    for (let frame = 0; frame < 5; frame++) {
      await new Promise((resolve) => setTimeout(resolve, 130));
      faces.forEach((c, i) => { if (c.toDataURL() !== first[i]) moved[i] = true; });
    }
    if (!moved.every(Boolean)) throw new Error("A ${mood} indicator stood still: " + JSON.stringify({
      moved, connected: faces.map(c => c.isConnected), paused: document.documentElement.hasAttribute("data-moss-paused"),
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, visibility: document.visibilityState
    }));
    // The step stands on one line inside its bubble.
    if ("${mood}" !== "asking") {
      const words = line.querySelector("[data-step]");
      for (let i = 0; i < 40 && !line.querySelector("[role=status]").textContent.startsWith(words?.textContent || "-"); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      if (!words?.textContent || words.getClientRects().length !== 1) throw new Error("No step on one line: " + words?.textContent);
    }
  })()`;
}

/** The README's conversation has the open question and turn bubble in view. */
const README_CONVERSATION = `(async () => {
  await new Promise((r) => setTimeout(r, 1200));
  const inView = (e) => { const b = e.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom <= window.innerHeight; };
  const card = document.querySelector(".messages .ask:not([data-over]):not([data-ended])");
  const line = document.querySelector("[data-status-line]");
  if (!card) throw new Error("no open question card in Maple's conversation");
  if (!line) throw new Error("no status line in Maple's conversation");
  if (!inView(card) || !inView(line)) throw new Error("the card or the status line is not in view");
})()`;
/** The README's picture of MOSS's window: the bots, and the conversation with the one the app comes with, up to the plan it sent; and the Mac's window buttons
 *  where the system draws them (an offscreen window has none; the gallery's frames draw the same three). */
const README_CHAT = `(async () => {
  const there = () => !document.getElementById("moss-start") && document.body.innerText.includes("Trip plan") && document.body.innerText.includes("9:35");
  for (let i = 0; i < 120 && !there(); i++) await new Promise((r) => setTimeout(r, 250));
  if (!there()) throw new Error("no trip plan in MOSS's conversation");
  const row = document.createElement("div");
  row.id = "readme-window-buttons";
  row.style.cssText = "position:fixed;z-index:99999;left:15px;top:15px;display:flex;gap:10px;pointer-events:none";
  for (const c of ["#ff5f57", "#febc2e", "#28c840"]) { const b = document.createElement("span"); b.style.cssText = "width:13px;height:13px;border-radius:50%;box-shadow:inset 0 0 0 .5px rgb(0 0 0 / .18);background:" + c; row.append(b); }
  document.getElementById(row.id)?.remove();
  document.body.append(row);
  await new Promise((r) => setTimeout(r, 1200));
})()`;
/** The README's approval: Juniper's card drawn in her conversation, its sealed frame there. */
const README_APPROVAL = `(async () => {
  for (let i = 0; i < 40 && !document.querySelector("iframe[data-card-frame]"); i++) await new Promise((r) => setTimeout(r, 250));
  if (!document.querySelector("iframe[data-card-frame]")) throw new Error("no card frame in Juniper's conversation");
  await new Promise((r) => setTimeout(r, 1200));
})()`;

/** The strip's layer rules, read off the drawn window (it throws, and the render fails, when one breaks): its height is its cards'
 *  up to the column above the composer and never covers the composer; each card's frame can be brought wholly inside the strip's
 *  visible box (so its buttons are reachable: a strip that scrolls inside itself shows the frame's foot at its end); and its
 *  bottom edge is a rule in the line token with a short fade under it. */
const STRIP_CHECK = `(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const strip = document.querySelector(".strip");
  if (!strip) throw new Error("no strip");
  const col = strip.parentElement.getBoundingClientRect();
  const box = strip.getBoundingClientRect();
  const composer = document.querySelector("[data-composer]");
  if (composer && box.bottom > composer.getBoundingClientRect().top + 1) throw new Error("the strip (" + box.bottom + ") covers the composer (" + composer.getBoundingClientRect().top + ")");
  const frames = [...strip.querySelectorAll("iframe[data-card-frame]")];
  if (frames.length === 0) throw new Error("the strip holds no card frame");
  strip.scrollTop = 0;
  for (const f of frames) {
    f.scrollIntoView({ block: "end" });
    const r = f.getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    if (r.bottom > s.bottom + 1) throw new Error("a card's foot (" + r.bottom + ") is below the strip's visible box (" + s.bottom + ") even scrolled to it");
  }
  strip.scrollTop = 0;
  const list = document.querySelector(".messages");
  if (list && list.getBoundingClientRect().top < box.bottom - 1) throw new Error("the strip covers the conversation under it: its bottom is " + box.bottom + ", the list starts at " + list.getBoundingClientRect().top);
  const cs = getComputedStyle(strip);
  const probe = document.createElement("i");
  probe.style.cssText = "position:absolute;visibility:hidden;border-bottom:1px solid var(--line)";
  document.body.append(probe);
  const rule = getComputedStyle(probe).borderBottomColor;
  probe.remove();
  if (cs.borderBottomWidth !== "1px" || cs.borderBottomColor !== rule) throw new Error("the strip's edge is not a 1px rule in the line token: " + cs.borderBottomWidth + " " + cs.borderBottomColor + " vs " + rule);
  if (cs.boxShadow === "none") throw new Error("the strip has no fade under its edge");
})()`;

/** Before the bar is read: a heavy line (ink, 14 px tall) is laid just under the bar, across a clear stretch of it, where nothing else of
 *  the bar is. Returns where the line is (CSS px) and where the bar's own fill is read beside it. */
const BAR_PROBE_ON = `(() => {
  const bar = [...document.querySelectorAll(".conversation__head, .page__head")].find((e) => getComputedStyle(e).position === "absolute");
  if (!bar) throw new Error("no floating bar to probe");
  const b = bar.getBoundingClientRect();
  const ink = getComputedStyle(document.body).color;
  const line = document.createElement("div");
  line.id = "__bar_probe";
  const portrait = bar.querySelector(".conversation__who");
  const x = b.left + b.width * (portrait ? 0.08 : 0.45), w = b.width * 0.25;
  line.style.cssText = "position:fixed;z-index:1;pointer-events:none;left:" + x + "px;width:" + w + "px;top:" + (b.top + 8) + "px;height:14px;background:" + ink;
  document.body.append(line);
  return { x, w, y: b.top + 8, h: 14, refY: b.top + (portrait ? 26 : 36), refH: 14 };
})()`;
const BAR_PROBE_OFF = `(() => { document.getElementById("__bar_probe")?.remove(); })()`;
/** The most a ink line under the bar may change the bar's own fill, per channel (of 255): it is only a trace, never a readable line. */
export const BAR_PROBE_TOLERANCE = 8;

/** The mean of a rectangle (CSS px) of a picture, per channel. */
export function meanOf(image: { toBitmap(): Buffer; getSize(): { width: number; height: number } }, scale: number, r: { x: number; y: number; w: number; h: number }): number[] {
  const { width, height } = image.getSize();
  const bmp = image.toBitmap();
  const x0 = Math.max(0, Math.round(r.x * scale)), x1 = Math.min(width, Math.round((r.x + r.w) * scale));
  const y0 = Math.max(0, Math.round(r.y * scale)), y1 = Math.min(height, Math.round((r.y + r.h) * scale));
  let c0 = 0, c1 = 0, c2 = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * width + x) * 4; c0 += bmp[i] ?? 0; c1 += bmp[i + 1] ?? 0; c2 += bmp[i + 2] ?? 0; n++; }
  return n === 0 ? [0, 0, 0] : [c0 / n, c1 / n, c2 / n];
}

/** The strip's fold rules, read off the drawn window (it throws, and the render fails, when one breaks): every card drawn whole has its buttons in view
 *  with the strip not scrolling; a folded card is its line (who needs you, Open and the press) with no frame in the page at all; pressing a folded
 *  card gives it its frame whole and folds the other; and when the window is too short for every card (the strip's room), only one is whole. */
/** The conversation kept in view above waiting cards (the same number as CONVERSATION_FLOOR in window/cards/CardFrame.tsx and `.messages` in window.css; layers.test.ts holds the three together). */
export const CONVERSATION_FLOOR_PX = 120;
const CONVERSATION_FLOOR = CONVERSATION_FLOOR_PX;
const expectStrip = (n: number, press = true) => `window.__expectStrip = ${n}; window.__stripPress = ${press};`;
const STRIP_FOLD_CHECK = `(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  const strip = document.querySelector(".strip");
  if (!strip) throw new Error("no strip");
  const items = () => [...strip.querySelectorAll(".strip__item")];
  const n = items().length;
  if (window.__expectStrip !== undefined && n !== window.__expectStrip) throw new Error("the strip holds " + n + " cards, the scene expects " + window.__expectStrip);
  const folded = () => items().filter((e) => e.hasAttribute("data-folded"));
  // The strip and the composer never overlap, however tall the composer is; and with no card opened by the person the conversation keeps its floor (120 px).
  const composer = document.querySelector("[data-composer]");
  const box0 = strip.getBoundingClientRect();
  if (composer && box0.bottom > composer.getBoundingClientRect().top + 1) throw new Error("the strip (bottom " + box0.bottom + ") overlaps the composer (top " + composer.getBoundingClientRect().top + ", " + composer.getBoundingClientRect().height + " px tall)");
  if (!strip.hasAttribute("data-opened")) {
    const list0 = document.querySelector(".messages");
    if (list0 && list0.getBoundingClientRect().height < ${CONVERSATION_FLOOR} - 1) throw new Error("the waiting cards take the conversation: it shows " + list0.getBoundingClientRect().height + " px, under its floor of ${CONVERSATION_FLOOR}");
  }
  // At the real rest position (the conversation scrolled to its end, as the app leaves it) its last line stands whole in the room under the strip.
  const restLine = async () => {
  const list1 = document.querySelector(".messages");
  if (list1) {
    list1.scrollTop = list1.scrollHeight;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const lb = list1.getBoundingClientRect();
    if (lb.top < strip.getBoundingClientRect().bottom - 1) throw new Error("the conversation (top " + lb.top + ") starts under the strip (bottom " + strip.getBoundingClientRect().bottom + ")");
    let last = null;
    const walker = document.createTreeWalker(list1, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent || t.textContent.trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) if (r.height > 0 && (last === null || r.bottom >= last.bottom)) last = r;
    }
    if (!last) throw new Error("no line of the conversation is drawn at its end");
    if (last.top < lb.top - 0.5 || last.bottom > lb.bottom + 0.5) throw new Error("the conversation's last line (" + last.top + "-" + last.bottom + ") is not whole in the room under the strip (" + lb.top + "-" + lb.bottom + ")");
  }
  };
  await restLine();
  for (const e of items()) {
    if (e.hasAttribute("data-folded")) {
      if (e.querySelector("iframe")) throw new Error("a folded card still has its frame in the page");
      if (!e.querySelector(".strip__who strong") || ![...e.querySelectorAll("button")].some((b) => b.textContent === "Open")) throw new Error("a folded card lacks who needs you and Open");
      const press = e.querySelector("[data-open-card]");
      if (!press || press.textContent !== "Show what it asks") throw new Error("a folded card lacks its press");
      // The press sits on the who line right after Open, on its baseline.
      const openBtn = [...e.querySelectorAll("button")].find((b) => b.textContent === "Open").getBoundingClientRect();
      const pressBox = press.getBoundingClientRect();
      if (pressBox.left - openBtn.right > 16 || pressBox.left < openBtn.right) throw new Error("a folded card's press starts " + (pressBox.left - openBtn.right) + " px after Open's right edge (at most 16)");
      if (Math.abs((pressBox.top + pressBox.bottom) / 2 - (openBtn.top + openBtn.bottom) / 2) > 2) throw new Error("a folded card's press is not on Open's line");
          } else {
      const f = e.querySelector("iframe[data-card-frame]");
      if (!f) throw new Error("a card that is not folded draws no frame");
      const r = f.getBoundingClientRect();
      const s = strip.getBoundingClientRect();
      // Whole or folded, never cut: a drawn card's frame is inside the strip, its buttons in view.
      if (r.bottom > s.bottom + 1 || r.top < s.top - 1) throw new Error("a whole card's frame (" + r.top + "-" + r.bottom + ") is not inside the strip (" + s.top + "-" + s.bottom + "): its buttons are out of view [room " + strip.dataset.room + ", sizes " + items().map((x) => x.dataset.size).join("/") + "]");
    }
  }
  if (strip.scrollHeight > strip.clientHeight + 1 && n > 1) throw new Error("the strip scrolls (" + strip.scrollHeight + " in " + strip.clientHeight + ") [room " + strip.dataset.room + "]");
  const press = strip.querySelector("[data-open-card]");
  if (press && window.__stripPress !== false) {
    const target = press.closest(".strip__item");
    const keeper = items().find((e) => !e.hasAttribute("data-folded"));
    const wholeBefore = items().length - folded().length;
    press.click();
    await new Promise((r) => setTimeout(r, 1200));
    if (target.hasAttribute("data-folded") || !target.querySelector("iframe")) throw new Error("pressing a folded card did not give it its frame");
    // The same room holds as many whole cards as before (the cards are about as tall as each other): the opened one took a place, so another gave way, or all still fit.
    if (items().length - folded().length !== wholeBefore) throw new Error("pressing a folded card changed how many cards are whole (" + wholeBefore + " before, " + (items().length - folded().length) + " after) [room " + strip.dataset.room + ", sizes " + items().map((x) => x.dataset.size).join("/") + "]");
    if (strip.scrollHeight > strip.clientHeight + 1) throw new Error("pressing a folded card left the strip scrolling [room " + strip.dataset.room + "]");
    const back = keeper.querySelector("[data-open-card]");
    if (back) back.click();
    await new Promise((r) => setTimeout(r, 1200));
  }
  await restLine();
})()`;

/** Another bot's waiting cards on a Mac: they stand behind the bell, a line each, in no strip. The bell shows a dot; its list lies inside the window over a
 *  conversation that keeps its room; a closed line draws no card; a press opens its card whole, with its foot in reach, and only one is open at a time.
 *  `window.__expectStrip`: how many wait; `window.__stripPress` false: none is pressed; `whose`: the bot whose card is pressed last. */
const BELL_CHECK = (whose = ""): string => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (what, get) => { for (let i = 0; i < 100; i++) { const e = get(); if (e) return e; await wait(100); } throw new Error("no " + what); };
  const bell = await until("bell", () => document.querySelector(".bell > button"));
  if (document.querySelector(".strip")) throw new Error("a card stands in a strip, not behind the bell");
  await until("dot on the bell though cards wait", () => bell.querySelector("[data-new]"));
  bell.click();
  const list = await until("list behind the bell", () => document.querySelector(".bell__list"));
  const lines = () => [...list.querySelectorAll(".notification")];
  await until("line behind the bell", () => lines()[0]);
  const n = lines().length;
  if (window.__expectStrip !== undefined && n !== window.__expectStrip) throw new Error("the bell holds " + n + " cards, the scene expects " + window.__expectStrip);
  const inWindow = () => { const r = list.getBoundingClientRect(); if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) throw new Error("the bell's list (" + [r.left, r.top, r.right, r.bottom].map(Math.round).join(" ") + ") is not inside the window"); };
  inWindow();
  for (const e of lines()) {
    if (!e.querySelector(".notification__title")?.textContent?.trim() || !e.querySelector(".notification__sign")?.children.length) throw new Error("a line lacks what it asks or whose it is");
    if (e.querySelector("iframe")) throw new Error("a closed line draws its card");
  }
  const talk = document.querySelector(".messages");
  if (talk && talk.getBoundingClientRect().height < ${CONVERSATION_FLOOR} - 1) throw new Error("the waiting cards take the conversation: it shows " + talk.getBoundingClientRect().height + " px");
  if (window.__stripPress === false) return;
  const press = lines().filter((e) => !${JSON.stringify(whose)} || e.querySelector("button").getAttribute("aria-label").startsWith(${JSON.stringify(whose)} + ":")).slice(0, 2);
  if (press.length === 0) throw new Error("no line of ${whose}");
  for (const e of press) {
    e.querySelector(".notification__line").click();
    const f = await until("card under the pressed line", () => e.querySelector("[data-card-painted] iframe[data-card-frame]"));
    await wait(600);
    if (lines().filter((x) => x.hasAttribute("data-open")).length !== 1 || list.querySelectorAll("iframe").length !== 1) throw new Error("more than one line is open");
    inWindow();
    f.scrollIntoView({ block: "end" });
    await wait(100);
    const r = f.getBoundingClientRect(), s = list.getBoundingClientRect();
    if (r.height < 40 || r.bottom > s.bottom + 1) throw new Error("the card's foot (" + r.bottom + ") is out of the list's reach (" + s.bottom + ")");
  }
})()`;
/** Other bots' cards wait behind the bell. A surface without a bell uses the strip. */
const WAITING = (strip: string, whose?: string): string => `(async () => { await (document.querySelector(".bell") ? ${BELL_CHECK(whose)} : ${strip}); })()`;

/** A composer of about six lines (the textarea is stretched and holds six lines of words), as a long message typed while cards wait would make it. */
const COMPOSER_SIX = `(() => {
  const t = document.querySelector("[data-composer] textarea");
  if (!t) throw new Error("no composer");
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  set.call(t, Array.from({ length: 6 }, (_, i) => "Line " + (i + 1) + " of a long message the person is still writing").join("\\n"));
  t.dispatchEvent(new Event("input", { bubbles: true }));
  t.style.height = "132px";
})();`;

/** The long card pressed open (the scene `long-strip-open`): it is the keeper, its frame whole inside the strip with its buttons in view, the strip grown as
 *  far as the column above the composer allows before it scrolls; only a card taller than the whole column leaves the strip scrolling (said in the page's
 *  `data-strip-tall`, the card's height). */
const LONG_OPEN_CHECK = `(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  const strip = document.querySelector(".strip");
  if (!strip) throw new Error("no strip");
  const press = strip.querySelector("[data-open-card]");
  if (!press) {
    // A long card's own page shortens it (its words box scrolls, "Show everything" opens the rest), so it is no taller than a short one and fits beside Juniper's: it is whole, its buttons in view.
    const whole = strip.querySelector("[data-card=card_cobalt_long] iframe[data-card-frame], [data-card^=card_cobalt_long] iframe[data-card-frame]");
    if (!whole) throw new Error("the long card is neither folded nor drawn");
    if (whole.getBoundingClientRect().bottom > strip.getBoundingClientRect().bottom + 1) throw new Error("the long card is drawn whole but its buttons are out of the strip's view");
    document.body.dataset.stripTall = "fits";
    return;
  }
  press.click();
  await new Promise((r) => setTimeout(r, 1500));
  const f = strip.querySelector("iframe[data-card-frame]");
  if (!f) throw new Error("the opened card draws no frame");
  const r = f.getBoundingClientRect();
  const s = strip.getBoundingClientRect();
  const composer = document.querySelector("[data-composer]");
  const limit = composer ? composer.getBoundingClientRect().top - s.top : s.height;
  if (r.bottom > s.bottom + 1) {
    if (s.height < limit - 4) throw new Error("the opened card's buttons are out of view (" + r.bottom + " past " + s.bottom + ") though the strip (" + s.height + " px) could grow to " + limit);
    document.body.dataset.stripTall = String(Math.round(r.height));
  }
})()`;
/** The owner's points 3, 7 and 8, read off the drawn window (they throw, and the render fails, when one breaks). */
// 3: every dividing line (a 1 px border on one to three sides in a colour that is not the ground's, or a strip of 1 px drawn beside an element) is
// the line token or the cards' rim, which parts a card's rows. A conversation has none: its bar and its panel lie on the page without one.
const POLISH_LINES = (some: boolean): string => `(async () => {
  await new Promise((r) => setTimeout(r, 600));
  const probe = document.createElement("i");
  probe.style.cssText = "position:absolute;visibility:hidden;border-top:1px solid var(--line)";
  document.body.append(probe);
  const line = getComputedStyle(probe).borderTopColor;
  probe.style.borderTopColor = "var(--card-rim)";
  const rim = getComputedStyle(probe).borderTopColor;
  probe.remove();
  const ground = (e) => { for (let n = e; n; n = n.parentElement) { const b = getComputedStyle(n).backgroundColor; if (b !== "rgba(0, 0, 0, 0)" && b !== "transparent") return b; } return getComputedStyle(document.body).backgroundColor; };
  const name = (e) => e.tagName.toLowerCase() + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\\s+/).join(".") : "");
  const bad = [];
  let lines = 0;
  for (const e of document.querySelectorAll("*")) {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(e);
    for (const at of ["::before", "::after"]) {
      const p = getComputedStyle(e, at);
      if (p.content === "none" || p.display === "none" || (p.height !== "1px" && p.width !== "1px") || p.backgroundColor === "rgba(0, 0, 0, 0)") continue;
      lines++;
      if (p.backgroundColor !== line && p.backgroundColor !== rim) bad.push(name(e) + at + ": " + p.backgroundColor);
    }
    const sides = ["Top", "Right", "Bottom", "Left"].filter((s) => cs["border" + s + "Style"] !== "none" && cs["border" + s + "Width"] !== "0px" && cs["border" + s + "Color"] !== "rgba(0, 0, 0, 0)");
    if (sides.length === 0 || sides.length === 4) continue;
    for (const s of sides) {
      const c = cs["border" + s + "Color"], w = cs["border" + s + "Width"];
      if (c === ground(e.parentElement || e)) continue;
      lines++;
      if (w !== "1px" || c !== line) bad.push(name(e) + " " + s.toLowerCase() + ": " + w + " " + c);
    }
  }
  if (${some} && lines === 0) throw new Error("no dividing line drawn");
  if (!${some} && lines > 0) throw new Error("the conversation has " + lines + " dividing lines, and none belongs there: " + [...new Set(bad)].join("; "));
  if (bad.length > 0) throw new Error("dividing lines that are neither the line (1px " + line + ") nor a card's rim (" + rim + "): " + [...new Set(bad)].slice(0, 12).join("; "));
})()`;
// 7: every name or line the list cuts fades at its end (a mask, its overflow clipped), never an ellipsis; the search's links
// have one that is cut.
const POLISH_NAMES = `(async () => {
  await new Promise((r) => setTimeout(r, 600));
  document.querySelector("[data-find-open]").click();
  const links = async () => [...document.querySelectorAll(".finder [role=tab]")].find((b) => b.textContent === "Links");
  for (let i = 0; i < 50 && !(await links()); i++) await new Promise((r) => setTimeout(r, 100));
  (await links()).click();
  for (let i = 0; i < 100 && !document.querySelector(".finder .found__text"); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 600));
  const cut = [...document.querySelectorAll(".finder .found__name, .finder .found__text > *")].filter((e) => e.getClientRects().length > 0 && e.scrollWidth > e.clientWidth + 1);
  if (cut.length === 0) throw new Error("no name or line in the list is cut at this width");
  for (const e of cut) {
    const cs = getComputedStyle(e);
    const mask = cs.webkitMaskImage || cs.maskImage;
    if (cs.textOverflow !== "clip") throw new Error("a cut line ends in " + cs.textOverflow + ": " + e.textContent);
    if (!mask || mask === "none") throw new Error("a cut line has no fade: " + e.textContent);
  }
})()`;
// 8: the strip is as wide as the iPhone's (LIST_WIDTH), in every window; each face stands 66 points under the last.
/** Opens one routine to be edited, with its whole form in sight. */
const routineOpen = (id: string): string => `(async () => { for (let i = 0; i < 60; i++) { const row = document.querySelector('.side [data-routine="${id}"]'), b = row?.querySelector("[data-routine-edit]"); if (b) { b.click(); await new Promise((r) => setTimeout(r, 400)); row.scrollIntoView({ block: "start" }); return; } await new Promise((r) => setTimeout(r, 50)); } })()`;
/** Opens the first routine to be edited, in the strip on the right. */
const ROUTINE_EDIT = `(async () => { for (let i = 0; i < 60; i++) { const b = document.querySelector(".side [data-routine-edit]"); if (b) { b.click(); return; } await new Promise((r) => setTimeout(r, 100)); } throw new Error("no routine to edit"); })()`;
/** The strip's page takes the window. */
const FILL = `(async () => { await new Promise((r) => setTimeout(r, 400)); const b = document.querySelector('.side [aria-label="Fill the window"]'); if (!b) throw new Error("the page can't fill the window"); b.click(); await new Promise((r) => setTimeout(r, 500)); })()`;
const POLISH_WIDTH = `(async () => {
  await new Promise((r) => setTimeout(r, 300));
  const w = Math.round(document.querySelector(".list").getBoundingClientRect().width);
  if (w !== 76) throw new Error("the strip is " + w + " px wide, not 76 px");
  const tops = [...document.querySelectorAll("[data-bot-place]")].map((e) => e.getBoundingClientRect().top);
  if (tops.length < 2 || tops.some((t, i) => i > 0 && Math.abs(t - tops[i - 1] - 66) > 0.5)) throw new Error("the faces stand at " + tops.join(", "));
})()`;

/** The handle under the pointer, for main's input events: its middle column, and a height 40% down the window. Null when not drawn. */
const HANDLE_AT = (which: string) => `(() => {
  const h = document.querySelector('[data-divider="${which}"]');
  if (!h || h.getClientRects().length === 0 || getComputedStyle(h).display === "none") return null;
  const r = h.getBoundingClientRect();
  const col = document.querySelector("[data-col=${which}]");
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.4), width: Math.round(col.getBoundingClientRect().width) };
})()`;
/** Mid-drag: the circle is drawn, its centre at the pointer's height, and the column has followed the pointer. */
const HANDLE_CHECK = (which: string, y: number, from: number, by: number) => `(() => {
  const h = document.querySelector('[data-divider="${which}"]');
  const knob = h && h.querySelector(".cl-divider__knob");
  if (!knob || getComputedStyle(knob).display === "none") throw new Error("no circle on the ${which} handle under the pointer");
  const k = knob.getBoundingClientRect();
  if (Math.abs(k.top + k.height / 2 - ${y}) > 2) throw new Error("the circle's centre is at " + (k.top + k.height / 2) + ", the pointer at ${y}");
  if (knob.querySelectorAll("svg").length !== 2) throw new Error("the circle holds " + knob.querySelectorAll("svg").length + " chevrons, not two");
  const col = document.querySelector("[data-col=${which}]");
  const w = Math.round(col.getBoundingClientRect().width);
  if (Math.abs(w - ${from + by}) > 1) throw new Error("dragging the ${which} handle ${by} px made the column " + w + " px, not ${from + by}");
})()`;

// Inspect the same list controller and rows as Code. Return to the top for the picture.
const MENU_LIST_CHECK = `(async () => {
  const list = document.querySelector("#running");
  const row = list.querySelector('[data-state="Needs you"]');
  const title = row.querySelector("span");
  const state = row.querySelector("em");
  if (title.scrollWidth <= title.clientWidth || getComputedStyle(title).maskImage === "none") throw new Error("The long title needs a fade");
  if (state.getBoundingClientRect().left - title.getBoundingClientRect().right < 15) throw new Error("The state needs a clear gap");
  const check = more => {
    const css = getComputedStyle(list);
    if (css.scrollbarWidth !== "none") throw new Error("The resting list has a scrollbar");
    if ((css.maskImage !== "none") !== more) throw new Error("The bottom fade does not match the remaining rows");
  };
  check(true);
  list.scrollTop = list.scrollHeight;
  await new Promise(resolve => setTimeout(resolve, 300));
  check(false);
  list.scrollTop = 0;
  await new Promise(resolve => setTimeout(resolve, 300));
  check(true);
})()`;

/** The guide's row for MOSS Cloud, opened. */
const GOOGLE_CLAUDE = (find: string, open?: string): string => `(async () => {
  for (let i = 0; i < 80; i++) {
    ${open === undefined ? "" : `document.querySelector(${JSON.stringify(open)})?.click();`}
    const box = document.querySelector(".setup input[type=search], [data-keys-find]");
    if (box && box.value === "") { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, "Claude on Google"); box.dispatchEvent(new Event("input", { bubbles: true })); }
    const row = document.querySelector(${JSON.stringify(find)});
    const head = row?.querySelector(".setup__provider-head");
    if (head && !row.classList.contains("is-open")) head.click();
    if (row?.querySelector("[data-key-use=saved]")) { row.scrollIntoView({ block: "center" }); return; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the saved key isn't offered for Claude on Google Cloud");
})()`;
const CLOUD_GUIDE = `(async () => {
  for (let i = 0; i < 40; i++) {
    const row = document.querySelector('[data-setup-provider="moss/model-moss-cloud"]');
    if (row && !row.classList.contains("is-open")) row.querySelector(".setup__provider-head").click();
    if (row && row.classList.contains("is-open")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!document.querySelector('[data-setup-provider="moss/model-moss-cloud"].is-open')) throw new Error("no MOSS Cloud in the guide");
  await new Promise((r) => setTimeout(r, 500));
})()`;
/** MOSS Cloud on Keys and sign-ins: under "Add a provider" while it is off, in the list once it is on. */
const CLOUD_ROW = (add: boolean): string => `(async () => {
  await new Promise((r) => setTimeout(r, 900));
  const b = document.querySelector("[data-keys-add-open]");
  if (${add} && b) b.click();
  await new Promise((r) => setTimeout(r, 500));
  const row = document.querySelector('[data-key-row^="moss/model-moss-cloud"]');
  if (!row) throw new Error("no MOSS Cloud on Keys and sign-ins");
  row.scrollIntoView({ block: "center" });
})()`;
/** Presses one control on the open Settings page once it is there, and brings what it opened into view. */
const SETTINGS_PRESS = (selector: string): string => `(async () => {
  for (let i = 0; i < 80; i++) {
    const b = document.querySelector(${JSON.stringify(selector)});
    if (b && !b.disabled) { b.click(); await new Promise((r) => setTimeout(r, 300)); b.scrollIntoView({ block: "start" }); b.blur(); return; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("nothing to press at ${selector.replace(/["`\\]/g, "'")}");
})()`;

export const SCENES: readonly Scene[] = [
  { name: "menu-bar", go: { menu: "fern" } },
  { name: "menu-bar-code", go: { menu: "code" }, run: MENU_LIST_CHECK },
  { name: "menu-bar-flight", go: { menu: "flight" } },
  { name: "menu-bar-marks", go: { menu: "marks" } },
  { name: "menu-bar-work", go: { menu: "work" } },
  { name: "menu-bar-work-code", go: { menu: "code-work" } },
  { name: "menu-bar-work-marks", go: { menu: "work-marks" } },
  { name: "menu-bar-card", go: { menu: "juniper" } },
  // The conversation with its file and its own card whole (the strip has a scene of its own).
  { name: "conversation", go: { bot: "juniper", panel: false, strip: false } },
  // The card a bot raises to start a coding agent, in the engine's words and as an older engine sent it, and a card of unknown things.
  { name: "approval-start-old", cards: "start-old", go: { bot: "juniper", panel: false, strip: false } },
  { name: "approval-start", cards: "start", go: { bot: "juniper", panel: false, strip: false } },
  // The same naming the model the bot chose and the saved key the start uses, as the engine made it.
  { name: "approval-start-model", cards: "start-model", go: { bot: "juniper", panel: false, strip: false } },
  { name: "approval-invented", cards: "invented", go: { bot: "juniper", panel: false, strip: false } },
  // A change another bot wanted, on MOSS's own card and on the engine's for a plugin: who wanted it is seen with nothing opened.
  { name: "approval-wanted", cards: "wanted", go: { bot: "juniper", panel: false, strip: false } },
  // Another bot's instructions and look changed in one call: all of it on the one card.
  { name: "approval-edit-bot", cards: "edit-bot", go: { bot: "juniper", panel: false, strip: false } },
  // A command of a coding agent Juniper started: who asks, for whom, and the line that opens the agent's session.
  { name: "approval-agent", cards: "agent", go: { bot: "juniper", panel: false, strip: false } },
  { name: "approval-wanted-plugin", cards: "wanted-plugin", go: { bot: "juniper", panel: false } },
  { name: "strip", go: { bot: "kite", panel: false }, run: WAITING(STRIP_CHECK) },
  // Two cards in the strip at once (a bot with none of its own: Maple), the strip at its fullest.
  { name: "strip-two", go: { bot: "maple", panel: false }, run: expectStrip(2) + WAITING(STRIP_FOLD_CHECK) },
  // Three cards waiting (the render adds Cobalt's when this scene is asked for by its name: MOSS_RENDER_SCENES=three-strip).
  { name: "strip-composer", go: { bot: "maple", panel: false }, run: COMPOSER_SIX + expectStrip(2) + WAITING(STRIP_FOLD_CHECK) },
  { name: "three-strip-closed", cards: "three", go: { bot: "maple", panel: false }, run: expectStrip(3, false) + WAITING(STRIP_FOLD_CHECK) },
  // The same, then the second folded card pressed and the first pressed back (a press and its undo; the strip may use the column once a card is opened).
  { name: "three-strip-opened", cards: "three", go: { bot: "maple", panel: false }, run: expectStrip(3) + WAITING(STRIP_FOLD_CHECK) },
  // One short card and one long one (the render adds Cobalt's long card when this scene is asked for by its name: MOSS_RENDER_SCENES=long-strip): the long one is folded, never cut.
  { name: "long-strip", cards: "long", go: { bot: "maple", panel: false }, run: expectStrip(2) + WAITING(STRIP_FOLD_CHECK) },
  // The same strip with the long card pressed open: it is the keeper now, whole with its buttons in view; the strip takes the room it needs (up to the column above the composer) before anything scrolls.
  { name: "long-strip-open", cards: "long", go: { bot: "maple", panel: false }, run: WAITING(LONG_OPEN_CHECK, "Cobalt") },
  // The top bar's backing: a heavy line laid under it must not read through (BAR_PROBE_TOLERANCE), on a conversation and on a page.
  { name: "bar-backing", go: { bot: "maple", panel: false, strip: false }, barProbe: true },
  { name: "bar-backing-page", go: { page: "settings", strip: false }, barProbe: true },
  // A reply in Markdown, and a question the bot waits on, in her conversation (no strip: the question is the conversation's own).
  { name: "question", go: { bot: "kite", panel: false, strip: false } },
  { name: "question-answered", go: { bot: "cobalt", panel: false, strip: false } },
  { name: "question-withdrawn", go: { bot: "fern", panel: false, strip: false } },
  { name: "question-lines", go: { bot: "onyx", panel: false, strip: false } },
  { name: "question-long", go: { bot: "ada", panel: false, strip: false } },
  // Open cards that wait for no turn: skipped (the person's own bubble "Skipped the question"), and two open at once.
  { name: "question-skipped", go: { bot: "brook", panel: false, strip: false } },
  { name: "question-open-later", go: { bot: "kite", panel: false, strip: false }, run: SHOW_OPEN_QUESTION },
  { name: "question-two-open", go: { bot: "juniper", panel: false, strip: false }, run: SHOW_OPEN_QUESTION },
  // What stands under the person's last word, 16 below it: the bubble, a question, the computer's screen; and what moves when a question is answered.
  ...(["thinks", "asks-edge"] as const).flatMap((talk) => [undefined, 1.5].map((zoom): Scene => ({
    name: `under-${talk}${zoom === undefined ? "" : "-large"}`, talk, cards: "none", go: { bot: "juniper", panel: false, strip: false }, run: UNDER(talk), ...(zoom !== undefined ? { zoom } : {}),
  }))),
  { name: "under-computer", talk: "thinks", computer: "looked", cards: "none", go: { bot: "juniper", panel: false, strip: false }, run: `${NEED(".cl-use-bubble__view img")}.then(() => ${UNDER("thinks")})` },
  ...(["pick", "several", "own"] as const).flatMap((talk) => [false, true].map((calm): Scene => ({
    name: `answer-${talk}${calm ? "-calm" : ""}`, talk, cards: "none", go: { bot: "juniper", panel: false, strip: false, calm }, ...(calm ? {} : { film: true as const }),
    run: ANSWER_READY(talk, calm), press: talk === "pick" ? ".question .ask__option:nth-of-type(2)" : talk === "several" ? ".question .ask__send" : "[data-composer] .send", after: ANSWERED(talk),
  }))),
  // Juniper at a computer: her thinking bubble round its screen in each of its states, and her Screen page.
  ...(["waiting", "looked", "here", "browser", "held", "other"] as const).map((computer): Scene => ({
    name: `computer-card-${computer}`, computer, go: { bot: "juniper", panel: false, strip: false },
    run: IN_BUBBLE(computer),
  })),
  { name: "computer-card-large", computer: "looked", go: { bot: "juniper", panel: false, strip: false }, zoom: 1.5, run: IN_BUBBLE("looked") },
  ...(["looked", "here", "other"] as const).map((computer): Scene => ({ name: `computer-page-${computer}`, computer, go: { bot: "juniper", panel: true }, run: NEED(".side .cl-use-screen__view img") })),
  // Lane MA2's pages (the side panel, Plugins, Settings), written as `ma2-<scene>-<theme>-<size>.png`.
  { name: "ma2-panel", go: { bot: "juniper", panel: true } },
  { name: "ma2-panel-routines", go: { bot: "juniper", panel: true, side: "routines" } },
  { name: "ma2-panel-library", go: { bot: "juniper", panel: true, side: "files" } },
  { name: "ma2-panel-library-beside", go: { bot: "juniper", panel: true, side: "files" }, run: `(async () => { const until = async (s) => { for (let i = 0; i < 100; i++) { const e = document.querySelector(s); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + s); }; (await until('.library-page [data-item="k.file_2"]')).click(); await until('.cl-library__whole'); await new Promise((r) => setTimeout(r, 500)); })()` },
  { name: "ma2-panel-memory", go: { bot: "juniper", panel: true, side: "memory" } },
  { name: "ma2-panel-agents", go: { bot: "juniper", panel: true, side: "agents" } },
  // Those pages with the whole window, and a routine made by hand in its bot's card.
  ...(["routines", "agents", "screen"] as const).map((side): Scene => ({ name: `ma2-panel-${side}-filled`, go: { bot: "juniper", panel: true, side }, run: FILL, ...(side === "screen" ? { bright: true } : {}) })),
  { name: "ma2-panel-routine-new", go: { bot: "juniper", panel: true, side: "routines" }, run: `(async () => { for (let i = 0; i < 60; i++) { const b = document.querySelector(".side [data-routine-new]"); if (b) { b.click(); return; } await new Promise((r) => setTimeout(r, 100)); } throw new Error("no plus on a bot's routines"); })()` },
  { name: "ma2-panel-names", go: { bot: "juniper", panel: true }, run: `document.querySelector('.side__rail [aria-label="Screen"]').click()` },
  // The bell's list, and a file of the chat as a tab at the top.
  { name: "ma2-bell", go: { bot: "maple", panel: false }, run: `(async () => { const until = async (s) => { for (let i = 0; i < 100; i++) { const e = document.querySelector(s); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + s); }; (await until('.bell > button')).click(); await until('.bell__list li'); await new Promise((r) => setTimeout(r, 500)); })()` },
  { name: "ma2-file-tabs", go: { bot: "ada", panel: false }, run: `(async () => { const until = async (f, what) => { for (let i = 0; i < 100; i++) { const e = f(); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + what); }; const sent = () => [...document.querySelectorAll(".messages .reply-files__chip[data-n], .messages .reply-files__picture:is(button), .messages .basic-photos__open")]; (await until(() => sent()[0], "file in the chat")).click(); await until(() => document.querySelector(".top-tab, .side__file"), "tab"); await new Promise((r) => setTimeout(r, 500)); })()` },
  // Replies in the chat, the same as a thread, and a message held (its reactions, Reply and Copy).
  { name: "ma2-replies", replies: true, go: { bot: "cobalt", panel: false } },
  { name: "ma2-replies-thread", replies: true, go: { bot: "cobalt", panel: false }, run: `(async () => { const until = async (s) => { for (let i = 0; i < 100; i++) { const e = document.querySelector(s); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error('no ' + s); }; (await until('.said-quote:not([disabled])')).click(); await until('.thread .bubble'); await new Promise((r) => setTimeout(r, 1200)); })()` },
  { name: "ma2-replies-held", replies: true, go: { bot: "cobalt", panel: false }, run: `(async () => { const until = async (s) => { for (let i = 0; i < 100; i++) { const e = document.querySelector(s); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error('no ' + s); }; const b = [...document.querySelectorAll('.messages .bubble--bot')].find((e) => e.textContent.startsWith('Both are now')); const r = b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 })); await until('.held__menu'); await new Promise((r) => setTimeout(r, 800)); })()` },
  // A report in several bubbles, one with line breaks and one with a list, another message after it, a reply to it and a reaction on its second bubble;
  // that bubble held, the thread its reply opens, and its first bubble answered where there is no room for all of it (MOSS_RENDER_SCENES=ma2-report). The phones' own pictures show the same.
  ...(["", "-held", "-thread", "-answer"] as const).map((what): Scene => ({ name: `ma2-report${what}`, replies: "report", go: { bot: "cobalt", panel: false }, run: `(async () => {
    const until = async (f) => { for (let i = 0; i < 100; i++) { const e = f(); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + f); };
    const second = await until(() => [...document.querySelectorAll(".messages .bubble--bot")].find((e) => e.textContent.includes("the guestbook")));
    if (second.parentElement.querySelectorAll("[data-bubble=bot]").length !== 4) throw new Error("the report is not its four bubbles");
    ${what === "-held" ? `const r = second.getBoundingClientRect(); second.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 })); await until(() => document.querySelector(".held__menu"));` : ""}
    ${what === "-thread" ? `(await until(() => document.querySelector(".said-quote:not([disabled])"))).click(); await until(() => document.querySelector(".thread .bubble"));` : ""}
    ${what === "-answer" ? `document.querySelector(".conversation").style.maxHeight = "400px"; await new Promise((r) => setTimeout(r, 300));
    const first = [...document.querySelectorAll(".messages .bubble--bot")].find((e) => e.textContent.startsWith("Your site runs")); first.scrollIntoView({ block: "center" }); const f = first.getBoundingClientRect();
    first.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: f.left + 20, clientY: f.top + 10 })); await until(() => document.querySelector(".held__menu"));
    [...document.querySelectorAll(".held__menu button")].find((b) => b.textContent === "Reply").click(); await until(() => document.querySelector(".thread .bubble"));` : ""}
    await new Promise((r) => setTimeout(r, 1200));
  })()` })),
  { name: "ma2-plugins", go: { page: "plugins", strip: false } },
  { name: "ma2-plugins-labels", go: { page: "plugins", strip: false }, run: `(async () => {
    for (let i = 0; i < 80; i++) {
      const row = document.querySelector('[data-plugin="fish-audio"] [data-labels]');
      if (row) { row.scrollIntoView({ block: "center" }); return; }
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error("Missing voice label");
  })()` },
  { name: "ma2-settings-account", go: { page: "settings", strip: false } },
  { name: "ma2-settings-account-signed-out", go: { page: "settings", strip: false }, account: "signed-out" },
  { name: "ma2-settings-bot", go: { page: "settings", bot: "juniper", strip: false } },
  // The Screen card (MOSS Screen's two macOS grants) in view, as a Mac that has allowed neither shows it: "Screen Recording is off" and Allow….
  { name: "settings-screen", go: { page: "settings", section: "devices", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 800)); const c = document.querySelector("[data-settings=screen]"); if (!c) throw new Error("no Screen card on the Settings page"); c.scrollIntoView({ block: "center" }); })()` },
  // A device's add card (MOSS_RENDER_SCENES=pair-, the fake engine's pairing): Settings stays open on the page that began it, with one
  // line saying what to do, and the engine's card with the four words stands in the window's strip over it; then Settings once the device is paired.
  { name: "pair-card-short", clear: "[data-pair-cancel]", go: { page: "settings", section: "devices" }, run: `new Promise((r) => setTimeout(r, 600))`, press: "[data-pair-begin]", after: PAIR_WAIT(false) },
  { name: "pair-card-long", clear: "[data-pair-cancel]", go: { page: "settings", section: "devices" }, run: `new Promise((r) => setTimeout(r, 600))`, press: "[data-pair-begin]", after: PAIR_WAIT(false) },
  { name: "pair-settings-line", clear: "[data-pair-cancel]", go: { page: "settings", section: "devices" }, run: `new Promise((r) => setTimeout(r, 600))`, press: "[data-pair-begin]", after: PAIR_WAIT(true) },
  { name: "pair-chat-start", go: { bot: "fern", panel: false } },
  { name: "pair-chat-words", go: { bot: "fern", panel: false } },
  { name: "pair-paired", clear: "[data-pair-cancel]", go: { page: "settings", section: "devices", strip: false }, run: PAIR_CODE("PAIRED"), press: "[data-pair-join]", after: PAIR_DONE },
  { name: "pair-removed", clear: "[data-pair-cancel]", go: { page: "settings", section: "devices", strip: false }, run: PAIR_CODE("REMOVED"), press: "[data-pair-join]", after: PAIR_DONE },
  // A plugin added in a terminal (MOSS_RENDER_SCENES=own-card-): its card over Settings, which stays, over a bot's panel, and over the window with neither open.
  { name: "own-card-settings", cards: "added-plugin", cardsLater: true, go: { page: "settings", section: "plugins" }, run: OWN_CARD("[data-settings-layer]") },
  { name: "own-card-panel", cards: "added-plugin", cardsLater: true, go: { page: "settings", bot: "juniper" }, run: OWN_CARD("[data-bot-panel-layer]") },
  { name: "own-card-chat", cards: "added-plugin", go: { bot: "maple", panel: false }, run: `(async () => { for (let i = 0; i < 100 && !document.querySelector("[data-dialog-cards=window] iframe[data-card-frame]"); i++) await new Promise((r) => setTimeout(r, 100)); if (!document.querySelector("[data-dialog-cards=window] iframe[data-card-frame]")) throw new Error("the card is not over the window"); await new Promise((r) => setTimeout(r, 1200)); })()` },
  // Two that wait at once, in a small window (MOSS_RENDER_SCENES=two-cards): the newest whole, its answers in sight.
  { name: "two-cards-settings", cards: "added-two", cardsLater: true, go: { page: "settings", section: "plugins" }, run: OWN_CARD("[data-settings-layer]") },
  { name: "two-cards-chat", cards: "added-two", go: { bot: "maple", panel: false }, run: `(async () => { for (let i = 0; i < 100 && !document.querySelector("[data-dialog-cards=window] iframe[data-card-frame]"); i++) await new Promise((r) => setTimeout(r, 100)); if (!document.querySelector("[data-dialog-cards=window] iframe[data-card-frame]")) throw new Error("the card is not over the window"); await new Promise((r) => setTimeout(r, 1200)); })()` },
  // The Relay card in view (its radios, the native controls the no-blue sweep draws in the neutral accent).
  { name: "settings-relay", go: { page: "settings", section: "devices", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 800)); const c = document.querySelector('[data-item="links.relay"]'); if (!c) throw new Error("no Relay card on the Settings page"); c.scrollIntoView({ block: "center" }); })()` },
  // Settings as MOSS Code's dialog, one scene per tab, and a bot's own panel and menu (MOSS_RENDER_SCENES=settings-tab-).
  { name: "settings-tab-account", go: { page: "settings", section: "account", strip: false } },
  { name: "settings-tab-keys", go: { page: "settings", section: "keys", strip: false } },
  { name: "settings-tab-keys-add", go: { page: "settings", section: "keys", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 600)); const b = document.querySelector("[data-keys-add-open]"); if (!b) throw new Error("no Add a provider on Keys and sign-ins"); b.click(); })()` },
  { name: "settings-tab-devices", go: { page: "settings", section: "devices", strip: false } },
  { name: "settings-tab-devices-attach", go: { page: "settings", section: "devices", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 800)); const c = document.querySelector("[data-item='computers.mode']"); if (!c) throw new Error("no how-agents-reach row on the Devices page"); c.scrollIntoView({ block: "center" }); })()` },
  { name: "settings-tab-devices-environment", go: { page: "settings", section: "devices", strip: false }, run: SETTINGS_PRESS("[aria-label=\"Laptop's settings\"]") },
  { name: "settings-tab-keys-secret", go: { page: "settings", section: "keys", strip: false }, run: SETTINGS_PRESS("[data-item=secrets] .cl-settings__button--wide") },
  { name: "settings-tab-models", go: { page: "settings", section: "models", strip: false } },
  { name: "settings-tab-models-open", go: { page: "settings", section: "models", strip: false }, run: SETTINGS_PRESS("[data-item='model.default'] [data-pick-open]") },
  { name: "settings-tab-menu-bar", go: { page: "settings", section: "menu-bar", strip: false } },
  { name: "settings-tab-voice", go: { page: "settings", section: "voice", strip: false } },
  // The provider that waits for its key, pressed: its key is typed under its line.
  { name: "settings-tab-voice-key", go: { page: "settings", section: "voice", strip: false }, run: SETTINGS_PRESS(".cl-voice-choice__pick[data-off]:has(.cl-voice-choice__does)") },
  { name: "settings-tab-voice-language", go: { page: "settings", section: "voice", strip: false }, run: SETTINGS_PRESS("[data-item='plugin:moss/voice.language'] [data-pick-open]") },
  { name: "settings-tab-plugins", go: { page: "settings", section: "plugins", strip: false } },
  { name: "settings-tab-plugins-one", go: { page: "settings", section: "plugins", strip: false }, run: SETTINGS_PRESS("[data-plugin-settings='moss/web']") },
  { name: "settings-tab-plugins-added", go: { page: "settings", section: "plugins", strip: false }, run: SETTINGS_PRESS("[data-plugin-settings='weather-notes']") },
  { name: "settings-tab-tools", go: { page: "settings", section: "tools", strip: false } },
  { name: "settings-tab-tools-open", go: { page: "settings", section: "tools", strip: false }, run: SETTINGS_PRESS(".cl-settings__fold") },
  { name: "settings-tab-telemetry", go: { page: "settings", section: "telemetry", strip: false } },
  { name: "settings-tab-privacy", go: { page: "settings", section: "privacy", strip: false } },
  { name: "settings-tab-notifications-bots", go: { page: "settings", section: "notifications", strip: false }, run: SETTINGS_PRESS(".cl-settings__fold-row") },
  { name: "settings-tab-appearance", go: { page: "settings", section: "appearance", strip: false } },
  { name: "settings-tab-notifications", go: { page: "settings", section: "notifications", strip: false } },
  { name: "settings-tab-levels", go: { page: "settings", section: "levels", strip: false } },
  { name: "settings-tab-archived", go: { page: "settings", section: "archived", strip: false } },
  { name: "settings-tab-help", go: { page: "settings", section: "account", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 600)); const m = document.querySelector("[data-help-mark] button"); if (!m) throw new Error("no question mark on Account"); m.focus(); })()` },
  // A bot's panel, drawn as Settings is: a plain open is on its Model tab, whatever tab was open last.
  { name: "settings-tab-bot-panel", go: { bot: "juniper", botPanel: "juniper", panel: false, strip: false }, run: PANEL_CHECK },
  // Its look and its name: the page the name over the conversation opens.
  { name: "settings-tab-bot-look", go: { bot: "juniper", botPanel: false, panel: false, strip: false }, run: LOOK_CHECK },
  // A plugin's tab: MOSS Voice's rows for Juniper, under the thin line below MOSS's own tabs, one label style, switches at the right.
  { name: "settings-tab-bot-panel-plugin", go: { bot: "juniper", botPanel: "juniper", botTab: "plugin:moss/voice", panel: false, strip: false }, run: PLUGIN_TAB_CHECK },
  // The Model tab with a model title of about 140 characters (the fake engine's long model list): Runs on, Speed and Effort all lie
  // inside the panel's box, and "Runs on" stays on one line. The old grid's column grew to the long menu and pushed them past its edge.
  { name: "settings-tab-bot-panel-long-model", models: "long", go: { bot: "juniper", botPanel: "juniper", botTab: "model", panel: false, strip: false }, run: LONG_MODEL_CHECK },
  // The switch for the routines it sets by itself, with what its question mark says.
  { name: "settings-tab-bot-panel-routines", go: { bot: "juniper", botPanel: "juniper", botTab: "routines", panel: false, strip: false }, run: `(async () => { for (let i = 0; i < 40 && !document.querySelector("[data-own-routines]"); i++) await new Promise((r) => setTimeout(r, 100)); if (!document.querySelector("[data-own-routines]")) throw new Error("no switch"); document.querySelector("[data-bot-panel] [data-help-mark] button").click(); await new Promise((r) => setTimeout(r, 300)); })()` },
  { name: "settings-tab-bot-menu", go: { bot: "juniper", botPanel: false, panel: false, strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 400)); const row = document.querySelector('[data-bot-row="juniper"]'); if (!row) throw new Error("no Juniper in the strip"); const r = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 50, clientY: r.top + 30 })); await new Promise((r2) => setTimeout(r2, 200)); if (!document.querySelector("[data-bot-menu]")) throw new Error("no menu on a secondary click"); })()` },
  // What was built since: a long conversation scrolled up, a routine being edited, a bot's memory, the + flow, a refusal.
  // The bot's living face in the header and at the end of the conversation.
  { name: "status-thinking", go: { bot: "maple", panel: false, strip: false, calm: false }, run: turnMotion("Maple", "thinking") },
  { name: "status-asking", go: { bot: "kite", panel: false, strip: false, calm: false }, run: turnMotion("Kite", "asking") },
  { name: "status-file", go: { bot: "brook", panel: false, strip: false, calm: false }, run: turnMotion("Brook", "working") },
  { name: "status-web", go: { bot: "ada", panel: false, strip: false, calm: false }, run: turnMotion("Ada", "working") },
  { name: "status-return-end", go: { bot: "maple", panel: false, strip: false, calm: false }, history: "end" },
  { name: "status-return-busy", go: { bot: "maple", panel: false, strip: false, calm: false }, history: "busy" },
  // The window small in a corner while the bot works with the screen: its size is the small one at every size of the round.
  { name: "small-window", go: { bot: "maple", panel: false, strip: false, calm: false } },
  { name: "small-window-card", go: { bot: "juniper", panel: false, strip: false, calm: false } },
  { name: "status-return-answer", go: { bot: "maple", panel: false, strip: false, calm: false }, history: "answer" },
  { name: "long-scrolled", go: { bot: "maple", panel: false, strip: false }, run: `(() => { const m = document.querySelector(".messages"); m.scrollTop = Math.round(m.scrollHeight * 0.4); })()` },
  // No internet: the one card, in the chat that asked, under the line that says his message waits (MOSS_RENDER_SCENES=no-internet).
  { name: "warnings", cards: "warnings", go: { bot: "juniper", panel: false, strip: false }, run: `new Promise((r) => setTimeout(r, 1500))` },
  { name: "warnings-ja", cards: "warnings", go: { bot: "juniper", panel: false, strip: false }, run: `new Promise((r) => setTimeout(r, 1500))` },
  // A turn on the local model that failed, each reason (MOSS_RENDER_SCENES=local-fails).
  ...(["memory", "start", "stopped", "moved"] as const).map((why): Scene => ({ name: `local-fails-${why}`, cards: `fails-${why}`, go: { bot: "juniper", panel: false, strip: false }, run: `new Promise((r) => setTimeout(r, 1500))` })),
  // Behind the bell, one of them open: the allowance's, and in Japanese the plan's.
  ...[["warnings-bell", 1], ["warnings-ja-bell", 2]].map(([name, row]): Scene => ({ name: String(name), cards: "warnings", go: { bot: "juniper", panel: false, strip: false }, run: `(async () => {
    const until = async (what, get) => { for (let i = 0; i < 100; i++) { const e = get(); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("no " + what); };
    (await until("bell", () => document.querySelector(".bell > button"))).click();
    (await until("a line", () => [...document.querySelectorAll(".notification[data-tint=orange] .notification__line")][${row}])).click();
    await until("its sentence", () => document.querySelector(".notification__said"));
    await new Promise((r) => setTimeout(r, 600));
  })()` })),
  // The bot answers: every card goes.
  { name: "warnings-answered", cards: "answered", go: { bot: "juniper", panel: false, strip: false }, run: `(async () => {
    if (document.querySelector(".bell__list")) document.querySelector(".bell > button").click();
    for (let i = 0; i < 100 && document.querySelector("[data-warning]"); i++) await new Promise((r) => setTimeout(r, 100));
    if (document.querySelector("[data-warning]")) throw new Error("a warning stands after the bot's answer");
    await new Promise((r) => setTimeout(r, 600));
  })()` },
  { name: "no-internet", cards: "offline", go: { bot: "juniper", panel: false, strip: false }, run: `new Promise((r) => setTimeout(r, 1500))` },
  // Claude Opus 5.6 refused for want of data retention: one card offers Opus 5.5 (MOSS_RENDER_SCENES=model-refused).
  { name: "model-refused", cards: "retention", go: { bot: "juniper", panel: false, strip: false }, run: `new Promise((r) => setTimeout(r, 1500))` },
  { name: "no-internet-settings", go: { page: "settings", section: "models", strip: false } },
  { name: "no-internet-settings-help", go: { page: "settings", section: "models", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 600)); const m = document.querySelector("[data-item='model.local'] [data-help-mark] button"); if (!m) throw new Error("no question mark on the Local model row"); m.click(); })()` },
  // The local model's download, its one line in Settings (MOSS_RENDER_SCENES=local-files).
  ...LOCAL_FILES.flatMap((at) => [[at, `local-files-${at}`], [at, `local-files-ja-${at}`]] as const).filter(([at, name]) => !name.includes("-ja-") || at === "proxy" || at === "folder" || at === "tight").map(([at, name]): Scene => ({ name, localFiles: at, go: { page: "settings", section: "models", strip: false }, run: `(async () => { for (let i = 0; i < 100 && !document.querySelector("[data-item='model.localFiles']"); i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 1500)); })()` })),
  { name: "routine-edit", go: { bot: "juniper", panel: true, side: "routines", strip: false }, run: ROUTINE_EDIT },
  // One the bot made beside the chat, one that didn't run, and one whose time is in another zone.
  { name: "routine-bots-own", go: { bot: "juniper", panel: true, side: "routines", strip: false }, run: routineOpen("juniper-ferry") },
  { name: "routine-skipped", go: { bot: "fern", panel: true, side: "routines", strip: false }, run: routineOpen("fern-birthday") },
  { name: "routine-other-zone", go: { bot: "fern", panel: true, side: "routines", strip: false }, run: routineOpen("fern-notes") },
  { name: "memory", go: { page: "settings", bot: "juniper", botTab: "memory", strip: false }, run: `(() => { document.querySelector("[data-memory-file] button").click(); setTimeout(() => document.querySelector("[data-settings=memory]").scrollIntoView({ block: "start" }), 300); })()` },
  { name: "new-bot", go: { bot: "juniper", panel: false, strip: false }, run: `(() => { document.querySelector('button[aria-label="New bot"]').click(); setTimeout(() => { const i = document.querySelector(".new-bot input"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "Sparrow"); i.dispatchEvent(new Event("input", { bubbles: true })); const t = document.querySelector(".new-bot textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "Plan our meals for the week and write the shopping list. We don't eat fish."); t.dispatchEvent(new Event("input", { bubbles: true })); }, 300); })()` },
  // Who runs the bots (the lease): another computer runs them, and can't be reached (the question mark open).
  { name: "lease-running", lease: "running", go: { bot: "juniper", panel: false, strip: false } },
  { name: "lease-paused", lease: "paused", go: { bot: "juniper", panel: false, strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 600)); document.querySelector("[data-person]").click(); await new Promise((r) => setTimeout(r, 200)); const m = document.querySelector("[data-bots-run] [data-help-mark] button"); if (!m) throw new Error("no question mark on the paused line"); m.focus(); })()` },
  // Whether a bot may use an app: the small card, its other answers open, one that can run commands, the mouse and keyboard, and the list in Settings.
  // Connecting the person's own apps on a Mac, and a service with a sign-in: the engine's own cards, where a bot proposed them.
  { name: "connect-calendar", cards: "connect", go: { bot: "juniper", panel: false, strip: false } },
  { name: "connect-messages", cards: "connect", go: { bot: "kite", panel: false, strip: false } },
  { name: "connect-linear", cards: "connect", go: { bot: "cobalt", panel: false, strip: false } },
  // A service the person sets up by hand: the card with a letter and with its maker's logo, its place in Settings, its page before and after it is on.
  { name: "connect-set-up-google", cards: "connect", go: { bot: "maple", panel: false, strip: false } },
  { name: "connect-set-up-github", cards: "connect", go: { bot: "onyx", panel: false, strip: false } },
  { name: "connect-set-up-canva", cards: "connect", go: { bot: "fern", panel: false, strip: false } },
  { name: "connect-settings-list", cards: "connect", go: { page: "settings", section: "plugins", strip: false } },
  { name: "connect-settings-steps", cards: "connect", go: { page: "settings", section: "plugins", item: "plugin:moss/google.", strip: false } },
  { name: "connect-settings-signed", cards: "connected", go: { page: "settings", section: "plugins", item: "plugin:moss/google.", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 800)); [...document.querySelectorAll("[data-set-up-sign-in]")].at(-1)?.scrollIntoView({ block: "end" }); })()` },
  { name: "app-access", cards: "app", go: { bot: "juniper", panel: false, strip: false } },
  { name: "app-access-more", cards: "app", go: { bot: "juniper", panel: false, strip: false }, card: `document.querySelector(".access-more").open = true` },
  { name: "app-access-commands", cards: "app", go: { bot: "kite", panel: false, strip: false } },
  { name: "app-access-mouse", cards: "app", go: { bot: "cobalt", panel: false, strip: false } },
  { name: "unlock-field", cards: "unlock", go: { bot: "juniper", panel: false, strip: false } },
  { name: "unlock-kept", cards: "unlock", go: { bot: "kite", panel: false, strip: false } },
  { name: "unlock-wrong", cards: "unlock", go: { bot: "cobalt", panel: false, strip: false } },
  { name: "unlock-routine", cards: "unlock", go: { bot: "fern", panel: false, strip: false } },
  { name: "macos-asks", cards: "macos", go: { bot: "juniper", panel: false, strip: false } },
  { name: "macos-asks-largest", cards: "macos", go: { bot: "juniper", panel: false, strip: false }, zoom: 1.75 },
  { name: "macos-given", cards: "macos", go: { bot: "kite", panel: false, strip: false } },
  { name: "macos-stays", cards: "macos", go: { bot: "cobalt", panel: false, strip: false } },
  { name: "macos-routine", cards: "macos", go: { bot: "fern", panel: false, strip: false } },
  { name: "app-access-list", cards: "app", go: { page: "settings", section: "opensky", strip: false } },
  { name: "card-refused", go: { bot: "juniper", panel: false, strip: false }, said: { card: "card_juniper_book", words: "Another window is covering the button: bring MOSS to the front, then press again." } },
  // The owner's points in MOSS (MOSS_RENDER_SCENES=polish-; the render names a long bot then, so a name is cut): 3, one dividing line
  // (a conversation with its panel and strip, and Settings); 4, the circle on the list's edge and the panel's, mid-drag; 7, a cut name
  // or line fades; 8, the list's default width.
  { name: "polish-lines", go: { bot: "juniper", panel: true }, run: POLISH_LINES(false) },
  { name: "polish-lines-settings", go: { page: "settings", strip: false }, run: POLISH_LINES(true) },
  { name: "polish-names", go: { bot: "onyx", panel: false, strip: false }, run: POLISH_NAMES },
  { name: "polish-list-width", go: { bot: "juniper", panel: false, strip: false }, run: POLISH_WIDTH },
  // The README's pictures (MOSS_RENDER_SCENES=readme-, the fake engine's README world): light, the usual size, `<scene>.png`
  // with the words of every frame beside it in `<scene>.txt`. A run with no prefix leaves them out.
  // The website's pictures (MOSS_RENDER_SCENES=site-, the README's world with a fake engine that serves the setup guide too): the window, the card
  // and the Plugins page, and the guide's first two steps. Both themes, the usual and the narrow size, at double pixels.
  { name: "site-window", cards: "readme", go: { bot: "moss", panel: false, strip: false, guide: false }, run: README_CHAT },
  { name: "site-card", cards: "readme", go: { bot: "juniper", panel: false, strip: false, guide: false }, run: README_APPROVAL },
  { name: "site-plugins", cards: "none", go: { page: "plugins", strip: false, guide: false }, run: `new Promise((r) => setTimeout(r, 1200))` },
  { name: "site-setup-provider", cards: "none", go: { bot: "juniper", panel: false, strip: false, guide: "providers" }, run: `(async () => { await new Promise((r) => setTimeout(r, 1500)); if (!/Anthropic/.test(document.querySelector(".setup")?.textContent ?? "")) throw new Error("the guide lists no provider"); })()` },
  { name: "site-setup-model", cards: "none", go: { bot: "juniper", panel: false, strip: false, guide: "model" }, run: `(async () => { await new Promise((r) => setTimeout(r, 1500)); if (!/Claude Opus 5\\.6/.test(document.querySelector(".setup")?.textContent ?? "")) throw new Error("the guide shows no default model"); })()` },
  // MOSS Cloud (MOSS_RENDER_SCENES=cloud-): its choice in the guide with nobody signed in to an account and with one signed in, its row in
  // Settings off and on with what is left today, and the line under a message once the day is used up.
  { name: "cloud-guide-out", cards: "cloud-out", go: { bot: "juniper", panel: false, strip: false, guide: "providers" }, run: CLOUD_GUIDE },
  { name: "cloud-settings-out", cards: "cloud-out", go: { page: "settings", section: "keys", strip: false, guide: false }, run: CLOUD_ROW(true) },
  { name: "cloud-guide-off", cards: "cloud-off", go: { bot: "juniper", panel: false, strip: false, guide: "providers" }, run: CLOUD_GUIDE },
  { name: "cloud-settings-on", cards: "cloud-on", go: { page: "settings", section: "keys", strip: false, guide: false }, run: CLOUD_ROW(false) },
  { name: "cloud-guide-on", cards: "cloud-on", go: { bot: "juniper", panel: false, strip: false, guide: "providers" }, run: CLOUD_GUIDE },
  // Claude on Google Cloud, with a key saved for Gemini that fits it: in the guide and on Keys and sign-ins.
  { name: "cloud-google-guide", cards: "cloud-google", go: { bot: "juniper", panel: false, strip: false, guide: "providers" }, run: GOOGLE_CLAUDE('[data-setup-provider="moss/model-vertex-anthropic"]', "[data-more-providers]") },
  { name: "cloud-google-settings", cards: "cloud-google", go: { page: "settings", section: "keys", strip: false, guide: false }, run: GOOGLE_CLAUDE('[data-key-row="moss/model-vertex-anthropic#0"]', "[data-keys-add-open]") },
  { name: "cloud-used-up", cards: "cloud-on", go: { bot: "juniper", panel: false, strip: false, guide: false }, run: `new Promise((r) => setTimeout(r, 1500))` },
  { name: "readme-chat", go: { bot: "moss", panel: false, strip: false }, run: README_CHAT },
  { name: "readme-conversation", go: { bot: "maple", panel: false, strip: false }, run: README_CONVERSATION },
  { name: "readme-bot-settings", go: { page: "settings", bot: "juniper", botTab: "model", strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 600)); if (!document.querySelector("[data-settings=effort]")) throw new Error("no Effort on Juniper's page"); })()` },
  { name: "readme-plugins", go: { page: "plugins", strip: false } },
  { name: "readme-approval", go: { bot: "juniper", panel: false, strip: false }, run: README_APPROVAL },
];

/** One of `n` runs that share the scenes between them (`MOSS_RENDER_PART`, "2/3"): neighbours stay together and in order,
 *  since some scenes follow the one before. Every scene is in exactly one part. */
export function partOf<T>(scenes: readonly T[], part: string | undefined): readonly T[] {
  if (part === undefined || part === "") return scenes;
  const [i, n] = part.split("/").map(Number);
  if (!Number.isInteger(i) || !Number.isInteger(n) || i! < 1 || n! < 1 || i! > n!) throw new Error(`no such part of the scenes: ${part}`);
  return scenes.slice(Math.floor((scenes.length * (i! - 1)) / n!), Math.floor((scenes.length * i!) / n!));
}

/** Check the space left by the native caption, even when its buttons aren't part of the offscreen picture. */
const DESKTOP_BAR = `(() => {
  const bar = document.querySelector(".window"), actions = document.querySelector(".conversation__actions");
  const r = actions.getBoundingClientRect(), page = document.querySelector(".middle").getBoundingClientRect();
  const native = navigator.windowControlsOverlay;
  const area = native?.visible ? native.getTitlebarAreaRect() : null;
  const end = area && area.width ? area.right : innerWidth;
  if (r.left < (area?.x ?? 0) || r.right > end || r.top < 0 || r.bottom > page.top || page.top < 44)
    throw new Error("The bar's actions are outside the free caption area " + [r.left, r.right, end, r.bottom, page.top]);
  if (getComputedStyle(bar, "::before").getPropertyValue("-webkit-app-region") !== "drag" || getComputedStyle(actions).getPropertyValue("-webkit-app-region") !== "no-drag")
    throw new Error("The bar and its buttons need separate drag regions");
  if (document.querySelector(".strip, .top-tabs")) throw new Error("A waiting strip or file tabs cover the chat");
  if (bar.hasAttribute("data-small")) {
    if (!actions.querySelector(".small-stop") || !actions.querySelector(".icon-button")) throw new Error("Missing small window actions");
    return;
  }
  const bell = actions.querySelector(".bell > button"), side = actions.querySelector("[aria-controls=bot-sidebar]");
  for (const b of [bell, side]) {
    const box = b.getBoundingClientRect();
    if (!b.getAttribute("aria-label") || box.width !== 28 || box.height !== 28 || !b.contains(document.elementFromPoint(box.x + 14, box.y + 14)))
      throw new Error("The window button lacks a name or its own hit area");
  }
  if (!bell.querySelector("[data-new]")) throw new Error("Missing waiting dot");
})()`;

/** The scenes a run draws: those whose name starts with `only` (or with one of several, parted by commas); with no prefix, all but the README's and the pairing's (a world of their own). */
export function scenesFor(only: string | undefined): readonly Scene[] {
  if (only?.startsWith("private-entry")) return [1, 1.75].map((zoom): Scene => ({
    name: only + (zoom === 1 ? "" : "-largest"), zoom, go: { bot: "juniper", panel: false, strip: false },
    run: NEED("[data-secret-card] input[type=password]"),
  }));
  if (only === "warnings-dismiss") return ["rest", "hover"].map((state): Scene => ({
    name: `warnings-dismiss-${state}`, cards: "warnings", go: { bot: "juniper", panel: false, strip: false },
    run: `(async () => {
      const need = async selector => {
        for (let i = 0; i < 100; i++) {
          const el = document.querySelector(selector);
          if (el) return el;
          await new Promise(done => setTimeout(done, 50));
        }
        throw new Error("Missing " + selector);
      };
      (await need(".bell > button")).click();
      (await need(".notification[data-tint=red] .notification__line")).click();
      const dismiss = await need(".notification[data-tint=red] .notification__dismiss");
      dismiss.scrollIntoView({ block: "nearest" });
    })()`,
    ...(state === "hover" ? { hover: ".notification[data-tint=red] .notification__dismiss" } : {}),
  }));
  // A page a bot sent, in its tab: as a page, then its source (scripts/render.ts sends it).
  if (only === "file-source") return [false, true].map((source): Scene => ({
    name: `file-source-${source ? "source" : "page"}`, go: { bot: "maple", panel: false, strip: false },
    run: `(async () => {
      const need = async (selector) => { for (let i = 0; i < 100; i++) { const el = document.querySelector(selector); if (el) return el; await new Promise((r) => setTimeout(r, 100)); } throw new Error("Missing " + selector); };
      (await need(".messages .reply-files__chip[data-n]")).click();
      await need(".file-page iframe");
      const button = await need(".file-page__does button[aria-pressed=false]");
      if (${source}) { button.click(); if (!(await need(".file-page pre")).textContent.includes("<h1>Weekend</h1>")) throw new Error("The source isn't the page's"); }
      document.activeElement?.blur();
      await new Promise((r) => setTimeout(r, 1200));
    })()`,
  }));
  if (only === "file-views" || only === "file-views-before") {
    const selectors = only === "file-views" ? ["iframe", "video", "audio", "img", "canvas"] : ["pre", ".cl-library__nothing", ".cl-library__nothing", "img", "img"];
    return ["iframe", "video", "audio", "gif", "still"].map((kind, i): Scene => ({
      name: `file-views-${kind}`, go: { bot: "juniper", panel: true, side: "files" },
      media: { "prefers-reduced-motion": kind === "still" ? "reduce" : "no-preference" },
      press: `[data-item="k.sample_${Math.min(i, 3)}"]`,
      after: `(async () => {
      const until = async (selector, ready = () => true) => {
        for (let i = 0; i < 100; i++) {
          const el = document.querySelector(selector);
          if (el && ready(el)) return el;
          await new Promise(r => setTimeout(r, 100));
        }
        throw new Error("Missing file preview " + selector);
      };
      const view = await until('.cl-library__body ${selectors[i]}', el => !(el instanceof HTMLMediaElement) || el.readyState >= 1);
      if (view instanceof HTMLMediaElement) {
        if (view.clientWidth < 300) throw new Error("Too narrow for playback controls");
        try { await view.play(); } catch (e) { throw new Error("Playback failed: " + e.name); }
        await until('.cl-library__body ${kind}', el => el.currentTime > 0);
        view.pause();
      }
    })()`,
    }));
  }
  // The built-in browser's proxy and a bot's local network (MOSS_RENDER_SCENES=browser-settings, or browser-settings-ja in Japanese): the rows, the same with an address
  // the engine doesn't take, and the bot's own page.
  if (only?.startsWith("browser-settings")) {
    const ja = only.endsWith("-ja") ? "-ja" : "", go = { page: "settings", section: "opensky", strip: false } as const;
    const row = (more = "") => `(async () => {
      const at = Date.now();
      while (!document.querySelector("[data-item='browser.proxyAddress'] input") && Date.now() - at < 10000) await new Promise((r) => setTimeout(r, 100));
      const el = document.querySelector("[data-item='browser.proxyAddress']"), field = el.querySelector("input");
      el.scrollIntoView({ block: "center" });
      ${more}
      await new Promise((r) => setTimeout(r, 500));
    })()`;
    return [
      { name: `browser-settings${ja}`, go, run: row() },
      { name: `browser-settings${ja}-refused`, go, run: row(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "http://name:password@proxy.example:3128");
        field.dispatchEvent(new Event("input", { bubbles: true }));`), press: "[data-item='browser.proxyAddress'] form button", after: `new Promise((r) => setTimeout(r, 800))` },
      { name: `browser-settings${ja}-bot-routines`, go: { bot: "juniper", botPanel: "juniper", botTab: "routines", panel: false, strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 800)); document.querySelector("[data-bot-panel] [data-help-mark] button").click(); await new Promise((r) => setTimeout(r, 400)); if (!document.querySelector("[data-help-text]")) throw new Error("the question mark says nothing"); })()` },
      { name: `browser-settings${ja}-bot`, go: { bot: "juniper", botPanel: "juniper", botTab: "local-network", panel: false, strip: false }, run: `new Promise((r) => setTimeout(r, 800))` },
      // What the switch says, opened; and the cards an agent's change of either waits for.
      { name: `browser-settings${ja}-bot-help`, go: { bot: "juniper", botPanel: "juniper", botTab: "local-network", panel: false, strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 800)); document.querySelector("[data-bot-panel] [data-help-mark] button").click(); await new Promise((r) => setTimeout(r, 400)); if (!document.querySelector("[data-help-text]")) throw new Error("the question mark says nothing"); })()` },
      { name: `browser-settings${ja}-card`, cards: "proxy", go: { bot: "juniper", panel: false, strip: false } },
      { name: `browser-settings${ja}-card-bot`, cards: "bot-lan", go: { bot: "juniper", panel: false, strip: false } },
      { name: `browser-settings${ja}-card-bot-edit`, cards: "bot-lan-edit", go: { bot: "juniper", panel: false, strip: false } },
    ];
  }
  // The card about a question of macOS in a Japanese window (render.ts sets the language): macOS's words and buttons stay as they are.
  if (only === "macos-ja") return [["asks", "juniper"], ["given", "kite"], ["stays", "cobalt"]].map(([state, bot]): Scene => ({ name: `macos-ja-${state}`, cards: "macos", go: { bot: bot!, panel: false, strip: false } }));
  // A routine's form in the strip (render.ts gives the fake engine what can start one): `triggers-form` is drawn by an app from before it too (`app_from`).
  if (only?.startsWith("triggers")) {
    const at = { bot: "juniper", panel: true, side: "routines", strip: false } as const;
    const form = (kind?: string, more = ""): string => `(async () => {
      const need = async (selector) => { for (let i = 0; i < 100; i++) { const el = document.querySelector(selector); if (el) return el; await new Promise((r) => setTimeout(r, 50)); } throw new Error("Missing " + selector); };
      const write = (el, value) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value); el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); };
      (await need(".side [data-routine-new]")).click();
      write(await need("[data-routine-name]"), "Morning mail");
      write(await need("[data-routine-instructions]"), "Tell me what it is about.");
      ${kind === undefined ? "" : `write(await need("[data-routine-start]"), ${JSON.stringify(kind)}); await new Promise((r) => setTimeout(r, 100));`}
      ${more}
      document.activeElement?.blur();
      await new Promise((r) => setTimeout(r, 300));
    })()`;
    const kinds: Scene[] = [
      { name: "triggers-new", go: at, run: form("slack") }, { name: "triggers-page", go: at, run: form("page", `write(await need("[data-routine-field=url]"), "https://example.com/tickets");`) },
      { name: "triggers-switch", go: at, run: form("page", `write(await need("[data-routine-field=url]"), "https://example.com/tickets"); (await need("[data-routine-field=browser]")).click();`) },
      { name: "triggers-address", go: at, run: form("webhook") }, { name: "triggers-connect", go: at, run: form("gmail") },
    ];
    if (only === "triggers-ja") return kinds.filter((x) => ["triggers-new", "triggers-switch", "triggers-connect"].includes(x.name)).map((x) => ({ ...x, name: x.name.replace("triggers", "triggers-ja") }));
    return [{ name: "triggers-form-new", go: at, run: form() }, { name: "triggers-form-edit", go: at, run: routineOpen("juniper-prices") }, ...kinds].filter((x) => x.name.startsWith(only));
  }
  if (only === "page-watch-before" || only === "page-watch-after") return [
    { name: only, go: { bot: "juniper", panel: true, side: "routines", strip: false }, run: routineOpen("juniper-prices") },
    { name: `${only}-helpers`, go: { page: "settings", section: "levels", strip: false }, run: `(async () => {
      for (let i = 0; i < 60; i++) {
        const row = document.querySelector("[data-item='bots.helperLimit']");
        if (row) { row.scrollIntoView({ block: "center" }); return; }
        await new Promise(r => setTimeout(r, 50));
      }
      throw new Error("Missing helper limit");
    })()` },
  ];
  if (only === "desktop-bar-tabs" || only === "desktop-bar-tabs-before") return [1, 10].map((count) => ({
    name: count === 1 ? "desktop-bar-tabs-one" : "desktop-bar-tabs-many", go: { bot: "maple", panel: false },
    run: `(async () => {
      const get = s => document.querySelector(s);
      const wait = async (label, read) => {
        for (let i = 0; i < 100; i++) {
          const value = read();
          if (value) return value;
          await new Promise(r => setTimeout(r, 50));
        }
        throw new Error("Missing " + label);
      };
      const picture = i => document.querySelectorAll(".messages .basic-photos__open")[i];
      await wait("the row of ten files", () => picture(9));
      if (${only === "desktop-bar-tabs-before"}) {
        picture(${count - 1}).click();
        await wait("the sidebar picture", () => get(".side__file img")?.naturalWidth);
        return;
      }
      const active = ".top-tab[data-front]";
      for (let i = 0; i < ${count}; i++) {
        const name = picture(i).title;
        picture(i).click();
        await wait("tab " + name, () => get(active)?.title === name && get(".file-page img")?.naturalWidth);
        if (i + 1 < ${count}) {
          get(active + " [role=tab]").click();
          await wait("the conversation", () => get("main.conversation:not([hidden])"));
        }
      }
      const row = get(".top-tabs");
      if (row.children.length !== ${count} || (row.scrollWidth > row.clientWidth) !== ${count > 1}) throw new Error("Wrong tab count or overflow");
      if (document.querySelectorAll(".bell").length !== 1 || get(".window[data-side]")) throw new Error("A second bell or an open sidebar");
      const check = async (start, end, position) => {
        let bounds;
        await wait("the whole active tab inside the bar " + position, () => {
          const r = row.getBoundingClientRect(), selected = get(active).getBoundingClientRect();
          const actions = get(".conversation__actions").getBoundingClientRect();
          bounds = [start, r.left, selected.left, selected.right, r.right, actions.left, actions.right, end];
          return r.left >= start && r.right <= actions.left && actions.right <= end && selected.left >= r.left + 20 && selected.right <= r.right - 20;
        }).catch(e => { throw new Error(e.message + " " + bounds.join(", ")); });
      };
      const overlay = navigator.windowControlsOverlay, area = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
      const checkNative = () => check(area?.x ?? 0, area?.width ? area.right : innerWidth, "native");
      await checkNative();
      if (${count > 1}) {
        const cycle = async (back, index) => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true, shiftKey: back, cancelable: true }));
          await wait("Ctrl+Tab selection", () => row.children[index].hasAttribute("data-front"));
          await checkNative();
        };
        await cycle(false, 0);
        await cycle(true, ${count - 1});
        // Also exercise a compositor with its caption on the left. Restore the native geometry for the picture.
        const style = document.documentElement.style;
        style.setProperty("--bar-start", "138px"); style.setProperty("--bar-end", "16px");
        try {
          // Both layouts must reach the compositor, including the row's resize notification.
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          await check(138, innerWidth, "left");
        }
        finally { style.removeProperty("--bar-start"); style.removeProperty("--bar-end"); }
        await checkNative();
      }
    })()`,
  }));
  if (only === "desktop-bar" || only === "desktop-bar-before") {
    const go = { bot: "maple", panel: false }, before = only === "desktop-bar-before";
    const run = before ? undefined : DESKTOP_BAR;
    return [
      { name: "desktop-bar-chat", go, run },
      { name: "desktop-bar-side", go, run, press: ".conversation__actions > .round-button", after: `(async () => {
        await Promise.all(document.getAnimations().filter(a => a.effect?.target?.classList?.contains("window")).map(a => a.finished));
        if (!document.querySelector('.window[data-side="thin"]')) throw new Error("The sidebar did not open");
      })()` },
      { name: "desktop-bar-bell", go, run: before ? `document.querySelector(".bell > button").click()` : expectStrip(2) + BELL_CHECK() },
      { name: "desktop-bar-contrast", go, media: { "forced-colors": "active", "prefers-contrast": "more" }, run: (run ?? "") + '; document.querySelector(".bell > button").focus()' },
      { name: "small-window-desktop-bar", go, run },
    ];
  }
  if (only === "paste-picture") return [{ name: only, go: { bot: "maple", panel: false, strip: false }, run: `(async () => {
    const box = document.querySelector(".composer textarea");
    const paste = (file) => {
      const data = new DataTransfer();
      data.items.add(file);
      box.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    };
    const canvas = document.createElement("canvas");
    canvas.width = 360; canvas.height = 200;
    const pen = canvas.getContext("2d");
    pen.fillStyle = "#f3eddf"; pen.fillRect(0, 0, 360, 200);
    pen.fillStyle = "#234737"; pen.font = "28px system-ui"; pen.fillText("Shopping list", 20, 45);
    pen.font = "22px system-ui"; pen.fillText("Basil, tomatoes and pasta", 20, 100);
    const png = await new Promise((ok) => canvas.toBlob(ok));
    paste(new File([png], "Shopping list.png", { type: "image/png" }));
    for (let i = 0; i < 80 && !document.querySelector(".staged img"); i++) await new Promise((r) => setTimeout(r, 100));
    if (!document.querySelector(".staged img")) throw new Error("The pasted picture didn't appear");
    paste(new File([""], "Empty.png", { type: "image/png" }));
    for (let i = 0; i < 80 && !document.querySelector(".composer__why"); i++) await new Promise((r) => setTimeout(r, 100));
    if (!document.querySelector(".composer__why")) throw new Error("No reason for the empty picture");
  })()` }];
  // MOSS's look in one short run: a chat, one read half way, a card, a question, the strip's pages, the settings and a bot's look.
  if (only === "design") return SCENES.filter((x) => ["conversation", "long-scrolled", "question", "ma2-panel", "ma2-panel-routines", "ma2-panel-routine-new", "ma2-panel-routines-filled", "ma2-panel-agents", "ma2-panel-agents-filled", "ma2-panel-screen-filled", "ma2-panel-library", "ma2-panel-names", "ma2-bell", "ma2-file-tabs", "ma2-replies", "ma2-replies-thread", "ma2-replies-held", "settings-screen", "ma2-settings-bot"].includes(x.name))
    // The first window's card takes a moment to say how high it is.
    .map((x) => x.name !== "conversation" || x.run !== undefined ? x : { ...x, run: `(async () => { for (let i = 0; i < 100 && !(document.querySelector(".card iframe")?.offsetHeight > 100); i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 600)); })()` });
  // A connector of 25 tools (render.ts gives the fake engine one): on the Plugins page, on its page in Settings and on the Tools tab, each from
  // the start and at what can change things; and one that isn't connected yet.
  if (only?.startsWith("connector")) {
    const at = (selector: string): string => `(async () => { for (let i = 0; i < 80; i++) { const e = document.querySelector(${JSON.stringify(selector)}); if (e) { await new Promise((r) => setTimeout(r, 300)); e.style.scrollMarginTop = "72px"; e.scrollIntoView({ block: "start" }); return; } await new Promise((r) => setTimeout(r, 100)); } throw new Error("not there: ${selector.replace(/["`\\]/g, "'")}"); })()`;
    const plugins = { page: "plugins", strip: false } as const, settings = { page: "settings", section: "plugins", item: "plugin:mcp-notes.", strip: false } as const, tools = { page: "settings", section: "tools", item: "mcp-notes", strip: false } as const;
    const all: Scene[] = [
      { name: "connector-plugins", go: plugins, run: at("[data-plugin=mcp-notes]") },
      { name: "connector-plugins-changes", go: plugins, run: at("[data-plugin=mcp-notes] [data-group=can-change]") },
      { name: "connector-plugins-unmarked", go: plugins, run: at("[data-plugin=mcp-billing]") },
      { name: "connector-settings-unmarked", go: { ...settings, item: "plugin:mcp-billing." }, run: at(".cl-settings__plugin-tools") },
      { name: "connector-plugins-waiting", go: plugins, run: at("[data-plugin='moss/slack']") },
      { name: "connector-settings", go: settings, run: at(".cl-settings__plugin-tools") },
      { name: "connector-settings-changes", go: settings, run: at(".cl-settings__plugin-tools [data-group=can-change]") },
      { name: "connector-tools", go: tools, run: at("[data-item=mcp-notes]") },
      { name: "connector-tools-changes", go: tools, run: at("[data-item=mcp-notes] [data-group=can-change]") },
    ];
    return all.filter((s) => s.name.startsWith(only));
  }
  // The bot in the neutral colour: in the list between the others, over its conversation with a card in its colour, in its own
  // settings, and in the menu bar's panel.
  if (only === "face-ink") return [
    { name: "face-ink-card", go: { bot: "fern", panel: false, strip: false } },
    { name: "face-ink-settings", go: { bot: "fern", botPanel: false, panel: false, strip: false }, run: `(async () => {
      await ${LOOK_CHECK};
      if (!document.querySelector("[data-bot-look] [data-color=ink][aria-checked=true]")) throw new Error("The neutral colour was not selected");
    })()` },
    { name: "face-ink-menu", go: { menu: "fern" } },
  ];
  // The strip of bots in a world with the iPhone's own (render.ts): the bare window, a face's card, the search, a new bot, a bot's
  // menu, the person's menu, a page, and the page's rules on a system with a title bar of its own.
  if (only?.startsWith("sidebar")) {
    const go = { bot: "luna", panel: false, strip: false };
    const all: Scene[] = [
      { name: "sidebar-chat", go, run: `(async () => { for (const id of ["luna", "juniper", "tansy"]) window.moss.pinBot(id, false); })()` },
      { name: "sidebar-name", go, hover: '[data-bot-row="alpha"]' },
      { name: "sidebar-find", go, press: "[data-find-open]", opens: { row: ".finder .find", name: ".row__name" } },
      { name: "sidebar-new", go, press: '[aria-label="New bot"]' },
      { name: "sidebar-menu", go, run: `document.querySelector('[data-bot-row="tansy"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 50, clientY: 260 }))` },
      { name: "sidebar-person", go, press: "[data-person]" },
      { name: "sidebar-paused", lease: "paused", go, press: "[data-person]", after: `document.querySelector("[data-bots-run] [data-help-mark] button").click()` },
      { name: "sidebar-panel", go: { ...go, panel: true } },
      { name: "sidebar-plugins", go: { page: "plugins", strip: false } },
      { name: "sidebar-titled", go: { ...go, os: "other" }, hover: '[data-bot-row="ember"]' },
      { name: "sidebar-two", go: { ...go, crowd: 2 } },
      { name: "sidebar-thirty", go: { ...go, crowd: 30 }, run: `(() => { const l = document.querySelector(".rows"); l.scrollTop = (l.scrollHeight - l.clientHeight) / 2; })()` },
      { name: "sidebar-contrast", go, media: { "prefers-contrast": "more" } },
      { name: "sidebar-forced", go, media: { "forced-colors": "active" }, hover: '[data-bot-row="alpha"]' },
      { name: "sidebar-large", go, zoom: 1.75, hover: '[data-bot-row="tansy"]' },
      { name: "sidebar-pinned", go, run: `(async () => { for (const id of ["luna", "juniper", "tansy"]) window.moss.pinBot(id, true); await new Promise((r) => setTimeout(r, 600)); if (!document.querySelector("[data-bot-line]")) throw new Error("no line under the pinned bots"); })()` },
    ];
    return all.filter((x) => x.name.startsWith(only));
  }
  // The start page in its states, and at five moments of its leaving, over the window as it opens.
  if (only?.startsWith("start-")) return ["starting", "slow", "failed", 300, 480, 580, 720, 920].map((start) => ({
    name: `start-${start}`, go: { bot: "juniper", panel: false, strip: false, start },
  }));
  // What the engine has to tell the person (the fake engine has such a thing then, render.ts): the row with its bell and the dot of something new,
  // and its list.
  // The row is in the menu of the person's button. A window that already has the menu or the list open is left as it is there.
  const notices = (list: boolean) => `new Promise((ok, no) => {
    const row = () => document.querySelector("[data-notices-row]");
    if (!row()) document.querySelector("[data-person]").click();
    setTimeout(() => {
      if (!row()) return no(new Error("no row of notices"));
      if ((document.querySelector("[data-notices-list]") !== null) !== ${list}) row().click();
      ok(true);
    }, 400);
  })`;
  if (only === "notices") return [
    { name: "notices", go: { bot: "juniper", panel: false, strip: false }, run: notices(false) },
    { name: "notices-open", go: { bot: "juniper", panel: false, strip: false }, run: notices(true) },
  ];
  if (only === "pair-one") return ["scan", "words", "done", "cancelled"].map(stage => ({
    name: "pair-one-" + stage, go: { bot: "fern", panel: false },
  }));
  // Another environment's screen in the side panel: what + offers, the environments, one with two displays, the screen in the panel and
  // in control of it, with another bot open, and as large as the window. Opening one is the person's press.
  if (only?.startsWith("environment-screen")) {
    const go = { bot: "juniper", panel: true, side: "environment", strip: false };
    const steps = (body: string) => `(async () => {
      const find = async (selector) => { for (let i = 0; i < 60; i++) { const e = document.querySelector(selector); if (e) return e; await new Promise((r) => setTimeout(r, 100)); } throw new Error("nothing at " + selector); };
      ${body}
    })()`;
    // Another entry of the strip closes it, so each scene begins with the list.
    const close = `(await find('.side__rail [aria-label="Memory"]')).click(); await new Promise((r) => setTimeout(r, 200)); (await find('.side__rail [aria-label="Computer"]')).click(); await new Promise((r) => setTimeout(r, 200));`;
    const list = `${close} await find('[data-computer="Laptop"]');`;
    const laptop = '[data-computer="Laptop"]';
    const live = `await find("[data-screen-view][data-phase=live]"); await new Promise((r) => setTimeout(r, 1500));`;
    const control = `${live} (await find("[data-screen-take]")).click(); await find("[data-screen-control]");`;
    return [
      { name: "environment-screen-list", go, run: steps(list) },
      { name: "environment-screen-two-displays", go, run: steps(list), press: '[data-computer="Mini"]', after: steps(`if ((await find("[data-screen-displays]")).querySelectorAll("[data-display]").length !== 2) throw new Error("not its two displays");`) },
      { name: "environment-screen-panel", go, run: steps(list), press: laptop, after: steps(live) },
      { name: "environment-screen-control", go, run: steps(list), press: laptop, after: steps(control) },
      { name: "environment-screen-other-bot", go, run: steps(list), press: laptop, after: steps(`${live} const drawn = document.querySelector("[data-screen-view] canvas"); window.__mossTest.go({ bot: "maple", panel: true, side: "environment" }); await new Promise((r) => setTimeout(r, 800)); if (document.querySelector("[data-screen-view][data-phase=live] canvas") !== drawn) throw new Error("the screen did not stay with another bot");`) },
      { name: "environment-screen-large", go, run: steps(list), press: laptop, after: steps(`${control} (await find('.side__head button[aria-label="Fill the window"]')).click(); await new Promise((r) => setTimeout(r, 500)); if (!document.querySelector(".window[data-side-full]")) throw new Error("the panel did not fill the window");`) },
    ];
  }
  // A connector's page in a bot's message (MCP Apps): as it opens, after a person's press in it, scrolled away and back, and one that is gone.
  // What the engine says itself, in a Japanese window (render.ts `wordsJa`).
  // A picture that costs money: asked for on a card, its price being asked for, and drawn (render.ts `pictureCard`).
  if (only === "picture-card" || only === "picture-card-ja") {
    const at = (name: string, bot: string) => ({ name: `${only}-${name}`, go: { bot, panel: false, strip: false }, run: "new Promise((r) => setTimeout(r, 1500))" });
    return [at("asked", "maple"), at("pricing", "cobalt"), at("drawn", "fern")];
  }
  if (only === "words-ja") {
    const has = (word: string) => `(async () => { for (let i = 0; i < 80; i++) { if (document.body.innerText.includes(${JSON.stringify(word)})) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("not in Japanese: " + ${JSON.stringify(word)}); })()`;
    const page = (section: string, word: string) => ({ name: `words-ja-${section}`, go: { page: "settings" as const, section, strip: false }, run: has(word) });
    return [
      page("opensky", "操作中のアプリにポインタを表示"), page("telemetry", "エラー報告"), page("models", "ダウンロード中"), page("notifications", "スマートフォン"), page("levels", "承認レベル"), page("voice", "音声"),
      { name: "words-ja-card", go: { bot: "fern", panel: false, strip: false }, run: "new Promise((r) => setTimeout(r, 1500))" },
      { name: "words-ja-bell", go: { bot: "juniper", panel: false, strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 1200)); document.querySelector(".bell > button").click(); await new Promise((r) => setTimeout(r, 400)); })()` },
    ];
  }
  if (only === "language-3") {
    const ready = (selector: string, word: string) => `(async () => {
      for (let i = 0; i < 80; i++) {
        const node = document.querySelector(${JSON.stringify(selector)});
        if (node && node.getBoundingClientRect().height > 0 && (node.getAttribute("aria-label") || node.innerText).includes(${JSON.stringify(word)})) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("Missing Japanese control on " + ${JSON.stringify(selector)});
    })()`;
    return [
      { name: "language-3-connector", go: { bot: "fern", panel: false, strip: false }, run: ready(".mcp-page__frame", "からのページ") },
      { name: "language-3-gone", go: { bot: "cobalt", panel: false, strip: false }, run: ready(".mcp-page--gone", "もう一度頼む") },
      { name: "language-3-recovery", go: { bot: "wren", panel: false, strip: false }, run: ready(".error-card", "チャットを要約") },
    ];
  }
  // What MOSS says in one line: a conversation the search couldn't read (among what was found, and with nothing found), a key that came from another
  // environment, and the library's size. `-ja`: in Japanese, with the engine that says so (render.ts).
  if (only === "told-lines" || only === "told-lines-ja") {
    const search = (words: string) => `(async () => {
      const until = async (selector) => { for (let i = 0; i < 150; i++) { const el = document.querySelector(selector); if (el) return el; await new Promise((r) => setTimeout(r, 100)); } throw new Error("Missing " + selector); };
      if (!document.querySelector(".finder")) (await until("[data-find-open]")).click();
      const field = await until(".finder input[type=search]");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(words)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
      (await until("[data-missed]")).scrollIntoView({ block: "end" });
      await new Promise((r) => setTimeout(r, 400));
    })()`;
    const shown = (selector: string) => `(async () => {
      for (let i = 0; i < 80; i++) { const el = document.querySelector(${JSON.stringify(selector)}); if (el) { el.scrollIntoView({ block: "center" }); return; } await new Promise((r) => setTimeout(r, 100)); }
      throw new Error("Missing " + ${JSON.stringify(selector)});
    })()`;
    return [
      { name: `${only}-search`, go: { bot: "fern", panel: false, strip: false }, run: search("morning") },
      { name: `${only}-search-none`, go: { bot: "fern", panel: false, strip: false }, run: search("zeppelin") },
      { name: `${only}-key`, go: { page: "settings", section: "keys", strip: false }, run: shown("[data-key-row^='moss/model-anthropic']") },
      { name: `${only}-library`, go: { page: "settings", section: "library", strip: false }, run: "new Promise((r) => setTimeout(r, 1000))" },
    ];
  }
  if (only === "cloud-ja") return [{ name: "cloud-ja-settings", cards: "cloud-on", go: { page: "settings", section: "keys", strip: false, guide: false }, run: CLOUD_ROW(false) }];
  if (only === "bot-page") return [
    { name: "bot-page-open", go: { bot: "fern", panel: false, strip: false }, run: "new Promise((r) => setTimeout(r, 1500))" },
    { name: "bot-page-pressed", go: { bot: "fern", panel: false, strip: false }, run: "new Promise((r) => setTimeout(r, 1500))", inPage: { press: "#n", says: "Walks, week 2" } },
    { name: "bot-page-told", go: { bot: "fern", panel: false, strip: false }, run: "new Promise((r) => setTimeout(r, 1500))", inPage: { press: "#t", says: "Told" } },
    { name: "bot-page-again", go: { bot: "fern", panel: false, strip: false }, run: "(async () => { const m = document.querySelector('.messages'), w = (ms) => new Promise((r) => setTimeout(r, ms)); await w(1500); m.scrollTop = 0; await w(400); m.scrollTop = m.scrollHeight; await w(400); })()" },
    { name: "bot-page-gone", go: { bot: "cobalt", panel: false, strip: false }, run: "new Promise((r) => setTimeout(r, 1000))" },
  ];
  if (only === "bot-blocks") return [...([["choices", "maple"], ["links", "fern"], ["map", "cobalt"], ["session", "onyx"], ["photos", "kite"], ["choices", "brook"], ["choices", "juniper"], ["map", "ada"]] as const).map(([part, bot]) => ({
    name: `bot-blocks-${({ brook: "choices-long", juniper: "words-choices", ada: "words-all" } as Record<string, string>)[bot] ?? part}`, go: { bot, panel: false, strip: false },
    run: `(async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-part="${part}"] button')) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("Missing bot part: ${part}");
    })()`,
    ...(bot === "cobalt" ? { press: "[data-load-streets]", after: `(async () => {
      for (let i = 0; i < 95 && !document.querySelector(".basic-map__source"); i++) await new Promise(resolve => setTimeout(resolve, 100));
    })()` } : {}),
  })), ...([["sage", "paragraphs"], ["basil", "list"], ["clove", "table"]] as const).map(([bot, page]) => ({
    name: `bot-blocks-words-${page}`, go: { bot, panel: false, strip: false }, run: `(async () => {
      const bubbles = ${page === "table" ? 4 : 3};
      for (let i = 0; i < 80 && document.querySelectorAll(".messages [data-bubble=bot]").length < bubbles; i++) await new Promise((r) => setTimeout(r, 100));
      if (document.querySelectorAll(".messages [data-bubble=bot]").length !== bubbles) throw new Error("The answer is not its bubbles");
    })()`,
  })), { name: "bot-blocks-words-all-top", go: { bot: "ada", panel: false, strip: false }, run: `(async () => { await new Promise((r) => setTimeout(r, 900)); document.querySelector(".messages").scrollTop = 0; })()` }, { name: "bot-blocks-answers", go: { bot: "wren", panel: false, strip: false }, run: `(async () => {
    for (let i = 0; i < 80; i++) {
      if (document.querySelectorAll("[data-answer]").length === 3) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Missing the person's answers");
  })()` }];
  // A table in a bot's answer, and the block that points to coding sessions (scripts/bot-tables.ts holds what they say). A wide one is
  // drawn as it opens and with its last column in sight; a long one from its top and with its heads kept while it passes.
  if (only === "bot-tables") {
    const scene = (name: string, bot: string, wait: string, then = "") => ({ name, go: { bot, panel: false, strip: false }, run: `(async () => {
      for (let i = 0; i < 80 && !document.querySelector(${JSON.stringify(wait)}); i++) await new Promise((r) => setTimeout(r, 100));
      if (!document.querySelector(${JSON.stringify(wait)})) throw new Error("Missing: ${name}");
      const messages = document.querySelector(".messages");
      if (messages.scrollWidth > messages.clientWidth) throw new Error("The conversation moves sideways");
      ${then}
    })()` });
    const TABLE = ".messages .bubble--table tbody td", far = `document.querySelector(".bubble--table .cl-conv-md__table").scrollLeft = 9999;`;
    return [
      ...([["two", "maple"], ["four", "brook"], ["seven", "fern"], ["words", "cobalt"], ["writing", "kite"]] as const).map(([name, bot]) => scene(`bot-tables-${name}`, bot, TABLE)),
      scene("bot-tables-seven-end", "fern", TABLE, far), scene("bot-tables-words-end", "cobalt", TABLE, far),
      scene("bot-tables-thirty", "onyx", TABLE, "messages.scrollTop = 0;"),
      scene("bot-tables-thirty-middle", "onyx", TABLE, "messages.scrollTop = 0; await new Promise((r) => setTimeout(r, 200)); messages.scrollTop = 420;"),
      scene("bot-tables-card", "juniper", ".messages .cl-conv-ui__table td"),
      ...([["one", "sage"], ["three", "basil"]] as const).map(([name, bot]) => scene(`bot-sessions-${name}`, bot, ".basic-session [data-agent-mark]")),
      scene("bot-sessions-gone", "clove", ".basic-session[data-missing]"),
      ...([["short", "hazel"], ["long", "linden"], ["steps", "rowan"]] as const).map(([name, bot]) => scene(`bot-code-${name}`, bot, ".bubble--code [data-code]")),
      scene("bot-code-links", "olive", TABLE),
    ];
  }
  // A reply's files that lie on other environments (scripts/render.ts says which).
  if (only === "bot-files") return [{ name: only, go: { bot: "maple", panel: false, strip: false }, run: `(async () => {
    for (let i = 0; i < 80 && document.querySelector(".reply-files__get") === null; i++) await new Promise((r) => setTimeout(r, 100));
    if (document.querySelectorAll(".reply-files__chip").length !== 4 || document.querySelector(".reply-files__get") === null) throw new Error("Missing the files");
  })()` }];
  // The pictures of one message in their row (scripts/render.ts).
  if (only === "photo-row") return ([["five", "maple", 5], ["five-on", "maple", 5], ["two", "onyx", 2], ["one", "kite", 0], ["titled", "fern", 5], ["mixed", "cobalt", 4]] as const).map(([name, bot, cards]) => ({
    name: `photo-row-${name}`, go: { bot, panel: false, strip: false }, run: `(async () => {
      const all = (of) => document.querySelectorAll(".messages " + of);
      for (let i = 0; i < 80 && all(${cards === 0 ? '".reply-files__picture"' : '".basic-photos__open"'}).length === 0; i++) await new Promise((r) => setTimeout(r, 100));
      if (all(".basic-photos__open").length !== ${cards} || all(".basic-photos").length !== ${cards === 0 ? 0 : 1}) throw new Error("Not one row of ${cards}");
      const track = all(".basic-photos__track")[0];
      if (track) track.scrollLeft = ${name === "five-on" ? "track.scrollWidth" : "0"};
      await new Promise((r) => setTimeout(r, 500));
    })()`,
  }));
  if (only === "openui-transcript") return [{
    name: only, go: { bot: "maple", panel: false, strip: false },
    run: `(async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-bubble="bot"] .cl-conv-ui__table') && document.querySelector('.cl-conv-ui__button[data-variant="primary"]:enabled')) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("The visual reply did not render");
    })()`,
  }, {
    name: "openui-choices", go: { bot: "fern", panel: false, strip: false },
    run: `(async () => {
      for (let i = 0; i < 80; i++) {
        const radio = document.querySelector('.cl-conv-ui input[value="brisk"]:enabled');
        const coffee = document.querySelector('.cl-conv-ui input[value="coffee"]:enabled');
        if (radio && coffee) {
          if (!radio.checked) radio.click();
          if (!coffee.checked) coffee.click();
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("The walk options did not render");
    })()`,
  }, ...([["notes", "cobalt", ".cl-conv-ui__list"], ["fields", "onyx", "textarea"], ["bars", "ada", ".cl-conv-ui__bar"], ["lines", "kite", ".cl-conv-ui__line"]] as const).map(([key, bot, selector]) => ({
    name: "openui-" + key, go: { bot, panel: false, strip: false },
    run: `(async () => {
      for (let i = 0; i < 80; i++) {
        if (document.querySelector('[data-bubble="bot"] .cl-conv-ui ' + ${JSON.stringify(selector)})) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error("Missing visual reply: ${key}");
    })()`,
  }))];
  if (only === "face-asleep") return [
    { name: "face-asleep-panel", go: { bot: "juniper", botPanel: false, panel: false, strip: false }, run: LOOK_CHECK },
    { name: "face-asleep-list", go: { bot: "onyx", botPanel: false, panel: false, strip: false } },
  ];
  // The dedicated fixture has a saved capsule face. The shape row previews it on every body.
  if (only === "face-capsule") return [{
    name: only, go: { bot: "juniper", botPanel: false, panel: false, strip: false },
    run: `(async () => {
      await ${LOOK_CHECK};
      if (!document.querySelector("[data-bot-look] [data-eyes=capsule][aria-checked=true]")) throw new Error("Capsule eyes were not selected");
    })()`,
  }];
  return only === undefined || only === "" ? SCENES.filter((x) => !x.name.startsWith("readme-") && !x.name.startsWith("pair-") && !x.name.startsWith("site-") && !x.name.startsWith("cloud-")) : SCENES.filter((x) => only.split(",").some((p) => x.name.startsWith(p.trim())));
}

/** Words that must never be in a README picture: the test world's phrases, temp and home paths, a runner's or a machine's name,
 *  a placeholder address, a key's prefix. Case-sensitive. */
export const README_LEAK = /ACCEPT(ANCE)?-|\/private\/|\/var\/folders|\/Users\/|clv-ui-|Untitled session|to see it wrap|Long message|example\.(com|test|invalid)|\brunner\b|Mac-\d|\.local\b|sk-ant-|someone/;

/** Page script: the words a frame shows (its text, and every title, label, placeholder, alt and field value). */
const WORDS = `(() => {
  const out = [document.body ? document.body.innerText : ""];
  for (const e of document.querySelectorAll("[title], [aria-label], [placeholder], [alt]")) for (const a of ["title", "aria-label", "placeholder", "alt"]) { const v = e.getAttribute(a); if (v) out.push(a + ": " + v); }
  for (const e of document.querySelectorAll("input, textarea, select")) if (e.value) out.push("value: " + e.value);
  return out.join("\\n");
})()`;

/** The file a scene's picture goes to. */
/** What moved, side by side: sixteen frames from the press on, each the chat's lower part. */
async function filmOf(film: readonly { at: number; image: NativeImage }[], width: number): Promise<NativeImage | undefined> {
  const first = film[0];
  if (first === undefined) return undefined;
  const shots = [250, 330, 370, 410, 460, 520, 600, 720, 900, 1_300, 2_750, 2_830, 2_880, 2_940, 3_050, 3_600].map((ms) => film.findLast((f) => f.at - first.at <= ms)!.image);
  const scale = first.image.getSize().width / width, wide = Math.min(800, width - 76), cut = shots.map((image) => {
    const { width: w, height: h } = image.getSize(), x = Math.round(((width + 76 - wide) / 2) * scale), y = Math.round(h * 0.3);
    return image.crop({ x, y, width: Math.min(w - x, Math.round(wide * scale)), height: h - y }).resize({ width: 480 });
  });
  const { width: w, height: h } = cut[0]!.getSize(), across = 4, down = Math.ceil(cut.length / across), all = Buffer.alloc(w * across * h * down * 4, 255);
  cut.forEach((image, i) => {
    const from = image.toBitmap(), left = (i % across) * w, top = Math.floor(i / across) * h, high = image.getSize().height;
    for (let y = 0; y < Math.min(h, high); y++) from.copy(all, ((top + y) * w * across + left) * 4, y * w * 4, (y + 1) * w * 4);
  });
  return (await import("electron")).nativeImage.createFromBitmap(all, { width: w * across, height: h * down });
}

export function sceneFile(scene: string, theme: string, size: string): string {
  if (scene.startsWith("readme-")) return theme === "dark" ? `${scene}-dark.png` : `${scene}.png`;
  return `${scene.startsWith("ma2-") ? "" : "moss-"}${scene}-${theme}-${size}.png`;
}

export const SIZES = [{ name: "usual", width: 1280, height: 820 }, { name: "narrow", width: 760, height: 820 }, { name: "wide", width: 1440, height: 900 }] as const;
/** The widths the layout measure covers: usual and narrow, just above the narrow breakpoint, and the window's minimum. */
const MEASURE_SIZES = [...SIZES, { name: "w1000", width: 1000, height: 820 }, { name: "w901", width: 901, height: 820 }, { name: "w640", width: 640, height: 480 }] as const;

/** Page script: adds classic scroll bars to this document, then lists what scrolls sideways (the page's own width too). */
const MEASURE = `(() => {
  if (!document.getElementById("__classic")) {
    const st = document.createElement("style");
    st.id = "__classic";
    st.textContent = "::-webkit-scrollbar { width: 15px; height: 15px; background: #888 } ::-webkit-scrollbar-thumb { background: #444 }";
    document.head.append(st);
  }
  const name = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\\s+/).join(".") : "");
  const over = [];
  for (const e of document.querySelectorAll("*")) {
    const cs = getComputedStyle(e);
    if ((cs.overflowX === "auto" || cs.overflowX === "scroll") && e.scrollWidth > e.clientWidth && e.clientWidth > 0) {
      // The widest things inside it, so a failure names what is too wide.
      const box = e.getBoundingClientRect();
      const wide = [...e.querySelectorAll("*")].filter((c) => c.getBoundingClientRect().right > box.right + 1).slice(0, 4).map((c) => name(c) + " " + Math.round(c.getBoundingClientRect().width) + "px");
      over.push({ el: name(e), scrollWidth: e.scrollWidth, clientWidth: e.clientWidth, wide });
    }
  }
  const r = document.documentElement;
  const b = document.body;
  return { over, page: { scrollWidth: Math.max(r.scrollWidth, b.scrollWidth), clientWidth: r.clientWidth }, innerWidth: window.innerWidth };
})()`;

/** The theme a render is drawing (light, then dark): while it is set, main's applyTheme leaves the window's theme alone. */
export const renderTheme: { held?: "light" | "dark" } = {};

export async function runRender(o: { win: BrowserWindow; engine: MossEngine; dir: string; log: (l: string) => void; logLines: string[] }): Promise<void> {
  const { win, engine } = o;
  mkdirSync(o.dir, { recursive: true });
  const ready = await until(async () => {
    const v = engine.view();
    if (v.connection.kind !== "connected" || v.bots.length === 0) return false;
    return (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0;
  }, 30_000);
  const written: string[] = [];
  const measured: Record<string, unknown>[] = [];
  /** The window has loaded and no picture was taken since (`opened`). */
  let loaded = true;
  // A scene that opened a form or said a refusal leaves the window as it was found for the next one.
  const reset = async (scene: Scene): Promise<void> => {
    if (scene.account !== undefined) rmSync(join(o.dir, ACCOUNT_SIGNED_OUT_FILE), { force: true });
    if (scene.lease !== undefined) rmSync(join(o.dir, LEASE_FILE), { force: true });
    if (scene.computer !== undefined) rmSync(join(o.dir, COMPUTER_FILE), { force: true });
    if (scene.models !== undefined) rmSync(join(o.dir, LONG_MODELS_FILE), { force: true });
    if (scene.talk !== undefined) { rmSync(join(o.dir, TALK_FILE), { force: true }); await sleep(400); }
    if (scene.replies !== undefined) { rmSync(join(o.dir, REPLIES_FILE), { force: true }); await sleep(400); }
    if (scene.talk === undefined && scene.replies === undefined && scene.run === undefined && scene.card === undefined && scene.said === undefined && scene.account === undefined && scene.lease === undefined && scene.computer === undefined && scene.models === undefined && scene.hover === undefined && scene.press === undefined) return;
    if (scene.hover !== undefined || scene.press !== undefined) win.webContents.sendInputEvent({ type: "mouseMove", x: 400, y: 5 });
    // A bot's unsent words outlive a reload (main keeps them per bot): emptied, so the next scene starts with none.
    await win.webContents.executeJavaScript(`(() => {
      const t = document.querySelector("[data-composer] textarea");
      if (!t || !t.value) return;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "");
      t.dispatchEvent(new Event("input", { bubbles: true }));
    })()`).catch(() => undefined);
    win.webContents.reload();
    loaded = true;
    await sleep(500);
    await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0, 15_000);
  };
  /** After a load, MOSS's opening page has left the window, and the frames show it. The bots are drawn under that page while it still plays its way
   *  out; and a runner's first frames come seconds after what they show, so a picture was of the page's empty ground, or of its fading, long after it
   *  was gone. So a mark is put in the page until a frame has it, and taken away until a frame is without it. */
  const opened = async (): Promise<boolean> => {
    if (!loaded) return true;
    loaded = false;
    if (!(await until(async () => await win.webContents.executeJavaScript(`document.getElementById("moss-start") === null`).catch(() => false) === true, 30_000))) return false;
    const marked = async (): Promise<boolean | undefined> => {
      // Right after the window took another size or theme there is no frame to read yet, and that throws: asked again.
      const frame = await win.webContents.capturePage({ x: 0, y: 0, width: 8, height: 8 }).catch(() => undefined);
      if (frame === undefined || frame.isEmpty()) return undefined;
      const [red, green, blue] = meanOf(frame, 1, { x: 2, y: 2, w: 4, h: 4 });
      return red! > 180 && green! < 90 && blue! > 180;
    };
    // Keep the probe's known colour when the rest of the window uses the system's forced palette.
    await win.webContents.executeJavaScript(`(() => { const m = document.documentElement.appendChild(document.createElement("div")); m.id = "moss-frame-mark"; m.style.cssText = "position:fixed;left:0;top:0;width:16px;height:16px;forced-color-adjust:none;background:#f0f;z-index:2147483647"; })()`);
    const shown = await until(async () => await marked() === true, 30_000);
    await win.webContents.executeJavaScript(`document.getElementById("moss-frame-mark")?.remove()`);
    return shown && await until(async () => await marked() === false, 30_000);
  };
  let scriptFailed = false;
  if (ready) {
    win.webContents.setFrameRate(30);
    let cardSetNow: string = "default";
    rmSync(join(o.dir, CARD_SET_FILE), { force: true });
    rmSync(join(o.dir, LONG_MODELS_FILE), { force: true });
    rmSync(join(o.dir, REPLIES_FILE), { force: true });
    // MOSS_RENDER_SCENES: a prefix to draw only some scenes (`ma2-`); the README's (`readme-`) are light and the usual size only.
    const only = process.env.MOSS_RENDER_SCENES;
    const readme = only !== undefined && only.startsWith("readme-");
    const website = only?.startsWith("site-") === true;
    /** A real press (the window's own input events, as a person's click) on the first element that matches `selector`, brought into view; false when there is none. */
    // Cross-process frames do not receive Electron's sendInputEvent mouse
    // path. Use Chromium input only on the offscreen unpackaged fixture.
    const pairInput = async (type: "mouseMoved" | "mousePressed" | "mouseReleased", point: { x: number; y: number }) => {
      if (app.isPackaged || !win.webContents.isOffscreen() || !only?.startsWith("pair-")) throw new Error("Pairing input needs the offscreen fixture");
      const input = win.webContents.debugger;
      if (!input.isAttached()) input.attach("1.3");
      await input.sendCommand("Input.dispatchMouseEvent", { type, ...point, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) });
    };
    // A connector's page is in a process of its own: its press goes through that frame's own session, as a card's in the acceptance run. The latest frame's.
    let pageSession: string | undefined, listens = false;
    const pressInPage = async (at: { x: number; y: number }): Promise<boolean> => {
      if (app.isPackaged || !win.webContents.isOffscreen()) throw new Error("A page's press needs the offscreen fixture");
      const input = win.webContents.debugger;
      if (!input.isAttached()) input.attach("1.3");
      if (!listens) {
        listens = true;
        input.on("message", (_e, method, params: { sessionId?: string; targetInfo?: { url?: string } }) => { if (method === "Target.attachedToTarget" && params.targetInfo?.url?.startsWith("moss-page://") === true) pageSession = params.sessionId; else if (method === "Target.detachedFromTarget" && params.sessionId === pageSession) pageSession = undefined; });
      }
      // Asked anew each time: a frame that came with a reload isn't told of by itself.
      pageSession = undefined;
      for (const autoAttach of [false, true]) await Promise.race([input.sendCommand("Target.setAutoAttach", { autoAttach, waitForDebuggerOnStart: false, flatten: true }), sleep(2_000)]);
      for (let i = 0; i < 30 && pageSession === undefined; i++) await sleep(100);
      if (pageSession === undefined) return false;
      const session = pageSession;
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) { await Promise.race([input.sendCommand("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 }, session).catch((err: unknown) => { o.log(`render: a page's press: ${String(err)}`); }), sleep(2_000)]); await sleep(80); }
      return true;
    };
    const pressOn = async (selector: string): Promise<boolean> => {
      const at = await win.webContents.executeJavaScript(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`).catch(() => null) as { x: number; y: number } | null;
      if (at === null) return false;
      await sleep(200);
      win.webContents.sendInputEvent({ type: "mouseMove", x: at.x, y: at.y });
      await sleep(100);
      win.webContents.sendInputEvent({ type: "mouseDown", x: at.x, y: at.y, button: "left", clickCount: 1 });
      win.webContents.sendInputEvent({ type: "mouseUp", x: at.x, y: at.y, button: "left", clickCount: 1 });
      await sleep(300);
      return true;
    };
    // What an update that doesn't work says: MOSS's banner here, MOSS Code's words and both start pages from scripts/update-pages.ts.
    if (only?.startsWith("update-words")) {
      const save = async (from: BrowserWindow, name: string): Promise<void> => {
        await sleep(1_200);
        const file = `${only}-${name}-usual.png`;
        writeFileSync(join(o.dir, file), (await from.webContents.capturePage()).toPNG());
        written.push(file);
      };
      const release = "1.4.0", ways = ["download", "packages", "place", "room"] as const;
      const says = [...ways.map((way) => ({ name: way as string, ...releaseBanner({ kind: "cannot", needs: release, way }) })), { name: "engine", ...releaseBanner({ kind: "engine-down", incoming: release }) }, { name: "not-started", kind: "unavailable" as const, reason: windowText("moss.bots.connection.notStarted") },
        { name: "notes", ...releaseBanner({ kind: "cannot", needs: release, way: "notes", folder: "/home/sam/.moss", why: "EACCES: permission denied" }) },
        { name: "back", ...releaseBanner({ kind: "cannot", needs: release, way: "back", from: release }), update: updateLine({ kind: "cannot", needs: release, way: "back" }, { kind: "none" }, undefined, undefined) },
        { name: "offered", kind: "connected" as const, reason: updateLine(undefined, { kind: "ready", back: true }, release, release)!.text!, update: updateLine(undefined, { kind: "ready", back: true }, release, release) },
        { name: "no-token", kind: "unavailable" as const, reason: windowText("moss.bots.connection.why.starting") }, { name: "unproven", kind: "unavailable" as const, reason: windowText("moss.bots.connection.why.unverified") }];
      scriptFailed ||= !(await opened());
      const pages = join(o.dir, "pages");
      // (The class from the window at hand: tests without Electron read this file.)
      const Window = win.constructor as typeof BrowserWindow;
      const other = new Window({ show: false, width: 1280, height: 820, useContentSize: true, webPreferences: { offscreen: true, sandbox: true } });
      for (const theme of ["light", "dark"] as const) {
        renderTheme.held = theme;
        nativeTheme.themeSource = theme;
        for (const s of says) {
          engine.setConnection(s.kind, s.kind === "connected" ? undefined : s.reason);
          engine.setUpdate("update" in s ? s.update : undefined);
          const there = await until(async () => await win.webContents.executeJavaScript(`[...document.querySelectorAll(".banner")].some((e) => e.textContent.startsWith(${JSON.stringify(s.reason)}))`).catch(() => false) as boolean, 10_000);
          if (!there) { scriptFailed = true; console.error("update-words: MOSS's window doesn't show", s.name); }
          await save(win, `moss-${s.name}-${theme}`);
        }
        engine.setConnection("connected");
        engine.setUpdate(undefined);
        for (const page of readdirSync(pages).filter((f) => f.endsWith(".html")).sort()) {
          await other.loadFile(join(pages, page));
          await save(other, `${page.slice(0, -5)}-${theme}`);
        }
      }
      other.destroy();
      writeFileSync(join(o.dir, "render-run.json"), JSON.stringify({ ok: !scriptFailed, written, log: o.logLines.slice(-120) }, null, 2));
      app.exit(0);
      return;
    }
    // Layout does not depend on the colours: the measure looks at the light theme only.
    for (const theme of process.env.MOSS_RENDER_MEASURE === "1" || (readme && only !== "readme-chat") ? ["light" as const] : ["light", "dark"] as const) {
      // The render's theme holds: a page that reads the person's look (the window at each load, Settings at each open) no longer
      // sets it back to the engine's (the fake's "system", light on a runner), which drew every scene after one of those light.
      renderTheme.held = theme;
      nativeTheme.themeSource = theme;
      for (const size of process.env.MOSS_RENDER_MEASURE === "1" ? MEASURE_SIZES : only?.startsWith("desktop-bar") ? [{ name: "wide", width: 1512, height: 949 } as const, SIZES[1]] : only?.startsWith("two-cards") ? [{ name: "usual", width: 900, height: 600 } as const] : only === "warnings-dismiss" || only?.startsWith("private-entry") || only?.startsWith("triggers") || only === "paste-picture" || only === "photo-row" || only?.startsWith("file-") || only === "page-watch-before" || only === "page-watch-after" ? [{ name: "usual", width: 1512, height: 949 } as const] : readme ? SIZES.slice(0, 1) : website ? SIZES.slice(0, 2) : SIZES) {
        win.setContentSize(size.width, size.height);
        const scenes = partOf(scenesFor(only), process.env.MOSS_RENDER_PART).flatMap(scene => scene.name === "menu-bar-card" && only === "menu-bar-card" && size.name === "usual"
          ? [1, 2, 3].map(n => ({ ...scene, name: scene.name + "-" + n, go: { ...scene.go, menu: "juniper-" + n } })) : [scene]);
        for (const scene of scenes) {
          if (scene.name === "pair-card-short" && size.name === "narrow") win.setContentSize(size.width, 600);
          const small = scene.name.startsWith("small-window");
          if (small && only?.startsWith("desktop-bar") && size.name === "wide") continue;
          engine.setSmall(small);
          win.setMinimumSize(small ? SMALL_MIN.width : 640, small ? SMALL_MIN.height : 480);
          if (small) win.setContentSize(SMALL_SIZE.width, SMALL_SIZE.height); else if (win.getContentSize()[0] === SMALL_SIZE.width) win.setContentSize(size.width, size.height);
          if (scene.account !== undefined) {
            // The engine answers signed out from the next read: the window reads it afresh.
            writeFileSync(join(o.dir, ACCOUNT_SIGNED_OUT_FILE), "signed-out");
            win.webContents.reload();
            loaded = true;
            await sleep(500);
            await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0, 15_000);
          }
          if (scene.lease !== undefined) {
            // The engine's `main.get` answers this lease from the next read: the window reads it afresh.
            writeFileSync(join(o.dir, LEASE_FILE), scene.lease);
            win.webContents.reload();
            loaded = true;
            await sleep(500);
            await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0, 15_000);
          }
          if (scene.computer !== undefined) {
            writeFileSync(join(o.dir, COMPUTER_FILE), scene.computer);
            win.webContents.reload();
            loaded = true;
            await sleep(500);
            await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0, 15_000);
          }
          if (scene.talk !== undefined) {
            writeFileSync(join(o.dir, TALK_FILE), `${scene.talk} ${scene.name} ${theme} ${size.name}`);
            await sleep(400);
            win.webContents.reload();
            loaded = true;
            await sleep(500);
            await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0, 15_000);
          }
          if (scene.replies !== undefined) {
            // The engine's conversation is another one from now on: the window reads it afresh.
            writeFileSync(join(o.dir, REPLIES_FILE), scene.replies === true ? "" : scene.replies);
            await sleep(400);
            win.webContents.reload();
            loaded = true;
            await sleep(500);
            await until(async () => (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0, 15_000);
          }
          if (scene.localFiles !== undefined) { writeFileSync(join(o.dir, LOCAL_FILES_FILE), scene.localFiles); await sleep(1_000); }
          // The long model list: read by the bot panel when it opens (the scene's `go`), so no reload is needed first.
          if (scene.models === "long") writeFileSync(join(o.dir, LONG_MODELS_FILE), "long");
          const setCards = async (wantCards: string) => {
            if (wantCards === cardSetNow) return;
            writeFileSync(join(o.dir, CARD_SET_FILE), wantCards);
            cardSetNow = wantCards;
            await sleep(1_500);
          };
          await setCards(scene.cardsLater === true ? "none" : scene.cards ?? "default");
          {
            // A runner may ask for less transparency: the pictures are of a computer that asks for nothing the scene doesn't say. Only the bar's backing is
            // read as the runner draws it.
            const page = win.webContents.debugger;
            if (!page.isAttached()) page.attach("1.3");
            const features = scene.barProbe === true ? {} : { "prefers-reduced-transparency": "no-preference", "prefers-contrast": "no-preference", "forced-colors": "none", ...scene.media };
            await page.sendCommand("Emulation.setEmulatedMedia", { features: Object.entries(features).map(([name, value]) => ({ name, value })) });
            win.webContents.setZoomFactor(scene.zoom ?? 1);
          }
          // What the last scene opened is put away: its file tabs, the bell's list.
          await win.webContents.executeJavaScript(`document.querySelectorAll('.top-tab__close, .bell > button[aria-expanded="true"]').forEach((b) => b.click()); if (document.querySelector('.thread, .held')) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => undefined);
          await win.webContents.executeJavaScript(`window.__mossTest && window.__mossTest.go(${JSON.stringify({ calm: true, ...scene.go })})`).catch(() => undefined);
          if (!(await opened())) { scriptFailed = true; console.error("MOSS's opening page did not leave the frames", scene.name); }
          let approvalReport = "";
          const menuCard = scene.name.startsWith("menu-bar-card") && process.env.MOSS_RENDER_MEASURE !== "1";
          if (menuCard) {
            // Wait for this newly mounted document, not the last card of the same ID.
            // Answer readiness requires a real pointer and is independent of paint.
            const start = Date.now();
            const laidOut = await until(async () => cardFits(await cardLayout(win)), 10000);
            if (!laidOut) scriptFailed = true;
            approvalReport = laidOut ? ` | approval ready in ${Date.now() - start} ms` : " | approval layout timed out";
            const composited = laidOut && await awaitMenuComposite(win);
            if (!composited) scriptFailed = true;
            approvalReport += composited ? `, composited in ${Date.now() - start} ms` : ", missing parent frame";
            // Sample once after a full opening interval. A blank card fails the picture.
            await sleep(360);
          } else await sleep(process.env.MOSS_RENDER_MEASURE === "1" ? 1_000 : 1_600);
          if (scene.cardsLater === true) await setCards(scene.cards ?? "default");
          if (only === "pair-one") {
            // The same app, bot and DOM node throughout. Only the fake engine
            // changes state. The test does not press either sealed button.
            const marker = join(o.dir, PAIR_SCAN_FILE);
            const stage = scene.name.slice("pair-one-".length);
            const scan = stage === "scan" || stage === "cancelled";
            if (scan) {
              writeFileSync(marker, "scan");
              const started = await engine.pairBegin("fern");
              rmSync(marker, { force: true });
              if (!started.ok) throw new Error("Could not start the fixture pairing");
            } else writeFileSync(marker, stage);
            const has = (selector: string) => until(() => win.webContents.executeJavaScript(
              `!!document.querySelector(${JSON.stringify(".messages [data-chat-pair] " + selector)})`
            ), 10000);
            if (scan && !await has("[data-pair-qr]")) throw new Error("Missing pairing QR");
            if (scan) await win.webContents.executeJavaScript(
              'document.querySelector(".messages [data-chat-pair]").dataset.originalSlot = "yes"');
            if (stage === "cancelled") await engine.pairCancel();
            const comparing = stage === "words";
            if (comparing && !await has("[data-card-painted] iframe[data-card-frame]")) throw new Error("Missing sealed comparison");
            if (!comparing && stage !== "scan" && !await has("[data-pair-ended]")) throw new Error("Missing pairing result");
            await sleep(600);
            const single = await win.webContents.executeJavaScript(`(() => {
              const slot = document.querySelector(".messages [data-chat-pair][data-original-slot]");
              return !!slot && document.querySelectorAll("[data-chat-pair]").length === 1 &&
                document.querySelectorAll("[data-device-confirmation]").length === ${comparing ? 1 : 0} &&
                document.querySelectorAll("[data-pairing]").length === ${stage === "scan" ? 1 : 0} &&
                !document.querySelector("[data-pair-qr]") === ${stage !== "scan"};
            })()`);
            if (!single) throw new Error("Pairing left its original slot or drew a second block");
          }
          if (scene.name.startsWith("pair-chat-")) {
            if (engine.view().pairing) { await engine.pairCancel(); await sleep(350); }
            const scan = scene.name === "pair-chat-start";
            const top = () => win.webContents.executeJavaScript('document.querySelector(".conversation__head")?.getBoundingClientRect().top') as Promise<number>;
            const before = await top();
            const marker = join(o.dir, PAIR_SCAN_FILE);
            if (scan) writeFileSync(marker, "scan");
            let opened = 0;
            const onWindow = () => { opened++; };
            app.on("browser-window-created", onWindow);
            const response = await engine.pairBegin("fern");
            if (scan) rmSync(marker, { force: true });
            const selector = scan ? ".messages [data-chat-pair] [data-pair-qr]" : ".messages .card[data-card-painted] iframe[data-card-frame]";
            if (!response.ok || !await until(() => win.webContents.executeJavaScript(`!!document.querySelector("${selector}")`), 10000)) {
              scriptFailed = true;
              console.error("Pairing did not appear in the conversation");
            }
            await sleep(600);
            if (!scan && size.name === "usual") {
              // No click here. The fake host's sealed page must remain the same
              // document and reach its normal ready state across two refreshes.
              const sealed = () => win.webContents.mainFrame.framesInSubtree.find(f => !f.detached && f.url.startsWith("moss-sealed://card/"));
              const first = sealed();
              const point = await win.webContents.executeJavaScript(`(() => {
                const r = document.querySelector(".messages iframe[data-card-frame]")?.getBoundingClientRect();
                return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              })()`) as { x: number; y: number } | undefined;
              await pairInput("mouseMoved", {x: 2, y: 2});
              await sleep(150);
              if (point) await pairInput("mouseMoved", point);
              await sleep(6300);
              const same = first && !first.detached && first.routingId === sealed()?.routingId && first.processId === sealed()?.processId;
              const ready = same && await first.executeJavaScript(
                'document.body.dataset.ready === "yes" && document.querySelectorAll(".pair-w").length === 4'
              ).catch(() => false);
              approvalReport += " | same frame " + Boolean(same) + ", ready " + Boolean(ready);
              if (!ready) {
                scriptFailed = true;
                console.error("The device confirmation did not stay ready in its original frame");
              }
            }
            app.removeListener("browser-window-created", onWindow);
            if (opened) { scriptFailed = true; console.error("Pairing created another window"); }
            const after = await top();
            if (!Number.isFinite(before) || before !== after) {
              scriptFailed = true;
              console.error("Pairing moved the conversation header");
            }
          }
          if (scene.history) {
            // The fake engine sends a real activity change or reply after we leave the end.
            const top = await win.webContents.executeJavaScript(`(() => {
              const m = document.querySelector(".messages");
              m.scrollTop = Math.round((m.scrollHeight - m.clientHeight) / 2);
              return m.scrollTop;
            })()`) as number;
            const reading = await until(() => win.webContents.executeJavaScript(`(() => {
              const m = document.querySelector(".messages");
              return m.scrollTop > 0 && !m.hasAttribute("data-at-end") && !document.querySelector("[data-jump]");
            })()`), 5_000);
            if (!top || !reading) { scriptFailed = true; console.error("Expected history without a return control", scene.name); }
            const answers = await win.webContents.executeJavaScript('document.querySelectorAll(".messages [data-bubble=bot]").length') as number;
            writeFileSync(join(o.dir, TURN_FILE), `${scene.history} ${theme} ${size.name}`);
            const ready = await until(() => win.webContents.executeJavaScript(`(() => {
              if (document.querySelector("[data-jump]")) return false;
              const mood = document.querySelector(".conversation__who canvas")?.dataset.mood;
              if ("${scene.history}" === "answer") return mood === "done" && document.querySelectorAll(".messages [data-bubble=bot]").length > ${answers};
              return mood === ("${scene.history}" === "busy" ? "thinking" : "idle");
            })()`), 5_000);
            await sleep(350);
            const stayed = await win.webContents.executeJavaScript(`Math.abs(document.querySelector(".messages").scrollTop - ${top}) <= 1`);
            if (!ready || !stayed) { scriptFailed = true; console.error("History moved or the activity did not arrive", scene.name, { ready, stayed, top }); }
          }
          // A pairing the last scene left (its line, its card, its OK) is put away first, by a real press as a person's.
          if (scene.clear !== undefined && (await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(scene.clear)}) !== null`).catch(() => false))) { await pressOn(scene.clear); await sleep(600); }
          if (scene.card !== undefined) {
            const pages = win.webContents.mainFrame.framesInSubtree.filter((f) => !f.detached && f.url.startsWith("moss-sealed://card/"));
            for (const f of pages) await f.executeJavaScript(scene.card).catch(() => undefined);
            if (pages.length === 0) { scriptFailed = true; console.error("A card scene found no card page"); }
            await sleep(800);
          }
          if (scene.run !== undefined) { await win.webContents.executeJavaScript(scene.run).catch((err: unknown) => { scriptFailed = true; o.log(`render: ${scene.name} script failed: ${String(err)}`); }); await sleep(process.env.MOSS_RENDER_MEASURE === "1" ? 500 : 900); }
          const painted: NativeImage[] = [];
          const keep = (_event: unknown, _dirty: unknown, image: NativeImage): void => { if (painted.length < 200) painted.push(image); };
          if (scene.opens !== undefined) win.webContents.on("paint", keep);
          const film: { at: number; image: NativeImage }[] = [], roll = (_event: unknown, _dirty: unknown, image: NativeImage): void => { if (film.length < 400) film.push({ at: Date.now(), image }); };
          if (scene.film) win.webContents.on("paint", roll);
          if (scene.press !== undefined) {
            if (!(await pressOn(scene.press))) { scriptFailed = true; o.log(`render: ${scene.name}: nothing to press at ${scene.press}`); }
            else if (scene.after !== undefined) await win.webContents.executeJavaScript(scene.after).catch((err: unknown) => { scriptFailed = true; o.log(`render: ${scene.name} script failed: ${String(err)}`); });
          }
          if (scene.film) {
            win.webContents.off("paint", roll);
            const strip = await filmOf(film, size.width);
            if (strip !== undefined) { const file = join(o.dir, sceneFile(`${scene.name}-film`, theme, size.name)); writeFileSync(file, strip.toPNG()); written.push(file); }
          }
          if (only === "file-views" && scene.name === "file-views-iframe") {
            // The frame can be in the tree before the page is painted. Look for its heading against the paper.
            const visible = await until(async () => {
              const rect = await win.webContents.executeJavaScript(`(() => {
                const r = document.querySelector(".cl-library__body iframe")?.getBoundingClientRect();
                return r && { x: Math.round(r.x + 30), y: Math.round(r.y + 30), width: 280, height: 100 };
              })()`) as Electron.Rectangle | undefined;
              if (!rect) return false;
              const pixels = (await win.webContents.capturePage(rect)).toBitmap();
              let light = 0, dark = 0;
              for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i]! > 200) light++;
                if (pixels[i]! < 80) dark++;
              }
              return light > 100 && dark > 100;
            }, 10_000);
            if (!visible) { scriptFailed = true; o.log("render: missing file page heading"); }
          }
          if (only === "file-views" && (scene.name === "file-views-gif" || scene.name === "file-views-still")) {
            const still = scene.name === "file-views-still";
            // The dot covers the left quarter in frame one, the right in frame two.
            const at = await win.webContents.executeJavaScript(`(() => {
              const r = document.querySelector(".cl-library__body .cl-library__whole")?.getBoundingClientRect();
              return r && { x: Math.round(r.x + r.width / 4), y: Math.round(r.y + r.height / 2) };
            })()`) as { x: number; y: number } | undefined;
            const samples: number[] = [];
            if (at) for (let i = 0; i < 10; i++) {
              await sleep(110);
              const shot = await win.webContents.capturePage({ ...at, width: 3, height: 3 });
              samples.push(shot.toBitmap()[0] ?? 128);
            }
            const dark = samples.some(v => v < 80), light = samples.some(v => v > 200);
            o.log(`render: ${scene.name} first frame ${dark}, second frame ${light}`);
            if (!dark || light === still) scriptFailed = true;
          }
          if (scene.inPage !== undefined) {
            const page = win.webContents.mainFrame.framesInSubtree.find((f) => !f.detached && f.url.startsWith("moss-page://"));
            const mid = (selector: string) => `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`;
            const on = await page?.executeJavaScript(mid(scene.inPage.press)) as { x: number; y: number; w: number; h: number } | undefined;
            const pressed = on !== undefined && await pressInPage({ x: Math.round(on.x + on.w / 2), y: Math.round(on.y + on.h / 2) });
            let says = "";
            for (let i = 0; i < 30 && !says.includes(scene.inPage.says); i++) { await sleep(100); says = String(await page?.executeJavaScript("document.body.innerText").catch(() => "")); }
            if (!says.includes(scene.inPage.says)) { scriptFailed = true; o.log(`render: ${scene.name}: the page doesn't say "${scene.inPage.says}" after the press, but: ${says.slice(0, 200).replaceAll("\n", " | ")} (${pressed ? "pressed" : "no page to press"})`); }
            // As high as it said it is: nothing of it is cut off, and it has no bar of its own.
            const high = await page?.executeJavaScript("[innerHeight, document.documentElement.scrollHeight]").catch(() => undefined) as [number, number] | undefined;
            if (high === undefined || high[1] > high[0]) { scriptFailed = true; o.log(`render: ${scene.name}: the page is ${high?.[1]} high in a frame of ${high?.[0]}`); }
          }
          if (scene.opens !== undefined) {
            // A slow machine paints the open list late: looked for until a painted frame has it as the picture does.
            const rows = await win.webContents.executeJavaScript(ROWS_AT(scene.opens)) as RowAt[];
            let first = firstWithRows(painted, await win.webContents.capturePage(), rows);
            for (let i = 0; i < 40 && first.rows === 0; i++) { await sleep(250); first = firstWithRows(painted, await win.webContents.capturePage(), rows); }
            win.webContents.removeListener("paint", keep);
            console.log(`FIRST-FRAME ${process.platform} ${scene.name} ${theme} ${size.name}: ${first.rows} rows first stood in frame ${first.at + 1} of ${painted.length}, ${first.faces} of them with their face`);
            if (first.rows === 0 || first.faces !== first.rows) { scriptFailed = true; console.error(first.rows === 0 ? `${scene.name}: no painted frame had the rows` : `${scene.name}: a row was painted without its face`); }
          }
          if (scene.said !== undefined) { win.webContents.send("moss:card-said", scene.said.card, scene.said.words); await sleep(500); }
          if (process.env.MOSS_RENDER_MEASURE === "1") {
            // Layout, not a picture: with classic (always shown, space-taking) scroll bars styled onto this page only (never a
            // system setting), every scroll container that scrolls sideways, and the page itself, is reported.
            const m = await win.webContents.executeJavaScript(MEASURE).catch((err: unknown) => ({ error: String(err) })) as Record<string, unknown>;
            measured.push({ scene: scene.name, theme, size: size.name, ...m });
            await reset(scene);
            continue;
          }
          // The pointer on a handle: real input events, so the page's :hover and pointer handlers run as a person's would.
          let held: { x: number; y: number; by: number } | undefined;
          if (scene.pointer !== undefined) {
            const at = await win.webContents.executeJavaScript(HANDLE_AT(scene.pointer)).catch(() => null) as { x: number; y: number; width: number } | null;
            if (at === null) o.log(`render: ${scene.name} ${theme} ${size.name}: no ${scene.pointer} handle at this width (the panel lies over)`);
            else {
              const by = 48;
              const dx = -by;
              win.webContents.sendInputEvent({ type: "mouseMove", x: at.x, y: at.y });
              await sleep(200);
              win.webContents.sendInputEvent({ type: "mouseDown", x: at.x, y: at.y, button: "left", clickCount: 1 });
              for (let i = 1; i <= 6; i++) { win.webContents.sendInputEvent({ type: "mouseMove", x: at.x + Math.round((dx * i) / 6), y: at.y, button: "left", modifiers: ["leftbuttondown"] }); await sleep(40); }
              await sleep(300);
              held = { x: at.x + dx, y: at.y, by };
              await win.webContents.executeJavaScript(HANDLE_CHECK(scene.pointer, at.y, at.width, by)).catch((err: unknown) => { scriptFailed = true; o.log(`render: ${scene.name} ${theme} ${size.name}: ${String(err)}`); });
            }
          }
          if (scene.name === "pair-one-words" || scene.name === "pair-chat-words" || scene.name.startsWith("pair-card-")) {
            const frame = win.webContents.mainFrame.framesInSubtree.find(f => !f.detached && f.url.startsWith("moss-sealed://card/"));
            // Observe the actual geometry independently, without a press or any change to the frame.
            const observe = (selector: string) => `new Promise(resolve => {
              const elements = [...document.querySelectorAll("${selector}")];
              const observer = new IntersectionObserver(entries => {
                observer.disconnect();
                resolve(entries.map(e => {
                  const r = e.boundingClientRect;
                  return [e.isVisible, e.intersectionRatio, r.x, r.y, r.width, r.height, document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.tagName];
                }));
              }, {threshold:[0,1], trackVisibility:true, delay:100});
              elements.forEach(e => observer.observe(e));
              setTimeout(() => { observer.disconnect(); resolve([]); }, 2000);
            })`;
            const tracked = await frame?.executeJavaScript(`document.querySelectorAll('.own .seal-button[data-uncovered="yes"]').length`);
            approvalReport += " | already uncovered " + tracked;
            if (tracked !== 2) { scriptFailed = true; console.error("The pairing comparison was not fully visible before input"); }
            const outer = await win.webContents.executeJavaScript(observe("iframe[data-card-frame]"));
            const inner = await frame?.executeJavaScript(observe(".seal-button"));
            approvalReport += " | frame " + JSON.stringify(outer) + " buttons " + JSON.stringify(inner);
            if (!Array.isArray(inner) || inner.length !== 2 || !inner.every(b => b[0] && b[1] === 1 && b[4] >= 24 && b[5] >= 24)) {
              scriptFailed = true;
              console.error("Device actions are not fully visible");
            }
          }
          if (scene.hover !== undefined) {
            const at = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(scene.hover)})?.getBoundingClientRect(); return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`).catch(() => undefined) as { x: number; y: number } | undefined;
            if (at !== undefined) { at.x = Math.round(at.x * (scene.zoom ?? 1)); at.y = Math.round(at.y * (scene.zoom ?? 1)); }
            if (at === undefined) { scriptFailed = true; console.error(`${scene.name}: nothing to rest on at ${scene.hover}`); }
            else { win.webContents.sendInputEvent({ type: "mouseMove", ...at }); await sleep(900); }
          }
          const image = await win.webContents.capturePage(scene.go.menu === "flight" ? { x: 0, y: 0, width: 720, height: 750 } : scene.go.menu === "marks" ? { x: 0, y: 0, width: 720, height: 440 } : scene.go.menu ? { x: 0, y: 0, width: 480, height: scene.go.menu === "fern" ? 240 : 570 } : undefined);
          if (scene.name.startsWith("warnings-dismiss-")) {
            const box = await win.webContents.executeJavaScript(`(() => {
              const button = document.querySelector(".notification[data-tint=red] .notification__dismiss");
              if (!button || button.matches(":hover") !== ${scene.hover !== undefined}) return;
              const { x, y, width, height } = button.getBoundingClientRect();
              return { x, y, width, height, viewport: innerWidth };
            })()`);
            const measured = box && dismissContrast(image, box);
            approvalReport += measured ? ` | Dismiss ${measured.ink} on ${measured.ground} ${measured.ratio.toFixed(3)}:1` : " | Missing Dismiss pixels";
            if (!measured || measured.ratio < 4.5) scriptFailed = true;
          }
          if (scene.name === "face-capsule" || scene.name === "face-asleep-panel") {
            // The previews can also be at rest. Check each body against its neutral button.
            const boxes = await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll("[data-shape] canvas[data-face]"), c => {
              const r = c.getBoundingClientRect();
              return { x: r.x + r.width / 4, y: r.y + r.height / 4, w: r.width / 2, h: r.height / 2 };
            })`) as { x: number; y: number; w: number; h: number }[];
            const visible = boxes.filter(box => {
              const rgb = meanOf(image, image.getSize().width / size.width, box);
              return Math.max(...rgb) - Math.min(...rgb) > 12;
            }).length;
            approvalReport += ` | ${visible}/${boxes.length} shapes visible`;
            if (boxes.length !== 10 || visible !== boxes.length) scriptFailed = true;
          }
          // Check the saved pixels first, then read the canvas. A canvas readback before
          // capture could itself flush a pending paint. The narrow panel covers the list.
          if ((scene.name === "face-capsule" || scene.name.startsWith("face-asleep-")) &&
              (size.name !== "narrow" || scene.name === "face-asleep-list")) {
            const where = size.name === "narrow" ? ".conversation__head" : "[data-bot-row=onyx]";
            const sample = await win.webContents.executeJavaScript(`(() => {
              const c = document.querySelector('${where} canvas[data-face="Onyx"][data-mood=asleep]');
              if (!c) return null;
              const r = c.getBoundingClientRect();
              const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
              let opaque = 0, lime = 0;
              for (let i = 3; i < data.length; i += 4) if (data[i] > 128) {
                opaque++;
                if (data[i - 2] - data[i - 1] > 30) lime++;
              }
              return { x: r.x + r.width / 4, y: r.y + r.height / 4, w: r.width / 2, h: r.height / 2,
                coverage: opaque / (c.width * c.height), lime };
            })()`) as { x: number; y: number; w: number; h: number; coverage: number; lime: number } | null;
            // Onyx is lime. Its green channel stands clear of the weakest channel
            // even through the settings backdrop. A bare sidebar is neutral.
            const channels = sample ? meanOf(image, image.getSize().width / size.width, sample) : [0, 0, 0];
            const green = channels[1]! - Math.min(channels[0]!, channels[2]!);
            approvalReport += ` | Onyx canvas ${((sample?.coverage ?? 0) * 100).toFixed(1)}% opaque, ${sample?.lime ?? 0} lime pixels, captured green margin ${green.toFixed(1)}`;
            if (!sample || sample.coverage < 0.12 || green < 12) {
              scriptFailed = true;
              approvalReport += ", missing sleeping face";
            }
          }
          if (menuCard) {
            const layout = await cardLayout(win);
            const ink = cardInk(image, layout, theme === "dark");
            const readable = cardFits(layout) && ink.header >= 100 && ink.buttons >= 100;
            if (!readable) scriptFailed = true;
            approvalReport += `, ${layout?.box.height ?? 0}px, heading ${ink.header}, actions ${ink.buttons}, ${readable ? "readable" : "missing content"}`;
          }
          if (theme === "dark") {
            // Check the actual capture, including after reloads and Settings reads. Sample across the
            // window so a glyph, face or floating panel cannot stand in for the background.
            const pixels = image.toBitmap();
            let dark = 0;
            let samples = 0;
            const upTo = scene.bright === true ? Math.round(pixels.length * 0.07) : pixels.length;
            for (let i = 0; i + 3 < upTo; i += 4 * 101) {
              if (pixels[i + 3]! < 128) continue;
              samples++;
              if (pixels[i]! + pixels[i + 1]! + pixels[i + 2]! < 3 * 128) dark++;
            }
            if (!samples || dark * 2 <= samples) {
              scriptFailed = true;
              o.log(`render: ${scene.name} dark ${size.name}: only ${dark} of ${samples} background samples are dark`);
            }
          }
          const file = join(o.dir, sceneFile(scene.name, theme, size.name));
          writeFileSync(file, image.toPNG());
          written.push(file);
          // A single real pointer press on the fake engine's Deny. No code or
          // words are read and no device is approved. Record the guard's verdict.
          if (scene.name === "pair-chat-words" && only === "pair-chat") {
            const frame = win.webContents.mainFrame.framesInSubtree.find(f => !f.detached && f.url.startsWith("moss-sealed://card/card_pair_"));
            const box = await win.webContents.executeJavaScript(`(() => {
              const r = document.querySelector(".messages iframe[data-card-frame]")?.getBoundingClientRect();
              return r && {x:r.x, y:r.y};
            })()`) as { x: number; y: number } | undefined;
            const button = await frame?.executeJavaScript(`(() => {
              const r = document.querySelector('.seal-button[data-kind="deny"]')?.getBoundingClientRect();
              return r && {x:r.x+r.width/2, y:r.y+r.height/2};
            })()`) as { x: number; y: number } | undefined;
            if (box && button) {
              const point = {x:Math.round(box.x + button.x), y:Math.round(box.y + button.y)};
              await pairInput("mouseMoved", point);
              await sleep(1200);
              const from = o.logLines.length;
              await pairInput("mousePressed", point);
              await sleep(80);
              await pairInput("mouseReleased", point);
              await sleep(800);
              const lines = o.logLines.slice(from);
              const uncovered = lines.some(l => l.includes("fresh report uncovered"));
              const accepted = lines.some(l => l.includes("sealed: answer accepted"));
              const covered = lines.some(l => l.includes("fresh report covered"));
              approvalReport += " | deny: " + (uncovered ? "visible" : covered ? "covered" : "no fresh report") + ", accepted " + accepted;
              if (!uncovered || !accepted) scriptFailed = true;
            } else { scriptFailed = true; console.error("No dummy device action found"); }
          }
          if (scene.history) {
            await win.webContents.executeJavaScript(`(() => {
              const m = document.querySelector(".messages");
              m.scrollTop = m.scrollHeight;
            })()`);
            if (!await until(() => win.webContents.executeJavaScript(`(() => {
              const m = document.querySelector(".messages");
              return !document.querySelector("[data-jump]") && m.hasAttribute("data-at-end") && m.scrollHeight - m.clientHeight - m.scrollTop <= 1;
            })()`), 5_000)) { scriptFailed = true; console.error("Did not reach the end in " + scene.name); }
            if (scene.history === "answer") writeFileSync(join(o.dir, TURN_FILE), `reset ${theme} ${size.name}`);
          }
          o.log(`render: ${file} (${image.getSize().width}x${image.getSize().height})${approvalReport}`);
          if (held !== undefined && scene.pointer !== undefined) {
            // The drag ends; a double click puts the default back (the check reads it), and the pointer leaves for the next scene.
            win.webContents.sendInputEvent({ type: "mouseUp", x: held.x, y: held.y, button: "left", clickCount: 1 });
            await sleep(200);
            const back = await win.webContents.executeJavaScript(HANDLE_AT(scene.pointer)).catch(() => null) as { x: number; y: number; width: number } | null;
            if (back !== null) {
              win.webContents.sendInputEvent({ type: "mouseDown", x: back.x, y: back.y, button: "left", clickCount: 1 });
              win.webContents.sendInputEvent({ type: "mouseUp", x: back.x, y: back.y, button: "left", clickCount: 1 });
              win.webContents.sendInputEvent({ type: "mouseDown", x: back.x, y: back.y, button: "left", clickCount: 2 });
              win.webContents.sendInputEvent({ type: "mouseUp", x: back.x, y: back.y, button: "left", clickCount: 2 });
              await sleep(300);
            }
            win.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(size.width / 2), y: Math.round(size.height / 2) });
            const reset = await win.webContents.executeJavaScript(HANDLE_AT(scene.pointer)).catch(() => null) as { width: number } | null;
            const want = 340;
            if (reset === null || Math.abs(reset.width - want) > 1) { scriptFailed = true; o.log(`render: ${scene.name} ${theme} ${size.name}: a double click left the ${scene.pointer} at ${reset?.width} px, not its default ${want}`); }
            await win.webContents.executeJavaScript(`(() => { try { localStorage.removeItem("moss.panelWidth"); } catch {} })()`).catch(() => undefined);
          }
          // The probe comes after the scene's own picture is taken: the line it lays under the bar is never in a picture.
          if (scene.barProbe === true) {
            // The line under the bar and the bar's pixels there, against the bar's own fill beside it.
            const at = await win.webContents.executeJavaScript(BAR_PROBE_ON).catch((err: unknown) => { scriptFailed = true; o.log(`render: ${scene.name} bar probe failed: ${String(err)}`); return undefined; }) as { x: number; w: number; y: number; h: number; refY: number; refH: number } | undefined;
            if (at !== undefined) {
              await sleep(400);
              const shot = await win.webContents.capturePage();
              const scale = shot.getSize().width / size.width;
              const under = meanOf(shot, scale, { x: at.x, y: at.y, w: at.w, h: at.h });
              const fill = meanOf(shot, scale, { x: at.x, y: at.refY, w: at.w, h: at.refH });
              const worst = Math.max(...under.map((v, i) => Math.abs(v - fill[i]!)));
              o.log(`render: ${scene.name} ${theme} ${size.name}: a line under the bar shows ${worst.toFixed(1)} of 255 over its own fill (at most ${BAR_PROBE_TOLERANCE})`);
              if (worst > BAR_PROBE_TOLERANCE) { scriptFailed = true; o.log(`render: ${scene.name} ${theme} ${size.name}: text under the bar is readable through it (${worst.toFixed(1)} of 255)`); }
              await win.webContents.executeJavaScript(BAR_PROBE_OFF).catch(() => undefined);
              await sleep(300);
            }
          }
          if (/^(readme|site)-/.test(scene.name)) {
            // The words of every frame (the sealed card's too) beside the picture, and none of them may be a leak.
            const parts: string[] = [];
            for (const [i, f] of win.webContents.mainFrame.framesInSubtree.entries()) {
              const words = await f.executeJavaScript(WORDS).catch((err: unknown) => `(unreadable: ${String(err)})`) as string;
              parts.push(`--- frame ${i} (${f.url.split(":")[0]})\n${words}`);
            }
            const text = parts.join("\n");
            writeFileSync(file.replace(/\.png$/, ".txt"), text);
            // What the picture can show (the words, placeholders, field values, alt text) must hold no leak; a hover's title or a
            // screen reader's label cannot be seen in a picture: a match there is listed (README-HOVER.txt), not failed.
            const hoverLine = (l: string) => l.startsWith("title: ") || l.startsWith("aria-label: ");
            for (const [kind, lines, file] of [["LEAK", text.split("\n").filter((l) => !hoverLine(l)), "README-LEAKS.txt"], ["HOVER", text.split("\n").filter(hoverLine), "README-HOVER.txt"]] as const) {
              const found = lines.flatMap((l) => [...l.matchAll(new RegExp(README_LEAK.source, "g"))].map((m) => `"${m[0]}" in "${l.slice(0, 160)}"`));
              if (found.length === 0) continue;
              const line = `README ${kind} in ${scene.name}: ${found.slice(0, 20).join("; ")}`;
              if (kind === "LEAK") scriptFailed = true;
              console.error(line);
              writeFileSync(join(o.dir, file), `${line}\n`, { flag: "a" });
            }
          }
          if (scene.name.startsWith("pair-chat-")) {
            await engine.pairCancel();
            await sleep(300);
          }
          if (scene.name === "pair-card-short" && size.name === "narrow") win.setContentSize(size.width, size.height);
          await reset(scene);
        }
      }
    }
  }
  if (process.env.MOSS_RENDER_MEASURE === "1") writeFileSync(join(o.dir, "measure.json"), JSON.stringify(measured, null, 2));
  writeFileSync(join(o.dir, "render-run.json"), JSON.stringify({ ok: ready && !scriptFailed, written, log: o.logLines.slice(-120) }, null, 2));
  app.exit(ready ? 0 : 1);
}

/** Page script: wraps `CanvasRenderingContext2D.prototype.clearRect` to count real face canvas paints (`draws`) and
 *  distinct paint ticks (`frames`, grouping canvases painted in the same animation tick within 8 ms). Of the frames the window asks for by itself it
 *  also counts how many the display gave (`shown`) and the longest time between two (`longestMs`): a face can't be drawn in a frame that never came. */
const FACE_COUNTER_INSTALL = `(() => {
  if (window.__mossFaceMeasure) return true;
  const orig = CanvasRenderingContext2D.prototype.clearRect;
  let frames = 0, draws = 0, lastFrameAt = -1e9, startedAt = performance.now();
  let byFace = Object.create(null), thinkingDraws = Object.create(null);
  let shown = 0, shownAt = -1, longestMs = 0, trace = [];
  const ask = window.requestAnimationFrame;
  window.requestAnimationFrame = (cb) => ask.call(window, (t) => {
    if (t !== shownAt) { if (shownAt >= startedAt) longestMs = Math.max(longestMs, t - shownAt); if (t >= startedAt) shown++; shownAt = t; trace.push(Math.round((t - startedAt) * 10) / 10); }
    cb(t);
  });
  CanvasRenderingContext2D.prototype.clearRect = function(...args) {
    const c = this.canvas;
    if (c && c.hasAttribute && c.hasAttribute("data-face")) {
      const now = performance.now();
      draws++;
      if (now - lastFrameAt > 8) { frames++; lastFrameAt = now; trace.push("d" + Math.round(now - startedAt)); }
      const who = c.getAttribute("data-face") || "?";
      byFace[who] = (byFace[who] || 0) + 1;
      if (c.dataset.mood === "thinking") {
        const surface = c.className;
        thinkingDraws[surface] = (thinkingDraws[surface] || 0) + 1;
      }
    }
    return orig.apply(this, args);
  };
  let hiddenOverride = false;
  const origVis = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState") || Object.getOwnPropertyDescriptor(document, "visibilityState");
  window.__mossFaceMeasure = {
    reset() { frames = 0; draws = 0; lastFrameAt = -1e9; startedAt = performance.now(); byFace = Object.create(null); thinkingDraws = Object.create(null); shown = 0; longestMs = 0; trace = []; },
    read() {
      const ms = Math.max(1, performance.now() - startedAt);
      const seconds = ms / 1000;
      return {
        seconds: Math.round(seconds * 100) / 100,
        frames,
        framesPerSec: Math.round((frames / seconds) * 100) / 100,
        draws,
        drawsPerSec: Math.round((draws / seconds) * 100) / 100,
        faces: document.querySelectorAll("canvas[data-face]").length,
        byFace, thinkingDraws, trace: trace.join(" "),
        shownPerSec: Math.round((shown / seconds) * 100) / 100, longestMs: Math.round(longestMs),
      };
    },
    setDocHidden(hidden) {
      hiddenOverride = hidden;
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => (hiddenOverride ? "hidden" : (origVis && origVis.get ? origVis.get.call(document) : "visible")),
      });
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
  return true;
})()`;

interface CpuSnapshot { total: number; byType: Record<string, number>; byPid: Map<number, { type: string; sec: number }> }
export function snapshotCpu(): CpuSnapshot {
  const byPid = new Map<number, { type: string; sec: number }>();
  const byType: Record<string, number> = {};
  let total = 0;
  for (const m of app.getAppMetrics()) {
    const sec = typeof m.cpu.cumulativeCPUUsage === "number" && Number.isFinite(m.cpu.cumulativeCPUUsage) ? m.cpu.cumulativeCPUUsage : 0;
    byPid.set(m.pid, { type: m.type, sec });
    byType[m.type] = (byType[m.type] ?? 0) + sec;
    total += sec;
  }
  return { total, byType, byPid };
}
export function diffCpu(a: CpuSnapshot, b: CpuSnapshot): { total: number; byType: Record<string, number> } {
  const byType: Record<string, number> = {};
  let total = 0;
  for (const [pid, after] of b.byPid) {
    const prev = a.byPid.get(pid)?.sec ?? 0;
    const d = Math.max(0, after.sec - prev);
    byType[after.type] = Math.round(((byType[after.type] ?? 0) + d) * 1000) / 1000;
    total += d;
  }
  return { total: Math.round(total * 1000) / 1000, byType };
}

/** Measure actual face paints and process CPU during idle, thinking, hidden and working phases. */
export async function runIdleMeasure(o: { win: BrowserWindow; referencePicture: (seconds: number) => Promise<{ drawn: number; gpuSeconds: number }>; engine: MossEngine; file: string; log: (l: string) => void; logLines: string[] }): Promise<void> {
  const { win, engine } = o;
  const ready = await until(async () => {
    const v = engine.view();
    if (v.connection.kind !== "connected" || v.bots.length === 0) return false;
    return (await win.webContents.executeJavaScript(`document.querySelectorAll("[data-bot-row]").length`).catch(() => 0) as number) > 0;
  }, 30_000);
  if (!ready) {
    writeFileSync(o.file, JSON.stringify({ ok: false, log: o.logLines.slice(-80) }, null, 2));
    app.exit(1);
    return;
  }
  win.webContents.setFrameRate(60);
  await win.webContents.executeJavaScript(`window.__mossTest && window.__mossTest.go({ bot: "juniper", panel: false, strip: false, calm: false })`).catch(() => undefined);
  await win.webContents.executeJavaScript(FACE_COUNTER_INSTALL);
  // Let mount transitions settle before measuring idle.
  await sleep(1_500);

  // Phase 0: the start page breathing over the window, then the same page in a window that is put away. Whole-window paints: the
  // logo's light is the compositor's own, and no canvas counts it.
  let paints = 0;
  const painted = (): void => { paints++; };
  await win.webContents.executeJavaScript(`window.__mossTest.go({ bot: "juniper", panel: false, strip: false, calm: true, start: "live" })`);
  await sleep(1_000);
  // Where the logo's light stands in its rise and fall, in ms.
  const light = async (): Promise<number> => Number(await win.webContents.executeJavaScript(`document.querySelector("#moss-start-still .start-grey").getAnimations()[0]?.currentTime ?? -1`));
  const reduced = await win.webContents.executeJavaScript(`matchMedia("(prefers-reduced-motion: reduce)").matches`) as boolean;
  const shownFrom = await light();
  win.webContents.on("paint", painted);
  const startBefore = snapshotCpu();
  await sleep(5_000);
  const startCpu = diffCpu(startBefore, snapshotCpu());
  const startPaints = paints;
  const shownLightMs = await light() - shownFrom;
  win.emit("hide");
  await sleep(400);
  const rested = await light();
  await sleep(2_000);
  const start = { seconds: 5, framesPerSec: startPaints / 5, cpuByType: startCpu.byType, reduced, shownLightMs, hiddenLightMs: await light() - rested, light: rested };
  win.webContents.removeListener("paint", painted);
  win.emit("show");
  await win.webContents.executeJavaScript(`window.__mossTest.go({ bot: "juniper", panel: false, strip: false, calm: false })`);
  await sleep(1_000);

  // Phase 1: visible, all bots idle/asleep, 20 s (measures frame rate AND 20 s cumulative Electron CPU seconds).
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.reset()`);
  const cpuBefore = snapshotCpu();
  await sleep(20_000);
  const cpuAfter = snapshotCpu();
  const idle = await win.webContents.executeJavaScript(`window.__mossFaceMeasure.read()`) as Record<string, unknown>;
  const idleCpu = diffCpu(cpuBefore, cpuAfter);

  // The fixed drawing, twice, before any bot thinks and with MOSS's own window put away: nothing of MOSS draws meanwhile.
  win.emit("hide");
  await sleep(400);
  const reference = [await o.referencePicture(5), await o.referencePicture(5)];
  win.emit("show");
  await sleep(1_000);

  // Count the list and header faces together, the step standing in the bubble.
  const workMarker = join(dirname(o.file), IDLE_WORK_FILE);
  writeFileSync(workMarker, "thinking");
  const thinkingVisible = await until(async () => await win.webContents.executeJavaScript(`["[data-bot-row=juniper]", ".conversation__head"].every((place) => document.querySelector(place + ' canvas[data-face="Juniper"][data-mood="thinking"]')) && !!document.querySelector('[data-status-line] .bubble--bot [data-step]')`) as boolean, 10_000);
  const thinkingPaint = watchPaint(win);
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.reset()`);
  const thinkingBefore = snapshotCpu();
  await sleep(20_000);
  const thinkingCpu = diffCpu(thinkingBefore, snapshotCpu());
  const tall = thinkingPaint();
  const thinking = await win.webContents.executeJavaScript(`window.__mossFaceMeasure.read()`) as Record<string, unknown>;
  console.log(`moss: THINKING-MEASURE ${process.platform} ${String(thinking.framesPerSec)} fps, CPU seconds ${JSON.stringify(thinkingCpu.byType)}`);

  // The same over a conversation longer than its page, read at its end: what stands under the top goes soft there (the window's blurred edge), and the
  // bot's face moves right over it. The window is made low for it, so the fixture's few messages are enough.
  const [wide, high] = win.getSize() as [number, number], [leastWide, leastHigh] = win.getMinimumSize() as [number, number];
  win.setMinimumSize(leastWide, 200);
  win.setSize(wide, 400);
  await sleep(1_500);
  const soft = await win.webContents.executeJavaScript(`(() => { const m = document.querySelector(".messages"); m.scrollTop = m.scrollHeight; return m.scrollHeight > m.clientHeight + 40; })()`).catch(() => false) as boolean;
  await sleep(1_000);
  const edge = await win.webContents.executeJavaScript(`(() => { const e = document.querySelector(".soft-edge--top"); return e !== null && getComputedStyle(e).display !== "none"; })()`).catch(() => false) as boolean;
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.reset()`);
  const edgePaint = watchPaint(win);
  const softBefore = snapshotCpu();
  await sleep(10_000);
  const softCpu = diffCpu(softBefore, snapshotCpu());
  const low = edgePaint();
  const longer = { ...await win.webContents.executeJavaScript(`window.__mossFaceMeasure.read()`) as Record<string, unknown>, soft: soft && edge, cpuByType: softCpu.byType };
  const study = process.env.MOSS_EDGE_STUDY === "1" && process.env.GITHUB_ACTIONS === "true" && process.platform === "linux"
    ? await edgeStudy(win, () => snapshotCpu().byType.GPU ?? 0) : undefined;
  win.setSize(wide, high);
  win.setMinimumSize(leastWide, leastHigh);
  await sleep(500);

  // Keep the active turn running through both hide paths.
  // Phase 2a: hidden via main-process `hide` event (`data-moss-paused` / `moss:visibilitychange`), 2 s.
  win.emit("hide");
  await sleep(400);
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.reset()`);
  await sleep(2_000);
  const hiddenMain = await win.webContents.executeJavaScript(`window.__mossFaceMeasure.read()`) as Record<string, unknown>;
  win.emit("show");

  // Phase 2b: hidden via Page Visibility API (`document.visibilityState === "hidden"`), 2 s.
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.setDocHidden(true)`);
  await sleep(400);
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.reset()`);
  await sleep(2_000);
  const hiddenDoc = await win.webContents.executeJavaScript(`window.__mossFaceMeasure.read()`) as Record<string, unknown>;
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.setDocHidden(false)`);

  const hiddenSeconds = Number(hiddenMain.seconds ?? 0) + Number(hiddenDoc.seconds ?? 0);
  const hiddenFrames = Number(hiddenMain.frames ?? 0) + Number(hiddenDoc.frames ?? 0);
  const hiddenDraws = Number(hiddenMain.draws ?? 0) + Number(hiddenDoc.draws ?? 0);
  const hidden = {
    seconds: Math.round(hiddenSeconds * 100) / 100,
    frames: hiddenFrames,
    framesPerSec: hiddenSeconds > 0 ? Math.round((hiddenFrames / hiddenSeconds) * 100) / 100 : 0,
    draws: hiddenDraws,
    drawsPerSec: hiddenSeconds > 0 ? Math.round((hiddenDraws / hiddenSeconds) * 100) / 100 : 0,
    mainFrames: Number(hiddenMain.frames ?? 0),
    docFrames: Number(hiddenDoc.frames ?? 0),
  };

  // Phase 3: switch one bot (Juniper) to working via marker file, 3 s.
  writeFileSync(workMarker, "working");
  await until(async () => (await win.webContents.executeJavaScript(`document.querySelector('[data-bot-row="juniper"] canvas[data-mood="working"]') !== null`).catch(() => false)) as boolean, 10_000);
  await sleep(400);
  await win.webContents.executeJavaScript(`window.__mossFaceMeasure.reset()`);
  await sleep(3_000);
  const working = await win.webContents.executeJavaScript(`window.__mossFaceMeasure.read()`) as Record<string, unknown>;

  const result = {
    ok: true,
    platform: process.platform,
    visibleWindows: win.isVisible() ? 1 : 0,
    start,
    idle: { ...idle, cpuSeconds20s: idleCpu.total, cpuByType20s: idleCpu.byType },
    hidden,
    thinking: { ...thinking, visible: thinkingVisible, cpuByType20s: thinkingCpu.byType },
    longer,
    outputPaints: { tall, low, study },
    reference: { drawn: reference.reduce((n, r) => n + r.drawn, 0), gpuSeconds: Math.round(reference.reduce((n, r) => n + r.gpuSeconds, 0) * 1000) / 1000, parts: reference },
    working,
    log: o.logLines.slice(-80),
  };
  console.log(`moss: IDLE-MEASURE ${process.platform} idle=${String(idle.framesPerSec)}fps (${String(idle.drawsPerSec)} draws/s, cpu20s=${idleCpu.total}s ${JSON.stringify(idleCpu.byType)}) hidden=${String(hidden.framesPerSec)}fps (${String(hidden.draws)} draws) working=${String(working.framesPerSec)}fps (${String(working.drawsPerSec)} draws/s)`);
  writeFileSync(o.file, JSON.stringify(result, null, 2));
  app.exit(0);
}
