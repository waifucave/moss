// The checks for the line, the handle and the fade (docs/brand.md; lane g5-panel-polish), run by shoot.mjs on every story, and what a story's
// `data-act` asks the pointer to do before its picture. Each check reads the real layout in headless Chromium and returns its problems as
// lines; none changes what is drawn.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { captureAt, documentBox, documentShot } from "./capture.mjs";

/** What every story is checked for before anything is pressed: the names, the separators, the tab rows, the window's buttons. */
export async function readStill(page, id) {
  // A scroll timeline is sampled after layout. Let Chromium apply the
  // current overflow before inspecting the actual masks, even after a resize.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  return page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const out = { problems: [], notes: [] };
    if (!story) return out;
    // A colour still easing in after the theme was switched (the bar's 260 ms transition) is read at its end, as it is drawn a moment later.
    for (const t of story.getAnimations({ subtree: true })) if (typeof CSSTransition === "function" && t instanceof CSSTransition) t.finish();
    const NAMES = ".cl-tab__title, .cl-tab__stem, .cl-tab__tail, .cl-sidebar__title, .cl-sidebar__project-name, .cl-sidebar__line";
    // 1. No "…" or "..." in a tab's or a sidebar name's drawn text, and none drawn by the stylesheet either (text-overflow).
    for (const el of story.querySelectorAll(NAMES)) {
      const text = el.textContent ?? "";
      if (/…|\.\.\./.test(text)) out.problems.push(`a name holds an ellipsis: "${text}"`);
      const cs = getComputedStyle(el);
      if (cs.textOverflow === "ellipsis") out.problems.push(`a name is cut with an ellipsis by the stylesheet: ${el.className} "${text.slice(0, 40)}"`);
      // 1b. A tab's name is never cut top or bottom: a box that clips it vertically holds its text's whole line (the font's ascent and
      // descent, so every glyph, g p y included). Read from the text's own box: a name trimmed to its capitals always reports a scrollHeight
      // over its clientHeight (the padding below counts after the text's overflow), so that measure cannot tell a cut from none.
      const clipsY = cs.overflowY === "hidden" || cs.overflowY === "clip";
      if (el.matches(".cl-tab__title, .cl-tab__stem, .cl-tab__tail") && clipsY && text.trim() !== "") {
        const range = document.createRange();
        range.selectNodeContents(el);
        const t = range.getBoundingClientRect();
        const b = el.getBoundingClientRect();
        if (t.height > 0 && (t.top < b.top - 0.5 || t.bottom > b.bottom + 0.5)) {
          out.problems.push(`a tab's name is cut vertically (its line ${t.top.toFixed(1)} to ${t.bottom.toFixed(1)}, its box ${b.top.toFixed(1)} to ${b.bottom.toFixed(1)}): ${el.className} "${text.slice(0, 40)}"`);
        }
      }
      // 2. The fade only where the name does not fit, and always there.
      // (A sidebar row's second line is the bot's doing-now words, not a name: clipped, never an ellipsis, not checked for its fade.)
      if (el.matches(".cl-tab__title--split, .cl-sidebar__line")) continue;
      const over = el.scrollWidth > el.clientWidth + 0.5;
      const masked = (cs.maskImage || cs.webkitMaskImage || "none") !== "none";
      if (over !== el.hasAttribute("data-cut") || over !== masked) out.problems.push(`a name ${over ? "that does not fit" : "that fits"} is ${masked ? "" : "not "}faded: ${el.className} "${text.slice(0, 40)}"`);
    }
    // 3. Every separator: one colour, one width.
    const win = story.querySelector(".cl-window");
    if (win) {
      const lines = [];
      const side = (el, which, name) => { if (el) { const cs = getComputedStyle(el); lines.push({ name, color: cs[`border${which}Color`], width: cs[`border${which}Width`] }); } };
      side(win.querySelector(".cl-window__sidebar"), "Right", "sidebar | conversation");
      // The new-session page has no line under its bar (the owner's picture 136): there it must draw none, everywhere else the one line.
      const bar = win.querySelector(".cl-window__bar");
      if (win.hasAttribute("data-plain-bar")) { if (bar && getComputedStyle(bar).borderBottomColor !== "rgba(0, 0, 0, 0)") out.problems.push(`a page with no line under its bar draws one (${getComputedStyle(bar).borderBottomColor})`); }
      else side(bar, "Bottom", "the bar's rule");
      side(win.querySelector(".cl-window__panel"), "Left", "conversation | panel");
      // The panel's one sign has one place, whether it stands in the bar (closed) or in the panel's row (open): 8 px from the window's right
      // edge and the window's own buttons, in the middle of the row above its line. A second press at that spot takes back the first.
      const signs = [...win.querySelectorAll("[data-panel-button]")];
      if (signs.length > 1) out.problems.push(`the panel has ${signs.length} signs, not one`);
      else if (signs.length === 1) {
        const w = win.getBoundingClientRect(), b = signs[0].getBoundingClientRect(), row = signs[0].closest(".cl-window__bar, .cl-panel-tabs").getBoundingClientRect();
        const safe = parseFloat(getComputedStyle(win).getPropertyValue("--cl-safe-right")) || 0;
        const right = w.right - safe - b.right, mid = b.top + b.height / 2 - w.top, want = (row.height - 1) / 2;
        if (Math.abs(right - 8) > 0.6 || Math.abs(mid - want) > 0.6 || Math.abs(row.top - w.top) > 0.6) out.problems.push(`the panel's sign stands ${right.toFixed(1)} px from the right edge and ${mid.toFixed(1)} px down, not 8 and ${want.toFixed(1)}`);
        else out.notes.push(`the panel's sign ${win.querySelector(".cl-window__panel") ? "in its row" : "in the bar"}: ${right.toFixed(1)} px from the right edge, ${mid.toFixed(1)} px down`);
      }
      side(win.querySelector(".cl-panel-tabs"), "Bottom", "the panel row's rule");
      // Between two tabs there is no line: the open one's rim tells them apart.
      for (const el of win.querySelectorAll(".cl-tab + .cl-tab")) if (getComputedStyle(el, "::before").content !== "none") { out.problems.push("a line is drawn between two tabs"); break; }
      const first = lines[0];
      // The line is drawn: its width is the theme's line.width (a missing token draws nothing, which would match itself), in color.hairline.
      const probe = document.createElement("div");
      probe.style.cssText = "position:absolute;visibility:hidden;width:var(--moss-line-width);background:var(--moss-color-hairline)";
      win.appendChild(probe);
      const want = { width: getComputedStyle(probe).width, color: getComputedStyle(probe).backgroundColor };
      probe.remove();
      // A menu stands on raised ground: its lines have one colour of their own, the same in every menu (`--cl-menu-line`).
      const menus = new Map();
      const lineOf = (menu) => {
        if (!menus.has(menu)) { probe.style.background = "var(--cl-menu-line)"; menu.appendChild(probe); menus.set(menu, getComputedStyle(probe).backgroundColor); probe.remove(); }
        return menus.get(menu);
      };
      if (first && (first.width !== want.width || first.color !== want.color || want.width === "0px" || want.width === "auto")) out.problems.push(`the separators are ${first.color} ${first.width}, not the theme's line (${want.color} ${want.width})`);
      for (const l of lines) if (first && (l.color !== first.color || l.width !== first.width)) out.problems.push(`the separator ${l.name} is ${l.color} ${l.width}, not ${first.name}'s ${first.color} ${first.width}`);
      if (lines.length > 0) out.notes.push(`${lines.length} separators, all ${first.color} ${first.width}`);
      // 3b. Every other dividing line in the window, panels' own included: an element that draws a 1 px border on some of its sides but not all
      // four (all four is a control's or a card's outline) draws it in the line's colour (in a menu, the menus' own). A border in the colour of the ground behind it is a gap,
      // not a line. The steps of a run stand in a frame of their own, fainter than the window's lines (the owner's picture 168): what divides them there is
      // the frame's colour.
      // Some lines are fainter or stronger in the owner's reference than the window's own, each measured there: they are held to exactly that.
      const text = (part) => `light-dark(var(--moss-color-hairline), color-mix(in srgb, var(--moss-color-text) ${part}%, transparent))`;
      const own = [
        [".cl-conv-edits__top", "var(--cl-edits-line)"],
        [".cl-search__kinds, .cl-search__keys", text(11)],
        [".cl-recent-files__picture, .cl-recent-files__picture > *", text(12)],
        [".cv-project__suggested, .cv-project__folders > li", text(10)],
        ["[data-code-settings] .cl-settings__row", text(5.5)],
        // Over the account: as clear in light as in dark.
        [".cl-sidebar__footer", "color-mix(in srgb, var(--moss-color-text) 13%, transparent)"],
      ];
      const ownLine = (el) => {
        const line = own.find(([where]) => el.matches(where))?.[1];
        if (line === undefined) return undefined;
        probe.style.background = line;
        el.appendChild(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      };
      const groundOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (b !== "rgba(0, 0, 0, 0)" && b !== "transparent") return b; } return ""; };
      const off = new Map();
      for (const el of win.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        const sides = ["Top", "Right", "Bottom", "Left"].filter((k) => cs[`border${k}Style`] !== "none" && cs[`border${k}Width`] !== "0px");
        if (sides.length === 0 || sides.length === 4) continue;
        for (const k of sides) {
          const color = cs[`border${k}Color`];
          if (cs[`border${k}Width`] !== "1px" || color === "rgba(0, 0, 0, 0)" || color === groundOf(el)) continue;
          const steps = el.closest(".cl-conv-tools__calls");
          if (color !== (steps ? getComputedStyle(steps).borderTopColor : el.closest(".cl-menu") ? lineOf(el.closest(".cl-menu")) : ownLine(el) ?? want.color)) {
            const name = `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} (${k.toLowerCase()} ${color})`;
            off.set(name, (off.get(name) ?? 0) + 1);
          }
        }
      }
      // The line between two parts of a menu is drawn before the part, in from the menu's sides.
      for (const el of win.querySelectorAll(".cl-menu .cl-menu__section")) {
        const line = getComputedStyle(el, "::before");
        if (line.content !== "none" && (line.height !== "1px" || line.backgroundColor !== lineOf(el.closest(".cl-menu")))) off.set(`the line over a menu's part (${line.height} ${line.backgroundColor})`, 1);
      }
      for (const [name, n] of off) out.problems.push(`a dividing line is not the line's colour: ${name}${n > 1 ? ` x${n}` : ""}`);
      // 4. Mac-shaped (the window's three buttons drawn at the top left): the first tab in the bar and the sidebar clear them.
      const controls = story.querySelector(".g-frame__controls");
      const firstTab = win.querySelector(".cl-window__bar .cl-tab");
      const sidebar = win.querySelector(".cl-window__sidebar .cl-sidebar");
      if (controls && firstTab) {
        const c = controls.getBoundingClientRect();
        const t = firstTab.getBoundingClientRect();
        if (t.left < c.right + 2) out.problems.push(`the first tab (left ${t.left.toFixed(1)}) runs under the window's buttons (right ${c.right.toFixed(1)})`);
        if (sidebar) {
          const s = sidebar.getBoundingClientRect();
          if (s.right < c.right + 2) out.problems.push(`the sidebar (right ${s.right.toFixed(1)}) does not clear the window's buttons (right ${c.right.toFixed(1)})`);
          out.notes.push(`window buttons end at ${(c.right - c.left).toFixed(0)}; first tab starts ${(t.left - c.left).toFixed(0)}; sidebar ${(s.width / (win.getBoundingClientRect().width / win.offsetWidth)).toFixed(0)} px`);
        }
      }
    }
    // 5. In each tab row, what shows of every tab (without a hover) tells it from the others; a shared start's tail stays inside its pill.
    const visible = (title, pill) => {
      const fadeAt = (el) => (el.hasAttribute("data-cut") ? Number.parseFloat(getComputedStyle(el).getPropertyValue("--cl-fade")) || 24 : 0);
      const parts = title.classList.contains("cl-tab__title--split") ? [...title.children] : [title];
      let s = "";
      for (const p of parts) {
        const box = p.getBoundingClientRect();
        const limit = Math.min(box.right, pill.right) - fadeAt(p) / 2 + 0.5;
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          for (let i = 0; i < n.data.length; i++) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + 1);
            const rr = r.getBoundingClientRect();
            if (rr.right <= limit && rr.left >= box.left - 0.5) s += n.data[i];
          }
        }
      }
      return s.trim();
    };
    for (const row of story.querySelectorAll(".cl-tabs__scroll, .cl-panel-tabs")) {
      const view = row.getBoundingClientRect();
      const seen = new Map();
      for (const pill of row.querySelectorAll(":scope > .cl-tab")) {
        const p = pill.getBoundingClientRect();
        if (p.left < view.left - 1 || p.right > view.right + 1) continue; // scrolled out of the row
        const title = pill.querySelector(".cl-tab__title");
        if (!title) continue;
        const tail = title.querySelector(".cl-tab__tail");
        if (tail) {
          const t = tail.getBoundingClientRect();
          if (t.right > p.right + 0.5 || t.left < p.left - 0.5) out.problems.push(`the part that tells "${title.textContent}" apart is outside its pill`);
        }
        const v = visible(title, p);
        if (seen.has(v)) out.problems.push(`two tabs in a row show the same "${v}" ("${seen.get(v)}" and "${title.textContent}")`);
        seen.set(v, title.textContent);
      }
      if (seen.size > 1) out.notes.push(`row shows ${[...seen.keys()].map((k) => JSON.stringify(k)).join(", ")}`);
    }
    // A tab's name fades in one place at most, and whatever clips or fades it leaves the feet of its letters (g, j, p, q, y) whole.
    for (const title of story.querySelectorAll(".cl-tab .cl-tab__main > .cl-tab__title")) {
      if (title.getClientRects().length === 0) continue;
      const parts = [title, ...title.querySelectorAll("*")];
      const fades = parts.filter((e) => getComputedStyle(e).maskImage !== "none");
      if (fades.length > 1) out.problems.push(`a tab's name fades in ${fades.length} places: "${title.textContent}"`);
      const words = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      for (let n = words.nextNode(); n; n = words.nextNode()) {
        const r = document.createRange();
        r.selectNodeContents(n);
        const foot = r.getBoundingClientRect().bottom;
        for (let e = n.parentElement; e && title.contains(e); e = e.parentElement) {
          const cs = getComputedStyle(e), b = e.getBoundingClientRect();
          if ((cs.maskImage !== "none" || !["visible"].includes(cs.overflowY)) && b.bottom < foot - 0.5) out.problems.push(`the feet of "${n.data.slice(0, 24)}" in a tab are cut ${(foot - b.bottom).toFixed(1)} px up by ${e.className}`);
        }
      }
    }
    // 6. No text is cut with an "…" (text-overflow), none is cut while its row has more than 40 px free (the text takes the room first), and
    // every text that is cut fades (docs/brand.md, the fade). A text hidden for screen readers only (a 1 px clipped box) is not drawn.
    const seenCut = new Set();
    for (const el of story.querySelectorAll("*")) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim() !== "");
      if (!own || el.closest("[aria-hidden=true]")) continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 2 || box.height <= 2) continue;
      const cs = getComputedStyle(el);
      if (cs.clipPath !== "none" || (cs.clip && cs.clip !== "auto")) continue;
      const hidesX = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const cutX = hidesX && el.scrollWidth > el.clientWidth + 1;
      // Cut at the foot only where the text wraps (a one-line `pre` or `nowrap` text may stand taller than its box on purpose: a tab
      // name's part is trimmed to its capitals with a padding it then takes back).
      const wraps = !["nowrap", "pre"].includes(cs.whiteSpace) && cs.textWrapMode !== "nowrap";
      const cutY = (cs.overflowY === "hidden" || cs.overflowY === "clip") && wraps && el.scrollHeight > el.clientHeight + 1;
      if (!cutX && !cutY) continue;
      const what = `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
      if (seenCut.has(what)) continue;
      seenCut.add(what);
      if (cs.textOverflow === "ellipsis") out.problems.push(`a text is cut with an ellipsis: ${what}`);
      const masked = (cs.maskImage || cs.webkitMaskImage || "none") !== "none" || el.hasAttribute("data-cut");
      if (!masked) out.problems.push(`a text is cut with no fade: ${what}`);
      if (!cutX) continue;
      let row = el.parentElement;
      while (row && !(getComputedStyle(row).display.includes("flex") && !getComputedStyle(row).flexDirection.startsWith("column"))) row = row.parentElement === story ? null : row.parentElement;
      if (!row) continue;
      const rs = getComputedStyle(row);
      const kids = [...row.children].filter((k) => { const c = getComputedStyle(k); return c.display !== "none" && c.position !== "absolute" && c.position !== "fixed"; });
      const used = kids.reduce((n, k) => { const c = getComputedStyle(k); return n + k.offsetWidth + (Number.parseFloat(c.marginLeft) || 0) + (Number.parseFloat(c.marginRight) || 0); }, 0);
      const gaps = (Number.parseFloat(rs.columnGap) || 0) * Math.max(0, kids.length - 1);
      const free = row.clientWidth - (Number.parseFloat(rs.paddingLeft) || 0) - (Number.parseFloat(rs.paddingRight) || 0) - used - gaps;
      if (free > 40) out.problems.push(`a text is cut while its row has ${Math.round(free)} px free: ${what} (row ${row.tagName.toLowerCase()}.${[...row.classList].join(".")})`);
    }
    // 7. A one-line row drops whole parts (the composer's footer: the effort word, then the computer's name; a tool line's and the files
    // header's "on <computer>") before its main words are cut.
    for (const row of story.querySelectorAll("[data-drop]")) {
      const cut = [...row.querySelectorAll("*")].filter((e) => !e.hasAttribute("data-drop-order") && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim() !== "") && e.getClientRects().length > 0 && ["hidden", "clip"].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1);
      const shown = [...row.querySelectorAll("[data-drop-order]")].filter((e) => e.getClientRects().length > 0);
      if (cut.length > 0 && shown.length > 0) out.problems.push(`${row.className}: "${cut[0].textContent}" is cut while "${shown.map((e) => e.textContent).join('", "')}" still shows (drop ${row.getAttribute("data-drop")})`);
    }
    // 8. The sidebar's account row: the person's name shows, the row's words end before the gear, and nothing passes the sidebar's edge.
    const footer = story.querySelector(".cl-sidebar .cl-sidebar__footer");
    if (footer) {
      const name = footer.querySelector(".cl-sidebar__account-names > .cl-sidebar__title");
      const gear = footer.querySelector(".cl-sidebar__icon-button");
      const side = footer.closest(".cl-sidebar").getBoundingClientRect();
      if (name && name.clientWidth < Math.min(name.scrollWidth, 40)) out.problems.push(`the account row hides the person's name (${name.clientWidth} of ${name.scrollWidth} px drawn)`);
      const plan = footer.querySelector(".cl-sidebar__account-plan");
      if (plan && plan.scrollWidth > plan.clientWidth + 0.5) out.problems.push(`the account row cuts the plan's word (${plan.clientWidth} of ${plan.scrollWidth} px drawn)`);
      if (gear) {
        const g = gear.getBoundingClientRect();
        for (const t of footer.querySelectorAll(".cl-sidebar__account-names > *")) { const r = t.getBoundingClientRect(); if (r.width > 0 && r.right > g.left + 0.5) out.problems.push(`the account row's "${(t.textContent ?? "").trim().slice(0, 30)}" runs under the gear (${r.right.toFixed(1)} > ${g.left.toFixed(1)})`); }
      }
      for (const t of footer.querySelectorAll("*")) { const r = t.getBoundingClientRect(); if (r.width > 0 && r.right > side.right + 0.5) { out.problems.push(`the account row passes the sidebar's edge: ${t.className}`); break; } }
      if (name) out.notes.push(`account row: name ${name.clientWidth}/${name.scrollWidth} px, detail ${footer.querySelector(".cl-sidebar__account-detail")?.clientWidth ?? 0} px`);
    }
    // 9. The session tabs and the panel's tabs read as one line: the same top and height, on the same ground.
    const sTab = story.querySelector(".cl-window__bar .cl-tabs__scroll .cl-tab");
    const pTab = story.querySelector(".cl-panel-tabs .cl-tab");
    if (sTab && pTab) {
      const a = sTab.getBoundingClientRect(), b = pTab.getBoundingClientRect();
      if (Math.abs(a.top - b.top) > 0.5 || Math.abs(a.height - b.height) > 0.5) out.problems.push(`the session tab (top ${a.top.toFixed(1)}, ${a.height.toFixed(1)} high) and the panel tab (top ${b.top.toFixed(1)}, ${b.height.toFixed(1)} high) do not line up`);
      const ga = getComputedStyle(story.querySelector(".cl-window__bar")).backgroundColor, gb = getComputedStyle(story.querySelector(".cl-panel-tabs")).backgroundColor;
      if (ga !== gb) out.problems.push(`the bar's ground ${ga} is not the panel row's ${gb}`);
      else out.notes.push(`tabs line up: top ${a.top.toFixed(1)}, ${a.height.toFixed(1)} high, ground ${ga}`);
    }
    return out;
  }, id);
}

