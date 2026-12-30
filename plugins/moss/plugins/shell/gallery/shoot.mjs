// Renders every gallery story to PNG, in light and dark, with headless Chromium. CI only (it opens a
// browser): `node shoot.mjs <site> <out>`, run next to an installed `playwright`.
//   <site>  the built gallery (bun gallery/build.ts <site>)
//   <out>   where the PNGs go: <out>/<theme>/<part>--<state>.png
// Exits non-zero when a story failed to render, the page logged an error, or a waiting card was covered.
//
// Sealed cards and the title bar (spec §5.5): in every whole-window screen with a waiting card, the
// transcript is scrolled through five positions, and wherever the card is in view its top must be at or
// below the bar's bottom, and a point at each sealed button's centre must reach that button and nothing
// else. In `PINNED`, the transcript is longer than the view, so at its start the card must stand at the
// view's lower edge, whole. Those are shot there, every other screen scrolled to its end.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { PROBLEMS } from "./reason.mjs";
import { ownsPosition, parseShard } from "./shard.mjs";
import { subjectBoxes, measureSubjects } from "./subject.mjs";
import { afterPress, captureAt, documentBox, documentShot, edgeDifference, edgeFailure, placeBarFrame, sealedBoxes, viewportClip } from "./capture.mjs";
import { art, chromePictures } from "./chrome-pictures.mjs";
import { measureIcons, weightStudy } from "./icon-measures.mjs";
import { checkReadBack } from "./read-back.mjs";
import { captureToolMotion } from "./tool-motion.mjs";
import { actOf, checkCross, checkFloat, checkHandle, checkNoteStays, frames, perform, pillBoxes, readStill } from "./polish-checks.mjs";

const [siteArg, outArg] = process.argv.slice(2);
if (!siteArg || !outArg) {
  console.error("usage: node shoot.mjs <site> <out>");
  process.exit(2);
}
const site = resolve(siteArg);
const out = resolve(outArg);

/** One pixel of the page, in what a measurement read through a scaled frame is worth. */
const scaleTol = (m) => Math.max(1, m.scale);

/** Screens whose transcript is longer than the view: read back to its start, the waiting card must stand at the view's lower edge. */
const PINNED = new Set(["screen/card-under-bar-1512"]);
/** Settings lies over the waiting card here: what is checked is that it covers every sealed button whole, not that a click reaches one. */
const underSettings = (id) => id.startsWith("screen/settings-pending-card");

/** Settings over a waiting card: the card is still drawn in its conversation, and what lies at each sealed button's corners and centre is Settings'
 *  layer, so none of it can be pressed meanwhile. */
async function checkUnderSettings(page, id) {
  return page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const layer = story?.querySelector(".cl-window__dialog");
    const buttons = [...(story?.querySelectorAll('.cl-window__content .cl-conv__unit[data-pending] iframe[data-moss-sealed^="button:"]') ?? [])].filter((b) => b.getClientRects().length > 0);
    if (!layer?.querySelector(".cl-settings")) return ["Settings isn't open"];
    if (buttons.length === 0) return ["the waiting card has no button drawn under Settings"];
    layer.scrollIntoView({ block: "center" });
    return buttons.flatMap((b) => {
      const r = b.getBoundingClientRect();
      const points = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 1, r.top + 1], [r.right - 1, r.top + 1], [r.left + 1, r.bottom - 1], [r.right - 1, r.bottom - 1]];
      const bare = points.filter(([x, y]) => !layer.contains(document.elementFromPoint(x, y)));
      return bare.length > 0 ? [`the ${b.getAttribute("data-moss-sealed")} button isn't covered by Settings at ${bare.length} of its 5 points`] : [];
    });
  }, id);
}
/** One story per kind of panel: the line under the panel's tab row is one 1 px line (a plugin's panel, Changes, Terminal, Files, Browser, the picker). */
const TAB_RULE = new Set(["screen/panel-tabs-1440", "screen/polish-compact-1440", "screen/polish-picker-1440", "screen/panel-options-1440", "screen/diff-1440", "screen/terminal-1440", "screen/files-1440", "screen/browser-1440"]);

/** Scrolls a screen's transcript and checks its waiting card against the title bar; see the top. */
async function checkCard(page, id, back = false) {
  return page.evaluate(async ([id, back]) => {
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
    let reached = 0;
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
      if (at === 0 && max > 0 && box.bottom <= view.bottom + 0.5 && view.bottom - box.bottom < 24) pinned = true;
      // A sealed button is a frame of the app's own (`iframe[data-moss-sealed="button:<name>"]`): a click at its centre must reach that frame.
      for (const button of card.querySelectorAll('iframe[data-moss-sealed^="button:"]')) {
        // A card folded to one line (title and the press that opens it) draws no button frame.
        if (button.getClientRects().length === 0) continue;
        const r = button.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        if (y <= barBottom || y >= view.bottom) continue;
        const hit = document.elementFromPoint(x, y);
        reached++;
        if (hit !== button && !button.contains(hit)) failures.push(`scrolled to ${at}: a click at the ${button.getAttribute("data-moss-sealed")} button's centre reaches ${name(hit)}`);
      }
    }
    viewport.scrollTop = back ? 0 : max;
    await settle();
    // What the card's room is made of, said with a failure: the viewport, the card, the bar, the composer and the status line (heights, px).
    const h = (el) => (el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : null);
    const diag = { max, viewport: h(viewport), viewportTop: Math.round((viewport.getBoundingClientRect().top - bar.getBoundingClientRect().top) * 10) / 10, card: h(card), bar: h(bar), composer: h(story.querySelector(".cl-bot-tab__composer")), status: h(story.querySelector(".cl-agent-tab__status")), inset: getComputedStyle(viewport).getPropertyValue("--cl-inset-top") || getComputedStyle(viewport.parentElement).getPropertyValue("--cl-inset-top"), padBottom: getComputedStyle(card.parentElement).paddingBottom, parent: card.parentElement.className };
    return { has: true, inView, pinned, failures, diag, reached };
  }, [id, back]);
}

/** The layers over the transcript (the pinned waiting cards), checked in every whole-window screen that has one: (1) each pinned card's sealed
 *  buttons are inside its visible box (a card taller than its room scrolls inside itself, and at its end its buttons are inside); (2) its bottom edge
 *  is a defined one, a fade in the content plane's token, so no line of the transcript is cut by a bare edge (a line that passes under it is listed);
 *  its height never passes the view's room below the bar. */
