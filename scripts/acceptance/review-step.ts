// The Review control on a plugin's OK card (checklist row 3.33; the owner's ruling, 2026-11-13). Pressed on the card in MOSS Code's
// window, the card's whole page takes its place there, in no window of its own. That page shows a Review button and, once pressed, the report as TEXT under a heading that says it is a model's
// reading: advice, never an answer. The run's fake provider answers the review prompt (fake-anthropic.ts REVIEW_MARK, naming
// the plugin it was given). The row presses the button with a real pointer click (the page ignores a script's), and checks:
// the note names the model the files go to (before and after), the report shows with its heading, the card is unchanged and
// still waiting, and the card is then denied (the plugin never installs). Then a plugin that brings three others: its card is its whole
// page from the start, one box is unticked by a click and Turn on pressed; it and the two others run, in the window all the way.
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fail, sleep, until, type ExampleCtx, toSessionTab } from "./example-steps";

export const REVIEW_STEP = "Review on a plugin's OK card: pressed on the card's own page, the report (the fake model's reading of this plugin's files) shows as text under a heading that says it is a model's reading, the note names the model, and the card is unchanged and still waiting; and a plugin that brings others is turned on from its card there with one box off, neither in a window of its own";

const FIXTURE_DIR = resolve(import.meta.dir, "fixtures", "acceptance-page");
const PLUGIN_ID = "acceptance-page";
const REPORT_MARK = `ACCEPTANCE-REVIEW ${PLUGIN_ID}`;
// The card page's own words (apps/desktop/src/main/sealed-pages.ts REVIEW_*), kept here so the harness reads them as a user does.
const HEAD_TEXT = "A model's reading of the plugin's files";
const NOTE_BEFORE = "Review sends this plugin's files to a model.";

/** What the card page shows of its Review, as read from its DOM. */
export interface ReviewView { state: string | null; note: string; headHidden: boolean; head: string; report: string; buttonDisabled: boolean }

/** Why a finished Review view is wrong, or undefined. `model` is the tag the core says the files go to. Exported for the unit test. */
export function reviewProblem(v: ReviewView, model: string): string | undefined {
  if (v.state !== "done") return `the card page's review is "${v.state}", not done`;
  if (v.headHidden || v.head.trim() !== HEAD_TEXT) return `the report's heading reads "${v.head.trim()}"${v.headHidden ? " (hidden)" : ""}, not "${HEAD_TEXT}"`;
  if (!v.report.includes(REPORT_MARK)) return `the report doesn't carry the fake model's reading of ${PLUGIN_ID}: "${v.report.slice(0, 120)}"`;
  if (!v.report.includes("model's reading")) return "the report ends without MOSS's own line that it is a model's reading";
  if (model === "" || !v.note.includes(model)) return `the note doesn't name the model ${model || "(none)"}: "${v.note.slice(0, 160)}"`;
  if (v.note.startsWith(NOTE_BEFORE)) return "the note still reads as before the model was known";
  return undefined;
}

/** No card's page is a window's: each stands in the window that placed it. */
async function noCardWindow({ cdp }: ExampleCtx): Promise<void> {
  // (The documents there now, and any that didn't answer: a page that closed with its answer isn't one.)
  const there = [...(await cdp.documents()), ...cdp.silent];
  const own = there.filter((f) => f.url.startsWith("moss-sealed://") && cdp.frames.get(f.session)?.type === "page");
  if (own.length > 0) fail(`${own.length} card(s) came up in a window of their own`);
}

/** The card's whole page, once the window itself draws it (over itself, in Settings' cards). */
async function wholePage(ctx: ExampleCtx, id: string): Promise<{ session: string }> {
  const { cdp } = ctx;
  const page = await until("the card's whole page in the window", 45_000, async () => {
    for (const d of await cdp.documents()) {
      const urls = JSON.parse(String(await cdp.evaluate(d.session, "JSON.stringify([...document.querySelectorAll('.cl-settings__cards iframe')].map((f) => f.src))").catch(() => "[]"))) as string[];
      const src = urls.find((u) => u.startsWith(`moss-sealed://card/${encodeURIComponent(id)}/own`));
      if (src !== undefined) return (await cdp.documents()).find((x) => x.url === src);
    }
    return undefined;
  });
  await noCardWindow(ctx);
  return page;
}