/** The boxes of every tab pill in a story (not a hovered copy), to compare before and after a hover. */
export const pillBoxes = (page, id) =>
  page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    return [...(story?.querySelectorAll(".cl-tab:not(.cl-tab-float), .cl-tab:not(.cl-tab-float) .cl-tab__title") ?? [])].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(","); });
  }, id);

/** The story's `data-act`, if any. */
export const actOf = (page, id) =>
  page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const holder = story?.querySelector("[data-act]");
    return holder ? JSON.parse(holder.getAttribute("data-act")) : null;
  }, id);

const box = (page, id, target) => page.locator(`[data-story="${id}"] ${target}`).first().boundingBox();

/** What the pointer's rest on each kind of thing brings. The picture waits for that, not for a time: the app's own short delays (a tab's copy, the menu
 *  of +) ran later than any fixed wait on a busy runner, and the check then found nothing where the picture taken right after it showed the copy
 *  (12-24, whole-tab-1024). */
export const BRINGS = [
  [/cl-tab__close$/, (target) => target],
  [/cl-tab__main$/, () => "[data-pill-float]"],
  [/cl-panel-tabs__new$/, () => "[data-new-tab-menu]"],
  [/-resizer$/, (target) => `${target} .cl-divider__knob`],
  [/__actions(:has\([^)]*\))?$/, (target) => `${target}:hover`],
  [/cl-session__heading$/, (target) => `${target} .cl-session__grip svg`],
  [/cl-turns__tick(:nth-child\(\d+\))?$/, () => ".cl-turns__card"],
];