async function checkLayers(page, id) {
  return page.evaluate(async (id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const viewport = story?.querySelector(".cl-window__content .cl-conv__viewport");
    const bar = story?.querySelector(".cl-window__bar");
    const units = [...(story?.querySelectorAll(".cl-window__content .cl-conv__unit[data-pending]") ?? [])];
    if (!viewport || !bar || units.length === 0) return { has: false };
    const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const failures = [];
    // A waiting card that is missing from the stack fails the story: the stack holds as many cards as the story waits on (three in `cards-three`, two in `cards-two`, one elsewhere).
    const expected = id.startsWith("screen/cards-three-") ? 3 : id.startsWith("screen/cards-two-") ? 2 : 1;
    if (units.length !== expected) failures.push(`the stack holds ${units.length} waiting card(s), the story waits on ${expected}`);
    for (const [n, unit] of units.entries()) {
      const parts = unit.querySelectorAll('iframe[data-moss-sealed^="button:"]').length;
      // A card about an app shows its one yes; its other answers are behind "More options".
      const wanted = id.startsWith("screen/chrome-card-") ? 1 : 2;
      if (parts !== wanted) failures.push(`card ${n + 1} draws ${parts} button frame(s), not ${wanted} (a no and the one-time yes; the rest is in the arrow's menu)`);
      const r0 = unit.getBoundingClientRect();
      if (r0.height < 40) failures.push(`card ${n + 1} is only ${r0.height.toFixed(1)} px tall`);
    }
    const probe = document.createElement("i");
    probe.style.cssText = "position:absolute;visibility:hidden;color:var(--moss-color-surface)";
    story.append(probe);
    const surface = getComputedStyle(probe).color;
    probe.remove();
    const room = viewport.clientHeight - bar.getBoundingClientRect().height - 8;
    let straddled = 0;
    let buttonsChecked = 0;
    // The real rest position of the card stories (1024, the side panel open): the conversation scrolled to its end, as the app leaves it. The room
    // between the bar and the stack holds at least the conversation's floor (120 px), and the conversation's last line stands whole in it, never under the stack.
    const stackEl = viewport.querySelector(".cl-conv__stack");
    if (/^screen\/(cards-two|cards-three|card-long)-1024$/.test(id) && stackEl) {
      viewport.scrollTop = viewport.scrollHeight;
      await settle();
      const edge = stackEl.getBoundingClientRect().top;
      const vb = bar.getBoundingClientRect().bottom;
      if (edge - vb < 120 - 1) failures.push(`at the end of the conversation only ${(edge - vb).toFixed(1)} px are left over the card stack (the floor is 120)`);
      let last = null;
      for (const other of viewport.querySelectorAll(".cl-conv__unit:not([data-pending])")) {
        const walker = document.createTreeWalker(other, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent || n.textContent.trim() === "") continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.height > 0 && (last === null || r.bottom >= last.bottom)) last = r;
        }
      }
      if (!last) failures.push("no line of the conversation is drawn at its end");
      else if (last.top < vb - 0.5 || last.bottom > edge + 0.5) failures.push(`the conversation's last line (${last.top.toFixed(1)}-${last.bottom.toFixed(1)}) is not whole under the bar (${vb.toFixed(1)}) and over the card stack (${edge.toFixed(1)})`);
    }
    const at0 = viewport.scrollTop;
    // A card opens at the top of its words (the app never scrolls them): the checks before this one scrolled sealed frames into view, which moved
    // the words boxes; put them back, so what is checked and shot is the card as it opens.
    for (const b of story.querySelectorAll(".cl-conv-approval__body")) b.scrollTop = 0;
    await settle();
    for (const unit of units) {
      const stack = unit.closest(".cl-conv__stack");
      if (!stack) { failures.push("a waiting card is not in the stack at the end"); continue; }
      const cs = getComputedStyle(stack);
      const edge = cs.boxShadow !== "none" && cs.boxShadow.includes(surface);
      if (!edge) failures.push(`the stack's edge is not a fade in the surface token (box-shadow: ${cs.boxShadow})`);
      const h = stack.getBoundingClientRect().height;
      if (h > room + 1) failures.push(`the stack of waiting cards is ${h.toFixed(1)} px tall for ${room.toFixed(1)} px of room under the bar`);
      // Its buttons are always inside the box the card shows and inside the view: the card's body scrolls, the button row stays at its foot. Read with
      // the card's own scroll at its start (the worst case: the most body below the fold), the card brought into view.
      unit.scrollTop = 0;
      unit.scrollIntoView({ block: "nearest" });
      await settle();
      const box0 = unit.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      const oneLine = unit.querySelector('iframe[data-moss-sealed^="button:"]')?.getClientRects().length === 0;
      const buttons = [...unit.querySelectorAll('iframe[data-moss-sealed^="button:"]')].filter((b) => b.getClientRects().length > 0);
      if (buttons.length === 0 && !oneLine) failures.push("a waiting card has no sealed button to check");
      for (const b of buttons) {
        buttonsChecked++;
        const r = b.getBoundingClientRect();
        const name = b.getAttribute("data-moss-sealed");
        if (r.top < box0.top - 1 || r.bottom > box0.bottom + 1) failures.push(`a ${name} button (${r.top.toFixed(1)}-${r.bottom.toFixed(1)}) is not inside its card's box (${box0.top.toFixed(1)}-${box0.bottom.toFixed(1)})`);
        if (r.top < view.top - 1 || r.bottom > view.bottom + 1) failures.push(`a ${name} button (${r.top.toFixed(1)}-${r.bottom.toFixed(1)}) is not inside the view (${view.top.toFixed(1)}-${view.bottom.toFixed(1)})`);
      }
      // Nobody can say yes without having seen what to: a card that shows an Allow button shows at least the start of what it is about (its command or
      // change, else its address, its files or what it asks), a line of it whole inside its own box and in the view. A card about an app asks it all in its question.
      if ([...unit.querySelectorAll('.cl-conv-approval__button[data-kind="approve"]')].some((b) => b.getClientRects().length > 0)) {
        const about = unit.querySelector("[data-access]") ? ["summary"] : ["preview", "command", "host", "paths", "what"];
        const seen = about.flatMap((name) => [...unit.querySelectorAll(`iframe[data-moss-sealed="field:${name}"]`)]).some((f) => {
          const r = f.getBoundingClientRect();
          const cut = [f.closest(".cl-conv-approval__body"), unit, viewport].filter(Boolean).map((e) => e.getBoundingClientRect());
          const top = Math.max(r.top, ...cut.map((c) => c.top)), bottom = Math.min(r.bottom, ...cut.map((c) => c.bottom));
          return r.height > 0 && r.width > 0 && top <= r.top + 1 && bottom - top >= Math.min(r.height, 28) - 1;
        });
        if (!seen) failures.push("a waiting card offers Allow with nothing of what it is about in sight");
        const warning = unit.querySelector('iframe[data-moss-sealed="field:risk"]');
        if (warning && warning.getClientRects().length === 0) failures.push("a waiting card with a warning offers Allow while the warning is folded away");
      }
      // The title row stays in the card's visible box and in the view; a card whose words fit keeps its old spacing between its last
      // line and its buttons (the card's own 8 px gap, within 2 px), and one that does not has its words marked as having more.
      const card = unit.querySelector(".cl-conv-approval__card");
      const head = unit.querySelector(".cl-conv-approval__head");
      const body = unit.querySelector(".cl-conv-approval__body");
      const row = unit.querySelector(".cl-conv-approval__buttons");
      if (card && head) {
        const c = card.getBoundingClientRect();
        const h = head.getBoundingClientRect();
        if (h.height === 0 || h.top < c.top - 1 || h.bottom > c.bottom + 1) failures.push(`a waiting card's title row (${h.top.toFixed(1)}-${h.bottom.toFixed(1)}) is not inside the card's box (${c.top.toFixed(1)}-${c.bottom.toFixed(1)})`);
        if (h.top < view.top - 1 || h.bottom > view.bottom + 1) failures.push(`a waiting card's title row is not inside the view`);
        if (c.top < view.top - 1 || c.bottom > view.bottom + 1) failures.push(`a waiting card's box (${c.top.toFixed(1)}-${c.bottom.toFixed(1)}) is cut by the view (${view.top.toFixed(1)}-${view.bottom.toFixed(1)}): its border at the foot is not drawn`);
      }
      if (body && row) {
        const fits = body.scrollHeight <= body.clientHeight + 1;
        if (fits) {
          // From the last line of its words (their last child that takes room) to the buttons: 24 px, as measured in the look reference (the card's 8 px gap and the button row's 16 px).
          const last = [...body.children].reverse().find((k) => k.getBoundingClientRect().height > 0);
          const gap = last ? row.getBoundingClientRect().top - last.getBoundingClientRect().bottom : 24;
          // With the person's note between them: 16 px over the note and 12 under it (styles.css `.cl-conv-approval__note`).
          const note = unit.querySelector(".cl-conv-approval__note")?.getBoundingClientRect();
          if (note !== undefined && last) {
            const over = note.top - last.getBoundingClientRect().bottom, under = row.getBoundingClientRect().top - note.bottom;
            if (Math.abs(over - 16) > 2 || Math.abs(under - 12) > 2) failures.push(`a card's note has ${over.toFixed(1)} px over it and ${under.toFixed(1)} under it (16 and 12)`);
          } else if (Math.abs(gap - 24) > 2) failures.push(`a card whose words fit has ${gap.toFixed(1)} px between its last line and its buttons (24 in the look reference)`);
          if (body.hasAttribute("data-more")) failures.push("a card whose words fit has a mark (data-more)");
          const bs = getComputedStyle(body);
          if (/^rgba\((?!0, 0, 0, 0\))|^rgb\(/.test(bs.borderTopColor) || /^rgba\((?!0, 0, 0, 0\))|^rgb\(/.test(bs.borderBottomColor)) failures.push(`a card whose words fit shows a hairline on its words' box (${bs.borderTopColor}, ${bs.borderBottomColor})`);
        } else if (!body.hasAttribute("data-more")) failures.push("a capped card's words have more behind them but carry no mark (data-more)");
      }
      // A card that shows its words opens at their top, shows what it asks first (its first words whole, inside the box) and at least two lines;
      // one folded to its title and buttons shows the press that opens it.
      if (card && body) {
        const shows = getComputedStyle(body).display !== "none";
        const openBtn = unit.querySelector("[data-open-card]");
        if (shows) {
          const lh = Number.parseFloat(getComputedStyle(body).lineHeight) || (Number.parseFloat(getComputedStyle(body).fontSize) || 14) * 1.38;
          if (body.scrollTop !== 0) failures.push(`a card's words are scrolled (${body.scrollTop}) when it opens: it does not start with what it asks`);
          if (body.clientHeight < 2 * lh - 1) failures.push(`a card shows ${body.clientHeight.toFixed(1)} px of words, under two lines (${(2 * lh).toFixed(1)})`);
          // The topmost as drawn: with little room the command stands above the reason (`data-tight`).
          const first = [...body.children].filter((k) => k.getBoundingClientRect().height > 0).sort((x, y) => x.getBoundingClientRect().top - y.getBoundingClientRect().top)[0];
          const br = body.getBoundingClientRect();
          if (first) {
            const fr = first.getBoundingClientRect();
            if (fr.top < br.top - 1 || (fr.bottom > br.bottom + 1 && fr.height <= br.height)) failures.push(`a card's first words (${fr.top.toFixed(1)}-${fr.bottom.toFixed(1)}) are not whole inside the words box (${br.top.toFixed(1)}-${br.bottom.toFixed(1)})`);
          }
          // No field of the words is cut through its middle at the box's foot: after the first, every field shown is whole, so no line of it is half drawn.
          if (/^screen\/(cards-two|cards-three|card-long)-(1024|1440)$/.test(id)) {
            for (const k of [...body.children].slice(1)) {
              const kr = k.getBoundingClientRect();
              if (kr.height > 0 && kr.top < br.bottom - 0.5 && kr.bottom > br.bottom + 1) failures.push(`a card's words are cut through a field (${kr.top.toFixed(1)}-${kr.bottom.toFixed(1)}) at the foot of their box (${br.bottom.toFixed(1)})`);
            }
          }
          if (openBtn && openBtn.getBoundingClientRect().height > 0) failures.push("a card that shows its words also draws the press that opens it");
        } else {
          const ob = openBtn?.getBoundingClientRect();
          if (!ob || ob.height === 0) failures.push("a folded card draws no press that opens it");
          // A folded card's title stays on one line where it fits: the press is small enough that the title has its room (a one-line title frame is about one line high).
          const tf = unit.querySelector(".cl-conv-approval__title iframe, .cl-conv-approval__title");
          const hh = head.getBoundingClientRect();
          const lineH = Number.parseFloat(getComputedStyle(unit.querySelector(".cl-conv-approval__title")).lineHeight) || (Number.parseFloat(getComputedStyle(unit.querySelector(".cl-conv-approval__title")).fontSize) || 14) * 1.38;
          const th = tf ? tf.getBoundingClientRect().height : 0;
          if (th > lineH * 1.6) failures.push(`a folded card's title wraps (${th.toFixed(1)} px tall for a ${lineH.toFixed(1)} px line) with ${hh.width.toFixed(0)} px of header: the press leaves it too little room`);
          if (ob && getComputedStyle(openBtn).fontWeight !== "400") failures.push(`the press that opens a folded card is weight ${getComputedStyle(openBtn).fontWeight}, not the quiet regular 400`);
        }
      }
      // The lines of the transcript that the card's top edge passes through.
      const box = unit.getBoundingClientRect();
      for (const other of viewport.querySelectorAll(".cl-conv__unit:not([data-pending])")) {
        const walker = document.createTreeWalker(other, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.height > 0 && r.top < box.top - 0.5 && r.bottom > box.top + 0.5 && r.right > box.left && r.left < box.right) straddled++;
        }
      }
    }
    // Never several cards that all show cut lines: at most one card's words go on past its box (the rest fit, or are folded).
    const cut = units.filter((u) => {
      const w = u.querySelector(".cl-conv-approval__body");
      return w && getComputedStyle(w).display !== "none" && w.scrollHeight > w.clientHeight + 1;
    }).length;
    if (cut > 1) failures.push(`${cut} waiting cards show cut lines at once: only one may`);
    // With two or more waiting cards, at the end of the transcript and at its start: every card's title row and every button is inside the view,
    // and what lies at the centre of each is that card's own (a title row, a button frame), never another card.
    if (units.length > 1) {
      const max = viewport.scrollHeight - viewport.clientHeight;
      for (const at of [max, 0]) {
        viewport.scrollTop = at;
        await settle();
        const view = viewport.getBoundingClientRect();
        for (const [n, unit] of units.entries()) {
          const parts = [["title row", unit.querySelector(".cl-conv-approval__head")], ["bottom border", unit.querySelector(".cl-conv-approval__card")], ...[...unit.querySelectorAll('iframe[data-moss-sealed^="button:"]')].filter((b) => b.getClientRects().length > 0).map((b) => [b.getAttribute("data-moss-sealed"), b])];
          for (const [what, el] of parts) {
            if (!el) { failures.push(`card ${n + 1} has no ${what}`); continue; }
            const r = el.getBoundingClientRect();
            const label = `card ${n + 1}'s ${what} (scrolled to ${at === 0 ? "the start" : "the end"})`;
            if (r.height === 0 || r.top < view.top - 1 || r.bottom > view.bottom + 1) { failures.push(`${label} is not inside the view`); continue; }
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (!hit || !unit.contains(hit)) failures.push(`${label} is covered by ${hit ? hit.tagName.toLowerCase() + (typeof hit.className === "string" && hit.className ? "." + hit.className.trim().split(/\s+/)[0] : "") : "nothing"}`);
          }
        }
      }
    }
    viewport.scrollTop = at0;
    await settle();
    return { has: true, failures, units: units.length, straddled, buttonsChecked };
  }, id);
}

/** Pixel check of the bands round a waiting card: the 4 px just over the card's top edge (its list-facing side), the gap under a card at the view's lower edge, and the 6 px of the
 *  bar just above its rule. Each is shot as it is and again with the list's text hidden (the ground). */
async function checkEdgePixels(page, id, theme) {
  const units = page.locator(`[data-story="${id}"] .cl-window__content .cl-conv__unit[data-pending]`);
  if (!await units.count()) return { has: false, failures: [], worst: [] };
  // Reset once, before measuring. A later read must never move a card back
  // to where the check expected to find it.
  await units.evaluateAll(async rows => {
    for (const row of rows) row.scrollTop = 0;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const readBands = () => page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const viewport = story?.querySelector(".cl-window__content .cl-conv__viewport");
    const bar = story?.querySelector(".cl-window__bar");
    const units = [...(story?.querySelectorAll(".cl-window__content .cl-conv__unit[data-pending]") ?? [])];
    if (!viewport || !bar || units.length === 0) return undefined;
    const v = viewport.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    const bands = [{ what: "the whole bar above its rule (the list's text under it)", x: v.left, y: b.top, w: v.width, h: Math.max(4, b.height - 2), hide: ".cl-conv__unit" }];
    for (const u of units) {
      const card = u.querySelector(".cl-conv-approval__card") ?? u;
      const r = card.getBoundingClientRect();
      const cs = getComputedStyle(card);
      // The gap between a card and the view's lower edge: nothing of the transcript shows in it.
      if (r.bottom < v.bottom - 3 && v.bottom - r.bottom < 24) bands.push({ what: "the gap between the card and the view's lower edge", x: r.left, y: r.bottom + 1, w: r.width, h: Math.max(1, Math.min(6, v.bottom - r.bottom - 2)), hide: ".cl-conv__unit:not([data-pending])" });
      // The 4 px just over the card's border: no part of a line touches it.
      if (r.top - 6 > b.bottom && r.top < v.bottom) bands.push({ what: "the 4 px over a card's border", x: r.left, y: r.top - 5, w: r.width, h: 4, hide: ".cl-conv__unit:not([data-pending])" });
      // The edges of a capped card's words that have more behind them show a hairline (the border colour is in the picture there); the words' box has none otherwise.
      const body = u.querySelector(".cl-conv-approval__body");
      if (body && body.scrollHeight > body.clientHeight + 1) {
        const br = body.getBoundingClientRect();
        const bs = getComputedStyle(body);
        const more = body.getAttribute("data-more") ?? "";
        const rgb = (c) => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined; };
        if ((more === "above" || more === "both") && br.top > b.bottom) {
          const c = rgb(bs.borderTopColor);
          if (c && bs.borderTopWidth === "1px") bands.push({ what: "the hairline at the top of a capped card's words", x: br.left + 4, y: br.top, w: Math.max(8, br.width - 8), h: 2, border: c, noRadius: true });
          else bands.push({ what: `a capped card's words have more above but no 1px top border (${bs.borderTopWidth} ${bs.borderTopColor})`, x: br.left, y: br.top, w: 4, h: 1, fail: true });
        }
        if ((more === "below" || more === "both") && br.bottom < v.bottom) {
          const c = rgb(bs.borderBottomColor);
          if (c && bs.borderBottomWidth === "1px") bands.push({ what: "the hairline at the foot of a capped card's words", x: br.left + 4, y: br.bottom - 2, w: Math.max(8, br.width - 8), h: 2, border: c, noRadius: true });
          else bands.push({ what: `a capped card's words have more below but no 1px bottom border (${bs.borderBottomWidth} ${bs.borderBottomColor})`, x: br.left, y: br.bottom - 1, w: 4, h: 1, fail: true });
        }
      }
      // The card's foot is whole: its bottom border is drawn (its colour is in the picture there) and its corners are rounded.
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(cs.borderBottomColor);
      if (m && r.bottom > b.bottom && r.bottom < v.bottom + 1) bands.push({ what: "the card's bottom border", x: r.left + 24, y: r.bottom - 3, w: Math.max(8, r.width - 48), h: 3, border: [Number(m[1]), Number(m[2]), Number(m[3])], radius: parseFloat(cs.borderBottomLeftRadius) });
    }
    return bands.map(b => ({ ...b, x: b.x + scrollX, y: b.y + scrollY }));
  }, id);
  const geo = await readBands();
  if (!geo) throw new Error(`${theme}/${id}: missing waiting card, bar or viewport before edge capture`);
  const failures = [];
  const worst = [];
  // The bar over a waiting card's transcript is the bar every window has: what lies under it may change it by as much as the bar's own check
  // allows (`BAR_TRACE`). It was 6 while the cards stood at the top and their ground covered what passed under the bar.
  for (const band of geo) {
    if (band.fail) { failures.push(band.what); continue; }
    const clip = { x: band.x, y: band.y, width: band.w, height: band.h };
    const take = mode => captureAt(`${theme}/${id}: ${band.what} (${mode})`, readBands, () => documentShot(page, clip), geo);
    const normal = await take("normal");
    if (band.border) {
      // The nearest pixel to the border's colour in the three rows at the card's foot (of 255, per channel).
      const near = await page.evaluate(async ([a, rgb]) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${a}`; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, img.width, img.height).data;
        let best = 255;
        for (let i = 0; i < d.length; i += 4) best = Math.min(best, Math.max(Math.abs(d[i] - rgb[0]), Math.abs(d[i + 1] - rgb[1]), Math.abs(d[i + 2] - rgb[2])));
        return best;
      }, [normal.toString("base64"), band.border]);
      worst.push(`${band.what}: ${near} from the border colour, radius ${band.radius}`);
      if (near > 12) failures.push(`${band.what} is not drawn: its nearest pixel is ${near} of 255 from the border colour`);
      if (!band.noRadius && !(band.radius > 0)) failures.push(`${band.what}: the card's corners are not rounded`);
      continue;
    }
    await page.evaluate(([id, hide]) => {
      const st = document.createElement("style");
      st.setAttribute("data-edge-ground", "");
      st.textContent = `[data-story="${id}"] ${hide} { visibility: hidden !important }`;
      document.head.append(st);
    }, [id, band.hide]);
    let ground;
    try {
      ground = await take("ground");
    } finally {
      await page.evaluate(() => document.querySelectorAll("[data-edge-ground]").forEach(e => e.remove()));
    }
    const max = await page.evaluate(edgeDifference, [normal.toString("base64"), ground.toString("base64")]);
    worst.push(`${band.what}: ${max}`);
    const failure = edgeFailure(band.what.startsWith("the whole bar") ? { ...band, limit: BAR_TRACE } : band, max);
    if (failure) failures.push(failure);
  }
  return { has: true, failures, worst };
}

