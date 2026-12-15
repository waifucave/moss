// Renders every gallery story to PNG, in light and dark, with headless Chromium. CI only (it opens a
// browser): `node shoot.mjs <site> <out>`, run next to an installed `playwright`.
//   <site>  the built gallery (bun gallery/build.ts <site>)
//   <out>   where the PNGs go: <out>/<theme>/<part>--<state>.png
// Exits non-zero when a story failed to render, the page logged an error, or a waiting card was covered.
//
// Sealed cards and the title bar (spec §5.5): in every whole-window screen with a waiting card, the
// transcript is scrolled through five positions, and wherever the card is in view its top must be at or
// below the bar's bottom, and a point at each sealed button's centre must reach that button and nothing
// else. In `PINNED`, the transcript goes on past the card, so at its end the card must be pinned just
// below the bar. Each screen is shot scrolled to its end.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { actOf, checkFloat, checkHandle, frames, keepFades, perform, pillBoxes, readStill } from "./polish-checks.mjs";

const [siteArg, outArg] = process.argv.slice(2);
if (!siteArg || !outArg) {
  console.error("usage: node shoot.mjs <site> <out>");
  process.exit(2);
}
const site = resolve(siteArg);
const out = resolve(outArg);

/** One pixel of the page, in what a measurement read through a scaled frame is worth. */
const scaleTol = (m) => Math.max(1, m.scale);

/** Screens whose transcript goes on past the waiting card: at the end, the card must be pinned. */
const PINNED = new Set(["screen/card-under-bar-1512"]);

/** Scrolls a screen's transcript and checks its waiting card against the title bar; see the top. */
async function checkCard(page, id) {
  return page.evaluate(async (id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const bar = story?.querySelector(".cl-window__bar");
    const viewport = story?.querySelector(".cl-window__content .cl-conv__viewport");
    const card = story?.querySelector(".cl-window__content .cl-conv__unit[data-pending]");
    if (!bar || !viewport || !card) return { has: false };
    const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const name = (el) => (el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}` : "nothing");
    const failures = [];
    let inView = 0;
    let pinned = false;
    const max = viewport.scrollHeight - viewport.clientHeight;
    for (const at of [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f))) {
      viewport.scrollTop = at;
      await settle();
      const barBottom = bar.getBoundingClientRect().bottom;
      const view = viewport.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      if (box.bottom <= barBottom || box.top >= view.bottom) continue;
      inView++;
      if (box.top < barBottom - 0.5) failures.push(`scrolled to ${at}: the card's top (${box.top.toFixed(1)}) is above the bar's bottom (${barBottom.toFixed(1)})`);
      if (at === max && box.top - barBottom < 6 && viewport.scrollTop > 0) pinned = true;
      for (const button of card.querySelectorAll("[data-sealed-button]")) {
        const r = button.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        if (y <= barBottom || y >= view.bottom) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit !== button && !button.contains(hit)) failures.push(`scrolled to ${at}: a click at the ${button.getAttribute("data-sealed-button")} button's centre reaches ${name(hit)}`);
      }
    }
    viewport.scrollTop = max;
    await settle();
    // What the pinned card's room is made of, said with a failure: the viewport, the card, the bar, the composer and the status line (heights, px).
    const h = (el) => (el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : null);
    const diag = { max, viewport: h(viewport), viewportTop: Math.round((viewport.getBoundingClientRect().top - bar.getBoundingClientRect().top) * 10) / 10, card: h(card), bar: h(bar), composer: h(story.querySelector(".cl-bot-tab__composer")), status: h(story.querySelector(".cl-agent-tab__status")), inset: getComputedStyle(viewport).getPropertyValue("--cl-inset-top") || getComputedStyle(viewport.parentElement).getPropertyValue("--cl-inset-top"), padBottom: getComputedStyle(card.parentElement).paddingBottom, parent: card.parentElement.className };
    return { has: true, inView, pinned, failures, diag };
  }, id);
}

/** The sealed frames of a screen's waiting card are drawn as the app draws them (its tokens and stylesheet: `sealed-look.ts`, which the test layer's
 *  frames now use): a field frame is as tall as its words (a line's height, `LINE`, times its lines, one more of slack), and a button frame shows a button
 *  (its colour differs from the card's around it, read off the picture). A frame drawn as a bare page (white boxes the height of three lines) fails both. */