/** Waits until nothing in the story moves any more on its own (its transitions and entrances; what runs for ever is held still already). */
const landed = (page, id) =>
  page.evaluate(async (id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    await frames();
    for (;;) {
      const moving = story.getAnimations({ subtree: true }).filter((a) => a.timeline === document.timeline && a.playState === "running" && a.effect?.getTiming().iterations !== Infinity);
      if (moving.length === 0) return;
      await Promise.allSettled(moving.map((a) => a.finished));
      await frames();
    }
  }, id);

/** Does what the story asks before its picture; returns where the pointer is and a release to call after the shot. */
export async function perform(page, id, act) {
  const b = await box(page, id, act.target);
  if (!b) throw new Error(`${act.target} is not drawn`);
  if (act.kind === "focus") {
    await page.keyboard.press("Shift");
    const held = await page.locator(`[data-story="${id}"] ${act.target}`).first().evaluate((e) => { e.focus(); return document.activeElement === e && e.matches(":focus-visible"); });
    // Selected text is never blue (docs/brand.md rule 2): the colour its selection is drawn in, by hue.
    const selection = await page.locator(`[data-story="${id}"] ${act.target}`).first().evaluate((e) => getComputedStyle(e, "::selection").backgroundColor);
    return { held, selection, release: async () => {} };
  }
  if (act.kind === "tab") {
    // A real Tab from the target to the next control, as a person moves: the ring stands on that one.
    await page.locator(`[data-story="${id}"] ${act.target}`).first().evaluate((e) => e.focus({ preventScroll: true }));
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement.closest(".cl-tab") ?? document.activeElement); return { on: document.activeElement.className, width: s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth), colour: s.outlineColor }; });
    return { ring, release: async () => { await page.evaluate(() => document.activeElement?.blur?.()); } };
  }
  const x = b.x + b.width / 2;
  const y = b.y + b.height * (act.y ?? 0.5);
  await page.mouse.move(x, y, { steps: 4 });
  if (act.kind === "hover") {
    const brings = BRINGS.find(([of]) => of.test(act.target))?.[1](act.target);
    if (brings === undefined) throw new Error(`it isn't said what the pointer on ${act.target} brings (BRINGS)`);
    await page.locator(`[data-story="${id}"] ${brings}`).first().waitFor({ state: "visible", timeout: 10_000 }).catch(async () => {
      await page.mouse.move(0, 0);
      throw new Error(`nothing came of it in 10 s: ${brings}`);
    });
    await landed(page, id);
    return { x, y, release: async () => { await page.mouse.move(0, 0); } };
  }
  if (act.kind === "mark") {
    // Its words marked, as a person drags over them.
    await page.locator(`[data-story="${id}"] ${act.target}`).first().evaluate((e) => getSelection()?.selectAllChildren(e));
    await page.waitForTimeout(300);
    return { x, y, release: async () => { await page.evaluate(() => getSelection()?.removeAllRanges()); } };
  }
  if (act.kind === "press") {
    // The control's own click, not the mouse's: every story is on this one page, and a press of the mouse outside them closes the others' open menus.
    const press = (target) => page.locator(`[data-story="${id}"] ${target}`).first().evaluate((e) => e.click());
    await press(act.target);
    await page.waitForTimeout(300);
    // As it was before, for the other theme's picture on this page: the same press again closes a menu, `closes` names another way.
    return { x, y, release: () => (act.closes === "Escape" ? page.keyboard.press("Escape") : press(act.closes ?? act.target)) };
  }
  await page.mouse.down();
  const dx = act.dx ?? 0;
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + (dx * i) / 6, y, { steps: 2 });
  await page.waitForTimeout(150);
  return { x: x + dx, y, release: async () => { await page.mouse.up(); await page.mouse.move(0, 0); } };
}

