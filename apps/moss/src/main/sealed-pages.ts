import { cardAsk, cardField, cardLeaves, cardRow, cardSentence, cardWord } from "../../../../packages/app-release/src/card-language";
// MOSS's own copy of MOSS Code's sealed-pages.ts (apps/desktop/src/main/sealed-pages.ts), unchanged but for its own name in WINDOW_OVER_TEXTS.this: the sealed pages MOSS's window places
// are the same core pages (spec §5.5); the spine's lane map gives MOSS its own copy so the two apps' lanes never meet.
/** What a sealed frame's own page says. Each card's field and each button is a frame of its own from the app's sealed
 *  scheme (`moss-sealed://<card id>/<element>?<token>`, spec §5.5): the field inside it is the field's text in the
 *  part's own `card.*` tokens, or a button with the card's own label. The page carries everything the user sees; the
 *  plugin's page carries the frames alone, and what it says next to them is the plugin's own words, on its own OK.
 *  An escaped control character and a bidirectional mark show as visible escapes (§5.5 "Wherever a sealed field is
 *  drawn"), and a field too long for its space is offered by the frame's own scroll, never cut silently. Pure: the
 *  tests drive all of it under Bun.
 *
 * What may never be here: a plugin's own text next to the sealed words, a field's content in a script, or an
 * identifier another frame could use (the token is the frame's own; the scheme's other requests carry it in the URL,
 * where a parsable page sees only its own). */

import { cardMarks as GLYPHS, cardShield as SHIELD } from "@waifucave/moss-plugin-sdk/ui/icon-art";
import type { TokenValue } from "@waifucave/moss-plugin-sdk";
import { THIN_BARS_ATTRIBUTE, THIN_BARS_VALUE, THIN_BAR_INKS, thinBarsCss } from "@waifucave/moss-plugin-sdk/scroll-bars";
import { ACCESS_CARD_CSS, MORE_OPTIONS_TEXT, accessBehindHtml, accessCardHtml, accessShownHtml, QUESTION_BUTTON_ID, UNLOCK_ENTRY_CSS, UNLOCK_ENTRY_SCRIPT, unlockEntryHtml, type UnlockField, splitOptions, type AccessCardSaid, CHILDREN_HEAD_TEXT, isSecondaryApprove, orderCardOptions, CHILDREN_NOT_DRAWN_TEXT, CHILDREN_UNREAD_TEXT, drawChildren, sealedEscape, pairCardOf, pairWordsHtml, PAIR_WORDS_CSS, type DrawnChildren } from "@waifucave/moss-protocol";
import { CARD_FIELD_NAMES, cardFieldNames, fieldLabel, readableValue, type CardSay } from "@waifucave/moss-protocol";
import type { SealedValue } from "./sealed";
import type { AnswerColours } from "./card-colours";
import { mainFieldNames, mainView, type CardSummary, type PreviewBlock } from "./card-summary";

/** What a sealed page says of a press, one word each: taken, or why not (the app logs it with the card's id). */
/** How long a press waits for the visibility report it asks for (a new observer made at the press) before it is refused as not checked:
 *  FRESH_LIMIT_MS (below); the report itself takes about a frame. */
/** A test build's switch (`MOSS_SMOKE_PIN_VISIBLE`, set by index.ts only in a test or acceptance build): a card's button page's periodic verdict
 *  stays "visible" once seen, so a press reaches the fresh-report check and not the page's older gate. Off in every real build. */
export const pinVisible = { on: false };

/** How long a press waits for the reading it asks for before the page says "late" ("Not ready yet — press again": the page was too busy to read
 *  the button, which is "not ready", never "covered"). The reading is two (the first, then one FRESH_SETTLE_MS after the press), each a frame
 *  and an IntersectionObserver report; on the GitHub macOS runners 608 presses (three full CI runs) took 5 to 373 ms (median about 140, p95 about
 *  210; the longest were 373, 360 and 351), and 400 ms cost a real press its answer once (a `moss` row, run 44210352605). 800 ms is twice the longest of those
 *  and about 6 times the median, so a busy Mac rarely reaches it, and it stays well inside FRESH_MAX_AGE_MS (sealed.ts: 10 s from the press's "received"
 *  to its answer, on the press's own numbered report: press-bound.ts). It decides only when a reading that has not come is given up: a reading that comes in the extra time passes the same two
 *  checks (both readings after the press, none between them that says the button didn't show), so a longer wait can only turn a "late" into a
 *  verdict: a cover that appears during it still spoils the press, and it never takes a press whose readings did not both say the button showed. The missed-press watch (sealed-miss.ts)
 *  counts to the page's `received` word, which comes at the press, so it doesn't move with this. */
export const FRESH_LIMIT_MS = 800;

/** How long after the press the second reading is taken (lane SV). A reading made right after a press can be computed before an
 *  embedder's cover drawn a few ms before it has reached this page: the cover's occlusion passes down through each document above
 *  the frame (the window's, the shell's, the part's), a frame and a process hop each, and a page that already had a frame ready reads
 *  the state from before it (GitHub run 44189476546: a cover 2 ms before the press read "uncovered" 2 ms after it and the answer was
 *  taken). So the press needs two readings: the first, as before, and a second taken at least this long after the press, with no
 *  "not showing" entry between them. Covered readings came 1 to 24 ms after the press on the runners; this is the bound: a cover
 *  whose occlusion takes longer than it to reach the page is still missed. */
export const FRESH_SETTLE_MS = 100;

/** The page's way of asking for it, for every sealed page: the pressed button observed afresh, whose first report (made after the
 *  press, never an older timer-driven one) says whether the button shows whole, uncovered and at its size; then, FRESH_SETTLE_MS after
 *  the press, observed afresh again. The press counts only if both say it shows and nothing between them said it didn't, so it
 *  takes only presses the single reading also took. One report goes to the app (the verdict, with the time since the press) before
 *  the answer does, and the app takes the answer only on it; no verdict within the limit counts as not checked. */
const FRESH_SCRIPT = `
  // Each TRUSTED press the page handles is numbered (one counter per page load, upward only; an untrusted event gets no number and so
  // answers nothing): the number and the load's id ride the press's "received", its fresh report and its answer, and the app takes the
  // answer only on the report that carries the same number (press-bound.ts).
  const loadId = (() => { let h = ""; try { const a = new Uint8Array(12); crypto.getRandomValues(a); for (const x of a) h += (x < 16 ? "0" : "") + x.toString(16); } catch (e) { h = ""; } while (h.length < 24) h += Math.floor(Math.random() * 16).toString(16); return h; })();
  let pressSeq = 0;
  // The kind is the trusted event's own: a click with no detail and no pointer type is a keyboard activation; anything else is a pointer press.
  const numberPress = (e) => (e.isTrusted === true ? { load: loadId, n: ++pressSeq, kind: (e.type === "click" && e.detail === 0 && e.pointerType === "") ? "key" : "pointer" } : undefined);
  const askFresh = (btn, press) => new Promise((resolve) => {
    const t0 = performance.now();
    let done = false;
    let o = null;
    let timer = 0;
    let settle = 0;
    // "first": waiting for the first reading; "between": until the second is asked, every entry must still say it shows; "second".
    let phase = "first";
    let spoiled = false;
    let from = t0;
    const shows = (e) => { const r = btn.getBoundingClientRect(); return e.intersectionRatio >= 1 && e.isVisible === true && r.width >= 24 && r.height >= 24; };
    const own = typeof freshWatch !== "undefined";
    const stop = () => { clearTimeout(timer); clearTimeout(settle); if (own) freshWatch = null; try { if (o !== null) o.disconnect(); } catch (e) { /* going */ } };
    const finish = (seen) => {
      if (done) return;
      done = true;
      stop();
      try { b.fresh?.(seen, Math.round(performance.now() - t0), press); } catch (e) { /* going */ }
      resolve(seen);
    };
    const onEntries = (entries) => {
      if (done) return;
      const after = entries.filter((x) => typeof x.time === "number" && x.time >= from);
      if (after.length === 0) return;
      if (phase === "between") { if (after.some((x) => !shows(x))) spoiled = true; return; }
      const seen = shows(after[after.length - 1]);
      if (phase === "first") {
        if (!seen || after.some((x) => !shows(x))) { finish(false); return; }
        phase = "between";
        settle = setTimeout(() => { if (done) return; phase = "second"; from = performance.now(); look(); }, Math.max(0, t0 + ${FRESH_SETTLE_MS} - performance.now()));
        return;
      }
      finish(seen && !spoiled);
    };
    // No reading within the limit: the page was too busy to read the button (a renderer starved, layers loading again around the
    // press), which is "not ready", never "covered": it resolves null, and the press is said as "late".
    timer = setTimeout(() => { if (done) return; done = true; stop(); try { b.fresh?.(false, Math.round(performance.now() - t0), press); } catch (e) { /* going */ } resolve(null); }, ${FRESH_LIMIT_MS});
    // Observed afresh, its first report is a new reading. The page's own observer reads the button where there is one (no second
    // observer watches the same button); otherwise one of its own.
    const look = () => {
      if (own) { io.unobserve(btn); io.observe(btn); return; }
      o.unobserve(btn); o.observe(btn);
    };
    if (own) freshWatch = onEntries;
    else o = new IntersectionObserver(onEntries, { threshold: [0, 1], trackVisibility: true, delay: 100 });
    look();
  });`;

/** The app's notice for a press this page never got (sealed-miss.ts): main saw a mouse-down over this page's button and no
 *  word from the page, so it asks the page to say "press again" on that button. It only shows words; it answers nothing and
 *  spends nothing (a page script calling it shows the same words on its own card, no more). */
const notReadyScript = (language?: string): string => `window.__mossNotReady = (option) => {
    const all = [...document.querySelectorAll(".seal-button")];
    const btn = all.find((x) => x instanceof HTMLElement && x.dataset.option === option) ?? all[0];
    if (!(btn instanceof HTMLElement)) return false;
    const st = document.querySelector(".state");
    btn.dataset.again = "yes"; btn.title = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, language))};
    if (st !== null) st.textContent = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, language))};
    setTimeout(() => { delete btn.dataset.again; btn.removeAttribute("title"); if (st !== null && st.textContent === ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, language))}) st.textContent = ""; }, 1800);
    return true;
  };`;

export const SEALED_PRESS_WORDS: readonly string[] = ["received", "untrusted", "answering", "not-visible", "opening", "settling", "no-pointer", "covered", "late"];

/** The card's own tokens as the page's custom properties: `card.*` alone (§5.5 "sealed frames take only these"), and
 *  only values of the kinds the catalog lets a card take. Anything else — tags, `/*` comments, `url(`/`var(`, values
 *  with `;`, `!important` — is dropped: a value goes in, no other CSS does (S1's fix). */
function tokenCss(tokens: Readonly<Record<string, TokenValue>> | undefined): string {
  if (tokens === undefined) return "";
  const lines: string[] = [];
  for (const [name, raw] of Object.entries(tokens)) {
    if (!name.startsWith("card.") || !/^card\.[a-z0-9.]*[a-z0-9]$/.test(name)) continue;
    if (typeof raw !== "string" || raw === "" || raw.length > 400) continue;
    const value = cssSafe(raw);
    if (value === undefined) continue;
    if (!readable(name, value)) continue;
    lines.push(`  --moss-${name.replaceAll(".", "-")}: ${value};`);
  }
  return lines.length === 0 ? "" : `:root {\n${lines.join("\n")}\n}\n`;
}