/** The line under the panel's tab row, read from drawn pixels (not styles): the band around the row's bottom edge is shot across the whole window and every pixel
 *  column is scanned for a run of the rule's colour; a run taller than one CSS pixel (two lines touching) fails, and some column must show the line at all. */
async function checkTabRule(page, id) {
  const read = () => page.evaluate((id) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const tabs = story?.querySelector(".cl-window__panel .cl-panel-tabs");
    const win = story?.querySelector(".cl-window");
    if (!tabs || !win) return undefined;
    const t = tabs.getBoundingClientRect(), w = win.getBoundingClientRect();
    const rgb = getComputedStyle(tabs).borderBottomColor.match(/[\d.]+/g).map(Number);
    return { clip: { x: w.left + scrollX, width: w.width, y: t.bottom + scrollY - 5, height: 12 }, rgb };
  }, id);
  const geo = await read();
  if (!geo) return { has: false };
  const shot = await captureAt(`${id}: tab rule`, read, () => documentShot(page, geo.clip), geo);
  const res = await page.evaluate(async ([b64, rgb]) => {
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = `data:image/png;base64,${b64}`; });
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    const near = (x, y) => { const i = (y * img.width + x) * 4; return Math.max(Math.abs(d[i] - rgb[0]), Math.abs(d[i + 1] - rgb[1]), Math.abs(d[i + 2] - rgb[2])) <= 3; };
    let longest = 0, atX = -1, drawn = 0;
    for (let x = 0; x < img.width; x++) {
      let run = 0, best = 0;
      // A run that reaches the band's top or bottom edge is a vertical line (a column's border), not the horizontal one under the row.
      let from = -1;
      for (let y = 0; y <= img.height; y++) {
        if (y < img.height && near(x, y)) { if (run === 0) from = y; run++; }
        else { if (run > 0 && from > 0 && y < img.height) best = Math.max(best, run); run = 0; }
      }
      if (best > 0) drawn++;
      if (best > longest) { longest = best; atX = x; }
    }
    return { longest, atX, drawn, width: img.width, scale: img.height / 12 };
  }, [shot.toString("base64"), geo.rgb]);
  return { has: true, ...res };
}

/** A photograph in the job's own log, as `.github/workflows/pictures.yml` prints them: a red gallery's folder isn't kept, its log is. */
function printPicture(name, png) {
  console.log(`@@BEGIN galleries-kept ${name.replaceAll("/", "_")} ${png.length} ${createHash("sha256").update(png).digest("hex")}`);
  for (const part of png.toString("base64").match(/.{1,4000}/g) ?? []) console.log(`@@D ${part}`);
  console.log("@@END");
}

/** Shows one window of the bar's page and puts the others away, with the bar's test line already in it (`colour`), and holds still what moves. */
async function showWindow(page, id, colour) {
  await page.evaluate(async ([id, colour]) => {
    const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    document.body.dataset.oneWindow = "";
    const stories = [...document.querySelectorAll("[data-story]")];
    for (const e of stories) e.removeAttribute("data-shown");
    const story = stories.find((e) => e.getAttribute("data-story") === id);
    const main = story.querySelector(".cl-window__bar").parentElement;
    let line = main.querySelector("[data-bar-probe]");
    if (!line) {
      line = document.createElement("div");
      line.setAttribute("data-bar-probe", "");
      main.append(line);
    }
    line.style.cssText = `position:absolute;z-index:0;pointer-events:none;left:45%;width:25%;top:6px;height:14px;background:${colour}`;
    // A page without any window is drawn first, so nothing of the last showing is kept.
    await frames();
    story.setAttribute("data-shown", "");
  }, [id, colour]);
  const bar = page.locator(`[data-story="${id}"] .cl-window__bar`).first();
  // Keep the bar in the middle so the blur has room above and below.
  await bar.evaluate(placeBarFrame, undefined, { timeout: 5000 });
  // A shard moves only while it is in view, so its motion starts now. It is held at its first frame once it has: the two photographs then
  // differ by the line alone.
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      if (a.timeline !== document.timeline) continue;
      if (a.effect?.getTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; }
      else a.finish();
    }
  });
  // Finishing a panel's transition can deliver a new width through a
  // ResizeObserver. Establish the final position before either exposure.
  await bar.evaluate(async el => {
    let last, same = 0;
    for (let frame = 0; frame < 20; frame++) {
      await new Promise(requestAnimationFrame);
      const r = el.getBoundingClientRect();
      const here = [r.left + scrollX, r.top + scrollY, r.width, r.height].join(",");
      same = here === last ? same + 1 : 0;
      if (same === 2) return;
      last = here;
    }
    throw new Error("The bar did not settle before capture");
  });
}

/** The bar's backing: a heavy line (the text colour, 14 px tall) is laid just under the bar, and the bar's strip is shot with it and without it. It
 *  shows as a soft patch: no pixel of the bar differs by more than `BAR_TRACE` between the two, and no edge of the line is left (the change
 *  goes from one pixel to the next by at most `BAR_STEP`), so nothing under the bar can be read.
 *  It is read in a page of its own that is drawn through the graphics path, as a real window is (the last pass below): the plain drawing of the other
 *  checks mixes a share of the unblurred page into a wide blur (a step of 5 in the light window that steps by 1 here), which no person ever sees.
 *  `trace`: the most it may show here, `BAR_TRACE` unless the window's bar is a plain ground (`BAR_PLAIN`).
 *  `ground` is the bar's own colour (its red, 0 to 255), which tells light from dark. */
async function checkBarBacking(page, id, keep, trace = BAR_TRACE) {
  const bar = page.locator(`[data-story="${id}"] .cl-window__bar`).first();
  if ((await bar.count()) === 0) return { has: false };
  // Two photographs that differ by the line alone. For each the window is put away, the line laid in it (the page's own colour, then the text's), and
  // the window shown: the line is there from the first drawing on, and nothing is added, moved or coloured under a blur that is already drawn. (It
  // was recoloured in the window on show: in about one reading of 160 the picture had a tenth of the sharp line over a blur that was right.)
  // What was left went by how many windows one page had shown (12-24): none red in 4,572 readings where a leg showed up to 50, 19 in 2,186 where it showed
  // 53 or more, always the same few pictures byte for byte; the windows it came in, shown without the others before them: none in 1,076. The blur
  // is then drawn a little see-through and the sharp line comes with it. So each window has a page and a drawing process of its own (the last pass below).
  // Read once two pictures in a row are the same, and the second only once it is another than the first: it is never the window before.
  const placeOf = () => bar.evaluate(documentBox);
  const settled = async (clip, not) => {
    const sample = () => captureAt(`${id}: bar backing`, placeOf, () => documentShot(page, clip), clip);
    let last = await sample();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(100);
      const next = await sample();
      const still = next.equals(last) && !(not && next.equals(not));
      last = next;
      if (still) break;
    }
    return last;
  };
  let clip;
  const pair = async () => {
    const shots = [];
    for (const colour of ["var(--moss-color-surface)", "var(--moss-color-text)"]) {
      await showWindow(page, id, colour);
      if (!shots.length) clip = await placeOf();
      shots.push(await settled(clip, shots[0]));
    }
    return shots;
  };
  const first = await pair();
  const [without, withLine] = first;
  const frost = await bar.evaluate((e) => getComputedStyle(e).backdropFilter);
  const read = (shots) => page.evaluate(async ([a, b]) => {
    const load = async (b64) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      width = img.width;
      return g.getImageData(0, 0, img.width, img.height).data;
    };
    let width = 0;
    const [x, y] = [await load(a), await load(b)];
    let max = 0, step = 0, at = "", where = 0;
    const off = (i) => y[i] - x[i];
    // Read on the bar's own ground only: where a tab or an icon stands, its own edge covers what lies beneath.
    const counts = new Map();
    for (let i = 0; i < x.length; i += 4) counts.set(x[i], (counts.get(x[i]) ?? 0) + 1);
    const ground = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    const plain = (i) => Math.abs(x[i] - ground) <= 1;
    for (let i = width * 4; i < x.length; i += 4) {
      if (!plain(i)) continue;
      for (const [from, way] of [[i - width * 4, "down"], [i % (width * 4) ? i - 4 : i, "across"]]) {
        const by = plain(from) ? Math.abs(off(i) - off(from)) : 0;
        if (by > step) { step = by; where = i / 4; at = `${way} at ${(i / 4) % width},${Math.floor(i / 4 / width)} of ${width}x${x.length / 4 / width}: ${off(from)} to ${off(i)}; around it ${Array.from({ length: 24 }, (_, k) => i + (k - 12) * (way === "across" ? 4 : width * 4)).filter((n) => n >= 0 && n < x.length).map(off).join(" ")}`; }
      }
    }
    let most = "";
    for (let i = 0; i < x.length; i += 4) {
      const by = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      if (by > max) { max = by; most = `${(i / 4) % width},${Math.floor(i / 4 / width)} of ${width}`; }
    }
    return { worst: max, most, step, at, ground, x: where % width, y: Math.floor(where / width), w: width };
  }, shots.map((shot) => shot.toString("base64")));
  const { worst, most, step, at, ground, x: atX, y: atY, w: pxWide } = await read([without, withLine]);
  const away = () => page.evaluate(() => document.querySelectorAll("[data-bar-probe]").forEach((e) => e.remove()));
  if (step <= BAR_STEP && worst <= trace) { await away(); return { has: true, worst, most, step, at, frost, ground }; }
  // It has failed. Photographed once more a second later, only to say whether the bar or its photograph was at fault: the first reading counts.
  await page.waitForTimeout(1000);
  const later = await pair(), again = await read(later);
  await away();
  // What stands at the edge, and both photographs, so the cause can be read off the run.
  for (const [name, png] of [["1-before", without], ["2-read", withLine], ["3-later-before", later[0]], ["4-later-read", later[1]]]) keep?.(name, png);
  // The pixels on both sides of the step in each photograph, in the direction it was found in.
  const row = await page.evaluate(async ([a, b, x, y, across]) => {
    const out = [];
    for (const b64 of [a, b]) {
      const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = `data:image/png;base64,${b64}`; });
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const g = c.getContext("2d"); g.drawImage(img, 0, 0);
      out.push(Array.from({ length: 24 }, (_, k) => g.getImageData(across ? x + k - 12 : x, across ? y : y + k - 12, 1, 1).data[0]).join(" "));
    }
    return out;
  }, [without.toString("base64"), withLine.toString("base64"), atX, atY, at.startsWith("across")]);
  // Under the step, or, where only the change itself is too much, under the pixel that changed most.
  const css = clip.width / pxWide, [mostX, mostY] = step > BAR_STEP ? [atX, atY] : most.split(" ")[0].split(",").map(Number);
  const stack = await page.evaluate(([x, y]) => document.elementsFromPoint(x - scrollX, y - scrollY).slice(0, 8).map((e) => { const r = e.getBoundingClientRect(); return `${e.className?.baseVal ?? e.className}[${Math.round(r.left)}-${Math.round(r.right)},${Math.round(r.top)}-${Math.round(r.bottom)}]`; }), [clip.x + mostX * css, clip.y + mostY * css]);
  return { has: true, worst, most, step, at: `a step of ${step} ${at}; the pixels there without the line ${row[0]} and with it ${row[1]}; under the bar ${step > BAR_STEP ? "there" : `at ${most}`}: ${stack.join(" < ")}; a second later ${again.worst} of 255 by steps of ${again.step}`, frost, ground };
}
/** The most a line under the bar may change the bar's pixels, of 255. It was 8 while the bar let next to nothing through. The owner wanted the
 *  bar frosted (12-22), and frosted glass shows a soft patch of what lies beneath, so it is 20. What the 8 held, that nothing under the bar can
 *  be read, is held by the next number: the patch has no edge. */