/** "Add note" on a card: the note has the cursor as it is first drawn, and doesn't move in the half second after (the answers make room under it). */
export const checkNoteStays = (page, id, target) =>
  page.evaluate(async ([id, target]) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const button = story?.querySelector(target);
    if (!button) return [`${target} is not drawn`];
    button.click();
    const seen = [], out = [], until = performance.now() + 500;
    while (performance.now() < until) {
      await new Promise((go) => requestAnimationFrame(go));
      const note = story.querySelector(".cl-conv-approval__note");
      if (!note) { out.push("a frame without the note after the press"); break; }
      if (document.activeElement !== note) { out.push("the cursor is not in the note"); break; }
      const r = note.getBoundingClientRect();
      seen.push([r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(","));
    }
    if (new Set(seen).size > 1) out.push(`the note moved after it was drawn (${[...new Set(seen)].join(" -> ")})`);
    return out;
  }, [id, target]);

/** Takes the keyboard's focus from whatever the page had it on, so that a check starts with nothing focused. A window whose focus comes back from a page
 *  inside it gives it, a moment later, to the element that last had it (the UI kit's `restoreFocus`; the frame itself, when that is let go of): so a button
 *  of the moment takes it, that moment is waited for, and the button goes. Answers what has the focus where something takes it by itself after that. */