/** Sealed words stay readable whatever a token says: a text size under 11 px (or an absurd one) is dropped, and a text colour
 *  is accepted only in a syntax this reads in full: hex, `rgb()`/`rgba()`/`hsl()`/`hsla()` with every form of alpha parsed
 *  (a fourth argument or `/ a`, a number or a percentage), or a name from a short fixed list. `transparent`, `currentcolor`,
 *  `var()`, `auto`, `system` and anything else is refused, and so is a colour with less than half its alpha; the page's own
 *  default stands in. */
const TEXT_COLOURS = new Set(["card.text", "card.muted", "card.approve.text", "card.deny.text"]);
const NAMED_COLOURS = new Set(["black", "white", "gray", "grey", "silver", "red", "maroon", "orange", "yellow", "olive", "lime", "green", "aqua", "cyan", "teal", "blue", "navy", "fuchsia", "magenta", "purple", "brown", "pink", "gold", "darkgray", "darkgrey", "lightgray", "lightgrey", "dimgray", "dimgrey"]);

/** The alpha of a colour in a syntax this reads, 0 to 1; undefined for anything it doesn't read in full. */
export function colourAlpha(value: string): number | undefined {
  const v = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(v);
  if (hex !== null) {
    const h = hex[1]!;
    if (h.length === 3 || h.length === 6) return 1;
    if (h.length === 4) return parseInt(h[3]! + h[3]!, 16) / 255;
    if (h.length === 8) return parseInt(h.slice(6), 16) / 255;
    return undefined;
  }
  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(v);
  if (fn !== null) {
    const hsl = fn[1]!.toLowerCase().startsWith("hsl");
    const parts = fn[2]!.split(/[,/\s]+/).filter((x) => x !== "");
    if (parts.length !== 3 && parts.length !== 4) return undefined;
    const num = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (hsl && i === 0 ? !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|grad|rad|turn)?$/i.test(part) : !num.test(part)) return undefined;
    }
    if (parts.length === 3) return 1;
    const a = parts[3]!;
    const n = a.endsWith("%") ? Number(a.slice(0, -1)) / 100 : Number(a);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
  }
  return NAMED_COLOURS.has(v.toLowerCase()) ? 1 : undefined;
}

export function readable(name: string, value: string): boolean {
  if (name === "card.font.size") {
    const m = /^(\d*\.?\d+)(px|em|rem)$/i.exec(value.trim());
    if (m === null) return false;
    const px = Number(m[1]) * (m[2]!.toLowerCase() === "px" ? 1 : 16);
    return px >= 11 && px <= 40;
  }
  // A button never narrower than a word is wide: the cap takes a measure of 120 px to 1200 px, in px alone, so no value hides a label.
  if (name === "card.button.maxwidth") {
    const m = /^(\d*\.?\d+)px$/i.exec(value.trim());
    return m !== null && Number(m[1]) >= 120 && Number(m[1]) <= 1200;
  }
  if (TEXT_COLOURS.has(name)) {
    const a = colourAlpha(value);
    return a !== undefined && a >= 0.5;
  }
  return true;
}