const BAR_TRACE = 20;
/** The small window's bar is a plain ground: nothing under it comes through at all. */
const BAR_PLAIN = 0;
/** The most that change may step between two pixels side by side, of 255. */
const BAR_STEP = 3;
/** How many windows' bars are read at once. Two keep a runner's four processors nearly busy (87%); three fill them and take as long, and a
 *  picture may then not come in time. */
const BARS_AT_ONCE = 2;

/** The sealed frames of a screen's waiting card are drawn as the app draws them (its tokens and stylesheet: `sealed-look.ts`, which the test layer's
 *  frames now use): a field frame is as tall as its words (a line's height, `LINE`, times its lines, one more of slack), and a button frame shows a button
 *  (its colour differs from the card's around it, read off the picture). A frame drawn as a bare page (white boxes the height of three lines) fails both. */
const LINE = 14 * 1.38;
/** A waiting card's command, as it is drawn: whole and in sight, or "Show everything" stands beside the answers. The words' own height is read inside
 *  their frame, so a frame that is shorter than its words counts as cut too. A card folded to one line shows no answers' command and is left out. */
async function checkCommand(page, id, theme) {
  const out = [];
  const units = page.locator(`[data-story="${id}"] .cl-conv__unit[data-pending]`);
  for (let i = 0; i < await units.count(); i++) {
    const unit = units.nth(i), frame = unit.locator('.cl-conv-approval__body iframe[data-moss-sealed="field:preview"]');
    if ((await frame.count()) === 0 || !(await frame.first().isVisible())) continue;
    const inside = await (await frame.first().elementHandle()).contentFrame();
    const words = await inside.evaluate(() => Math.ceil(document.querySelector(".codeblock, .diff, .plainblock, .rowsblock, .text")?.getBoundingClientRect().height ?? 0));
    const m = await unit.evaluate((u) => {
      const body = u.querySelector(".cl-conv-approval__body"), f = body.querySelector('iframe[data-moss-sealed="field:preview"]'), all = u.querySelector(".cl-conv-approval__show-all");
      const b = body.getBoundingClientRect(), r = f.getBoundingClientRect(), stack = u.closest(".cl-conv__stack"), view = u.closest(".cl-conv__viewport");
      return {
        seen: Math.round(Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)), frame: Math.round(r.height), state: f.getAttribute("data-moss-sealed-state"), body: body.clientHeight, holds: body.scrollHeight, kept: body.style.maxHeight,
        tight: body.hasAttribute("data-tight"), unit: Math.round(u.getBoundingClientRect().height), stack: stack && Math.round(stack.getBoundingClientRect().height), most: stack && getComputedStyle(stack).maxHeight, view: view?.clientHeight, link: all !== null && all.getBoundingClientRect().height > 0,
      };
    });
    console.log(`  ${theme}/${id}: the command is ${words} high, ${JSON.stringify(m)}`);
    if (m.seen < words - 1 && !m.link) out.push(`${theme}/${id}: ${m.seen} of the command's ${words} px are in sight and nothing says there is more (${JSON.stringify(m)})`);
  }
  return out;
}
async function checkSealed(page, id, theme) {
  const out = [];
  const frames = page.locator(`[data-story="${id}"] .cl-window__content .cl-conv__unit[data-pending] iframe[data-moss-sealed]`);
  const n = await frames.count();
  if (n === 0) return [`${theme}/${id}: no sealed frame on the waiting card to check`];
  const seen = { fields: 0, buttons: 0 };
  // Read every button in a single layout pass. Document coordinates stay
  // valid when a different window in the gallery scrolls the outer page.
  await frames.first().scrollIntoViewIfNeeded();
  const positions = () => frames.evaluateAll(sealedBoxes);
  const boxes = await positions();
  const buttons = boxes.filter(b => !b.hidden && b.width >= 8 && b.height >= 8 && b.what?.startsWith("button:"));
  let shared;
  if (buttons.length > 1) {
    const x0 = Math.min(...buttons.map(b => b.x)) - 4, y0 = Math.min(...buttons.map(b => b.y)) - 4;
    const x1 = Math.max(...buttons.map(b => b.x + b.width)) + 4, y1 = Math.max(...buttons.map(b => b.y + b.height)) + 4;
    const clip = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    const png = await captureAt(`${theme}/${id}: sealed buttons`, positions, () => documentShot(page, clip), boxes);
    shared = { x0, y0, width: clip.width, shot: png.toString("base64") };
  }
  for (let i = 0; i < n; i++) {
    const el = frames.nth(i);
    // A folded card's words are not drawn (display none): there is no frame to look at in them.
    if (!(await el.isVisible())) continue;
    const what = (await el.getAttribute("data-moss-sealed")) ?? "";
    const own = !shared || !buttons.includes(boxes[i]);
    if (own) await el.scrollIntoViewIfNeeded();
    const readBox = () => el.evaluate(documentBox);
    const box = own ? await readBox() : boxes[i];
    if (!box || box.width < 8 || box.height < 8) continue;
    if (what.startsWith("field:")) {
      seen.fields++;
      const src = decodeURIComponent(((await el.getAttribute("src")) ?? "").replace(/^[^,]*,/, ""));
      // A command stands in a box of its own (`.codeblock`: 12 px and a rim at each side), its words cut into coloured pieces.
      const code = /<div class="codeblock">([\s\S]*)<\/div>/.exec(src)?.[1]?.replace(/<[^>]*>/g, "").replace(/&#?\w+;/g, "x");
      // A card about an app says all it has in one frame: its question and its short lines, beside the app's icon (48 px with its gap).
      const app = [...src.matchAll(/<p class="access-(?:ask|note)">([\s\S]*?)<\/p>/g)].map((m) => m[1]).join("\n");
      const text = code ?? (app !== "" ? app : /<p class="(?:text|ask|always)">([\s\S]*?)<\/p>/.exec(src)?.[1] ?? "");
      // How many lines the words take, broken between words as the frame breaks them (a word longer than a line is broken in itself).
      const room = Math.max(1, Math.floor((box.width - (code !== undefined ? 26 : app !== "" ? 48 : 0)) / (code === undefined ? 7.7 : 7.9)));
      const lines = text.split("\n").reduce((n, part) => {
        let at = 0, rows = 1;
        for (const word of part.split(" ")) {
          const need = word.length + (at > 0 ? 1 : 0);
          if (at + need <= room) at += need;
          else { rows += Math.ceil(word.length / room) - (at === 0 ? 1 : 0); at = word.length % room || room; }
        }
        return n + rows;
      }, 0);
      const most = (lines + 1) * LINE + 2;
      if (box.height > most) out.push(`${theme}/${id}: the sealed field ${what} is ${box.height.toFixed(1)} px tall for about ${lines} line(s) of words (at most ${most.toFixed(1)} px)`);
    } else if (what.startsWith("button:")) {
      seen.buttons++;
      // The picture and where the button sits in it (the clip's own corner and width): shared, or this button's alone.
      let pic = shared;
      if (own) {
        const clip = { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 };
        const png = await captureAt(`${theme}/${id}: sealed ${what}`, readBox, () => documentShot(page, clip), box);
        pic = { x0: clip.x, y0: clip.y, width: clip.width, shot: png.toString("base64") };
      }
      const px = await page.evaluate(async ([b64, clipW, around, inside]) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const k = img.width / clipW;
        const at = ([x, y]) => [...g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
        return { around: at(around), inside: at(inside) };
      }, [pic.shot, pic.width, [box.x - 3 - pic.x0, box.y - 3 - pic.y0], [box.x + 6 - pic.x0, box.y + box.height / 2 - pic.y0]]);
      const differs = Math.abs(px.around[0] - px.inside[0]) + Math.abs(px.around[1] - px.inside[1]) + Math.abs(px.around[2] - px.inside[2]) > 24;
      if (!differs) out.push(`${theme}/${id}: the sealed button ${what} shows no button shape (its colour ${px.inside} is the card's ${px.around})`);
    }
  }
  if (seen.fields === 0 || seen.buttons === 0) out.push(`${theme}/${id}: the waiting card's sealed frames were not all there to check (${seen.fields} fields, ${seen.buttons} buttons)`);
  return out;
}

/** The sidebar's first row can be taken hold of: a clear stretch between its buttons (past the window's own controls), room above and below
 *  each, and nothing in it but the buttons takes the press for itself. */
async function checkTitleRow(page, id, theme) {
  const r = await page.evaluate((id) => {
    const row = document.querySelector(`[data-story="${id}"] .cl-sidebar__top`);
    if (row === null) return undefined;
    const area = row.getBoundingClientRect(), region = (e) => getComputedStyle(e).getPropertyValue("-webkit-app-region");
    const buttons = [...row.querySelectorAll("button")].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0).sort((a, b) => a.left - b.left);
    const own = Number.parseFloat(getComputedStyle(row).getPropertyValue("--cl-safe-left")), start = Number.isNaN(own) ? 80 : own;
    const scale = area.width / (row.offsetWidth || 1);
    let from = row.closest(".cl-sidebar").getBoundingClientRect().left + start * scale, free = 0;
    // The bell's place (`.cl-bell__button`, the app's `#moss-notices`): it stands there at every width of the sidebar, waiting or not.
    const bell = { left: from + 88 * scale, right: from + 116 * scale };
    const under = buttons.filter((b) => b.right > bell.left && b.left < bell.right).length;
    const near = Math.min(Infinity, ...buttons.filter((b) => b.left >= bell.right).map((b) => b.left - bell.right));
    // What is free lies before a button, or between the last one and the bell's place (else the row's end).
    const last = Math.max(...buttons.map((b) => b.right));
    free = Math.max(0, Math.min(area.right, last <= bell.left ? bell.left : area.right) - Math.max(from, last));
    for (const b of buttons) { free = Math.max(free, b.left - from); from = Math.max(from, b.right); }
    return {
      under, near: near === Infinity ? undefined : Math.round(near / scale), width: Math.round(area.width / scale), free: Math.round(free / scale), past: Math.round((from - area.right) / scale), over: Math.round(Math.min(...buttons.map((b) => Math.min(b.top - area.top, area.bottom - b.bottom))) / scale),
      region: region(row), holds: [...row.querySelectorAll("*")].filter((e) => e.closest("button") === null && region(e) === "no-drag").map((e) => e.className),
    };
  }, id);
  if (r === undefined) return [];
  const at = `${theme}/${id}: the sidebar's first row (${r.width} px)`;
  return [
    ...(r.free < 32 ? [`${at} leaves ${r.free} px between its buttons to take hold of the window by, 32 at least`] : []), ...(r.past > 0 ? [`${at}: a button goes ${r.past} px past it`] : []),
    ...(r.under > 0 ? [`${at}: ${r.under} of its buttons in the bell's place`] : []),
    ...(r.near !== undefined && r.near < 8 ? [`${at}: a button ${r.near} px after the bell's place, 8 at least`] : []),
    ...(r.over < 6 ? [`${at} leaves ${r.over} px above or below a button`] : []), ...(r.region !== "drag" || r.holds.length > 0 ? [`${at} doesn't drag the window by ${r.holds.join(", ") || "itself"}`] : []),
  ];
}

/** Keep the same scroll and visibility checks before any interaction. Measure
 * the subject's pixels only in the picture saved after that interaction. */