export const letGoOfFocus = (page) =>
  page.evaluate(async () => {
    const taker = document.createElement("button");
    taker.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.append(taker);
    const back = document.activeElement instanceof HTMLIFrameElement ? new Promise((ok) => { addEventListener("focus", ok, { once: true }); setTimeout(ok, 500); }) : undefined;
    taker.focus({ preventScroll: true });
    await back;
    taker.blur();
    taker.remove();
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const at = document.activeElement;
    return at === null || at === document.body ? [] : [`with nothing pressed, the keyboard's focus is on ${at.tagName.toLowerCase()}.${at.className}`];
  });

/** A tab's cross, before the pointer comes: at rest the tab in front alone shows one in its row, and the keyboard's focus on another tab brings
 *  that tab's. Leaves the keyboard's focus nowhere. */
export async function checkCrossAtRest(page, id, target) {
  await page.mouse.move(0, 0);
  const out = await page.evaluate((id) => {
    // At rest is without the keyboard's focus too: after a story whose frame held it, the browser gives it back to the tab this check had focused.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    return [...story.querySelectorAll(".cl-tab:not(.cl-tab-float)")]
      .filter((t) => !t.matches("[data-selected], [data-active]") && [...t.querySelectorAll(".cl-tab__close")].some((e) => getComputedStyle(e).visibility !== "hidden"))
      .map((t) => `"${t.textContent}" shows its cross at rest and is not the tab in front`);
  }, id);
  const cross = page.locator(`[data-story="${id}"] ${target}`).first();
  await page.keyboard.press("Shift");
  const byKeys = await cross.evaluate((e) => { const main = e.closest(".cl-tab").querySelector(".cl-tab__main"); main.focus({ preventScroll: true }); const seen = getComputedStyle(e).visibility !== "hidden"; main.blur(); return seen; });
  if (!byKeys) out.push("the keyboard's focus on the tab does not bring its cross");
  return out;
}