const LINE = 14 * 1.38;
async function checkSealed(page, id, theme) {
  const out = [];
  const frames = page.locator(`[data-story="${id}"] .cl-window__content .cl-conv__unit[data-pending] iframe[data-moss-sealed]`);
  const n = await frames.count();
  if (n === 0) return [`${theme}/${id}: no sealed frame on the waiting card to check`];
  const seen = { fields: 0, buttons: 0 };
  for (let i = 0; i < n; i++) {
    const el = frames.nth(i);
    await el.scrollIntoViewIfNeeded();
    const what = (await el.getAttribute("data-moss-sealed")) ?? "";
    const box = await el.boundingBox();
    if (!box || box.width < 8 || box.height < 8) continue;
    if (what.startsWith("field:")) {
      seen.fields++;
      const src = decodeURIComponent(((await el.getAttribute("src")) ?? "").replace(/^[^,]*,/, ""));
      const text = /<p class="text">([\s\S]*?)<\/p>/.exec(src)?.[1] ?? "";
      const lines = Math.max(1, text.split("\n").reduce((n, part) => n + Math.max(1, Math.ceil((part.length * 7.7) / box.width)), 0));
      const most = (lines + 1) * LINE + 2;
      if (box.height > most) out.push(`${theme}/${id}: the sealed field ${what} is ${box.height.toFixed(1)} px tall for about ${lines} line(s) of words (at most ${most.toFixed(1)} px)`);
    } else if (what.startsWith("button:")) {
      seen.buttons++;
      const shot = await page.screenshot({ clip: { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 } });
      const px = await page.evaluate(async ([b64, w, h]) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const k = img.width / (w + 8);
        const at = (x, y) => [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
        return { around: at(1, 1), inside: at(4 + 6, 4 + h / 2) };
      }, [shot.toString("base64"), box.width, box.height]);
      const differs = Math.abs(px.around[0] - px.inside[0]) + Math.abs(px.around[1] - px.inside[1]) + Math.abs(px.around[2] - px.inside[2]) > 24;
      if (!differs) out.push(`${theme}/${id}: the sealed button ${what} shows no button shape (its colour ${px.inside} is the card's ${px.around})`);
    }
  }
  if (seen.fields === 0 || seen.buttons === 0) out.push(`${theme}/${id}: the waiting card's sealed frames were not all there to check (${seen.fields} fields, ${seen.buttons} buttons)`);
  return out;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC" });
const problems = [];
page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  // A plugin's icon is the app's own `/_icon/<id>` route, which a static page has no server for: the Plugins page's
  // gallery rows ask for it and meet the puzzle that stands in for one that does not load (that is the state shown).
  // Chromium's "Failed to load resource" line names the resource in its location, so only that route is let through.
  if (m.text().startsWith("Failed to load resource") && /\/_icon\//.test(m.location().url)) return;
  problems.push(`console error: ${m.text()} (${m.location().url})`);
});

await page.goto(pathToFileURL(join(site, "index.html")).href);
await page.waitForSelector("[data-gallery-ready]", { timeout: 30_000 });
await page.evaluate(async () => {
  await document.fonts.ready;
});

const ids = await page.$$eval("[data-story]", (els) => els.map((e) => e.getAttribute("data-story")));