const FONT_VALUE_ALLOWED = /^[a-z0-9"' ,_-]+$/i;

/** A token's value stays what the store said: one grammar's run (a colour, a measure, a simple name), escaped's only
 *  quotes out; anything whose shape is anything else (a `;`, a `-movement`, a `url(`, a `var(` — those are CSS that
 *  isn't the property's own) never lands. */
function cssSafe(text: string): string | undefined {
  if (text.includes(";") || text.includes("/*") || text.includes("!") || text.includes("$") || text.includes("`")) return undefined;
  if (/\burl\s*\(|\bvar\s*\(|\battr\s*\(|\bimage-|@|\\/i.test(text)) return undefined;
  if (/^(?:\.\d|\d+%?)(?:e-?\d+)?%?$|^\d*(?:\.\d+)?(?:px|em|rem|ch|sq|vh|vw|vmin|vmax|s|ms|deg|grad|rad|fr|turn)$/i.test(text.trim())) return text.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
  if (/^(?:rgba?|hsla?)\(\s*[-+0-9.,%\s/]+\)$/i.test(text)) return text;
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(text)) return text;
  if (FONT_VALUE_ALLOWED.test(text)) return text;
  return undefined;
}

/** The sealed text with every character that draws nothing, or a blank, or reorders the line shown as its escape (`U+2064`): the protocol's one
 *  rule, `sealedEscape` in `visible-text.ts`, the same for both apps and for every value on a card. `name`: the value is a human name a builder
 *  marked (a row's `name: true`), where a joiner between two visible non-ASCII characters is real and stays. */
export { sealedEscape };

/** A row's value, isolated for direction: a name that starts or ends in right-to-left letters reorders only inside its own value, never
 *  the label beside it or the punctuation after it. The text is already escaped (`sealedEscape`). */
function valueHtml(escaped: string): string {
  return `<bdi>${esc(escaped)}</bdi>`;
}

/** A text field's HTML: its lines in a block that scrolls inside the part's size, in the part's own typography. */
export function fieldPage(input: { language?: string; /** The card's kind: whose words its question is in. */ kind?: string; cardId: string; token: string; field: string; value: SealedValue; tokens?: Readonly<Record<string, TokenValue>> }): string {
  const drawn = readableValue(input.value), field = input.field, language = input.language, kind = input.kind;
  const body = drawn.type === "picture" ? pictureHtml(drawn) : ((value: SealedValue) => {
    const input = { value };
    if (input.value.type === "text") return `<p class="text">${esc(sealedEscape(cardField(field, input.value.text, kind, language)))}</p>`;
    if (input.value.type === "code") return `<pre class="code"><code>${esc(sealedEscape(input.value.code))}</code></pre>`;
    if (input.value.type === "list") return `<ul class="list">${input.value.items.map((i) => `<li>${esc(sealedEscape(cardField(field, i, kind, language)))}</li>`).join("")}</ul>`;
    return `<dl class="rows">${input.value.rows.map((r, _, all) => `<dt>${esc(sealedEscape(cardRow(r, all, language).label))}</dt><dd>${valueHtml(sealedEscape(cardRow(r, all, language).value, r.name === true))}</dd>`).join("")}</dl>`;
  })(drawn);
  return page(input, body, `seal-${input.field}`, true, SIZE_SCRIPT);
}

/** A picture a card carries, as a picture (its bytes are the card's own, checked to be base64 of a plain picture kind). */
function pictureHtml(p: { mime: string; data: string }): string {
  return `<img class="picture" alt="A picture on this card" style="max-width:100%;border-radius:8px" src="data:${esc(p.mime)};base64,${esc(p.data)}">`;
}

/** A field page tells its own frame how tall its words are (`postMessage`, numbers only), so the part's frame fits the
 *  words and nothing sealed is cut unseen; the document that placed the frame learns a size, never a word. */
const SIZE_SCRIPT = `(() => {
  const send = () => { try { parent.postMessage({ mossSealedSize: { height: Math.ceil(document.body.getBoundingClientRect().height) } }, "*"); } catch (e) { /* no parent */ } };
  addEventListener("DOMContentLoaded", () => { new ResizeObserver(send).observe(document.body); send(); });
  addEventListener("load", send);
})();`;

/** What the app says about a tool card in a line (`field:summary`) or a short preview (`field:preview`), composed from
 *  the card's own sealed fields (card-summary.ts) and drawn here, in the card's tokens, like any sealed field. */
export function summaryFieldPage(input: { language?: string; cardId: string; token: string; field: "summary" | "preview" | "always"; summary?: CardSummary; always?: string; tokens?: Readonly<Record<string, TokenValue>> }): string {
  const body = input.field === "always" ? alwaysHtml(input.always, input.language) : input.summary === undefined ? "" : input.field === "summary" ? `<p class="ask">${askHtml(input.summary, input.language)}</p>` : previewHtml(input.summary, input.language);
  return page(input, body, `seal-${input.field}`, true, SIZE_SCRIPT);
}

/** "Alpha wants to edit ~/Downloads/story.md": the file is the path the core resolved, drawn whole (never only a name),
 *  and when the model asked for it under another name that is said beside it. Every word escaped. */
export function askHtml(s: CardSummary, language?: string): string {
  const e = (t: string) => esc(sealedEscape(t));
  const translated = cardAsk(s, language, e);
  if (translated !== undefined) return translated;
  if (s.ask !== undefined) return `${e(s.ask)}${s.note !== undefined ? ` <span class="note also">${e(s.note)}</span>` : ""}`;
  const many = s.count !== undefined && s.count > 1;
  const target = s.target === undefined ? "" : many ? ` ${s.count} files, the first <b class="target">${e(s.target)}</b>` : ` <b class="target">${e(s.target)}</b>`;
  const omitted = s.askedOmitted ? " " + esc(cardWord(s.askedOmitted === 1 ? "(1 more character)" : "({count} more characters)", language).replace("{count}", String(s.askedOmitted))) : "";
  const asked = s.asked !== undefined ? ` <span class="note">(asked as ${e(s.asked)}${omitted})</span>` : "";
  return `<span class="by">${e(s.who)}</span> wants to ${e(s.verb)}${target}${asked}${s.note !== undefined ? ` <span class="note">${e(s.note)}</span>` : ""}`;
}

/** What "Always allow" would save, as the card's own line. */
export function alwaysHtml(always: string | undefined, language?: string): string {
  return always === undefined ? "" : `<p class="always">${esc(sealedEscape(cardSentence(always, language)))}</p>`;
}

/** A preview's block: a small diff with real line breaks, a command, the start of a file or a few rows. Where it leaves
 *  something out it says so, in its own line; the card's "show everything" holds the rest. */
export function previewHtml(s: CardSummary, language?: string): string {
  const p = s.preview;
  if (p === undefined) return "";
  const e = (t: string) => esc(sealedEscape(t));
  const more = (n: number, what: "removed line" | "added line" | "line" | "field") => (n > 0 ? `<p class="more">${cardWord(`… {n} more ${what}${n === 1 ? "" : "s"}`, language).replace("{n}", String(n))}</p>` : "");
  const shortened = s.shortened ? `<p class="more shortened">${esc(cardWord("Shortened here. Show everything to see all of it before you decide.", language))}</p>` : "";
  const block = ((): string => {
    switch (p.kind) {
      case "diff": {
        const lines = [
          ...p.removed.map((l) => `<div class="line del"><span class="sign">−</span><span class="text">${e(l)}</span></div>`),
          ...p.added.map((l) => `<div class="line add"><span class="sign">+</span><span class="text">${e(l)}</span></div>`),
        ].join("");
        const extra = more(p.hiddenRemoved, "removed line") + more(p.hiddenAdded, "added line");
        const edits = p.edits !== undefined && p.edits > 1 ? `<p class="more">${cardWord("The first of {n} changes. {more} more in everything below.", language).replace("{n}", String(p.edits)).replace("{more}", String(p.edits - 1))}</p>` : "";
        return `<div class="diff" role="group" aria-label="${esc(cardWord("The change", language))}">${lines || `<p class="more">${esc(cardWord("Nothing is replaced.", language))}</p>`}</div>${extra}${edits}`;
      }
      case "lines": {
        const label = p.label !== undefined ? `<p class="label-line">${e(p.label)}</p>` : "";
        const lines = p.lines.map((l) => `<div class="line"><span class="text">${e(l)}</span></div>`).join("");
        return `${label}<div class="${p.mono ? "codeblock" : "plainblock"}">${lines}</div>${more(p.hidden, "line")}`;
      }
      case "rows": {
        const rows = p.rows.map((r) => `<div class="row"><span class="k">${e(r.label)}</span><span class="v">${valueHtml(sealedEscape(r.value))}</span></div>`).join("");
        return `<div class="rowsblock">${rows}</div>${more(p.hidden, "field")}`;
      }
    }
  })();
  // The marker comes first: a preview that is cut says so before anything of it is read, so it can never be the part that
  // is clipped or scrolled away.
  return `${shortened}${block}`;
}

/** A button's page: the card's own label (its kind's option), with the glyph only as the core draws it, and the
 *  answer's proof path through the preload — never a script of the part's own. Its click counts only while the whole
 *  button shows, uncovered, at its own visible size (IOv2 in the page; S4's run of it keeps the count honest), and
 *  the answer passes the option (B1: plain JS, the button's own dataset). Nothing in production relaxes `isTrusted`
 *  or the open-delay: a trusted press from the real input path is the only way an answer leaves this page. */
export function buttonPage(input: { language?: string; cardId: string; token: string; option: string; label: string; kind: "approve" | "deny"; look?: "label" | "check" | "cross" | "open"; remember?: "always"; /** One of the card's other plain approves, beside its primary one: drawn quiet, so no two buttons look the same. */ secondary?: boolean; tokens?: Readonly<Record<string, TokenValue>> }): string {
  const glyph = input.look !== undefined && input.look !== "label" ? GLYPHS[input.look] : undefined;
  const body = `<button type="button" class="seal-button${glyph !== undefined ? " glyph" : ""}${input.remember === "always" || input.secondary === true ? " quiet" : ""}" data-option="${esc(input.option)}" data-kind="${esc(input.kind)}" aria-label="${esc(sealedEscape(cardWord(input.label, input.language)))}">${glyph ?? ""}
  <span class="label">${esc(sealedEscape(cardWord(input.label, input.language)))}</span>
</button>
<p class="state" data-state="waiting" role="status"></p>`;
  const script = `(() => {
  const b = window.mossSealed;
  if (b === undefined) return;
  ${notReadyScript(input.language)}
  let answering = false;
  // The whole button, uncovered (IOv2), since enough time to have been seen (S4).
  let visible = false;
  let visibleAt = 0;
  // The press's own readings (FRESH_SCRIPT): while a press is being read, every entry this observer delivers goes to it too; it
  // takes only entries computed AFTER the press (on the entry's own clock), never one queued before it.
  let freshWatch = null;
  const readOf = (e) => {
    const whole = e.intersectionRatio >= 1;
    const enough = e.target instanceof HTMLElement && e.target.getBoundingClientRect().width >= 24 && e.target.getBoundingClientRect().height >= 24;
    return whole === true && e.isVisible === true && enough === true;
  };
  const io = new IntersectionObserver((entries) => {
    const e = entries[entries.length - 1];
    if (e === undefined) return;
    const seen = readOf(e);
    // A test build's pin (never set in a real one) holds the PERIODIC verdict at "visible"; the press's own reading below is never pinned.
    if (!(${pinVisible.on} && visible)) {
      if (seen && !visible) visibleAt = Date.now();
      visible = seen;
      // Report visibility to the main process so it can disarm the fallback once all of a card's buttons show (S1).
      if (b !== undefined) b.visible?.(seen);
    }
    if (freshWatch !== null) freshWatch(entries);
  }, { threshold: [0, 0.25, 0.5, 0.75, 1], trackVisibility: true, delay: 200 });
  // A part that takes its card's frames away (a surface closing over it) leaves nothing showing: the
  // page says so as it goes, so the fallback's timer runs again.
  window.addEventListener("pagehide", () => { visible = false; try { b.visible?.(false); } catch (e) { /* going */ } });
  window.addEventListener("DOMContentLoaded", () => {
    const b2 = document.querySelector(".seal-button");
    if (b2 !== null) io.observe(b2);
  });
  // The button's own size, for a part that gives a labelled button the room it takes (numbers only).
  // A reading of no size is no reading (the page is laid out in a frame that starts at nothing, and a first look can find the
  // button without a box): it is said again when the button takes its size, so the frame is never left at nothing.
  const send = () => { const r = document.querySelector(".seal-button"); if (r === null) return; const q = r.getBoundingClientRect(); if (q.width <= 0 || q.height <= 0) return; try { parent.postMessage({ mossSealedSize: { width: Math.ceil(q.width), height: Math.ceil(q.height) } }, "*"); } catch (e) { /* no parent */ } };
  window.addEventListener("DOMContentLoaded", () => { const r = document.querySelector(".seal-button"); if (r !== null) new ResizeObserver(send).observe(r); send(); });
  window.addEventListener("load", send);
  // A click inside the button only, the renderer's own handed-over press (a page's own dispatch's isTrusted reads
  // false), after enough time visible and a beat after the page was shown. isTrusted and the 400 ms open-delay are
  // never relaxed: only a real input event from Chromium's own input path counts.
  let openedAt = Date.now();
  // The page's own "ready to answer" (body[data-ready]): what a press needs right now. A real press that arrives before
  // it is not lost in silence: the card says to press again (below).
  const isReady = () => !answering && visible && Date.now() - openedAt >= 400 && Date.now() - visibleAt >= 500;
  const mark = () => { if (document.body === null) return; document.body.dataset.ready = isReady() ? "yes" : "no"; };
  const markTimer = setInterval(mark, 100);
  window.addEventListener("pagehide", () => clearInterval(markTimer));
  // The window holding this page hid and showed again (the pill steps aside for the main window): a hidden
  // page's intersection callbacks don't run, so what it knew of itself is stale. It forgets being seen, tells the main
  // process, and on showing starts both waits over (the 400 ms open delay and the 500 ms visible) and looks again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      visible = false; visibleAt = 0;
      try { b.visible?.(false); } catch (e) { /* going */ }
      mark();
    } else {
      openedAt = Date.now(); visible = false; visibleAt = 0;
      const btn = document.querySelector(".seal-button");
      if (btn !== null) { io.unobserve(btn); io.observe(btn); }
      mark();
    }
  });
  mark();
  // Each press is told to the app by one word (never a text), so a press that did nothing leaves a line in its log: why.
  const say = (w, press) => { try { b.pressed?.(w, press); } catch (e) { /* going */ } };${FRESH_SCRIPT}
  window.addEventListener("pointerdown", (e) => {
    if (answering) { say("answering"); return; }
    if (!e.isTrusted) { say("untrusted"); return; }
    const press = numberPress(e);
    const closest = e.target instanceof Element ? e.target.closest(".seal-button") : null;
    if (closest === null) return;
    if (!isReady()) {
      say(!visible ? "not-visible" : Date.now() - openedAt < 400 ? "opening" : "settling");
      // Said without moving anything: the button pulses (a ring, no layout), its title says it, and the status line (which
      // keeps its room, hidden or not) reads it where there is one.
      const hint = document.querySelector(".state");
      closest.dataset.again = "yes"; closest.title = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
      if (hint !== null) hint.textContent = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
      setTimeout(() => { delete closest.dataset.again; closest.removeAttribute("title"); if (hint !== null && hint.textContent === ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))}) hint.textContent = ""; }, 1800);
      return;
    }
    const option = closest ? closest.dataset.option : null;
    if (typeof option !== "string" || option === "") return;
    say("received", press);
    answering = true;
    const state = document.querySelector(".state");
    // Nothing on the page changes before the fresh reading (a status line growing could move the button, and a button that moved is not
    // read as showing): the "…" and the answering mark come after it.
    // A refused answer says so on the card and the button answers again: never a "…" that stays.
    const refused = (r) => { answering = false; document.body.dataset.answered = "no"; delete document.body.dataset.answering; const said = r !== null && typeof r === "object" && typeof r.covered === "string" ? (${JSON.stringify(overWords(input.language))}[r.covered] ?? ${JSON.stringify(WINDOW_OVER_TEXTS.ours)}) : r !== null && typeof r === "object" && r.again === true ? ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))} : r !== null && typeof r === "object" && r.key === "changed" ? ${JSON.stringify(cardWord(KEY_CHANGED_TEXT, input.language))} : r !== null && typeof r === "object" && r.key === "fault" ? ${JSON.stringify(cardWord(KEY_FAULT_TEXT, input.language))} : ${JSON.stringify(cardWord(REFUSED_TEXT, input.language))}; if (state !== null) state.textContent = said; closest.title = said; };
    // The press counts only if the report that follows it says the button shows uncovered: asked for now, not read from the last one.
    askFresh(closest, press).then((ok) => {
      if (!ok) {
        say(ok === null ? "late" : "covered");
        answering = false;
        closest.dataset.again = "yes"; closest.title = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
        if (state !== null) state.textContent = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
        setTimeout(() => { delete closest.dataset.again; closest.removeAttribute("title"); if (state !== null && state.textContent === ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))}) state.textContent = ""; }, 1800);
        return null;
      }
      if (state !== null) state.textContent = "…";
      document.body.dataset.answering = "yes";
      return b.answer(option, undefined, press).then((r) => {
        if (r !== null && typeof r === "object" && r.accepted === true) { document.body.dataset.answered = "yes"; delete document.body.dataset.answering; answering = false; if (state !== null) state.textContent = ""; }
        else refused(r);
      });
    }).catch(() => refused(null));
  }, { capture: true });
})();`;
  return page({ ...input, tokens: input.tokens }, body, input.kind === "approve" ? "seal-approve" : "seal-deny", true, script);
}

/** Whether a card's words name `who`, as a word of its own. */
const saysName = (words: string, who: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}._/-])${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])`, "iu").test(words);

/** The app's own fallback card (§5.5): the whole card in one page of the app's own, so a card the parts never placed
 *  stands before the user in 2 seconds or none. A tool call says in one line who wants to do what to what, a short
 *  preview of the change, and its buttons; the whole of what the card holds (every sealed field, verbatim) is one
 *  press away under "Show everything this approves", and a preview that leaves anything out says so. Any other card
 *  shows its fields in the core's own order. The buttons' answers ride the same frame channel as a part's
 *  (`moss:sealed-answer`), minted per option with the `own` element, and their own gates ride this page's checks
 *  (S3's fix: a beat after shown, a trusted press in the button, and about the same visible-and-uncovered run). */
export function ownCardPage(input: {
  language?: string;
  /** The card's kind: whose words its question is in. */
  kind?: string;
  cardId: string; token: string; origin: string; issuedAt: number; expiresAt: number | null;
  fields: Readonly<Record<string, unknown>>;
  tokens?: Readonly<Record<string, TokenValue>>;
  options: readonly { id: string; kind: "approve" | "deny"; label: unknown; remember?: "always"; more?: true }[];
  /** A card that asks whether an app may be used (`accessCardOf`), and the app's own icon where the system gave one: a small card of its own. */
  access?: AccessCardSaid;
  /** The environment such a card asks the password of, on one with a field for it. */
  unlock?: UnlockField;
  icon?: string;
  who?: { bot?: string; pluginId?: string };
  /** What the app says of a tool call in a line and a preview (card-summary.ts); absent for any other card. */
  summary?: CardSummary;
  /** The one sentence for what an "always" would store (card-summary.ts `ruleSentence`), from the card's `rule` rows. */
  always?: string;
  computer?: string | null;
  /** The card's checkboxes (a plugin OK's, a group card's), as the core sent them: drawn here and nowhere else, one line each, the ticks the
   *  engine set, the person free to change them. The answer carries exactly the ticked ids. A card whose boxes can't be drawn whole
   *  (two that read the same, a repeated id, a box with no name) offers no Approve. */
  children?: readonly { id: string; label: unknown; checked: boolean }[];
  /** The card in the engine's own words: its sentence and each field's heading. */
  say?: CardSay;
  /** A plugin's OK card or update card: the page offers a Review (the owner's ruling, 2026-11-13), advice the app
   *  fetches for this page alone and shows as text; it never answers the card. */
  reviewable?: boolean;
  /** The no-internet card: what it says (`what`) is one plain sentence under its title, with no label and nothing behind a control. */
  sentence?: boolean;
  /** A card MOSS can't answer from here (the engine's card about MOSS's own new key: answer-key.ts `isOwnKeyCard`): no button is
   *  offered, and this one line says where it can be answered, before any press. */
  notHere?: string;
  /** Where the page stands: in the message box, which has become the card, or behind the bell under a line that has its title. It has no ground of
   *  its own there, says how high it is, and keeps everything but what is asked and what it is done to behind "Details". Left out: the page of its own. */
  stands?: "box" | "bell";
  /** What every answer that says yes is filled with (card-colours.ts); left out, the page's own look (the comparison of a new device). */
  answers?: AnswerColours;
}): string {
  // The fields in the core's own order (§5.5), read at once.
  const fields = [...CARD_FIELD_ORDER.filter((name) => input.fields[name] !== undefined), ...cardFieldNames(input.fields).filter((name) => !(CARD_FIELD_ORDER as readonly string[]).includes(name))];
  // A field this build has no name for is shown at once, under the engine's heading or its own name as words, never only behind the control.
  const unknown = fields.filter((name) => !(CARD_FIELD_NAMES as readonly string[]).includes(name));
  // Each value as something to draw, whatever its shape (`readableValue`); a picture stays one all the way to `bit`.
  const at = (name: string): SealedValue => readableValue(input.fields[name]) as SealedValue;
  const headingOf = (name: string, value: SealedValue): string => (input.say !== undefined ? fieldLabel(name, input.say.labels)
    : name === "detail" && value.type !== "code" ? DETAIL_ROWS_TITLE : FIELD_TITLES[name] ?? fieldLabel(name));
  const bit = (name: string, raw: SealedValue, extra = ""): string => {
    const drawn = readableValue(raw);
    if (drawn.type === "picture") return `<section class="field${extra}" data-name="${esc(name)}"><h3 class="fname">${esc(sealedEscape(cardWord(headingOf(name, raw), input.language)))}</h3>${pictureHtml(drawn)}</section>`;
    const value: SealedValue = drawn;
    const sealedNow = (text: string): string => sealedEscape(text);
    const body = value.type === "text"
      ? `<p class="text">${esc(sealedNow(cardField(name, value.text, input.kind, input.language)))}</p>`
      : value.type === "code"
        ? `<pre class="code"><code>${esc(sealedNow(name === "host" ? cardLeaves(value.code, input.language) : value.code))}</code></pre>`
        : value.type === "list"
          ? `<ul class="list">${value.items.map((i) => `<li>${esc(sealedNow(input.kind === "plugin-ok" ? cardSentence(i, input.language) : cardField(name, i, input.kind, input.language)))}</li>`).join("")}</ul>`
          : `<dl class="rows">${value.rows.map((r, _, all) => `<dt>${esc(sealedNow(cardRow(r, all, input.language).label))}</dt><dd>${valueHtml(sealedEscape(cardRow(r, all, input.language).value, r.name === true))}</dd>`).join("")}</dl>`;
    return `<section class="field${extra}" data-name="${esc(name)}"><h3 class="fname">${esc(sealedEscape(cardWord(headingOf(name, value), input.language)))}</h3>${body}</section>`;
  };
  const bits = fields.map((name) => bit(name, at(name))).join("\n");
  // Deny first, then an "always" approve, then the plain approve last, where the eye ends.
  const kids = drawChildren(input.children);
  // A card whose boxes can't be drawn whole is never approved from here: its Deny stays (a no grants nothing).
  const offered = kids.drawn ? input.options : input.options.filter((o) => o.kind === "deny");
  // With more than one plain approve, the protocol's one order (`orderCardOptions`: the primary, the narrow answer, last); else deny, an "always", the plain one.
  const several = offered.filter((o) => o.kind === "approve" && o.remember !== "always").length > 1;
  const ordered = input.stands !== undefined ? [...offered.filter((o) => o.kind !== "deny"), ...offered.filter((o) => o.kind === "deny")] : several ? orderCardOptions(offered) : [
    ...offered.filter((o) => o.kind === "deny"),
    // An answer of a kind this build doesn't know keeps its own label and answers with its own id.
    ...offered.filter((o) => o.kind !== "deny" && o.kind !== "approve"),
    ...offered.filter((o) => o.kind === "approve" && o.remember === "always"),
    ...offered.filter((o) => o.kind === "approve" && o.remember !== "always"),
  ];
  // The pairing controls are plain text directly inside the hit target.
  const pair = pairCardOf(input.fields);
  const label = (value: string) => pair ? value : `<span class="label">${value}</span>`;
  const buttons = ordered.map((o) => `<button type="button" class="seal-button"${several && isSecondaryApprove(offered, o.id) ? ' data-secondary="yes"' : ""} data-option="${esc(o.id)}" data-kind="${esc(o.kind)}"${o.remember === "always" ? ` data-remember="always"${input.always !== undefined ? ` title="${esc(sealedEscape(input.always))}"` : ""}` : ""}>${label(esc(sealedEscape(cardWord(labelOf(o.label), input.language))))}</button>`).join("\n");
  // Whose asking it is (a plugin's id, a bot's name), where the card says neither in any other place: a row of its details. What it says already isn't said again.
  const source = input.fields.source as { type: "text"; text: string } | undefined;
  const who = typeof source?.text === "string" ? input.who?.bot ?? input.who?.pluginId : undefined;
  const asker = who === undefined || saysName(JSON.stringify([input.fields, input.say ?? null]).replace(/\\[nrt]/g, " "), who) ? ""
    : `<section class="field" data-name="who"><h3 class="fname">${esc(cardWord(input.who?.bot !== undefined ? "Bot" : "Id", input.language))}</h3><p>${esc(sealedEscape(who))}</p></section>\n`;
  const titleField = input.fields.title === undefined ? undefined : at("title");
  const title = titleField?.type === "text" ? titleField.text : undefined;
  const said = input.sentence === true ? textOfField(input.fields.what) : undefined;
  const sub = (input.summary?.ask !== undefined ? [] : [title === undefined ? undefined : cardWord(title, input.language), input.computer ?? undefined]).filter((t): t is string => typeof t === "string" && t !== "").map((t) => esc(sealedEscape(t))).join(" · ");
  // In the message box and behind the bell: the short question, then the one sentence in the messages' own size.
  const say = input.say;
  const question = cardQuestion({ ...(say !== undefined ? { say } : {}), fields: input.fields });
  const questionWords = say?.title !== undefined ? cardSentence(question, input.language) : cardField("title", question, input.kind, input.language);
  const sentence = say?.line !== undefined ? esc(sealedEscape(cardSentence(say.line, input.language, say.words !== undefined))) : input.summary !== undefined ? askHtml(input.summary, input.language)
    : say?.ask !== undefined && say.ask !== question ? esc(sealedEscape(cardSentence(say.ask, input.language))) : said !== undefined ? esc(sealedEscape(cardSentence(said, input.language))) : undefined;
  const head = input.stands !== undefined
    ? `${input.stands === "box" ? `<h1 class="ask">${esc(sealedEscape(questionWords))}</h1>` : ""}${sentence !== undefined && sentence !== esc(sealedEscape(questionWords)) ? `<p class="line-said">${sentence}</p>` : ""}`
    : input.summary !== undefined
    ? `<p class="ask">${askHtml(input.summary, input.language)}</p>${sub === "" ? "" : `<p class="sub">${sub}</p>`}`
    : `<p class="ask">${title !== undefined ? esc(sealedEscape(cardField("title", title, input.kind, input.language))) : esc(sealedEscape(cardSentence(input.say?.ask ?? "A request", input.language)))}</p>${said !== undefined ? `<p class="sub">${esc(sealedEscape(cardSentence(said, input.language)))}</p>` : ""}${input.computer ? `<p class="sub">${esc(sealedEscape(input.computer))}</p>` : ""}`;
  // A summarised card keeps its fields behind one control. Any other card shows its title, the ONE thing it asks about
  // (`mainFieldNames`: the files, the link, the command, what it asks) and its buttons; every other field sits behind the
  // same control, and a main item that was cut for the first look is there whole. Its title and place are already in the
  // head, so a card with nothing else has no control.
  const present = new Set<string>(fields);
  if (said !== undefined) present.delete("what");
  const mains = say?.acts !== undefined && input.stands !== undefined ? say.acts.filter((name) => present.has(name)) : input.summary !== undefined ? [] : [...mainFieldNames((name) => present.has(name)), ...unknown];
  // A command, a file or folder says what it is; any other open field keeps its heading (a `command` may be a model, or a bot's instructions).
  const saysItself = (name: string): boolean => (name === "command" || name === "paths") && ["Command", "Files", "Folder", "File"].includes(headingOf(name, at(name)));
  // Keep the source in sight when the engine names it as part of the decision.
  if (input.say?.acts?.includes("source") && present.has("source") && !mains.includes("source")) mains.unshift("source");
  const views = new Map(mains.map((name) => [name, unknown.includes(name) ? { value: at(name), cut: false } : mainView(name, at(name))] as const));
  const anyCut = [...views.values()].some((v) => v.cut);
  const behind = fields.filter((name) => !views.has(name) || views.get(name)!.cut);
  // The title and the place the head already says whole are not a reason for a control of their own.
  const saidInHead = (name: string): boolean => (name === "title" && titleField?.type === "text") || (name === "what" && said !== undefined) || (name === "computer" && input.computer != null && textOfField(input.fields.computer) === input.computer);
  const worthOpening = behind.some((name) => !saidInHead(name) || views.has(name));
  const shortenedNote = anyCut && input.stands === undefined ? `<p class="more shortened">${esc(cardWord("Shortened here. Show everything to see all of it before you decide.", input.language))}</p>` : "";
  const main = mains.length === 0 ? "" : `${shortenedNote}<div class="mainitem">${mains.map((name) => bit(name, views.get(name)!.value, ` main${input.stands !== undefined && saysItself(name) ? " bare" : ""}`)).join("\n")}</div>`;
  // Something cut short has to be read before the card is allowed: its details stand open from the start.
  const cutNow = anyCut || (input.summary?.shortened === true && say?.acts === undefined);
  const always = input.say?.always ?? input.always;
  const rest = input.stands === undefined ? [] : behind.filter((name) => !(name === "title" && (title === question || title === say?.ask || say?.line === undefined)) && !(name === "what" && say?.line === undefined && said !== undefined));
  const all = input.stands !== undefined
    ? rest.length === 0 && always === undefined && say?.words === undefined && asker === "" ? "" : `<details class="all"${cutNow ? " open" : ""}><summary>${esc(cardWord(DETAILS_TEXT, input.language))}</summary><div class="all-of-it">