/** Longer than a tab's copy takes to come (`TAB_FLOAT_DELAY_MS`). */
export const COPY_WOULD_HAVE_COME_MS = 400;

/** Observe the real pointer, including a move out of the story. Keep the original nodes to tell a replacement from a change of style.
 *  No polling for a good frame: the same hit test that judges the cross supplies the evidence. */
function watchCross([id, target]) {
  const story = document.querySelector(`[data-story="${id}"]`);
  const original = story.querySelector(target);
  const tab = original.closest(".cl-tab");
  const box = el => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map(n => Math.round(n * 10) / 10);
  };
  const name = el => el instanceof Element ? [el.closest("[data-story]")?.dataset.story, el.localName, ...el.classList].filter(Boolean).join(".") : null;
  const changes = [];
  let pointer;
  const move = e => { pointer = [e.clientX, e.clientY, name(e.target)]; };
  const note = e => {
    if (changes.length < 10) changes.push([e.type, e.target === document ? scrollY : name(e.target)]);
  };
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  document.addEventListener("pointermove", move, options);
  for (const type of ["focusin", "focusout", "scroll"]) document.addEventListener(type, note, options);
  const read = (x, y) => {
    const cross = story.querySelector(target);
    const pill = cross?.closest(".cl-tab");
    const visibility = cross && getComputedStyle(cross).visibility;
    const hit = document.elementFromPoint(x, y);
    return {
      point: [x, y], hit: name(hit), onCross: !!cross?.contains(hit), onTab: !!pill?.contains(hit),
      hover: pill?.matches(":hover"), closeHover: cross?.matches(":hover"), visibility,
      tab: box(pill), close: box(cross), row: box(pill?.parentElement), sidebar: box(story.querySelector(".cl-sidebar")),
      sameTab: tab === pill, sameClose: original === cross, covered: pill?.hasAttribute("data-covered"),
      floating: !!story.querySelector("[data-pill-float]"), scroll: [scrollX, scrollY], fonts: document.fonts.status,
      focus: name(document.activeElement), foreground: document.hasFocus(), pointer,
    };
  };
  const r = original.getBoundingClientRect();
  const before = read(r.x + r.width / 2, r.y + r.height / 2);
  return { before, read, changes, stop: () => events.abort() };
}