// A screen that shows what happens after a press in a reply's interface names the button (`data-press-choice`): it is clicked here,
// once, with a real click (the page's own events are not the person's, and a reply's button acts only on the person's), and the
// screen must then show the notice under its conversation (a `status` line), or the run fails instead of shooting a screen without it.
const presses = await page.$$eval("[data-story] [data-press-choice]", (els) => els.map((e) => [e.closest("[data-story]").getAttribute("data-story"), e.getAttribute("data-press-choice")]));
for (const [id, label] of presses) {
  const story = page.locator(`[data-story="${id}"]`);
  const button = story.locator("button", { hasText: label }).first();
  try {
    await button.waitFor({ state: "visible", timeout: 10_000 });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await story.locator('[role="status"]', { hasText: "Not delivered" }).first().waitFor({ state: "visible", timeout: 10_000 });
    console.log(`  ${id}: pressed "${label}"`);
  } catch (e) {
    problems.push(`${id}: pressing "${label}" showed no notice (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
  }
}
// A story that names its subject (`data-subject`, a selector) must DRAW it: a story whose subject is missing fails the run instead of being shot.
const subjects = await page.$$eval("[data-subject]", (els) => els.map((e) => [e.getAttribute("data-story"), e.getAttribute("data-subject"), e.querySelector(e.getAttribute("data-subject")) !== null]));
for (const [id, selector, drawn] of subjects) if (!drawn) problems.push(`${id}: its subject (${selector}) is not drawn`);
// A screen whose panel edge must show focused names it (`data-focus-edge`): the edge is focused with the keyboard's own focus just before that
// screen's shot, in each theme (a page has one focus), so the focus line shows as a person's Tab would draw it.
const focusEdges = new Set(await page.$$eval("[data-story] [data-focus-edge]", (els) => els.map((e) => e.closest("[data-story]").getAttribute("data-story"))));
const broken = await page.$$eval("[data-story-error]", (els) => els.map((e) => e.getAttribute("data-story-error")));
console.log(`${ids.length} stories`);

for (const theme of ["light", "dark"]) {
  // The app's appearance sets the OS scheme a plugin's SVG picture reads (`prefers-color-scheme`), so every story's shot does too
  // (the conversation story's speak icon is one).
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  mkdirSync(join(out, theme), { recursive: true });
  for (const id of ids) {
    const frame = page.locator(`[data-story="${id}"] .g-frame`);
    await frame.scrollIntoViewIfNeeded();
    // No story is shot with the pointer over something (a tab shaded by hover would read as selected): it rests at the page corner.
    await page.mouse.move(0, 0);
    let tabsAt;
    if (id.startsWith("screen/tabs-")) {
      // The selected tab's shaded shape stands in the bar's room (above its bottom line) with the same gap above and below, and its title's text box is
      // centred in it; an unselected tab's title sits on the same line as the selected one's. Read from the real layout; a story whose selected tab is
      // scrolled out of the strip is not measured.
      const m = await page.evaluate((id) => {
        const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
        const bar = story?.querySelector(".cl-window__bar");
        const strip = story?.querySelector(".cl-tabs__scroll");
        const pill = story?.querySelector(".cl-tab[data-selected]");
        if (!bar || !strip || !pill) return { has: false };
        const b = bar.getBoundingClientRect();
        const s = strip.getBoundingClientRect();
        const p = pill.getBoundingClientRect();
        const start = pill.classList.contains("cl-tab--start");
        if (!start && (p.left < s.left - 1 || p.right > s.right + 1)) return { has: false, hidden: true };
        // The bar's bottom line is its last pixel row; scale: the gallery may draw a frame smaller than it lays out.
        const scale = bar.offsetHeight > 0 ? b.height / bar.offsetHeight : 1;
        const line = b.bottom - scale;
        const f = story?.querySelector(".g-frame")?.getBoundingClientRect() ?? b;
        const out = { has: true, top: p.top - b.top, bottom: line - p.bottom, scale, x: p.left - f.left + 4, y: (p.top + p.bottom) / 2 - f.top };
        const title = pill.querySelector(".cl-tab__title");
        if (title) {
          const t = title.getBoundingClientRect();
          out.textOff = (t.top + t.bottom) / 2 - (p.top + p.bottom) / 2;
          const other = [...(story?.querySelectorAll(".cl-tab[data-tab]:not([data-selected])") ?? [])].map((e) => ({ e, r: e.getBoundingClientRect() })).find((x) => x.r.left >= s.left && x.r.right <= s.right);
          const ot = other?.e.querySelector(".cl-tab__title")?.getBoundingClientRect();
          if (ot) out.lineOff = ot.top - title.getBoundingClientRect().top;
        }
        return out;
      }, id);
      if (m.has && !m.hidden) tabsAt = m;
      if (m.has) {
        // The bar's content row stands 1px high (the bar pads 2px at its foot): 2px more room below the shape than above it, within the bar. The picture's own rows are read below.
        if (Math.abs(m.bottom - m.top - 2) > scaleTol(m)) problems.push(`${theme}/${id}: the selected tab's shape has ${m.top.toFixed(2)} px above it and ${m.bottom.toFixed(2)} px below it in the bar (2 px more below expected)`);
        if (m.textOff !== undefined && Math.abs(m.textOff) > scaleTol(m)) problems.push(`${theme}/${id}: the selected tab's title is ${m.textOff.toFixed(2)} px off the centre of its shape`);
        if (m.lineOff !== undefined && Math.abs(m.lineOff) > scaleTol(m)) problems.push(`${theme}/${id}: an unselected tab's title sits ${m.lineOff.toFixed(2)} px off the selected one's line`);
        console.log(`  ${theme}/${id}: tab shape gaps above ${m.top.toFixed(2)} / below ${m.bottom.toFixed(2)}${m.textOff !== undefined ? `, title centre off by ${m.textOff.toFixed(2)}` : ""}${m.lineOff !== undefined ? `, other title line off by ${m.lineOff.toFixed(2)}` : ""}`);
      } else if (!m.hidden) problems.push(`${theme}/${id}: no selected tab to measure`);
    }
    if (id.startsWith("screen/")) {
      const card = await checkCard(page, id);
      if (card.has) {
        for (const f of card.failures) problems.push(`${theme}/${id}: ${f} [${JSON.stringify(card.diag)}]`);
        if (card.inView === 0) problems.push(`${theme}/${id}: the waiting card was never in view`);
        if (PINNED.has(id) && !card.pinned) problems.push(`${theme}/${id}: at the transcript's end the card isn't pinned below the bar`);
        console.log(`  ${theme}/${id}: sizes ${JSON.stringify(card.diag)}`);
        for (const f of await checkSealed(page, id, theme)) problems.push(f);
        console.log(`  ${theme}/${id}: card checked at ${card.inView} positions${PINNED.has(id) ? (card.pinned ? ", pinned at the end" : ", NOT pinned") : ""}`);
      } else if (PINNED.has(id)) {
        problems.push(`${theme}/${id}: no waiting card to check`);
      }
    }
    if (id.startsWith("screen/own-panels")) {
      const labels = await page.locator(`[data-story="${id}"] .cl-panel-toggles--own button.cl-panel-toggle`).evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
      console.log(`own bar ${id} (${theme}): ${labels.join(" | ")}`);
      // Every button (and menu item of a plugin) draws its plugin's own picture, and the picture is drawn (a mask that loaded has a size): none shows the stock glyph.
      const bare = await page.locator(`[data-story="${id}"] .cl-panel-toggles--own button.cl-panel-toggle:not([aria-label="Other panels"]):not(:has(.cl-panel-toggle__image))`).evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
      if (bare.length > 0) problems.push(`${theme}/${id}: buttons with the stock glyph, not their plugin's own picture: ${bare.join(", ")}`);
    }
    if (id === "settings/levels" || id === "settings/appearance") {
      // A choice drawn as buttons: no option's box goes outside the dialog or the story's frame, and none covers its row's label.
      const r = await page.locator(`[data-story="${id}"]`).first().evaluate((root) => {
        const out = { options: 0, outside: [], covering: [] };
        const dialog = root.querySelector(".cl-window__dialog, .cl-settings") ?? root;
        const d = dialog.getBoundingClientRect();
        for (const row of root.querySelectorAll(".cl-settings__row--stacked")) {
          const label = row.querySelector(".cl-settings__text")?.getBoundingClientRect();
          for (const b of row.querySelectorAll("[role=radio]")) {
            const x = b.getBoundingClientRect();
            out.options++;
            if (x.left < d.left || x.right > d.right + 0.5 || x.top < d.top || x.bottom > d.bottom) out.outside.push(b.textContent);
            if (label && x.left < label.right && x.right > label.left && x.top < label.bottom && x.bottom > label.top) out.covering.push(b.textContent);
          }
        }
        return out;
      });
      if (r.options === 0) problems.push(`${theme}/${id}: no choice option buttons found to check`);
      if (r.outside.length > 0) problems.push(`${theme}/${id}: option buttons outside the dialog: ${r.outside.join(" | ")}`);
      if (r.covering.length > 0) problems.push(`${theme}/${id}: option buttons over the row's label: ${r.covering.join(" | ")}`);
      if (r.options > 0 && r.outside.length === 0 && r.covering.length === 0) console.log(`  ${theme}/${id}: ${r.options} option buttons, all inside the dialog and clear of their labels`);
    }
    if (focusEdges.has(id)) {
      try {
        // Something else on the page (a terminal, a composer) may take the focus as it settles: focus the edge, press a modifier key (so the page is in
        // keyboard modality, as after a person's Tab), and look again until the edge still holds it.
        const edge = page.locator(`[data-story="${id}"] .cl-panel-resizer`).first();
        let held = false;
        let who = "";
        for (let i = 0; i < 10 && !held; i++) {
          await page.keyboard.press("Shift");
          // Focused and checked in one step, with no wait after: the shot follows at once.
          const r = await edge.evaluate((e) => { e.focus(); const a = document.activeElement; return { held: a === e && e.matches(":focus-visible"), active: a ? `${a.tagName.toLowerCase()}.${String(a.className).slice(0, 40)}[${a.getAttribute("role") ?? ""}]` : "none", inert: !!e.closest("[inert]"), hidden: !!e.closest("[aria-hidden=true]") }; });
          held = r.held;
          who = JSON.stringify(r);
        }
        console.log(`  ${theme}/${id}: edge focus ${who}`);
        if (!held) problems.push(`${theme}/${id}: the panel edge would not take the keyboard focus (${who})`);
      } catch (e) {
        problems.push(`${theme}/${id}: the panel edge could not be focused (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
      }
    }
    // The line, the handle and the fade (polish-checks.mjs): every story, read before anything is pressed.
    const still = await readStill(page, id);
    for (const p of still.problems) problems.push(`${theme}/${id}: ${p}`);
    if (theme === "light") for (const n of still.notes) console.log(`  ${theme}/${id}: ${n}`);
    // The frame series (light only): the pointer down the panel's edge, then a drag, as twelve numbered pictures under frames/.
    if (id === "screen/polish-frames-1440" && theme === "light") for (const p of await frames(page, id, frame, out)) problems.push(p);
    // What the story asks the pointer or the keyboard to do just before its picture (`data-act`); such a story is shot as a clip of the page.
    const act = await actOf(page, id);
    let done;
    if (act) {
      try {
        const before = act.kind === "hover" && /cl-tab|data-panel-tab/.test(act.target) ? await pillBoxes(page, id) : undefined;
        done = await perform(page, id, act);
        if (act.kind === "focus" && !done.held) problems.push(`${theme}/${id}: ${act.target} would not take the keyboard focus`);
        if (act.kind === "focus") {
          const [r, g, b] = (done.selection.match(/\d+(\.\d+)?/g) ?? []).map(Number);
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const hue = max === min ? -1 : max === r ? (60 * ((g - b) / (max - min)) + 360) % 360 : max === g ? 60 * ((b - r) / (max - min)) + 120 : 60 * ((r - g) / (max - min)) + 240;
          if (r === undefined || done.selection === "rgba(0, 0, 0, 0)") problems.push(`${theme}/${id}: ${act.target}'s selection colour is the system's (${done.selection})`);
          else if (hue >= 190 && hue <= 250 && max - min > 24) problems.push(`${theme}/${id}: ${act.target}'s selection is blue (${done.selection})`);
          else console.log(`  ${theme}/${id}: selected text is drawn on ${done.selection}`);
        }
        if (/resizer/.test(act.target)) {
          const p = await checkHandle(page, id, act.target, done);
          for (const x of p) problems.push(`${theme}/${id}: ${x}`);
          if (p.length === 0) console.log(`  ${theme}/${id}: the circle sits at the pointer's height and the line is highlighted from the window's top to its bottom`);
        }
        if (before !== undefined) {
          const after = await pillBoxes(page, id);
          if (JSON.stringify(after) !== JSON.stringify(before)) problems.push(`${theme}/${id}: a hover moved the tabs (${before.join(" ")} -> ${after.join(" ")})`);
          const p = await checkFloat(page, id);
          for (const x of p) problems.push(`${theme}/${id}: ${x}`);
          if (p.length === 0) console.log(`  ${theme}/${id}: the hovered tab floats over its neighbours, which kept their boxes`);
        }
        if (act.target === ".cl-panel-tabs__new") {
          const menu = page.locator(`[data-story="${id}"] [data-new-tab-menu]`).first();
          const [m, f] = [await menu.boundingBox().catch(() => null), await frame.boundingBox()];
          if (!m || !f || m.x < f.x || m.y < f.y || m.x + m.width > f.x + f.width || m.y + m.height > f.y + f.height) problems.push(`${theme}/${id}: the + menu is not open inside the frame (${JSON.stringify(m)})`);
          else console.log(`  ${theme}/${id}: the + menu is open, ${Math.round(m.width)} x ${Math.round(m.height)} inside the frame`);
        }
      } catch (e) {
        problems.push(`${theme}/${id}: could not ${act.kind} ${act.target} (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
      }
    }
    // A story whose panel edge is focused, or that something was done to, is shot as a clip of the page (the focus and the pointer stay where they
    // were put), and says whether the edge still held it.
    const frameBox = focusEdges.has(id) || act ? await frame.boundingBox() : null;
    // The fades drawn now are kept for the picture (the screenshot's "animations disabled" would cancel them: they run on scroll timelines).
    await keepFades(page, id);
    const shot = frameBox
      ? await page.screenshot({ path: join(out, theme, `${id.replaceAll("/", "--")}.png`), clip: frameBox, animations: "disabled", caret: "hide" })
      : await frame.screenshot({ path: join(out, theme, `${id.replaceAll("/", "--")}.png`), animations: "disabled", caret: "hide" });
    await done?.release();
    if (frameBox && focusEdges.has(id)) {
      // The DRAWN result: in the picture itself, the column of pixels at the panel's edge (inside its hairline) must differ from the panel's own ground
      // a few pixels further in. (Read from the PNG, not from computed style.)
      const rect = await page.locator(`[data-story="${id}"] .cl-panel-resizer`).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height }; });
      const px = await page.evaluate(async ([b64, x, y, dpr]) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const at = (cx) => Array.from(g.getImageData(Math.round(cx * dpr), Math.round(y * dpr), 1, 1).data.slice(0, 3));
        return { line: at(x + 0.5), ground: at(x + 4.5) };
      }, [shot.toString("base64"), rect.x - frameBox.x, rect.y - frameBox.y + rect.h / 2, 2]);
      const drawn = px.line.reduce((n, v, i) => n + Math.abs(v - px.ground[i]), 0) > 60;
      if (!drawn) problems.push(`${theme}/${id}: the picture shows no line at the panel's edge (edge pixel ${px.line}, ground ${px.ground})`);
      else console.log(`  ${theme}/${id}: the picture shows the focus line (edge pixel ${px.line}, ground ${px.ground})`);
    }
    if (tabsAt !== undefined) {
      // From the picture itself (device pixels): the rows of the window above the selected tab's shape, and the rows between its bottom and the bar's line,
      // read down a column just inside the shape's left edge. They must be equal within one device pixel.
      const px = await page.evaluate(async ([b64, x, y, dpr]) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const col = Math.round(x * dpr);
        const data = g.getImageData(col, 0, 1, img.height).data;
        const at = (r) => [data[r * 4], data[r * 4 + 1], data[r * 4 + 2]];
        const far = (a, b, tol) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > tol;
        const mid = Math.round(y * dpr);
        // The shape's rows are those that differ from the bar's own colour (read in a row above the shape, inside the bar).
        const bar = at(8);
        let top = mid; while (top > 0 && far(at(top - 1), bar, 8)) top--;
        let bottom = mid; while (bottom < img.height - 1 && far(at(bottom + 1), bar, 8)) bottom++;
        const gap = at(Math.min(img.height - 1, bottom + 3));
        let line = bottom + 1; while (line < img.height - 1 && !far(at(line), gap, 12)) line++;
        return { above: top, below: line - bottom - 1, width: img.width };
      }, [shot.toString("base64"), tabsAt.x, tabsAt.y, 2]);
      if (Math.abs(px.above - px.below) > 1) problems.push(`${theme}/${id}: in the picture the selected tab's shape has ${px.above} px of the window above it and ${px.below} px between it and the bar's line (device pixels)`);
      else console.log(`  ${theme}/${id}: picture rows above the shape ${px.above} / below it to the line ${px.below}`);
    }
    console.log(`  ${theme}/${id}`);
  }
}
await browser.close();

for (const id of broken) problems.push(`story failed to render: ${id}`);
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(`wrote ${ids.length * 2} PNGs to ${out}`);