${rest.map((name) => bit(name, at(name))).join("\n")}
${asker}${say?.words !== undefined ? `<p class="always">${esc(sealedEscape(say.words))}</p>` : ""}${alwaysHtml(always, input.language)}</div></details>`
    : input.summary !== undefined
    ? `<details class="all"><summary>${esc(cardWord("Show everything this approves", input.language))}</summary>\n${bits}\n${asker}</details>`
    : !worthOpening && asker === "" ? "" : `<details class="all"><summary>${esc(cardWord("Show everything this approves", input.language))}</summary>\n${behind.map((name) => bit(name, at(name))).join("\n")}\n${asker}</details>`;
  const preview = input.summary !== undefined && !(input.stands !== undefined && say?.acts !== undefined) ? previewHtml(input.summary, input.language) : main;
  // A device's add card (the engine's own sentence and rows, `pairCardOf`): the four words large and numbered, one to a line, with the other
  // device's name and kind in view; nothing behind a control. Any other card keeps the page above.
  const pairHtml = pair === undefined ? undefined : `<style>${PAIR_WORDS_CSS}</style>\n${pairWordsHtml({ words: pair.words, device: pair.device, escape: sealedEscape, esc, word: (t) => cardWord(t, input.language) })}`;
  const review = input.reviewable === true
    ? `<section class="review" data-review="idle"><div class="review-row"><button type="button" class="review-button">${esc(cardWord(REVIEW_BUTTON_TEXT, input.language))}</button><span class="review-note">${esc(cardWord(REVIEW_NOTE_TEXT, input.language))}</span></div><h3 class="review-head" hidden>${esc(cardWord(REVIEW_HEAD_TEXT, input.language))}</h3><pre class="review-report" role="status" aria-live="polite"></pre></section>`
    : "";
  // In the message box and behind the bell the words scroll and the answers stay.
  const pinned = input.stands !== undefined && pair === undefined;
  const where = input.stands === undefined ? "seal-own" : `seal-own stands-${input.stands}`;
  const look = `${input.stands !== undefined ? `<style>${STANDS_CSS}${input.stands === "bell" ? ".access-ask { display: none }" : ""}</style>` : ""}${input.answers !== undefined && pair === undefined ? `<style>${answersCss(input.answers)}</style>` : ""}`;
  const script = `(() => {
  const b = window.mossSealed;
  if (b === undefined) return;
  ${notReadyScript(input.language)}
  // About a second after the page is shown (showInactive): the 1 s wait restarts when the window is shown or moved,
  // never on mouse movement, and the pointer must have entered the window after it showed, so a timed "click here"
  // prompt can't land on Approve (S3, check 3). The page is placed before it is shown, so shown is load time here.
  // It restarts too when the card's own layout moves (its "show everything" opened or closed, the window resized), so
  // a button never lands under the pointer a moment after the page moved it there.
  let openedAt = Date.now();
  let pointerEntered = false;
  const moved = () => { openedAt = Date.now(); };
  document.addEventListener("toggle", moved, true);
  window.addEventListener("resize", moved);
  document.addEventListener("pointerover", () => { pointerEntered = true; }, { passive: true });
  document.addEventListener("mouseover", () => { pointerEntered = true; }, { passive: true });
  // The page's own height, for the window that holds it (numbers only). A reading made while the frame has no width is no reading (the frame
  // starts at nothing and every word wraps: it read 3082 px, and a frame only grows, so it stayed that tall): nothing is said until the frame has
  // a width, and it is said when it does (the observer fires as the body takes its width).
  let sized = false;
  const size = () => { try { if (window.innerWidth < 120) return; b.size?.(Math.ceil(${pinned ? `whole()` : input.stands !== undefined ? `document.querySelector(".own").getBoundingClientRect().height` : `document.documentElement.scrollHeight`})); sized = true; } catch (e) { /* no window to tell */ } };
${pinned ? PINNED_SCRIPT : ""}  addEventListener("DOMContentLoaded", () => { ${pinned ? `const o = new ResizeObserver(size); for (const part of document.querySelectorAll(".own-all, .own-foot, .own:not(:has(> .own-read))")) o.observe(part);` : `new ResizeObserver(size).observe(${input.stands !== undefined ? `document.querySelector(".own")` : `document.body`});`} size(); });
  addEventListener("load", size);
  // The page's own "ready to answer" (body[data-ready]); a real press before it says to press again, never nothing.
  const isReady = () => pointerEntered && Date.now() - openedAt >= 1000;
  const mark = () => { if (document.body === null) return; document.body.dataset.ready = isReady() ? "yes" : "no"; };
  // The first height doesn't wait for the page to be drawn (the observer does): on a busy environment the frame stood at the height it starts at
  // for most of a second, then grew under the pointer, and a click meant for a box landed on the line that had moved there.
  setInterval(() => { mark(); if (!sized && document.readyState !== "loading") size(); }, 100);
  // Hidden and shown again: the pointer must come in again and a second pass, as on a fresh page.
  document.addEventListener("visibilitychange", () => { openedAt = Date.now(); pointerEntered = false; mark(); });
  mark();
  // A cross-process frame asks its parent to track occlusion asynchronously.
  // Keep that request alive from layout, including between presses. This passive
  // observer cannot approve a press: askFresh still makes its own observer and
  // requires both new readings. The marker is for the renderer check only.
  addEventListener("DOMContentLoaded", () => {
    const tracking = new IntersectionObserver(entries => {
      for (const entry of entries) entry.target.dataset.uncovered =
        entry.isVisible === true && entry.intersectionRatio >= 1 ? "yes" : "no";
    }, { threshold: [0, 1], trackVisibility: true, delay: 100 });
    document.querySelectorAll(".own .seal-button").forEach(button => tracking.observe(button));
  });
  // The card's boxes. A cut list (more than a few) stays closed until it is opened, and Approve counts only once its end has been seen
  // on screen (an observer on every box, root the window: a box clipped by the list's own scroll box is not seen). The ticks sent are
  // the ones on screen at the press. Until the boxes are wired, nothing is read.
  let kids = null;
  let read = false;
  const lockKids = (on) => { if (kids !== null) for (const i of kids.querySelectorAll("input")) i.disabled = on; };
  const ticks = () => kids === null ? undefined : [...kids.querySelectorAll("input[data-id]")].filter((i) => i.checked).map((i) => i.dataset.id);
  const wireKids = () => {
    kids = document.querySelector(".kids:not(.kids-bad)");
    // What the person ticks is kept while the card waits: the page is drawn anew each time the window takes the card back.
    kids?.addEventListener("change", (e) => { if (e.isTrusted) b.ticked?.(ticks()); });
    const bad = document.querySelector(".kids-bad");
    if (kids === null) { read = bad === null; return; }
    const list = kids.querySelector(".kids-list");
    const open = kids.querySelector(".kids-open");
    if (kids.dataset.cut !== "yes" || list === null || open === null) { read = kids.dataset.cut !== "yes"; return; }
    const markRead = () => { read = true; kids.dataset.read = "yes"; };
    open.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      list.hidden = false; open.hidden = true; moved();
      const items = [...list.children];
      if (items.length === 0) return;
      // Read means EVERY box has been on screen, whole: one entry per box into a set of the ones seen; the list is read when the set is complete.
      const seen = new Set();
      const note = (el) => { seen.add(el); if (seen.size >= items.length) markRead(); };
      if (typeof IntersectionObserver === "function") {
        const io = new IntersectionObserver((es) => { for (const en of es) if (en.isIntersecting && en.intersectionRatio >= 0.99) { note(en.target); io.unobserve(en.target); } }, { threshold: [0.99, 1] });
        for (const it of items) io.observe(it);
      } else {
        const scan = () => { const lr = list.getBoundingClientRect(); for (const it of items) { const r = it.getBoundingClientRect(); if (r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1) note(it); } };
        list.addEventListener("scroll", scan); scan();
      }
    });
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", wireKids); else wireKids();
  const say = (w, press) => { try { b.pressed?.(w, press); } catch (e) { /* going */ } };${FRESH_SCRIPT}${UNLOCK_ENTRY_SCRIPT}
  document.addEventListener("click", (e) => {
    if (!e.isTrusted) { say("untrusted"); return; }
    const press = numberPress(e);
    const b2 = e.target !== null && e.target instanceof Element ? e.target.closest(".seal-button") : null;
    if (b2 === null) return;
    if (b2.dataset.kind === "approve" && !read) {
      // A list that was cut is opened and read to its end first: what is approved is what was on screen.
      say("opening");
      const hint = document.querySelector(".state");
      if (hint !== null) { hint.textContent = ${JSON.stringify(cardWord(CHILDREN_UNREAD_TEXT, input.language))}; setTimeout(() => { if (hint.textContent === ${JSON.stringify(cardWord(CHILDREN_UNREAD_TEXT, input.language))}) hint.textContent = ""; }, 4000); }
      return;
    }
    if (!isReady()) {
      say(!pointerEntered ? "no-pointer" : "opening");
      // Said without moving anything: the button pulses (a ring, no layout), its title says it, and the status line (which
      // keeps its room, hidden or not) reads it where there is one.
      const hint = document.querySelector(".state");
      b2.dataset.again = "yes"; b2.title = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
      if (hint !== null) hint.textContent = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
      setTimeout(() => { delete b2.dataset.again; b2.removeAttribute("title"); if (hint !== null && hint.textContent === ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))}) hint.textContent = ""; }, 1800);
      return;
    }
    e.preventDefault();
    const given = b2.dataset.kind === "approve" ? unlockGiven(b2.dataset.option) : null;
    if (given === undefined) return;
    say("received", press);
    // Exactly the boxes ticked on screen at the press go with an approve; a deny carries none.
    const picked = b2.dataset.kind === "approve" ? ticks() : undefined;
    lockKids(true);
    const state = document.querySelector(".state");
    if (state !== null) state.textContent = "…";
    // A refused answer says so on the card, and its buttons answer again.
    const refused = (r) => { lockKids(false); document.body.dataset.answered = "no"; if (state !== null) state.textContent = typeof r?.say === "string" ? r.say : r !== null && typeof r === "object" && typeof r.covered === "string" ? (${JSON.stringify(overWords(input.language))}[r.covered] ?? ${JSON.stringify(WINDOW_OVER_TEXTS.ours)}) : r !== null && typeof r === "object" && r.again === true ? ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))} : r !== null && typeof r === "object" && r.key === "changed" ? ${JSON.stringify(cardWord(KEY_CHANGED_TEXT, input.language))} : r !== null && typeof r === "object" && r.key === "fault" ? ${JSON.stringify(cardWord(KEY_FAULT_TEXT, input.language))} : ${JSON.stringify(cardWord(REFUSED_TEXT, input.language))}; };
    // The same rule as a part's button: the press counts only if the report that follows it says the button shows uncovered.
    void askFresh(b2, press).then((ok) => {
      if (!ok) {
        lockKids(false);
        say(ok === null ? "late" : "covered");
        b2.dataset.again = "yes"; b2.title = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
        if (state !== null) state.textContent = ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))};
        setTimeout(() => { delete b2.dataset.again; b2.removeAttribute("title"); if (state !== null && state.textContent === ${JSON.stringify(cardWord(PRESS_AGAIN_TEXT, input.language))}) state.textContent = ""; }, 1800);
        return null;
      }
      const answered = b.answer(b2.dataset.option, picked, press, given ?? undefined);
      unlockEmpty();
      return answered.then((r) => {
        unlockOver(r?.accepted === true);
        if (r !== null && typeof r === "object" && r.accepted === true) { document.body.dataset.answered = "yes"; if (state !== null) state.textContent = ""; }
        else refused(r);
      });
    }).catch(() => refused(null));
  }, { capture: true });
  // The Review: the app's own fetch for this page; its report goes in as text, never markup, and it never answers.
  // The script sits in the head and runs before the body is parsed: the Review looks for its elements once it is.
  const wireReview = () => {
  const section = document.querySelector(".review");
  const reviewButton = document.querySelector(".review-button");
  const report = document.querySelector(".review-report");
  const reportHead = document.querySelector(".review-head");
  const note = document.querySelector(".review-note");
  if (section !== null && reviewButton !== null && report !== null && typeof b.review === "function") {
    // Where the files go, by the model's name, before the click (a peek starts nothing).
    const named = (r) => { if (note !== null && r !== null && typeof r === "object" && typeof r.model === "string") note.textContent = ${JSON.stringify(cardWord(REVIEW_NOTE_MODEL_TEXT, input.language))}.replace("{model}", r.model); };
    const show = (r) => {
      const st = r !== null && typeof r === "object" && typeof r.state === "string" ? r.state : "failed";
      section.dataset.review = st;
      named(r);
      if (reportHead !== null) reportHead.hidden = st !== "done";
      if (st === "running") report.textContent = ${JSON.stringify(cardWord(REVIEW_RUNNING_TEXT, input.language))};
      else if (st === "done") report.textContent = typeof r.report === "string" ? r.report : "";
      else if (st === "idle") report.textContent = "";
      else report.textContent = typeof r.why === "string" ? r.why : ${JSON.stringify(cardWord(REVIEW_FAILED_TEXT, input.language))};
      reviewButton.disabled = st === "running" || st === "done" || st === "unavailable" || st === "changed";
      if (st === "running") setTimeout(() => { void b.review().then(show, () => show(null)); }, 1500);
    };
    // The window binds this page's channel just after it loads, so a peek that comes first is refused: it asks again a few times.
    const peek = (n) => { void b.review(true).then(show, () => { if (n < 6) setTimeout(() => peek(n + 1), 400); }); };
    peek(0);
    reviewButton.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      reviewButton.disabled = true;
      report.textContent = ${JSON.stringify(cardWord(REVIEW_RUNNING_TEXT, input.language))};
      void b.review().then(show, () => show(null));
    });
  }
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", wireReview); else wireReview();
})();`;
  // Whether an app may be used: its icon, the question, a line where there is something to know, "Always allow", and the other answers behind
  // "More options" (another answer in view is outlined; a closed `details`: opening it starts the page's wait over, as "show everything" does).
  if (input.access !== undefined && input.notHere === undefined) {
    const entry = input.unlock === undefined ? "" : unlockEntryHtml(input.unlock, { escape: sealedEscape, esc, word: (t) => cardWord(t, input.language) });
    const button = (o: (typeof input.options)[number], quiet: boolean): string => `<button type="${entry !== "" && o.kind === "approve" ? "submit" : "button"}" class="seal-button"${asks && !ofMac(o.id) ? ' data-own="yes"' : quiet && o.kind === "approve" ? ' data-secondary="yes"' : ""} data-option="${esc(o.id)}" data-kind="${esc(o.kind)}">${`<span class="label">${esc(sealedEscape(ofMac(o.id) ? labelOf(o.label) : cardWord(labelOf(o.label), input.language)))}</span>`}</button>`;
    // A question of macOS: its buttons keep macOS's own words, and none of them is drawn as the one to press. MOSS's own answers are both quiet, so none is taken for one of macOS's.
    const asks = input.access.mark === "question", ofMac = (id: string): boolean => asks && QUESTION_BUTTON_ID.test(id);
    // (macOS's words can be long: where the window is low they scroll over the answers, as any card's do.)
    const read = asks && pinned;
    const { shown, more } = splitOptions(offered), behind = accessBehindHtml(input.access, { escape: sealedEscape, esc, word: (t) => cardWord(t, input.language) });
    return page({ cardId: input.cardId, token: input.token, tokens: input.tokens }, `<style>${ACCESS_CARD_CSS}${entry === "" ? "" : UNLOCK_ENTRY_CSS}</style>${look}