/** The keyboard and pointer are separate gestures. In the just-opened case move straight from the panel button to the cross. */
export async function checkCross(page, id, act, keys = true) {
  const before = await pillBoxes(page, id);
  // A page of many stories: what the one before left focused is no part of this one.
  const held = keys ? await letGoOfFocus(page) : [];
  const trace = await page.evaluateHandle(watchCross, [id, act.target]);
  let done;
  try {
    const problems = keys ? [...held, ...await checkCrossAtRest(page, id, act.target)] : [];
    done = await perform(page, id, act);
    const after = await pillBoxes(page, id);
    if (JSON.stringify(after) !== JSON.stringify(before)) problems.push(`a hover moved the tabs (${before.join(" ")} -> ${after.join(" ")})`);
    const seen = await trace.evaluate(async (t, [x, y, late]) => {
      const arrived = t.read(x, y);
      // The copy's absence can't be waited for. Its timer would already have started on the way here.
      await new Promise(ok => setTimeout(ok, late));
      await new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)));
      return { before: t.before, arrived, final: t.read(x, y), changes: t.changes };
    }, [done.x, done.y, COPY_WOULD_HAVE_COME_MS]);
    const end = seen.final;
    if (end.visibility !== "visible") problems.push("the pointer on the tab does not bring its cross");
    else if (!end.onCross) problems.push("something lies over the cross under the pointer");
    if (!end.hover) problems.push("the tab lost hover");
    if (keys && end.focus !== "body") problems.push(`the keyboard's focus was let go of and is on ${end.focus} again`);
    if (!end.sameClose || !end.sameTab) problems.push("the hovered tab or its cross was replaced");
    if (end.floating) problems.push("a copy of the tab floats while the pointer is on its cross");
    if (JSON.stringify(seen.before.tab) !== JSON.stringify(end.tab)) problems.push("the tab moved while the pointer rested on it");
    console.log(`  ${id} cross: ${JSON.stringify(seen)}`);
    return { ...done, problems: problems.map(p => `${p} (before ${JSON.stringify(seen.before)}, final ${JSON.stringify(end)})`) };
  } catch (error) {
    const seen = await trace.evaluate(t => ({ before: t.before, now: t.read(...t.before.point), changes: t.changes }));
    await done?.release();
    throw new Error(`${error.message.split("\n")[0]}: ${JSON.stringify(seen)}`);
  } finally {
    await trace.evaluate(t => t.stop());
    await trace.dispose();
  }
}