async function prepareSubjects(page, id, theme) {
  const raw = await page.locator(`[data-story="${id}"]`).first().getAttribute("data-subject");
  if (raw === null) {
    if (id.startsWith("screen/")) problems.push(`${theme}/${id}: the screen names no subject`);
    return [];
  }
  const selectors = [].concat(JSON.parse(raw));
  for (const sel of selectors) {
    const el = page.locator(`[data-story="${id}"] ${sel}`).first();
    const label = `${theme}/${id}: the subject ${sel}`;
    if (!await el.count()) { problems.push(`${label} is not there`); continue; }
    if (!await el.isVisible()) { problems.push(`${label} has no size or is not shown`); continue; }
    try {
      await el.scrollIntoViewIfNeeded({ timeout: 5000 });
    } catch (e) {
      problems.push(`${label} could not be brought into view (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
    }
  }
  return selectors;
}

const browser = await chromium.launch();
const problems = [];
async function openGallery(only, capture = "windows", from = browser) {
  const page = await from.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC" });
  // With where it was thrown: the names are kept in the page's script (build.ts).
  page.on("pageerror", (e) => problems.push(`page error: ${e.name} in ${only || capture}: ${e.message}\n    ${(e.stack ?? "").split("\n").slice(1, 26).map((l) => l.trim().replace(/file:.*\/(main\.js)/, "$1")).join("\n    ")}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // A plugin's icon is the app's own `/_icon/<id>` route, which a static page has no server for: the Plugins page's
    // gallery rows ask for it and meet the puzzle that stands in for one that does not load (that is the state shown).
    // Chromium's "Failed to load resource" line names the resource in its location, so only that route is let through.
    if (m.text().startsWith("Failed to load resource") && /\/_icon\//.test(m.location().url)) return;
    problems.push(`console error: ${m.text()} (${m.location().url})`);
  });

  const url = pathToFileURL(join(site, "index.html"));
  url.searchParams.set("shoot", "1");
  url.searchParams.set("capture", capture);
  if (only) url.searchParams.set("story", only);
  else url.searchParams.set("share", `${shard.index}/${shard.count}`);
  await page.goto(url.href);
  try {
    await page.waitForSelector("[data-gallery-ready]", { timeout: 30_000 });
  } catch (e) {
    // Never quiet: name the world calls still in flight, so the hang names itself.
    const busy = await page.evaluate(() => (globalThis.__galleryInFlight ? globalThis.__galleryInFlight() : ["(no in-flight list)"])).catch(() => ["(page gone)"]);
    console.error(`the gallery never went quiet; the world's calls: ${busy.join(", ")}`);
    for (const p of problems) console.error(`  ${p}`);
    throw e;
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Leave scroll-driven overflow masks live across all the stories on
    // this page. Disabling animations in a single screenshot cancels them
    // on neighbouring stories too. Freeze only time-driven motion.
    for (const a of document.getAnimations()) {
      if (a.timeline !== document.timeline) continue;
      if (a.effect?.getTiming().iterations === Infinity) a.pause();
      else a.finish();
    }
  });

  return page;
}

const shard = parseShard(process.env.MOSS_GALLERY_SHARD);
try {
  await chromePictures(browser, site, out, shard);
} catch (error) {
  problems.push(`conversation materials: ${error.stack ?? error}`);
}
const page = await openGallery();
const overview = page;
const kit = await openGallery(undefined, "icons");
const interactive = new Map();
const ids = JSON.parse(await page.locator("[data-gallery-order]").getAttribute("data-gallery-order"));
const mounted = new Set();
for (const part of [overview, kit]) {
  for (const id of await part.locator("[data-story]").evaluateAll(els => els.map(el => el.dataset.story))) {
    if (mounted.has(id)) throw new Error(`The gallery mounted ${id} twice`);
    mounted.add(id);
  }
}
for (const [index, id] of ids.entries()) {
  if ((ownsPosition(shard, index) || ownsPosition(shard, ids.length + index)) && !mounted.has(id)) {
    throw new Error(`The gallery did not mount its assigned story ${id}`);
  }
}

// A screen that shows what happens after a press in a reply's interface names the button (`data-press-choice`): it is clicked here,
// once, with a real click (the page's own events are not the person's, and a reply's button acts only on the person's), and the
// screen must then show the notice under its conversation (a `status` line), or the run fails instead of shooting a screen without it.
const presses = await page.$$eval("[data-story] [data-press-choice]", (els) => els.map((e) => [e.closest("[data-story]").getAttribute("data-story"), e.getAttribute("data-press-choice")]));
for (const [id, label] of presses) {
  // Give a trusted click its own window. Other stories focus their composers
  // and scroll the shared document as they settle. Shoot the window we clicked.
  const isolated = await openGallery(id);
  interactive.set(id, isolated);
  const story = isolated.locator(`[data-story="${id}"]`);
  const button = story.locator(".cl-conv-ui").getByRole("button", { name: label, exact: true });
  try {
    await button.waitFor({ state: "visible", timeout: 10_000 });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await story.locator('[role="status"]', { hasText: "Not delivered" }).first().waitFor({ state: "visible", timeout: 10_000 });
    console.log(`  ${id}: pressed "${label}"`);
  } catch (e) {
    problems.push(`${id}: pressing "${label}" showed no notice (${e instanceof Error ? e.message : String(e)})`);
  }
}
// A screen whose panel edge must show focused names it (`data-focus-edge`): the edge is focused with the keyboard's own focus just before that
// screen's shot, in each theme (a page has one focus), so the focus line shows as a person's Tab would draw it.
const focusEdges = new Set(await page.$$eval("[data-story] [data-focus-edge]", (els) => els.map((e) => e.closest("[data-story]").getAttribute("data-story"))));
const broken = await page.$$eval("[data-story-error]", (els) => els.map((e) => e.getAttribute("data-story-error")));
broken.push(...await kit.$$eval("[data-story-error]", (els) => els.map(e => e.getAttribute("data-story-error"))));
console.log(`${ids.length} stories`);
// CI shares the work between legs (MOSS_GALLERY_SHARD=i/n, shard.mjs): this run shoots and checks only the (theme, story) pairs it owns.
// The card stack and the browser device selector take real presses. Isolate
// each from the shared document's focus and scroll changes, like the reply
// buttons above. Keep both appearances together to exercise closing the menu.
const browserDeviceStory = "shell/tabs-browser-1024";
for (const [position, id] of ids.entries()) {
  const needsWindow = id.startsWith("screen/cards-three-") || id === "icons/tool-motion" || id === browserDeviceStory;
  if (needsWindow && (ownsPosition(shard, position) || ownsPosition(shard, ids.length + position))) {
    interactive.set(id, await openGallery(id));
  }
}
if (shard.index === 1) {
  const timings = await page.locator('[data-story="materials/idle"] canvas').evaluate(canvas => {
    canvas.dispatchEvent(new Event("measure-materials"));
    if (!canvas.dataset.timings) throw new Error("Missing material frame measurements");
    return canvas.dataset.timings;
  });
  console.log(`Animated bot materials, median microseconds per frame: ${timings}`);
}

const themes = ["light", "dark"];
/** The windows whose bar is read at the end, in a page drawn as a real window is. */
const bars = [];
let shotCount = 0;
let foreground;
const startedAt = Date.now();
console.log(`gallery shard ${shard.index}/${shard.count}: ${themes.length * ids.length} (theme, story) pairs in all`);

// Capture the sheets first, with the same (theme, story) ownership and checks. Publish them as soon
// as they exist, so a later problem in a full-window story cannot discard the evidence.
const iconWindow = interactive.get("icons/tool-motion");
const windowPages = [overview, ...[...interactive.values()].filter(p => p !== iconWindow)];
const iconPages = iconWindow ? [kit, iconWindow] : [kit];
for (const icons of [true, false]) for (const [themeAt, theme] of themes.entries()) {
  // Both appearances have been checked and saved. Release the thousands of
  // offscreen size samples before painting all the desktop windows.
  if (!icons && themeAt === 0) await Promise.all(iconPages.map(p => p.close()));
  // The app's appearance sets the OS scheme a plugin's SVG picture reads (`prefers-color-scheme`), so every story's shot does too
  // (the conversation story's speak icon is one).
  for (const window of (icons ? iconPages : windowPages)) {
    await window.emulateMedia({ colorScheme: theme, ...(window === interactive.get("icons/tool-motion") ? { reducedMotion: "no-preference" } : {}) });
    await window.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
  }
  mkdirSync(join(out, theme), { recursive: true });
  for (const [idAt, id] of ids.entries()) {
    if (icons !== id.startsWith("icons/")) continue;
    if (!ownsPosition(shard, themeAt * ids.length + idAt)) continue;
    shotCount++;
    const page = interactive.get(id) ?? (icons ? kit : overview);
    if (foreground !== page) {
      await page.bringToFront();
      foreground = page;
    }
    const frame = page.locator(`[data-story="${id}"] .g-frame`);
    await frame.scrollIntoViewIfNeeded();
    if (id.startsWith("icons/")) {
      const sheet = frame.locator("[data-icon-sheet]");
      const measures = await sheet.evaluate(measureIcons);
      console.log(`${theme}/${id}\n${measures.join("\n")}`);
      if (id === "icons/tool-motion") problems.push(...await captureToolMotion(page, sheet, join(out, theme, "icons--tools-live.png")));
      await sheet.screenshot({ scale: "css", path: join(out, theme, `${id.replaceAll("/", "--")}-1x.png`) });
    }
    if (id.startsWith("materials/")) {
      await frame.locator(`canvas[data-drawn="${theme}"]`).waitFor({ state: "visible", timeout: 5000 });
    }
    const guide = frame.locator("iframe.guide-frame");
    if (id.startsWith("daybreak/") && await guide.count()) {
      await guide.evaluate((el, tone) => {
        const url = new URL(el.dataset.source, document.baseURI);
        url.searchParams.set("theme", tone);
        el.src = url.href;
      }, theme);
      const child = frame.frameLocator("iframe.guide-frame");
      await child.locator(`html[data-theme="${theme}"] body[data-ready]`).waitFor({ timeout: 15000 });
      await child.locator("body").evaluate(async () => { await Promise.all([...document.images].map(img => img.decode())); });
    }
    // No story is shot with the pointer over something (a tab shaded by hover would read as selected): it rests at the page corner.
    await page.mouse.move(0, 0);
    if (id.startsWith("daybreak/code-")) {
      await frame.locator(".day-hero img").evaluateAll(async images => Promise.all(images.map(img => img.decode())));
    }
    let tabsAt, readTabs;
    if (id.startsWith("screen/tabs-")) {
      // The selected tab's shaded shape stands in the bar's room (above its bottom line) with the same gap above and below, and its title's text box is
      // centred in it; an unselected tab's title sits on the same line as the selected one's. Read from the real layout; a story whose selected tab is
      // scrolled out of the strip is not measured.
      readTabs = () => page.evaluate((id) => {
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
        const out = { has: true, top: p.top - b.top, bottom: line - p.bottom, scale, x: p.left - f.left + 9, y: (p.top + p.bottom) / 2 - f.top, window: b.top - f.top };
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
      const m = await readTabs();
      if (m.has && !m.hidden) tabsAt = m;
      if (m.has) {
        // The same room above the shape and below it, over the bar's line. The picture's own rows are read below.
        if (Math.abs(m.bottom - m.top) > scaleTol(m)) problems.push(`${theme}/${id}: the selected tab's shape has ${m.top.toFixed(2)} px above it and ${m.bottom.toFixed(2)} px below it in the bar (the same expected)`);
        if (m.textOff !== undefined && Math.abs(m.textOff) > scaleTol(m)) problems.push(`${theme}/${id}: the selected tab's title is ${m.textOff.toFixed(2)} px off the centre of its shape`);
        if (m.lineOff !== undefined && Math.abs(m.lineOff) > scaleTol(m)) problems.push(`${theme}/${id}: an unselected tab's title sits ${m.lineOff.toFixed(2)} px off the selected one's line`);
        console.log(`  ${theme}/${id}: tab shape gaps above ${m.top.toFixed(2)} / below ${m.bottom.toFixed(2)}${m.textOff !== undefined ? `, title centre off by ${m.textOff.toFixed(2)}` : ""}${m.lineOff !== undefined ? `, other title line off by ${m.lineOff.toFixed(2)}` : ""}`);
      } else if (!m.hidden) problems.push(`${theme}/${id}: no selected tab to measure`);
    }
    if (underSettings(id)) {
      for (const f of await checkUnderSettings(page, id)) problems.push(`${theme}/${id}: ${f}`);
      console.log(`  ${theme}/${id}: Settings over the waiting card checked`);
    } else if (id.startsWith("screen/")) {
      const card = await checkCard(page, id, PINNED.has(id));
      if (card.has) {
        for (const f of card.failures) problems.push(`${theme}/${id}: ${f} [${JSON.stringify(card.diag)}]`);
        if (card.inView === 0) problems.push(`${theme}/${id}: the waiting card was never in view`);
        if (PINNED.has(id) && !card.pinned) problems.push(`${theme}/${id}: read back to the transcript's start the card isn't whole at the view's lower edge`);
        if (card.reached === 0) problems.push(`${theme}/${id}: no sealed button's centre was in view to click at`);
        console.log(`  ${theme}/${id}: sizes ${JSON.stringify(card.diag)}; ${card.reached} sealed button centre(s) reached`);
        for (const f of await checkSealed(page, id, theme)) problems.push(f);
        console.log(`  ${theme}/${id}: card checked at ${card.inView} positions${PINNED.has(id) ? (card.pinned ? ", at the lower edge when read back" : ", NOT at the lower edge") : ""}`);
      } else if (PINNED.has(id)) {
        problems.push(`${theme}/${id}: no waiting card to check`);
      }
    }
    if (id.startsWith("screen/") || id.startsWith("conversation/")) for (const f of await checkCommand(page, id, theme)) problems.push(f);
    if (id.startsWith("screen/")) {
      const layers = underSettings(id) ? { has: false } : await checkLayers(page, id);
      if (layers.has) {
        for (const f of layers.failures) problems.push(`${theme}/${id}: ${f}`);
        console.log(`  ${theme}/${id}: ${layers.units} pinned card(s) checked, ${layers.buttonsChecked} sealed button(s) checked inside their card's box and the view, ${layers.straddled} transcript line(s) pass under a card's faded edge`);
      }
      const edges = underSettings(id) ? { has: false } : await checkEdgePixels(page, id, theme);
      if (edges.has) {
        for (const f of edges.failures) problems.push(`${theme}/${id}: ${f}`);
        console.log(`  ${theme}/${id}: edge pixels, ${edges.worst.join("; ")}`);
      }
      if ((await frame.locator(".cl-window__bar").count()) > 0) bars.push([theme, id]);
      // The text and the box under it are one column: they start and end on the same line, whatever stands beside them.
      const aligned = await page.evaluate((id) => {
        const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
        const main = story?.querySelector(".cl-window__content");
        const [text, box] = [main?.querySelector(".cl-conv__column"), main?.querySelector(".cl-composer__box")].map((e) => e?.getBoundingClientRect());
        return !text?.width || !box?.width ? undefined : { left: text.left - box.left, right: text.right - box.right };
      }, id);
      if (aligned !== undefined && (Math.abs(aligned.left) > 1 || Math.abs(aligned.right) > 1)) problems.push(`${theme}/${id}: the text's column is ${aligned.left.toFixed(1)} px from the box's left and ${aligned.right.toFixed(1)} px from its right`);
    }
    if (TAB_RULE.has(id)) {
      const rule = await checkTabRule(page, id);
      if (!rule.has) problems.push(`${theme}/${id}: no panel tab row to read the line under`);
      else {
        if (rule.drawn === 0) problems.push(`${theme}/${id}: no pixel of the line under the panel's tab row is drawn`);
        if (rule.longest > rule.scale * 1.5) problems.push(`${theme}/${id}: the line under the panel's tab row is ${(rule.longest / rule.scale).toFixed(1)} px thick at column ${rule.atX} (two lines touch; one is 1 px)`);
        console.log(`  ${theme}/${id}: the line under the panel's tab row, drawn pixels: ${rule.drawn} of ${rule.width} columns carry it, the longest run ${(rule.longest / rule.scale).toFixed(1)} px`);
      }
    }
    if (id.startsWith("screen/own-panels")) {
      const labels = await page.locator(`[data-story="${id}"] .cl-panel-toggles--own button.cl-panel-toggle`).evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
      console.log(`own bar ${id} (${theme}): ${labels.join(" | ")}`);
      // Every button (and menu item of a plugin) draws its plugin's own picture, and the picture is drawn (a mask that loaded has a size): none shows the stock glyph.
      const bare = await page.locator(`[data-story="${id}"] .cl-panel-toggles--own button.cl-panel-toggle:not([aria-label="Other panels"]):not(:has(.cl-panel-toggle__image))`).evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
      if (bare.length > 0) problems.push(`${theme}/${id}: buttons with the stock glyph, not their plugin's own picture: ${bare.join(", ")}`);
    }
    if (id === "settings/levels-open" || id === "settings/models-open" || id === "settings/appearance") {
      // A choice drawn as buttons, in its row or in the list that hangs from it: no option's box goes outside the dialog or the story's frame, and none covers its row's label.
      const r = await page.locator(`[data-story="${id}"]`).first().evaluate((root) => {
        const out = { options: 0, outside: [], covering: [], wrapped: [] };
        const dialog = root.querySelector(".cl-window__dialog, .cl-settings") ?? root;
        const d = dialog.getBoundingClientRect();
        for (const row of root.querySelectorAll(".cl-settings__row--stacked, .cl-settings__row--wraps, .cl-settings__pick")) {
          const label = row.querySelector(".cl-settings__text")?.getBoundingClientRect();
          for (const b of row.querySelectorAll("[role=radio]")) {
            const x = b.getBoundingClientRect();
            out.options++;
            if (x.left < d.left || x.right > d.right + 0.5 || x.top < d.top || x.bottom > d.bottom) out.outside.push(b.textContent);
            if (label && x.left < label.right && x.right > label.left && x.top < label.bottom && x.bottom > label.top) out.covering.push(b.textContent);
          }
        }
        // A choice drawn in a row is on one line, or is a list of one option a line: never wrapped mid-choice.
        for (const group of root.querySelectorAll('[role="radiogroup"]')) {
          const tops = [...group.querySelectorAll("[role=radio]")].map((b) => Math.round(b.getBoundingClientRect().top));
          const list = group.classList.contains("cl-settings__segmented--list") || group.classList.contains("cl-settings__pick-list");
          const lines = new Set(tops).size;
          if (!list && lines > 1) out.wrapped.push(group.getAttribute("aria-label"));
          if (list && lines !== tops.length) out.wrapped.push(group.getAttribute("aria-label"));
        }
        return out;
      });
      if (r.wrapped.length > 0) problems.push(`${theme}/${id}: a choice wraps across lines: ${r.wrapped.join(" | ")}`);
      if (r.options === 0) problems.push(`${theme}/${id}: no choice option buttons found to check`);
      if (r.outside.length > 0) problems.push(`${theme}/${id}: option buttons outside the dialog: ${r.outside.join(" | ")}`);
      if (r.covering.length > 0) problems.push(`${theme}/${id}: option buttons over the row's label: ${r.covering.join(" | ")}`);
      if (r.options > 0 && r.outside.length === 0 && r.covering.length === 0) console.log(`  ${theme}/${id}: ${r.options} option buttons, all inside the dialog and clear of their labels`);
    }
    if (focusEdges.has(id)) {
      try {
        // Something else on the page (a terminal, a composer) may take the focus as it settles: press Tab (a window marks its focus only once
        // the person moves with keys), focus the edge, and look again until the edge still holds it.
        const edge = page.locator(`[data-story="${id}"] .cl-panel-resizer`).first();
        let held = false;
        let who = "";
        for (let i = 0; i < 10 && !held; i++) {
          // From the edge itself: a Tab in a card's frame never reaches the window, and one in an open menu closes it.
          await edge.evaluate((e) => e.focus());
          await page.keyboard.press("Tab");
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
    if (id.startsWith("screen/")) for (const f of await checkTitleRow(page, id, theme)) problems.push(f);
    const selectors = await prepareSubjects(page, id, theme);
    // The line, the handle and the fade (polish-checks.mjs): every story, read before anything is pressed.
    const still = await readStill(page, id);
    for (const p of still.problems) problems.push(`${theme}/${id}: ${p}`);
    if (id === "conversation/read-back") problems.push(...await checkReadBack(page, id, theme));
    if (theme === "light") for (const n of still.notes) console.log(`  ${theme}/${id}: ${n}`);
    // The frame series (light only): the pointer down the panel's edge, then a drag, as twelve numbered pictures under frames/.
    if (id === "screen/polish-frames-1440" && theme === "light") for (const p of await frames(page, id, frame, out)) problems.push(p);
    // What the story asks the pointer or the keyboard to do just before its picture (`data-act`); such a story is shot as a clip of the page.
    const act = await actOf(page, id);
    // Hover may widen the reminder. The button a person presses must stay
    // in the same place inside this window while it goes to the question.
    const reminder = act?.target === ".cl-conv-input__go" ? () => frame.evaluate(f => {
      const origin = f.getBoundingClientRect();
      const pill = f.querySelector(".cl-conv-input");
      const go = pill.querySelector(".cl-conv-input__go").getBoundingClientRect();
      return { button: [go.left - origin.left, go.top - origin.top, go.width, go.height], width: pill.getBoundingClientRect().width, hover: pill.matches(":hover") };
    }) : undefined;
    const initial = await reminder?.();
    let done;
    if (act) {
      try {
        // All of the window on the page, so that what opens in it (and takes the keyboard) moves nothing under the clip.
        await frame.evaluate((e) => e.scrollIntoView({ block: "center" }));
        const cross = act.kind === "hover" && /cl-tab__close$/.test(act.target);
        const before = !cross && act.kind === "hover" && /cl-tab|data-panel-tab/.test(act.target) ? await pillBoxes(page, id) : undefined;
        if (id === "screen/look-note-open-1512") {
          const p = await checkNoteStays(page, id, act.target);
          for (const x of p) problems.push(`${theme}/${id}: ${x}`);
          if (p.length === 0) console.log(`  ${theme}/${id}: the note has the cursor from its first frame and stays where it was drawn`);
          await page.keyboard.press("Escape");
        }
        done = cross ? await checkCross(page, id, act) : await perform(page, id, act);
        if (cross) {
          for (const x of done.problems) problems.push(`${theme}/${id}: ${x}`);
          if (!done.problems.length) console.log(`  ${theme}/${id}: the tab's cross came under the pointer, and the tabs and their names kept their boxes`);
        }
        if (act.kind === "focus" && !done.held) problems.push(`${theme}/${id}: ${act.target} would not take the keyboard focus`);
        if (act.kind === "tab") {
          if (!(done.ring.width > 0)) problems.push(`${theme}/${id}: Tab moved to ${done.ring.on} and no ring is drawn there`);
          else console.log(`  ${theme}/${id}: Tab moved to ${done.ring.on}, a ring of ${done.ring.width} px in ${done.ring.colour}`);
        }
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
    // The page may have scrolled under it since (it did once, and the clip then lay outside the picture): it is brought back into view first, which moves
    // nothing where it stands there already.
    if (focusEdges.has(id) || act) await frame.scrollIntoViewIfNeeded();
    const clipped = focusEdges.has(id) || act;
    if (act?.kind === "press") {
      await page.evaluate(viewportClip, { area: await frame.evaluate(documentBox), place: true });
      await frame.evaluate(afterPress, selectors);
    }
    const readFrame = async () => ({
      clip: clipped ? await frame.evaluate(documentBox) : null,
      tabs: tabsAt ? await readTabs() : null,
      edge: focusEdges.has(id) ? await frame.locator(".cl-panel-resizer").first().evaluate(documentBox) : null,
      reminder: await reminder?.(),
    });
    const geometry = await readFrame();
    if (initial) {
      console.log(`  ${theme}/${id}: reminder ${JSON.stringify(initial)} -> ${JSON.stringify(geometry.reminder)}`);
      if (String(initial.button) !== String(geometry.reminder.button)) problems.push(`${theme}/${id}: the reminder's button moved during the press`);
    }
    const frameBox = geometry.clip;
    if (tabsAt && !geometry.tabs.has) throw new Error(`${theme}/${id}: the selected tab left the picture`);
    tabsAt = geometry.tabs ?? undefined;
    const boxes = () => frame.evaluate(subjectBoxes, { selectors, clip: frameBox });
    if (id === "conversation/fade-task") {
      const names = await frame.locator(".cl-conv-event-line__name").evaluateAll((nodes) => nodes.map((node) => {
        const style = getComputedStyle(node);
        return { direction: style.direction, mask: style.maskImage, cut: node.scrollWidth > node.clientWidth };
      }));
      console.log(`  ${theme}/${id}: ${JSON.stringify(names)}`);
      if (names.length !== 2 || names.some(({ cut, mask }) => !cut || !mask.includes("gradient")) ||
          names[0].direction !== "ltr" || names[1].direction !== "rtl" || names[0].mask === names[1].mask) {
        problems.push(`${theme}/${id}: each long task name must fade at its own trailing edge`);
      }
    }
    const before = selectors.length ? await boxes() : [];
    const path = join(out, theme, `${id.replaceAll("/", "--")}.png`);
    const shot = await captureAt(`${theme}/${id}: window`, readFrame, () => frameBox
      ? documentShot(page, frameBox, { path })
      : frame.screenshot({ path, caret: "hide" }), geometry);
    if (selectors.length) {
      const after = await boxes();
      const results = await page.evaluate(measureSubjects, { png: shot.toString("base64"), before, after });
      for (const r of results) {
        if (r.error) problems.push(`${theme}/${id}: the subject ${r.sel} ${r.error}`);
        else console.log(`  ${theme}/${id}: subject ${r.sel} ${r.size}, ${r.percent} drawn`);
      }
    }
    // The permission cards are in the log too, whatever else in this part goes red.
    if (["conversation/approval", "conversation/approval-states", "screen/card-long-1024", "screen/approval-1440"].includes(id)) printPicture(`${theme}/${id.replaceAll("/", "--")}.png`, shot);
    if (icons) {
      const base = id.replaceAll("/", "--");
      const files = [base + ".png", base + "-1x.png"];
      if (id === "icons/tool-motion") files.push("icons--tools-live.png", "icons--terminal-live.png", "icons--terminal-steps.png", "icons--terminal-inline.png");
      if (id === "icons/panel-wordcraft") {
        const study = frame.locator("[data-type-comparison]");
        const comparison = "icons--type-comparison.png";
        if (await study.locator("svg").count() !== 48) throw new Error("Missing type samples");
        await study.screenshot({ scale: "css", path: join(out, theme, comparison) });
        files.push(comparison);
        const file = "icons--font-group.png";
        const group = frame.locator("[data-font-group]");
        if (await group.locator("svg").count() !== 23 || await group.locator('[data-moss-icon="chevron-down"]').count() !== 7)
          throw new Error("Incomplete font controls reference");
        await group.screenshot({ scale: "css", path: join(out, theme, file) });
        files.push(file);
      }
      if (id === "icons/panel-vectorcraft") {
        const file = "icons--vector-column.png";
        const column = frame.locator("[data-vector-column]");
        if (await column.locator("svg").count() !== 22) throw new Error("Incomplete Vector column reference");
        await column.screenshot({ scale: "css", path: join(out, theme, file) });
        files.push(file);
      }
      if (id === "icons/all") {
        const study = await frame.locator("[data-icon-sheet]").evaluateHandle(weightStudy, art.stroke);
        try {
          for (const scale of ["css", "device"]) {
            const file = scale === "css" ? "icons--weights-1x.png" : "icons--weights.png";
            await study.asElement().screenshot({ scale, path: join(out, theme, file) });
            files.push(file);
          }
          for (const pen of ["1.875", "1.5"]) {
            const file = "icons--weight-" + pen.replace(".", "") + ".png";
            const row = await study.asElement().$(`[data-weight="${pen}"]`);
            await row.screenshot({ scale: "css", path: join(out, theme, file) });
            files.push(file);
          }
        } finally {
          await study.evaluate(el => el.remove());
          await study.dispose();
        }
      }
      for (const file of files) {
        const bytes = readFileSync(join(out, theme, file));
        const data = bytes.toString("base64");
        console.log(`@@BEGIN shell-gallery ${theme}_${file} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`);
        for (let i = 0; i < data.length; i += 3000) console.log(`@@D ${data.slice(i, i + 3000)}`);
        console.log(`@@END shell-gallery ${theme}_${file}`);
      }
    }
    // Keep the measured sheets in the job log even if another story fails before artifact upload.
    if (id.startsWith("materials/") || /^screen\/(project|routines|chat-)/.test(id)) {
      const label = id.startsWith("screen/chat-") ? "chats" : id.startsWith("screen/") ? "projects" : "bot-materials";
      const name = `${theme}_${id.replaceAll("/", "--")}.png`;
      console.log(`@@BEGIN ${label} ${name} ${shot.length} ${createHash("sha256").update(shot).digest("hex")}`);
      const data = shot.toString("base64");
      for (let i = 0; i < data.length; i += 3000) console.log(`@@D ${data.slice(i, i + 3000)}`);
      console.log(`@@END ${label} ${name}`);
    }
    await done?.release();
    // The windows after this one are drawn as after a press again: no marks of the keyboard's focus.
    if (focusEdges.has(id) || act?.kind === "tab") await page.evaluate(() => { for (const w of document.querySelectorAll(".cl-window[data-keys]")) w.removeAttribute("data-keys"); });
    if (id === browserDeviceStory) {
      // Keep the normal tabs picture. Also show the controls a person sees after
      // pressing Device, using the active page and the panel's own toggle.
      const opener = frame.getByRole("button", { name: "Device", exact: true });
      if (await opener.getAttribute("aria-expanded") !== "false") throw new Error(`${theme}/${id}: Device didn't start closed`);
      await opener.click({ timeout: 5000 });
      const menu = frame.locator(".cl-browser__device");
      await menu.waitFor({ state: "visible", timeout: 5000 });
      if (await opener.getAttribute("aria-expanded") !== "true") throw new Error(`${theme}/${id}: Device didn't announce the menu`);
      const buttons = await menu.locator("button").evaluateAll((items, stroke) => items.map(b => {
        const svg = b.querySelector("svg[data-moss-icon]");
        const r = svg?.getBoundingClientRect();
        const path = svg?.querySelector("path");
        return r && r.width > 0 && Math.abs(r.width - r.height) < .01 && path && parseFloat(getComputedStyle(path).strokeWidth) === stroke
          ? svg.dataset.mossIcon : "invalid";
      }), art.stroke);
      if (buttons.join(" ") !== "fit phone tablet rotate-device") problems.push(`${theme}/${id}: device drawings ${buttons.join(" ")}`);
      await page.mouse.move(0, 0);
      await frame.screenshot({ scale: "css", path: join(out, theme, "shell--device-selector.png"), animations: "disabled", caret: "hide" });
      await opener.click({ timeout: 5000 });
      await menu.waitFor({ state: "detached", timeout: 5000 });
    }
    if (frameBox && focusEdges.has(id)) {
      // The DRAWN result: in the picture itself, the column of pixels at the panel's edge (inside its hairline) must differ from the panel's own ground
      // a few pixels further in. (Read from the PNG, not from computed style.)
      const rect = geometry.edge;
      const px = await page.evaluate(async ([b64, x, y, dpr]) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = `data:image/png;base64,${b64}`; });
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        const at = (cx) => Array.from(g.getImageData(Math.round(cx * dpr), Math.round(y * dpr), 1, 1).data.slice(0, 3));
        return { line: at(x + 0.5), ground: at(x + 4.5) };
      }, [shot.toString("base64"), rect.x - frameBox.x, rect.y - frameBox.y + rect.height / 2, 2]);
      const drawn = px.line.reduce((n, v, i) => n + Math.abs(v - px.ground[i]), 0) > 60;
      if (!drawn) problems.push(`${theme}/${id}: the picture shows no line at the panel's edge (edge pixel ${px.line}, ground ${px.ground})`);
      else console.log(`  ${theme}/${id}: the picture shows the focus line (edge pixel ${px.line}, ground ${px.ground})`);
    }
    if (tabsAt !== undefined) {
      // From the picture itself (device pixels): the rows of the window (from its own top: the frame's edge drawn round it is not counted) above the selected tab's shape, and the rows between its bottom and the bar's line,
      // read down a column where its corner of 8 has ended (in the corner the two ends are smoothed differently). They must be equal within one device pixel.
      // In light the shape is as white as the bar: it ends at the row of its rim, and the bar's line is looked for past the soft shadow under it.
      const px = await page.evaluate(async ([b64, x, y, dpr, first]) => {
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
        const own = at(mid + 11 * dpr), same = !far(own, bar, 8);
        const inside = (r) => (same ? !far(at(r), own, 8) : far(at(r), bar, 8));
        // (Past what is drawn in the shape: the start tab is a picture alone, 20 high, and the column goes through it.)
        const past = same ? 11 * dpr : 0;
        let top = mid - past; while (top > 0 && inside(top - 1)) top--;
        let bottom = mid + past; while (bottom < img.height - 1 && inside(bottom + 1)) bottom++;
        const gap = same ? bar : at(Math.min(img.height - 1, bottom + 3));
        let line = bottom + (same ? 1 + 4 * dpr : 1); while (line < img.height - 1 && !far(at(line), gap, 12)) line++;
        return { above: top - Math.round(first * dpr), below: line - bottom - 1, width: img.width };
      }, [shot.toString("base64"), tabsAt.x, tabsAt.y, 2, tabsAt.window]);
      if (Math.abs(px.above - px.below) > 1) problems.push(`${theme}/${id}: in the picture the selected tab's shape has ${px.above} px of the window above it and ${px.below} px between it and the bar's line (device pixels)`);
      else console.log(`  ${theme}/${id}: picture rows above the shape ${px.above} / below it to the line ${px.below}`);
    }
    if (id === "screen/files-long-computer-460") {
      // The Files header at a 460 px panel with a long computer name: the folder's name has at least 40 px drawn, the header's buttons are uncovered (what lies
      // at the centre of each is that button), and the computer's name gives way: cut at the header's edge, faded out, never past the name.
      const g = await page.evaluate((id) => {
        const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
        const panel = story?.querySelector(".cl-panel");
        const title = story?.querySelector(".cl-files-title");
        const name = story?.querySelector(".cl-files-title__name");
        const where = story?.querySelector(".cl-files-title__computer");
        const head = story?.querySelector(".cl-panel__head");
        if (!panel || !title || !name || !where || !head) return { missing: [!panel && "panel", !title && "title", !name && "name", !where && "computer", !head && "head"].filter(Boolean).join(", ") };
        const n = name.getBoundingClientRect();
        const w = where.getBoundingClientRect();
        const t = title.getBoundingClientRect();
        const h = head.getBoundingClientRect();
        const buttons = [...head.querySelectorAll("button"), ...(story.querySelector(".cl-window__panel .cl-panel-tabs")?.querySelectorAll("button") ?? [])].map((b) => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { label: b.getAttribute("aria-label") ?? b.textContent, ok: r.width > 0 && !!hit && (hit === b || b.contains(hit)) };
        });
        return { panelWidth: panel.getBoundingClientRect().width, nameWidth: n.width, nameRight: n.right, whereLeft: w.left, whereWidth: w.width, titleRight: t.right, headRight: h.right, dropped: title.getAttribute("data-drop") === "1", nameOverflow: getComputedStyle(name).textOverflow, whereOverflow: getComputedStyle(where).textOverflow, whereShown: getComputedStyle(where).display !== "none", buttons, text: where.textContent };
      }, id);
      if (g.missing) problems.push(`${theme}/${id}: the header is not drawn (${g.missing})`);
      else {
        if (Math.abs(g.panelWidth - 460) > 3) problems.push(`${theme}/${id}: the panel is ${g.panelWidth.toFixed(1)} px wide, not 460`);
        if (g.nameWidth < 40) problems.push(`${theme}/${id}: the folder's name has ${g.nameWidth.toFixed(1)} px drawn (at least 40)`);
        if (g.whereShown && g.nameRight > g.whereLeft + 0.5) problems.push(`${theme}/${id}: the computer's name starts (${g.whereLeft.toFixed(1)}) before the folder's name ends (${g.nameRight.toFixed(1)})`);
        if (g.titleRight > g.headRight + 0.5) problems.push(`${theme}/${id}: the title (${g.titleRight.toFixed(1)}) runs past the header (${g.headRight.toFixed(1)})`);
        if (g.whereShown && g.whereLeft + g.whereWidth > g.headRight + 0.5) problems.push(`${theme}/${id}: the computer's name (${(g.whereLeft + g.whereWidth).toFixed(1)}) runs past the header (${g.headRight.toFixed(1)})`);
        if (g.nameOverflow === "ellipsis" || g.whereOverflow === "ellipsis") problems.push(`${theme}/${id}: a part of the header ends in "..." (text-overflow: ${g.nameOverflow} / ${g.whereOverflow})`);
        for (const b of g.buttons) if (!b.ok) problems.push(`${theme}/${id}: the header's ${b.label} button is covered or has no box`);
        console.log(`  ${theme}/${id}: panel ${g.panelWidth.toFixed(0)} px, folder name ${g.nameWidth.toFixed(0)} px, computer ${g.dropped ? "dropped whole" : "whole"}, ${g.buttons.length} header button(s) uncovered`);
      }
    }
    if (id === "screen/browser-1440") {
      // An empty Browser tab says where to type: the address line carries a hint in the placeholder colour (a thin box with its words at the left, on the panel's own ground: the owner's picture of 2026-12-23), and the
      // words under the frame say no page is coming until one is asked for.
      const g = await page.evaluate((id) => {
        const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
        const input = story?.querySelector("input.cl-browser__address");
        if (!input) return { missing: true };
        const probe = document.createElement("i");
        probe.style.cssText = "position:absolute;visibility:hidden;color:var(--moss-color-text-placeholder)";
        story.append(probe);
        const want = getComputedStyle(probe).color;
        probe.remove();
        const cs = getComputedStyle(input);
        return { placeholder: input.getAttribute("placeholder"), hintColour: getComputedStyle(input, "::placeholder").color, want, background: cs.backgroundColor, sides: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].join(" "), border: cs.borderTopStyle, align: cs.textAlign, words: story.querySelector(".cl-browser__placeholder-text")?.textContent ?? "" };
      }, id);
      if (g.missing) problems.push(`${theme}/${id}: no address line is drawn`);
      else {
        if (!g.placeholder) problems.push(`${theme}/${id}: the empty tab's address line has no hint`);
        else if (g.hintColour !== g.want) problems.push(`${theme}/${id}: the hint is ${g.hintColour}, not the hint colour ${g.want}`);
        if (g.background !== "rgba(0, 0, 0, 0)" || g.border !== "solid" || g.sides !== "1px 1px 1px 1px") problems.push(`${theme}/${id}: the address isn't in a thin box on the panel's ground (${g.background}, border ${g.border} ${g.sides})`);
        if (g.align !== "left") problems.push(`${theme}/${id}: the address's words stand at the ${g.align}, not the left`);
        if (!/Type an address/.test(g.words)) problems.push(`${theme}/${id}: the words under the frame do not say to type an address ("${g.words}")`);
        else console.log(`  ${theme}/${id}: the address line says "${g.placeholder}" in the hint colour, in a thin box; the frame says "${g.words}"`);
      }
    }
    if (id.startsWith("screen/cards-three-")) {
      // After the shot: a folded card's press opens it. The second card is opened; it then keeps its words and the first folds. The first card's press puts it back.
      try {
        const units = page.locator(`[data-story="${id}"] .cl-conv__stack > .cl-conv__unit`);
        const n = await units.count();
        if (n !== 3) problems.push(`${theme}/${id}: the stack holds ${n} cards, three wait`);
        else {
          const kept = async () => units.evaluateAll((us) => us.map((u) => u.hasAttribute("data-keeps") && getComputedStyle(u.querySelector(".cl-conv-approval__body")).display !== "none"));
          const before = await kept();
          if (before[0] !== true) problems.push(`${theme}/${id}: the oldest card does not keep its words (${before.join(",")})`);
          const second = units.nth(1).locator("[data-open-card]");
          if (!(await second.isVisible())) problems.push(`${theme}/${id}: the second card is not folded (no press to open it)`);
          else {
            await second.click();
            await units.nth(1).locator(".cl-conv-approval__body").waitFor({ state: "visible", timeout: 10_000 });
            const after = await kept();
            if (after[1] !== true || after[0] !== false) problems.push(`${theme}/${id}: pressing "Show what it asks" on the second card did not give it the words (${after.join(",")})`);
            else console.log(`  ${theme}/${id}: pressing the second card's "Show what it asks" gave it the words and folded the first`);
            const firstBtn = units.nth(0).locator("[data-open-card]");
            if (await firstBtn.isVisible()) {
              await firstBtn.click();
              await units.nth(0).locator(".cl-conv-approval__body").waitFor({ state: "visible", timeout: 10_000 });
            }
          }
        }
      } catch (e) {
        problems.push(`${theme}/${id}: opening a folded card failed (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
      }
    }
    // One shard exercises both contexts. Keep the original result and picture above, and count every new gesture independently.
    if (theme === "dark" && id === "screen/look-tab-cross-panel-1512") {
      const sample = async (window, label, keys) => {
        console.log(`  ${theme}/${id}: ${label}`);
        const result = await checkCross(window, id, act, keys);
        for (const x of result.problems) problems.push(`${theme}/${id} ${label}: ${x}`);
        await result.release();
      };
      try {
        for (let i = 1; i <= 4; i++) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await frame.evaluate(e => e.scrollIntoView({ block: "center" }));
          await sample(page, `shared page ${i}`, true);
        }
        // The same after a page inside the window had the keyboard: the window gives a focus that comes back from there to what last had it, this tab.
        await page.evaluate(() => {
          const inside = document.createElement("iframe");
          inside.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none";
          inside.dataset.hadKeyboard = "";
          document.body.append(inside);
          inside.focus();
        });
        await sample(page, "shared page, the keyboard in a page inside", true);
        await page.evaluate(() => document.querySelector("iframe[data-had-keyboard]").remove());
        // A real click goes to a window of its own: a click on the shared page dismisses other stories' menus.
        const single = await openGallery(id);
        try {
          await single.emulateMedia({ colorScheme: theme });
          await single.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
          await single.locator(".g-frame").evaluate(e => e.scrollIntoView({ block: "center" }));
          // Nothing was pressed in this window: a tab that has the keyboard here took it by itself.
          if (await single.evaluate(() => document.activeElement?.closest(".cl-tab") != null)) problems.push(`${theme}/${id}: a tab of a window just opened has the keyboard`);
          for (let i = 1; i <= 12; i++) {
            await single.locator('[data-panel-button][aria-pressed="true"]').click();
            await single.locator('[data-panel-button][aria-pressed="false"]').click();
            await sample(single, `just reopened ${i}`, false);
          }
        } finally {
          await single.close();
          await page.bringToFront();
        }
      } catch (e) {
        problems.push(`${theme}/${id}: panel cross exercise failed: ${String(e)}`);
      }
    }
    console.log(`  ${theme}/${id}`);
  }
}
await browser.close();

// The top bar, in its own pass: the same windows once more, drawn through the graphics path, one shown at a time.
/** Mesa's software graphics, not the SwiftShader the browser brings: of a window that stands still, SwiftShader now and then draws one frame with a tenth
 *  of the sharp page over a blur that is right (12-24, screen/card-long-1024: 39 of 3,392 photographs, always the same wrong one, and the next frame right
 *  again; Mesa 0 of 3,976, Windows' own software graphics 0 of 2,404). The next frame is right, so it is the drawing program's fault, not the window's. */
const MESA = process.platform === "linux";
if (bars.length > 0) {
  // `disable-checker-imaging` and `ui-disable-partial-swap`: a picture in the page is never filled in later, and every frame is drawn whole.
  // Without `run-all-compositor-stages-before-draw`, which stood here from 12-23 to 12-24: with it a frame waits for each of its stages for as long as it
  // takes, which is meant for a browser whose every frame is asked for by the caller. Here, now and then a new browser's stages waited for each other and it
  // never drew again (its page still answered, no frame came in 90 s, the drawing process idle), and the photograph with it.
  const drawing = { args: ["--disable-checker-imaging", "--ui-disable-partial-swap", "--use-gl=angle", ...(MESA ? ["--use-angle=gl-egl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]), "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] };
  /** One window in a page and a drawing process of its own, as the app draws it. */
  const alone = async (graphics, theme, id) => {
    const real = await openGallery(id, "windows", graphics);
    await real.addStyleTag({ content: `
      body[data-one-window] #root { height: 100vh; overflow: clip; }
      body[data-one-window] [data-story]:not([data-shown]) { display: none !important; }
    ` });
    // The bar is read bare, over its whole length: what stands in it covers what lies beneath, and the rim of a tab's small round mark is smoothed a
    // little differently from one drawing to the next (four pixels, up to 24 of 255, hundreds of pixels from the line), which says nothing about the bar.
    // The line that says a request waits lies over the bar while a window is over the window (over-waits.css): it is no part of the bar either, and the
    // same smoothing of its dot's rim was once read as the bar letting 24 through (12-24, settings-waits-1440).
    await real.addStyleTag({ content: ".cl-window__bar *, .cl-over-waits, .cl-over-waits * { visibility: hidden !important; }" });
    // The small window's bar is held to nothing at all, so its photograph is of the bar alone too: without the window's own buttons, which lie over it, and
    // with its corners square, since outside a round one stands the desktop. Both are smoothed a little differently now and then (12-26, 51962359929:
    // 866 readings of the one over a desktop): one pixel of a button's rim by 1 in every other reading, and in one of ten some fifty pixels outside the
    // right corner by up to 2, a third of the bar away from the line.
    await real.addStyleTag({ content: '[data-story^="screen/small-window"] .g-frame__controls { visibility: hidden !important; } [data-story^="screen/small-window"] :is(.g-frame, .g-desk__small, .cl-window, .cl-window__bar) { border-radius: 0 !important; }' });
    // Every photograph paints the whole view, in software, and only the bar's 45 px are read: a lower view shows the same bar with room to spare round
    // it (the windows keep their own sizes) and paints a third of it. At the full 1100 the pass took four to six of a leg's 18 minutes.
    await real.setViewportSize({ width: 1600, height: 360 });
    await real.emulateMedia({ colorScheme: theme });
    await real.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    return real;
  };
  const barsFrom = Date.now();
  // A browser that found no Mesa draws without any graphics and says nothing: then the bar is not what a person sees.
  if (MESA) {
    const asked = await chromium.launch(drawing), page = await asked.newPage();
    const driver = await page.evaluate(() => { const gl = document.createElement("canvas").getContext("webgl"), of = gl?.getExtension("WEBGL_debug_renderer_info"); return of ? String(gl.getParameter(of.UNMASKED_RENDERER_WEBGL)) : "none"; });
    await asked.close();
    console.log(`BAR_DRAWN_BY ${driver}`);
    if (!/mesa|llvmpipe/i.test(driver)) problems.push(`the top bar is drawn by ${driver}, not by Mesa: libegl1, libgl1-mesa-dri, libegl-mesa0 and libgles2 are needed (scripts/ci/playwright-deps.sh)`);
  }
  /** The appearances in which the bar without its blur was seen to fail the check, as it must. */
  const seen = new Set();
  // Several at a time: each window has a page and a drawing process of its own and waits for its own pictures to stand still, so what is drawn
  // beside it can't change what is read. (One after another this pass was more than half of a leg.)
  const waiting = [...bars];
  const reader = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const [theme, id] = next;
      const small = id.startsWith("screen/small-window"), trace = small ? BAR_PLAIN : BAR_TRACE;
      const graphics = await chromium.launch(drawing);
      try {
        const real = await alone(graphics, theme, id);
        const bar = real.locator(`[data-story="${id}"] .cl-window__bar`).first();
        if ((await bar.count()) === 0) { problems.push(`${theme}/${id}: its bar is not drawn in a page of its own`); continue; }
        let backing;
        try {
          backing = await checkBarBacking(real, id, (name, png) => {
            const file = `edge-${id.replaceAll("/", "--")}--${name}.png`;
            writeFileSync(join(out, theme, file), png);
            printPicture(`${theme}/${file}`, png);
          }, trace);
        } catch (error) {
          problems.push(`${theme}/${id}: the bar could not be photographed (${String(error.message).split("\n")[0]}; its place ${JSON.stringify(await bar.boundingBox().catch(() => null))})`);
          continue;
        }
        if (!backing.has) continue;
        if (backing.worst > trace) problems.push(`${theme}/${id}: ${small ? "what lies under the small window's bar" : "a heavy line under the bar"} shows through it (${backing.worst} of 255 at most ${trace}; at ${backing.most}; ${backing.at})`);
        else if (backing.step > BAR_STEP) problems.push(`${theme}/${id}: an edge of what lies under the bar can be seen through it (a step of ${backing.step}, at most ${BAR_STEP}; ${backing.at})`);
        else console.log(`  ${theme}/${id}: bar backing, a line under the bar changes at most ${backing.worst} of 255, by ${backing.step} from pixel to pixel (backdrop-filter: ${backing.frost})`);
        if (!small && !/blur/.test(backing.frost)) problems.push(`${theme}/${id}: the bar has no backdrop blur (${backing.frost})`);
        if ((backing.ground < 128) !== (theme === "dark")) problems.push(`${theme}/${id}: the bar was measured on a ground of ${backing.ground}, which is not ${theme}`);
        // The check still sees: the same bar without its blur, in the same page, lets the line's edge through far over the limit. Taken in the first
        // window where the line lies under the open bar (over Settings nothing of it shows, blurred or not).
        if (!seen.has(theme) && backing.worst >= 10) {
          seen.add(theme);
          const bare = await real.addStyleTag({ content: ".cl-window__bar { backdrop-filter: none !important; }" });
          const without = await checkBarBacking(real, id);
          await bare.evaluate((e) => e.remove());
          console.log(`BAR_EDGE ${theme}/${id}: ground ${backing.ground}, a step of ${backing.step} as it is, of ${without.step} without its blur (at most ${BAR_STEP})`);
          if (without.step < 5 * BAR_STEP) problems.push(`${theme}/${id}: without its blur the bar steps by ${without.step} only, so the check would not see an edge (at least ${5 * BAR_STEP})`);
        }
      } catch (error) {
        problems.push(`${theme}/${id}: its bar could not be read in a page of its own (${String(error.message).split("\n")[0]})`);
      } finally {
        await graphics.close();
      }
    }
  };
  await Promise.all(Array.from({ length: BARS_AT_ONCE }, reader));
  // Drawn without any graphics (a machine that has none, or after its drawing program kept ending) a blur lets a tenth of the sharp page through, always: the app
  // says so to its windows, and their bars are opaque. One window of each appearance here, as the app draws it then.
  for (const theme of new Set(bars.map(([t]) => t))) {
    // (The first window whose frosted bar shows the line there: with one that shows nothing either way, nothing would be proved.)
    let done = false;
    for (const [, id] of bars.filter(([t]) => t === theme)) {
      if (done) break;
      const plain = await chromium.launch({ args: ["--disable-gpu"] });
      try {
      const real = await alone(plain, theme, id), frosted = await checkBarBacking(real, id);
        if (!frosted.has || frosted.worst < 8) continue;
        done = true;
        await real.evaluate(() => { for (const w of document.querySelectorAll(".cl-window")) w.dataset.opaque = "true"; });
        const opaque = await checkBarBacking(real, id);
        console.log(`BAR_PLAIN ${theme}/${id}: without graphics a line under the bar changes ${frosted.worst} of 255 by steps of ${frosted.step} while it is frosted, ${opaque.worst} as the app draws it then`);
        if (opaque.worst > 0) problems.push(`${theme}/${id}: drawn without graphics, what lies under the bar shows through it (${opaque.worst} of 255 at ${opaque.most})`);
      } finally { await plain.close(); }
    }
    if (!done) problems.push(`${theme}: no window's frosted bar showed the line without graphics, so the opaque bar's check proved nothing`);
  }
  for (const theme of themes) {
    if (!seen.has(theme) && bars.some(([t]) => t === theme)) problems.push(`${theme}: no window showed the line under its bar, so the bar's check proved nothing`);
  }
  console.log(`the bar's pass: ${bars.length} windows in ${((Date.now() - barsFrom) / 60000).toFixed(1)} minutes`);
}
const expected = Array.from({ length: themes.length * ids.length }, (_, i) => i).filter(i => ownsPosition(shard, i)).length;
if (shotCount !== expected) problems.push(`The gallery shot ${shotCount} pairs, expected ${expected}`);

for (const id of broken) problems.push(`story failed to render: ${id}`);
if (problems.length > 0) {
  console.error(`${PROBLEMS} ${problems.length}`);
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(`gallery shard ${shard.index}/${shard.count}: shot ${shotCount} of ${themes.length * ids.length} (theme, story) pairs in ${((Date.now() - startedAt) / 60000).toFixed(1)} minutes`);
console.log(`wrote ${shotCount} PNGs to ${out}`);