<main class="own own-access">
${read ? '<div class="own-read"><div class="own-all">' : ""}<header class="own-head">${accessCardHtml(input.access, { escape: sealedEscape, esc, word: (t) => cardSentence(t, input.language), ...(input.icon !== undefined ? { icon: input.icon } : {}) })}</header>${read ? "</div></div>" : ""}
${entry === "" ? "" : "<form>"}<div class="own-foot">${entry}<div class="access-answers">${more.length === 0 && behind === "" ? "" : `<details class="access-more"><summary>${esc(cardWord(more.length === 0 ? DETAILS_TEXT : MORE_OPTIONS_TEXT, input.language))}</summary><div class="access-rest">${behind}${more.map((o) => button(o, true)).join("\n")}</div></details>`}<div class="access-shown">${accessShownHtml(shown, asks, (o) => button(o, asks || o !== shown[0]))}</div></div>
<p class="state" data-state="waiting" role="status"></p></div>${entry === "" ? "" : "</form>"}
</main>`, where, true, script);
  }
  return page({ cardId: input.cardId, token: input.token, tokens: input.tokens }, `${look}<main class="own">
${pinned ? '<div class="own-read"><div class="own-all">' : ""}<header class="own-head">${pair === undefined && input.stands === undefined ? SHIELD : ""}<div class="own-words">${head}</div></header>
${pairHtml ?? `${preview}\n${all}`}
${kidsHtml(kids, input.language)}
${review}
${pinned ? "</div></div>" : ""}${input.notHere !== undefined ? `<div class="own-foot" data-not-here="yes"><p class="state not-here" data-state="not-here" role="status">${esc(input.notHere).replace(/\u0060([^\u0060]+)\u0060/g, "<code>$1</code>")}</p></div>` : `<div class="own-foot"${input.stands === undefined && pair === undefined ? ' data-row="yes"' : ""}>${pinned ? priceHtml(input.fields, input.language) : ""}${input.stands === undefined && input.options.some((o) => o.remember === "always") ? alwaysHtml(input.always, input.language) : ""}<div class="buttons"${ordered.length === 2 ? ' data-two="yes"' : ""}>${buttons}</div>
<p class="state" data-state="waiting" role="status"></p></div>`}
</main>`, where, true, script);
}

/** What the thing asked for costs, again beside the answers: drawn only while the card's words are too long to stand whole, so it is always in sight once. */
function priceHtml(fields: Readonly<Record<string, unknown>>, language?: string): string {
  const source = fields.source as SealedValue | undefined;
  const row = source?.type === "rows" ? source.rows.find((r) => r.label === "Price") : undefined;
  if (row === undefined) return "";
  const said = cardRow(row, [row], language);
  return `<p class="foot-price"><span>${esc(sealedEscape(said.label))}</span> ${esc(sealedEscape(said.value))}</p>`;
}

/** Holds the words of a card to what its frame leaves over its answers. The height it asks for is what it would take whole; where there is hardly room for the
 *  answers alone, the page scrolls as one. */
const PINNED_SCRIPT = `  const whole = () => {
    const own = document.querySelector(".own"), all = document.querySelector(".own-all"), read = document.querySelector(".own-read"), foot = document.querySelector(".own-foot"), price = document.querySelector(".foot-price");
    // A small card about an app is as high as it is.
    if (read === null) return own.getBoundingClientRect().height;
    const words = all.getBoundingClientRect().height, answers = foot.getBoundingClientRect().height, again = price === null ? 0 : price.getBoundingClientRect().height;
    own.dataset.low = innerHeight < answers + 85 ? "yes" : "no";
    const long = words + answers - again + 13 > innerHeight + 1;
    own.dataset.long = long ? "yes" : "no";
    own.dataset.more = long && read.scrollTop + read.clientHeight < read.scrollHeight - 2 ? "yes" : "no";
    return words + answers - again + 13;
  };
  addEventListener("resize", () => size());
  addEventListener("DOMContentLoaded", () => document.querySelector(".own-read")?.addEventListener("scroll", () => size(), { passive: true }));