/** After a divider's hover or drag: the circle at the pointer's height, the line highlighted from the window's top to its bottom. */
export async function checkHandle(page, id, target, at) {
  return page.evaluate(([id, target, py]) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const handle = story?.querySelector(target);
    const win = story?.querySelector(".cl-window");
    if (!handle || !win) return [`${target} is not drawn`];
    const out = [];
    const knob = handle.querySelector(".cl-divider__knob");
    if (!knob || getComputedStyle(knob).display === "none") out.push("no circle shows");
    else {
      const k = knob.getBoundingClientRect();
      const cy = (k.top + k.bottom) / 2;
      if (Math.abs(cy - py) > 2) out.push(`the circle's centre (${cy.toFixed(1)}) is ${Math.abs(cy - py).toFixed(1)} px from the pointer's height (${py.toFixed(1)})`);
      if (knob.querySelectorAll("svg").length !== 2) out.push("the circle does not hold two chevrons");
    }
    const h = handle.getBoundingClientRect();
    const w = win.getBoundingClientRect();
    if (Math.abs(h.top - w.top) > 1 || Math.abs(h.bottom - w.bottom) > 1) out.push(`the highlight runs ${h.top.toFixed(1)} to ${h.bottom.toFixed(1)}, not the window's ${w.top.toFixed(1)} to ${w.bottom.toFixed(1)}`);
    const tint = getComputedStyle(handle, "::before").backgroundColor;
    if (tint === "rgba(0, 0, 0, 0)" || tint === "transparent") out.push("the line is not highlighted");
    if (knob && getComputedStyle(knob).backgroundColor !== tint) out.push(`the circle (${getComputedStyle(knob).backgroundColor}) is not the highlight's colour (${tint})`);
    return out;
  }, [id, target, at.y]);
}

/** After a tab's hover: its copy is drawn over its neighbours, as wide as its name up to the most (`--cl-tab-hover-max`), faded past that. */
export async function checkFloat(page, id) {
  return page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const float = story?.querySelector("[data-pill-float]");
    if (!float) return ["no widened copy of the hovered tab shows"];
    const out = [];
    // The name and the close mark show once: the pill under the copy draws nothing visible (no text past the copy's right edge in its box).
    const under = story.querySelector(".cl-tab[data-floating]");
    if (!under) out.push("the hovered tab under its copy is not marked");
    else {
      const shown = [...under.querySelectorAll(".cl-tab__title, .cl-tab__close, .cl-tab__main > svg")].filter((e) => getComputedStyle(e).visibility !== "hidden" && e.getBoundingClientRect().width > 0);
      if (shown.length > 0) out.push(`the tab under its copy still draws ${shown.map((e) => e.className.baseVal ?? e.className).join(", ")}: its name or close mark shows twice`);
    }
    // Nothing of a neighbour the copy covers in part peeks out past the copy's edge.
    const f = float.getBoundingClientRect();
    for (const n of story.querySelectorAll(".cl-tab[data-pill]:not([data-floating])")) {
      const r = n.getBoundingClientRect();
      if (r.width === 0 || r.left >= f.right - 0.5 || r.right <= f.left + 0.5) continue;
      const peek = [...n.querySelectorAll(".cl-tab__title, .cl-tab__close")].filter((e) => getComputedStyle(e).visibility !== "hidden" && e.getBoundingClientRect().right > f.right + 0.5);
      if (peek.length > 0) out.push(`a neighbour under the copy shows past its edge: "${n.textContent}"`);
    }
    const max = Number.parseFloat(getComputedStyle(float).maxWidth);
    const scale = float.getBoundingClientRect().width / float.offsetWidth || 1;
    const width = float.getBoundingClientRect().width / scale;
    if (width > max + 0.5) out.push(`the widened tab is ${width.toFixed(1)} px, past the most (${max})`);
    const title = float.querySelector(".cl-tab__title");
    const fits = title && title.scrollWidth <= title.clientWidth + 0.5;
    if (!fits && !title?.hasAttribute("data-cut")) out.push("the widened tab's name does not fit and does not fade");
    if (fits && width >= max - 0.5) out.push("the widened tab is at the most but its name fits");
    return out;
  }, id);
}

/** The frame series: the pointer down the panel's edge (6 frames), then pressed and dragged 120 px to the right (6 frames), each frame a numbered picture. */
export async function frames(page, id, frameLocator, out) {
  const dir = join(out, "frames");
  mkdirSync(dir, { recursive: true });
  const b = await box(page, id, ".cl-panel-resizer");
  if (!b) return [`${id}: no panel edge for the frame series`];
  const x = b.x + b.width / 2;
  const name = (n) => join(dir, `frame-${String(n).padStart(2, "0")}.png`);
  const place = () => frameLocator.evaluate(documentBox);
  const take = n => captureAt(`${id}: drag frame ${n}`, place, clip => documentShot(page, clip, { path: name(n) }));
  let y = b.y;
  for (let i = 0; i < 6; i++) {
    y = b.y + b.height * (0.15 + 0.12 * i);
    await page.mouse.move(x, y, { steps: 3 });
    await page.waitForTimeout(120);
    await take(i + 1);
  }
  await page.mouse.down();
  for (let i = 0; i < 6; i++) {
    // To the right: the panel opens at its widest in this window, so the drag narrows it, 120 px in six steps.
    await page.mouse.move(x + 20 * (i + 1), y, { steps: 3 });
    await page.waitForTimeout(120);
    await take(i + 7);
  }
  await page.mouse.up();
  await page.mouse.move(0, 0);
  return [];
}