/** A plugin that brings three others, turned on from its card in MOSS Code's window with the second one's box off. */
async function boxesTurnedOn(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const folder = join(ctx.home, "..", "ticks-in-code", "acceptance-ticks");
  cpSync(resolve(import.meta.dir, "fixtures", "acceptance-ticks"), folder, { recursive: true });
  const { id } = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
  try {
    const card = await until(`${id}'s OK card`, 30_000, async () => (await rpc.request<{ cards: { id: string; kind: string; pluginId?: string }[] }>("card.list", {})).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === id));
    const { session: s } = await wholePage(ctx, card.id);
    // The plugin reviewed before still waits: this one, the newest, stands whole in the window, its answers at its foot in sight.
    let stands = "";
    await until("the newest card whole in the window, holding still", 20_000, async () => {
      const was = stands;
      stands = "";
      for (const d of await cdp.documents()) stands ||= String(await cdp.evaluate(d.session, `(() => { const f = [...document.querySelectorAll('.cl-settings__cards iframe')].find((x) => x.src.startsWith(${JSON.stringify(`moss-sealed://card/${encodeURIComponent(card.id)}/own`)})); if (!f) return ""; const r = f.getBoundingClientRect(); return r.height === 0 ? "" : [r.top, r.bottom, innerHeight].map(Math.round).join(); })()`).catch(() => ""));
      const [top, bottom, high] = stands.split(",").map(Number);
      return stands !== "" && stands === was && top! >= 0 && bottom! <= high! ? true : undefined;
    }, async () => `it stands from its top to its foot at (and in a window of) ${stands || "nowhere"}`);
    const box = `input[data-id="${id}/beta"]`;
    const ticked = async () => JSON.parse(String(await cdp.evaluate(s, "JSON.stringify([...document.querySelectorAll('.kid input')].map((i) => i.checked))"))) as boolean[];
    await until("its three boxes, ticked", 20_000, async () => ((await ticked()).join() === "true,true,true" ? true : undefined));
    await cdp.evaluate(s, `document.querySelector(${JSON.stringify(box)}).scrollIntoView({ block: "center" })`);
    let last: { x: number; y: number } | undefined;
    const at = await until("the second box, holding still", 15_000, async () => {
      const c = await cdp.centerOf(s, box);
      const still = c !== undefined && last !== undefined && Math.abs(c.x - last.x) < 1 && Math.abs(c.y - last.y) < 1;
      last = c;
      return still ? c : undefined;
    });
    await cdp.click(s, at.x, at.y);
    await until("the second box unticked", 5_000, async () => ((await ticked()).filter((x) => !x).length === 1 ? true : undefined));
    await ctx.pressCard(`${id}'s OK card`, (c) => c.id === card.id);
    await noCardWindow(ctx);
    const on = (st: string | undefined) => st === "running" || st === "enabled";
    const states = await until("the plugin and the two ticked running, the unticked one off", 60_000, async () => {
      const all = (await rpc.request<{ plugins: { id: string; state: string }[] }>("plugin.list", {})).plugins;
      const of = (x: string) => all.find((p) => p.id === x)?.state;
      return on(of(id)) && on(of(`${id}/alpha`)) && on(of(`${id}/gamma`)) && of(`${id}/beta`) === "off" ? "alpha and gamma on, beta off" : undefined;
    });
    return `${id} turned on from its card in the window with one of three boxes off (${states}), in no window of its own`;
  } finally {
    const rm = await rpc.request<{ card?: string }>("plugin.remove", { id }).catch(() => undefined);
    if (rm?.card !== undefined) await ctx.approveCard(rm.card).catch(() => undefined);
  }
}

export async function reviewStep(ctx: ExampleCtx, _session: string): Promise<string> {
  await toSessionTab(ctx);
  const { cdp, rpc } = ctx;
  let cardId: string | undefined;
  let installed = false;
  let roleSet = false;
  let frontSet = false;
  let settingsBefore: string | undefined;
  try {
    // The fixture is the Plugins page row's too: a row that stopped part-way must not leave it installed for this one.
    if (await rpc.request("plugin.get", { id: PLUGIN_ID }).then(() => true, () => false)) {
      await rpc.request("plugin.remove", { id: PLUGIN_ID }).catch(() => undefined);
      await until(`${PLUGIN_ID}, left by an earlier row, to be gone`, 30_000, async () => ((await rpc.request("plugin.get", { id: PLUGIN_ID }).then(() => false, () => true)) ? true : undefined));
    }
    const r = await rpc.request<{ id: string; card?: string }>("plugin.install", { source: { from: "folder", path: FIXTURE_DIR } }, 60_000);
    if (r.id !== PLUGIN_ID) fail(`${PLUGIN_ID} installed as ${r.id}`);
    installed = true;
    const card = await until(`${PLUGIN_ID}'s OK card`, 30_000, async () => {
      const all = (await rpc.request<{ cards: { id: string; kind: string; pluginId?: string; hash: string }[] }>("card.list", {})).cards;
      return all.find((c) => c.kind === "plugin-ok" && c.pluginId === PLUGIN_ID);
    });
    cardId = card.id;
    // MOSS's own jobs run on the run's key (Anthropic, the fake) only with a model chosen for the role: it won't pick one
    // on that provider by itself ("Settings > Roles"). The reviewer role is set to the model Alpha runs, as a user would.
    const tag = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((x) => x.id === "alpha")?.model;
    if (tag === undefined || !tag.startsWith("anthropic/")) fail(`Alpha runs ${tag ?? "no model"}, not an Anthropic one the run's key can drive`);
    // The home's settings.json (the daemon reads a change live): `reviewer.model`, merged into what the run already wrote there.
    const file = join(ctx.home, "settings.json");
    settingsBefore = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    const now = settingsBefore === undefined ? {} : (JSON.parse(settingsBefore) as Record<string, unknown>);
    const text = `${JSON.stringify({ ...now, provider: { ...(typeof now.provider === "object" && now.provider !== null ? now.provider : {}), model: tag }, reviewer: { ...(typeof now.reviewer === "object" && now.reviewer !== null ? now.reviewer : {}), model: tag } }, null, 2)}\n`;
    writeFileSync(file, text, { mode: 0o600 });
    let rewrites = 0;
    roleSet = true;
    await until("the daemon to take the reviewer role", 30_000, async () => {
      const v = await rpc.request<{ state: string; model?: string }>("plugin.review", { card: card.id, peek: true });
      if (v.state !== "unavailable") return v;
      // A file watch can miss an in-place write (it watches one file): the same content is put in place again, by a rename,
      // which every watcher of the file hears, every few seconds until the daemon has it.
      if (++rewrites % 4 === 0) { const tmp = `${file}.${rewrites}.tmp`; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, file); }
      await sleep(1_000);
      return undefined;
    }, async () => `plugin.review (peek) stayed unavailable after the reviewer role was set in settings.json: ${readFileSync(file, "utf8").replace(/\s+/g, " ").slice(0, 600)}`);
    // The card is drawn by the window itself, over itself; its Review turns it into its whole page, in its place.
    ctx.setMainFront?.(true);
    frontSet = ctx.setMainFront !== undefined;
    const REVIEW = ".cl-settings__cards .moss-card-review";
    // The card grows as its words come: pressed once it stands still, as a person does.
    let was: { x: number; y: number } | undefined, held = 0;
    const at = await until("the card's Review in the window, holding still", 45_000, async () => {
      for (const d of await cdp.documents()) {
        const c = await cdp.centerOf(d.session, REVIEW).catch(() => undefined);
        if (c === undefined) continue;
        held = was !== undefined && Math.abs(c.x - was.x) < 1 && Math.abs(c.y - was.y) < 1 ? held + 1 : 0;
        was = c;
        return held >= 3 ? { session: d.session, ...c } : undefined;
      }
      return undefined;
    });
    await cdp.click(at.session, at.x, at.y);
    const page = await wholePage(ctx, card.id);
    const s = page.session;
    const read = async (): Promise<ReviewView> => JSON.parse(String(await cdp.evaluate(s, `JSON.stringify((() => {
      const sec = document.querySelector('.review');
      const h = document.querySelector('.review-head');
      const b = document.querySelector('.review-button');
      return { state: sec ? sec.dataset.review ?? null : null, note: (document.querySelector('.review-note') || {}).textContent || '', headHidden: h ? h.hidden : true, head: h ? h.textContent || '' : '', report: (document.querySelector('.review-report') || {}).textContent || '', buttonDisabled: b ? b.disabled : true };
    })())`))) as ReviewView;
    const before = await until("the Review control on the card's page", 20_000, async () => { const v = await read(); return v.state === null ? undefined : v; });
    // Before the click the note already names the model the files would go to (a peek starts nothing).
    const named = await until("the note naming the model", 20_000, async () => { const v = await read(); return v.note.startsWith(NOTE_BEFORE) ? undefined : v; }).catch(() => before);
    if (named.report !== "") fail("the report shows before the Review was pressed");

    // The card's window is small: the button is scrolled into view before it is pressed (a press outside the viewport reaches nothing).
    const place = async () => {
      await cdp.evaluate(s, "document.querySelector('.review-button')?.scrollIntoView({ block: 'center' })").catch(() => undefined);
      await sleep(200);
      return until("the Review button's place", 10_000, async () => {
        const c = await cdp.centerOf(s, ".review-button");
        const inView = c !== undefined && c.x >= 0 && c.y >= 0 && (await cdp.evaluate(s, `${c.x} <= innerWidth && ${c.y} <= innerHeight`)) === true;
        return inView ? c : undefined;
      });
    };
    await cdp.evaluate(s, "window.__c = []; for (const t of ['pointerdown','mousedown','mouseup','click']) document.addEventListener(t, (e) => window.__c.push(t + ':' + e.isTrusted + ':' + (e.target.className || e.target.tagName)), true)");
    for (let attempt = 0; attempt < 3; attempt++) {
      const btn = await place();
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: btn.x, y: btn.y, button: "none", buttons: 0 }, s);
      await sleep(300);
      await cdp.click(s, btn.x, btn.y);
      // A pressed button is disabled at once and the report shows "Reviewing…".
      const started = await until("the press to start a review", 4_000, async () => { const v = await read(); return v.buttonDisabled || v.state !== "idle" ? v : undefined; }).catch(() => undefined);
      if (started !== undefined) break;
      if (attempt === 2) { const probe = await cdp.evaluate(s, "JSON.stringify({ review: typeof (window.mossSealed || {}).review, scripts: document.scripts.length, url: location.pathname, seen: window.__c, at: (() => { const e = document.elementFromPoint(53, 300); return e ? e.tagName + '.' + e.className : null; })(), btn: JSON.stringify(document.querySelector('.review-button')?.getBoundingClientRect()), ready: document.body.dataset.ready, vis: document.visibilityState, focus: document.hasFocus() })").catch((e: Error) => e.message); const said = cdp.console.filter((c) => c.session === s).map((c) => `${c.level}: ${c.text}`).slice(-6).join(' | '); fail(`probe ${String(probe)}; console: ${said}; pressing the Review button at (${Math.round(btn.x)},${Math.round(btn.y)}) started nothing (viewport ${String(await cdp.evaluate(s, "innerWidth + 'x' + innerHeight"))}; ${JSON.stringify(await read())})`); }
    }
    const done = await until("the report on the card's page", 120_000, async () => { const v = await read(); return v.state === "done" || v.state === "failed" || v.state === "unavailable" ? v : undefined; },
      async () => JSON.stringify(await read().catch(() => null)));
    // Which model the core says the files went to, to hold the page's note to.
    const view = await rpc.request<{ state: string; model?: string }>("plugin.review", { card: card.id }).catch((e: Error) => fail(`${e.message}; the card page's review view was ${JSON.stringify(done)}`));
    const bad = reviewProblem(done, view.model ?? "");
    if (bad !== undefined) fail(bad);
    // Advice only: the card is the same one and still waits.
    const after = (await rpc.request<{ card: { hash: string } }>("card.get", { id: card.id })).card;
    if (after.hash !== card.hash) fail("the Review changed the card");
    const still = (await rpc.request<{ cards: { id: string }[] }>("card.list", {})).cards.some((c) => c.id === card.id);
    if (!still) fail("the Review answered the card");
    await noCardWindow(ctx);
    const boxes = await boxesTurnedOn(ctx);
    return `${boxes}; pressed on the card's own page, the report "${done.report.slice(0, 60).replace(/\s+/g, " ")}…" showed under "${HEAD_TEXT}", the note named ${view.model}, and the card stayed the same and waiting`;
  } finally {
    if (frontSet) ctx.setMainFront?.(false);
    if (roleSet) { const file = join(ctx.home, "settings.json"); try { if (settingsBefore === undefined) rmSync(file, { force: true }); else writeFileSync(file, settingsBefore, { mode: 0o600 }); } catch { /* best effort */ } }
    if (cardId !== undefined) await ctx.denyCard(cardId).catch(() => undefined);
    if (installed) {
      const rm = await rpc.request<{ card?: string }>("plugin.remove", { id: PLUGIN_ID }).catch(() => undefined);
      if (rm?.card !== undefined) await ctx.approveCard(rm.card).catch(() => undefined);
    }
  }
}