`;

/** The control over what a card knows beside its question. */
export const DETAILS_TEXT = "Details";

/** The answers' colours, over whatever the page gives them otherwise. A Deny stays grey, and an answer that has to wait for something to be read is too. */
const answersCss = (a: AnswerColours): string => {
  const of = (f: { fill: string; ink: string }): string => `.own .seal-button[data-kind="approve"]:not([data-own], :disabled) { background: ${f.fill}; color: ${f.ink}; border-color: transparent }`;
  return `${of(a.light)}\n@media (prefers-color-scheme: dark) { ${of(a.dark)} }`;
};

/** In the message box (16 inside, the box's own) and behind the bell: no ground, the messages' size, answers as pills as wide as the card. */
/** A card's question in a few words: the engine's own, else its title. Over the card in the message box; on its line behind the bell. */
export function cardQuestion(card: { say?: { title?: string; ask?: string }; fields: Readonly<Record<string, unknown>> }): string {
  const title = card.fields.title as { type?: unknown; text?: unknown } | undefined;
  return card.say?.title ?? (title?.type === "text" && typeof title.text === "string" && title.text !== "" ? title.text : undefined) ?? card.say?.ask ?? "A request";
}

const STANDS_CSS = `
.own, .own-access { min-height: 0; gap: 12px; padding: 0 1px 1px; background: transparent; border: 0; border-radius: 0; overflow: visible; font-size: 15px; line-height: 1.4 }
.own-head { -webkit-app-region: no-drag }
.own-words { flex: 1 }
.own .ask { font-size: 15px; font-weight: 600 }
.line-said { margin: 4px 0 0 }
.line-said:first-child { margin-top: 0 }
.own .code, .own .codeblock, .own .diff, .own .mainitem .list { box-sizing: border-box; padding: 9px 12px; border-radius: 12px; background: color-mix(in srgb, var(--seal-text) 6%, transparent); font-size: 13px; line-height: 1.5 }
.own .mainitem .bare .fname { display: none }
.own .mainitem .field { margin: 0 }
.own details.all { border: 0; padding: 0 }
.own details.all > summary { display: inline-flex; align-items: center; gap: 4px; box-sizing: border-box; height: 28px; margin: 0; padding: 0 10px 0 12px; border-radius: 14px; list-style: none; background: color-mix(in srgb, var(--seal-text) 8%, transparent); color: var(--seal-muted); font-size: 13px }
.own details.all > summary:hover { background: color-mix(in srgb, var(--seal-text) 14%, transparent) }
.own details.all > summary::-webkit-details-marker { display: none }
.own details.all > summary::after { content: ""; width: 5px; height: 5px; margin: -3px 2px 0; border: solid currentColor; border-width: 0 1.4px 1.4px 0; transform: rotate(45deg) }
.own details.all[open] > summary::after { margin-top: 3px; transform: rotate(225deg) }
.all-of-it { display: grid; gap: 10px; padding-top: 12px }
.own .field { margin: 0 }
.own .fname { font-size: 13px; font-weight: 400; letter-spacing: 0; text-transform: none }
.always { margin: 0; font-size: 13px }
.own:has(> .own-read) { max-height: 100vh }
.own:has(> .own-read)[data-low="yes"] { max-height: none }
.own-read { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none }
.own[data-more="yes"] > .own-read { mask-image: linear-gradient(to top, transparent, #000 18px) }
.own-all { display: flex; flex-direction: column; gap: 12px }
.own:has(> .own-read) > .own-foot { flex: none }
.foot-price { display: none; margin: 0; padding-bottom: 6px; font-size: 13px }
.foot-price > span { color: var(--seal-muted) }
.own[data-long="yes"][data-low="no"] .foot-price { display: block }
.own-foot, .own-access .own-foot { position: static; margin: 0; padding: 0; border: 0; background: transparent }
.own .buttons { display: grid; gap: 6px }
.own .buttons[data-two] { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) }
.own .seal-button { min-height: 36px; border-radius: 18px; padding: 6px 16px; font-weight: 400 }
.own .seal-button[data-kind="deny"], .own .seal-button[data-own="yes"] { background: color-mix(in srgb, var(--seal-text) 10%, transparent); color: var(--seal-muted) }
.own .state { margin-top: 6px }
.own .state:empty { display: none }
`;

/** The card's boxes: one checkbox per child, one line each, with the engine's own ticks. More than a few are a cut list, shut until it is
 *  opened (the page's script holds Approve until its end has been seen). Boxes that can't be drawn whole say so in the core's words. */
export function kidsHtml(d: DrawnChildren, language?: string): string {
  if (!d.drawn) return `<section class="kids kids-bad" data-drawn="no"><p class="kids-why">${esc(cardWord(CHILDREN_NOT_DRAWN_TEXT, language))}</p></section>`;
  if (d.children.length === 0) return "";
  const items = d.children.map((c) => `<li class="kid"><label><input type="checkbox" data-id="${esc(c.id)}"${c.checked ? " checked" : ""}><span class="kid-line">${esc(c.line)}</span></label></li>`).join("");
  const cut = d.cut ? `<button type="button" class="kids-open">${esc(cardWord("Show all {n}", language).replace("{n}", String(d.children.length)))}</button><p class="kids-note">${esc(cardWord(CHILDREN_UNREAD_TEXT, language))}</p>` : "";
  return `<section class="kids" data-cut="${d.cut ? "yes" : "no"}"><h3 class="fname">${esc(cardWord(CHILDREN_HEAD_TEXT, language))}</h3>${cut}<ul class="kids-list"${d.cut ? ' hidden tabindex="0"' : ""}>${items}</ul></section>`;
}

/** The words that head each sealed field on the card's own page. */
const FIELD_TITLES: Record<string, string> = {
  title: "What", what: "Tool", command: "Command", computer: "Environment", risk: "Risk", reason: "Why", source: "From", host: "Site",
  paths: "Files", detail: "Everything it sends", expires: "Expires",
};

/** A card's `detail` is a tool call's whole input as code ("Everything it sends"); any other card's is the core's own rows or list ("Details"). */
const DETAIL_ROWS_TITLE = "Details";

const textOfField = (v: unknown): string | undefined => {
  const f = v as SealedValue | undefined;
  return f?.type === "text" ? f.text : undefined;
};

/** What a card says when its answer didn't go through (the core refused it, or this desktop's answer key isn't
 *  registered yet): the card stays, and its buttons answer again. */
/** Said on a card when a real press came before the page was ready to take it (shown a beat, then cleared). */
export const PRESS_AGAIN_TEXT = "Not ready yet — press again.";
/** Why main didn't take a press whose fresh reading said the button wasn't whole and uncovered (most often it was only just
 *  drawn), or that came with no reading: the press didn't count, and pressing again will. The page shows PRESS_AGAIN_TEXT. */
export const NOT_SHOWN_REASON = "the button wasn't fully showing yet: press it again";
export const NOT_CHECKED_REASON = "the press wasn't checked just now: press it again";
/** What the card says when a window of one of MOSS's programs lay over the button at the press (R12, the OS's own window list),
 *  by what covers it, each a thing the person can do (main says which: `covered`). */
export const WINDOW_OVER_TEXTS: Readonly<Record<"this" | "moss" | "code" | "host" | "ours", string>> = {
  this: "Another MOSS window is over this button — answer or close it, then press again.",
  moss: "MOSS's window is over this button — move it aside or minimise it, then press again.",
  code: "MOSS Code's window is over this button — move it aside or minimise it, then press again.",
  host: "A plugin's on-screen part is over this button — it steps aside while a card waits, so press again in a moment.",
  ours: "Another MOSS window is over this button — move it aside or close it, then press again.",
};
const overWords = (language?: string): Record<string, string> => Object.fromEntries(Object.entries(WINDOW_OVER_TEXTS).map(([k, t]) => [k, cardWord(t, language)]));
/** The Review on a plugin's OK or update card (the owner's ruling, 2026-11-13). */
export const REVIEW_BUTTON_TEXT = "Review";
export const REVIEW_NOTE_TEXT = "Review sends this plugin's files to a model. It's advice: it doesn't answer this card.";
/** The note once the model is known (`{model}`: its name). */
export const REVIEW_NOTE_MODEL_TEXT = "Review sends this plugin's files to {model}. It's advice: it doesn't answer this card.";
/** Over the report, so its text can't pass for the card's own lines. */
export const REVIEW_HEAD_TEXT = "A model's reading of the plugin's files";
export const REVIEW_RUNNING_TEXT = "Reviewing… you can answer the card meanwhile.";
export const REVIEW_FAILED_TEXT = "The review didn't finish.";
export const REFUSED_TEXT = "Couldn't confirm — try again.";

/** What a card says when MOSS holds a different answer key for this desktop than the app has (one made by an
 *  earlier build or another app on this home): trying again can't help, so the card doesn't ask for it. */
export const KEY_CHANGED_TEXT = "Couldn't confirm: this environment's answer key isn't the one MOSS has for it, so answers from here can't be checked.";

/** What a card says when MOSS couldn't take this desktop's answer key at all (its answers told nothing, again and
 *  again): reconnecting starts a fresh registration, so the card says that may help. */
export const KEY_FAULT_TEXT = "Couldn't confirm: MOSS couldn't take this environment's key. Reconnecting may help: a reconnect registers it again.";

/** What a render window (`app.window.render`: a bot's AppScreenshot) gets where a card's sealed frame would be: the
 *  real page's layout with every word hidden and no script of its own, under a plain box that says "approval button"
 *  or "card field", so it takes the room the frame would and the picture shows where the card goes. It has no token,
 *  no answer bridge (the preload gives `mossSealed` to `moss-sealed://card/` alone) and no visibility report: it
 *  tells its frame its size (numbers only) and nothing else, so there is never a second live approval control. */
export function placeholderPage(real: string, kind: "button" | "field"): string {
  const words = kind === "button" ? "approval button" : "card field";
  const size = kind === "button"
    ? `const r = document.querySelector(".seal-button"); if (r === null) return; const q = r.getBoundingClientRect(); try { parent.postMessage({ mossSealedSize: { width: Math.ceil(q.width), height: Math.ceil(q.height) } }, "*"); } catch (e) { /* no parent */ }`
    : `try { parent.postMessage({ mossSealedSize: { height: Math.ceil(document.body.getBoundingClientRect().height) } }, "*"); } catch (e) { /* no parent */ }`;
  const script = `(() => {
  const send = () => { ${size} };
  addEventListener("DOMContentLoaded", () => { new ResizeObserver(send).observe(document.body); send(); });
  addEventListener("load", send);
})();`;
  const css = `body > *:not(.seal-placeholder) { visibility: hidden !important; }
.seal-placeholder { position: fixed; inset: 0; box-sizing: border-box; display: flex; align-items: center; justify-content: center; overflow: hidden; border: 1px dashed var(--seal-muted); border-radius: 8px; background: color-mix(in srgb, var(--seal-muted) 12%, transparent); color: var(--seal-muted); font: 11px/1.2 system-ui, sans-serif; white-space: nowrap; pointer-events: none; user-select: none; }`;
  return real
    .replace(/<script>[\s\S]*?<\/script>/g, "")
    .replace("</head>", `<style>${css}</style>\n<script>${script}</script>\n</head>`)
    .replace(/<body[^>]*>/, `<body data-placeholder="${kind}">\n<div class="seal-placeholder" aria-hidden="true">${words}</div>`);
}

/** The fields in B's own order (§5.5), read at once. */
export const CARD_FIELD_ORDER = ["title", "what", "command", "computer", "risk", "reason", "source", "host", "paths", "detail", "expires"] as const;

/** Whether the pages carry MOSS's thin scroll bars (`@waifucave/moss-plugin-sdk/scroll-bars`): main sets it at start, on every OS but macOS
 *  (`thinBarsOn(process.platform)`); off, a page is byte for byte what it was, as the tests draw it. */
export const SEALED_BARS = { on: false };

function page(input: { cardId: string; token: string; tokens?: Readonly<Record<string, TokenValue>> }, body: string, extraClass: string, script = false, extra = ""): string {
  const style = tokenCss(input.tokens);
  const bars = SEALED_BARS.on;
  return `<!doctype html>
<html lang="en" class="${extraClass}"${bars ? ` ${THIN_BARS_ATTRIBUTE}="${THIN_BARS_VALUE}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
${style === "" ? "" : `<style>${style}</style>`}
<style>${PAGE_CSS}</style>
${bars ? `<style>${thinBarsCss(THIN_BAR_INKS.sealed)}</style>\n` : ""}${script ? `<script>${extra}</script>` : ""}
</head>
<body data-token="${esc(input.token)}">
${body}
</body>
</html>
`;
}

/** The sealed pages' look: the card's own tokens first (a part's), then MOSS's own base theme (light and dark) where
 *  a token is not given, so a frame or the fallback card reads like the rest of the app. A diff's colours are the text
 *  colour mixed toward the mark's own, so they hold on black as on a window's white. */
const PAGE_CSS = `
:root {
  color-scheme: light dark;
  --seal-surface: #FFFFFF; --seal-raised: #F7F7F7; --seal-hairline: #DCDCDC; --seal-text: #1F1F1F; --seal-muted: #6B6B6B;
  --seal-control: #EDEDED; --seal-accent: #0A0A0A; --seal-accent-text: #FFFFFF;
  --seal-mono: ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root { --seal-surface: #202020; --seal-raised: #2A2A2A; --seal-hairline: #3F3F3F; --seal-text: #F2F2F2; --seal-muted: #9E9E9E; --seal-control: #3B3B3B; --seal-accent: #F2F2F2; --seal-accent-text: #111111; }
}
html, body { margin: 0; background: transparent; }
:root { accent-color: var(--seal-text); }
/* Two-tone, inside the frame (the page is iframed and a button fills it): the outline, and beside it a band of the surface colour, so the ring shows on a button filled with the accent as on one on the surface. */
:focus-visible { outline: 2px solid var(--seal-text); outline-offset: -2px; box-shadow: inset 0 0 0 4px var(--seal-surface); }
body {
  font-family: var(--moss-card-font-family, system-ui, -apple-system, "Segoe UI Variable Text", "Segoe UI", "Noto Sans", Ubuntu, Cantarell, sans-serif);
  font-size: var(--moss-card-font-size, 14px);
  line-height: 1.38;
  color: var(--moss-card-text, var(--seal-text));
  padding: 0;
  overflow-wrap: anywhere;
  /* The words' own margins count in the height the page tells its frame: left out, a scroll bar came and took width (packages/plugin-sdk/src/sealed-look.ts). */
  display: flow-root;
}
.text { margin: 0 }
.code { margin: 0; overflow: auto; white-space: pre-wrap; font-family: var(--seal-mono); font-size: 0.93em }
.list, .rows { margin: 0; padding-inline-start: 1.2em }
.ask { margin: 0; font-weight: 600 }
.ask .note.also { display: block; margin-top: 2px }
dl.rows { display: grid; grid-template-columns: fit-content(45%) minmax(0, 1fr); gap: 2px 14px; margin: 0; padding: 0 }
dl.rows dt { color: var(--moss-card-muted, var(--seal-muted)) }
dl.rows dd { margin: 0; min-width: 0; overflow-wrap: anywhere }
.ask .target { font-weight: 700 }
.ask .by { font-weight: 700 }
.always { margin: 0 0 8px; font-size: 0.85em; line-height: 1.35 }
.ask .note, .always { color: var(--moss-card-muted, var(--seal-muted)); font-weight: 500 }
.diff, .codeblock, .plainblock, .rowsblock { margin: 0; font-family: var(--seal-mono); font-size: 0.93em; line-height: 1.45; border-radius: 8px; padding: 6px 8px; background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 8%, transparent); }
.plainblock { font-family: inherit }
.line { display: flex; gap: 6px; white-space: pre-wrap; overflow-wrap: anywhere }
.line .sign { flex: none; width: 1ch; opacity: 0.8 }
.line.del { color: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 45%, #E5484D); background: color-mix(in srgb, #E5484D 14%, transparent) }
.line.add { color: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 45%, #30A46C); background: color-mix(in srgb, #30A46C 14%, transparent) }
.rowsblock { font-family: inherit }
.row { display: flex; gap: 8px; }
.row .k { flex: none; color: var(--moss-card-muted, var(--seal-muted)) }
.row .v { min-width: 0; font-family: var(--seal-mono) }
.label-line { margin: 0 0 4px; color: var(--moss-card-muted, var(--seal-muted)); font-size: 0.9em }
.more { margin: 4px 0 0; color: var(--moss-card-muted, var(--seal-muted)); font-size: 0.9em }
.more.shortened { font-style: italic }
.seal-button {
  appearance: none;
  border: 1px solid var(--moss-card-button-rim, transparent);
  border-radius: var(--moss-card-button-radius, 10px);
  background: var(--moss-card-approve-background, var(--seal-accent));
  color: var(--moss-card-approve-text, var(--seal-accent-text));
  font: inherit;
  font-weight: 500;
  padding: 6px 14px;
  margin: 0;
  cursor: pointer;
  white-space: nowrap;
}
.seal-button.glyph { box-sizing: border-box; display: flex; align-items: center; justify-content: center; width: 100vw; height: 100vh; min-width: 24px; min-height: 24px; padding: 0; border-radius: 50% }
.seal-button.glyph .label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
.seal-button.glyph svg { display: block }
body[data-answering="yes"] .seal-button.glyph { opacity: 0.6 }
body[data-answered="no"] .seal-button.glyph { outline: 2px solid #E5484D; outline-offset: -2px }
body:has(.seal-button.glyph) { overflow: hidden }
/* A button page fits its frame whole and never shows a scroll bar (lane RT): with classic scroll bars (macOS "Show scroll bars:
   Always", or a mouse with no scroll surface) a page that overflowed its frame got space-taking bars, the button showed half of
   itself, and every press was refused. The part sizes the frame to the button (the page's size report), so the button takes its
   own box (its unwrapped width, capped where the part caps a frame, 1200 px, then wrapping), and the status line takes only the
   room left over (none in a frame of the button's size: the button's title says the same). */
.seal-approve, .seal-deny { overflow: hidden; scrollbar-width: none }
.seal-approve body, .seal-deny body { box-sizing: border-box; height: 100vh; overflow: hidden; display: flex; flex-direction: column; align-items: flex-start }
.seal-approve .seal-button:not(.glyph), .seal-deny .seal-button:not(.glyph) { flex: none; box-sizing: border-box; width: max-content; max-width: min(1200px, var(--moss-card-button-maxwidth, 1200px)); white-space: normal }
.seal-approve .state, .seal-deny .state { flex: 1 1 0; min-height: 0; overflow: hidden; align-self: stretch }
/* The own card (the fallback card, the window's strip) may run taller than its window (the window's cap); it scrolls under its
   sticky buttons with no bar taking room, so its buttons never move or get cut by one. */
.seal-own { scrollbar-width: none; overflow-x: hidden }
.own .seal-button { box-sizing: border-box; max-width: 100%; white-space: normal }
body:has(.seal-button.glyph) .state { display: none }
.seal-button:disabled { opacity: 0.5; cursor: wait }
.seal-button.quiet { background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 14%, transparent); color: var(--moss-card-text, var(--seal-text)) }
.seal-title body, .seal-environment body, .seal-expires body, .seal-source body { font-size: 0.87em; font-weight: 600; color: var(--moss-card-muted, var(--seal-muted)) }
.seal-deny .seal-button { background: var(--moss-card-deny-background, var(--seal-control)); color: var(--moss-card-deny-text, var(--seal-text)) }
.seal-button[data-again] { animation: seal-again 600ms ease-out 2 }
@keyframes seal-again { 0% { box-shadow: 0 0 0 0 var(--seal-muted, #8888) } 100% { box-shadow: 0 0 0 6px transparent } }
.state { margin: 0; font-size: 0.85em; color: var(--moss-card-muted, var(--seal-muted)); min-height: 1.2em }
.own .state.not-here { font-size: 0.9em; color: var(--moss-card-text, var(--seal-text)) }
.hidden { visibility: hidden }
/* The app's own card. */
/* The card is the window: a frameless transparent window holds one rounded card with a hairline rim, in the
   same words and tokens; there is no bare window chrome around it. The header is where a hand takes it to move it. */
.seal-own body, body:has(.own) { background: transparent }
.own { box-sizing: border-box; min-height: 100vh; display: flex; flex-direction: column; gap: 10px; padding: 14px 16px 0; background: var(--seal-surface); border: 1px solid var(--seal-hairline); border-radius: 18px; overflow: clip }
.own-head { -webkit-app-region: drag }
.own-head { display: flex; gap: 10px; align-items: flex-start }
.own-head .shield { flex: none; margin-top: 2px; color: var(--seal-text) }
.own-words { min-width: 0 }
.own .ask { font-size: 1.07em }
.own .sub { margin: 2px 0 0; color: var(--seal-muted); font-size: 0.9em }
.own .field { margin: 0 0 10px }
.own .fname { margin: 0 0 2px; font-size: 0.78em; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--seal-muted) }
.own details.all { border-top: 1px solid var(--seal-hairline); padding-top: 8px }
.own details.all > summary { cursor: pointer; color: var(--seal-muted); font-size: 0.92em; margin-bottom: 8px }
.own-foot { position: sticky; bottom: 0; margin: auto -16px 0; padding: 10px 16px 12px; background: var(--seal-surface); border-top: 1px solid var(--seal-hairline) }
/* Keep the action row on whole pixels and in flow. Only the comparison
   scrolls if a small window leaves less space than the four rows need.
   Reserving a full status line avoids moving the buttons on pointer-up. */
.own:has(> .pair) { height: 100vh; overflow: visible; gap: 8px; }
.own:has(> .pair) .own-head { flex: none; line-height: 20px; }
.own > .pair { min-height: 0; overflow-y: auto; margin-bottom: 0; }
.own:has(> .pair) .own-foot { flex: none; position: static; background: transparent; padding-block: 10px; }
.own:has(> .pair) .state { min-height: 18px; line-height: 18px; }
.own:has(> .pair) .seal-button { min-width: 100px; min-height: 36px; line-height: 22px; }
@media (max-height: 410px) {
  .own > .pair .pair-words { gap: 3px; margin-bottom: 5px; }
  .own > .pair .pair-word { padding: 3px 10px; }
  .own > .pair .pair-w { font-size: 1.3em; }
  .own > .pair .pair-device { margin-bottom: 4px; }
}
.own .buttons { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end }
.own .seal-button[data-kind="deny"] { background: var(--seal-control); color: var(--seal-text) }
.own .seal-button[data-remember="always"] { background: var(--seal-control); color: var(--seal-text) }
/* A card's other plain approve (beside its primary one) is outlined: not the accent of the narrow answer, not the grey of a Deny, so no two buttons look the same. */
.own .seal-button[data-secondary="yes"] { background: transparent; color: var(--seal-text); border-color: var(--seal-muted) }
/* What a press is told stands beside the answers, and under them where they fill the width: its room is always there, so no answer moves as it is pressed. */
.own-foot[data-row] { display: flex; flex-flow: row-reverse wrap; align-items: center; gap: 0 12px }
.own-foot[data-row] > * { flex: 1 0 100% }
.own-foot[data-row] > .buttons { flex: 0 1 auto }
.own-foot[data-row] > .state { flex: 1 1 17em; min-height: 1lh }
.own .review { margin: 4px 0 10px; border-top: 1px solid var(--seal-hairline); padding-top: 8px }
.own .review-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap }
.own .review-button { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--seal-hairline); background: var(--seal-control); color: var(--seal-text); cursor: pointer }
.own .review-button:disabled { opacity: 0.6; cursor: default }
.own .review-note { font-size: 0.85em; color: var(--seal-muted) }
.own .review-report { margin: 8px 0 0; white-space: pre-wrap; font: inherit; font-size: 0.92em; color: var(--seal-text) }
.own .review-report:empty { display: none }
.own .review-head { margin: 10px 0 0; font-size: 0.78em; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--seal-muted) }
.own .kids { margin: 0 0 10px }
.own .kids-list { list-style: none; margin: 4px 0 0; padding: 0 }
.own .kids-list[hidden] { display: none }
.own .kids-list[tabindex] { max-height: 15em; overflow-y: auto; overflow-x: hidden; border: 1px solid var(--seal-hairline); border-radius: 6px; padding: 2px 8px }
.own .kid label { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; cursor: pointer }
.own .kid input { margin: 3px 0 0; flex: none }
.own .kid-line { min-width: 0; overflow-wrap: anywhere }
.own .kids-open { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--seal-hairline); background: var(--seal-control); color: var(--seal-text); cursor: pointer }
.own .kids-note { margin: 6px 0 0; font-size: 0.85em; color: var(--seal-muted) }
.own .kids[data-read="yes"] .kids-note { display: none }
.own .kids-why { margin: 0; color: var(--seal-text) }
/* A cut list not yet read to its end: Approve looks as it is (not yet), in colour, never opacity. */
.own:has(.kids[data-cut="yes"]:not([data-read="yes"])) .seal-button[data-kind="approve"] { background: var(--seal-control); color: var(--seal-muted); cursor: not-allowed }
`;

/** A button's own words: the core's own table holds the language they shipped in (§5.5). The card's fields' and
 *  labels' own language is the core's — the envelope of a card's text travels with the card, already said. */
export function labelOf(text: unknown): string {
  if (typeof text === "string") return text;
  if (text !== null && typeof text === "object" && typeof (text as { en?: unknown }).en === "string") return String((text as { en: string }).en);
  return "";
}

/** The page's text stays text: `&`, `<`, quotes escaped once, and nothing unescapes later. */
function esc(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
