// The whole gallery, as CI renders it: built with one React for every part (as the screenshot job
// builds it, but in development mode so React's warnings show), then run under happy-dom. Every
// story must mount, none may fail, and nothing may log an error.
//
// The stories are drawn in parts, one after the other, each taken down before the next (AT_1440, ICONS and OTHERS below): the test DOM holds about 20 kB
// for an element, so all of them at once were 270,000 elements and 6 GB. On GitHub's Macs, which have 7, that left no memory free, and the drawing alone
// took 120 to 200 s; in parts the longest took 13 s there, and the file 3 GB at most (2026-12-24). A part of windows that has grown past some 80,000
// elements (the largest has 52,000) is to be cut in two.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { fireEvent, within } from "@testing-library/dom";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGallery } from "../gallery/build";
import { BRINGS, COPY_WOULD_HAVE_COME_MS } from "../gallery/polish-checks.mjs";
import { TAB_FLOAT_DELAY_MS } from "../client/TabPill";
import { families, panelSheets } from "../gallery/icon-sheet";
import { sealedTextOf } from "@waifucave/moss-plugin-sdk/ui/testing";
import { mossIconNames } from "../../../../../packages/plugin-sdk/src/ui/icons";
import { toolIconNames } from "../../../../../packages/plugin-sdk/src/ui/icons/tool";
import { CATALOG_SNAPSHOT } from "../gallery/catalog";
import { M2_SCREENS, screenStories, startStories } from "../gallery/screens";
import { shellStories } from "../gallery/stories";
import { stories as composerStories } from "../../composer/gallery/stories";
import { stories as conversationStories } from "../../conversation/gallery/stories";
import { diffStories } from "../../panel-diff/gallery/stories";
import { filesStories } from "../../panel-files/gallery/stories";
import { terminalStories } from "../../panel-terminal/gallery/stories";
import { panelStories } from "../../panel/gallery/stories";
import { settingsStories } from "../../settings/gallery/stories";
import { settingsPages } from "../gallery/settings-pages";
import { voiceStories } from "../gallery/voice-stories";
import { stories as sidebarStories } from "../../sidebar/gallery/stories";
import { pluginIndexStories } from "../../plugin-index/gallery/stories";
import { archiveStories } from "../../archive/gallery/stories";
import * as archiveTokens from "../../archive/client/tokens";
import * as pluginIndexTokens from "../../plugin-index/client/tokens";
import * as composerTokens from "../../composer/client/tokens";
import * as conversationTokens from "../../conversation/client/tokens";
import * as diffTokens from "../../panel-diff/client/tokens";
import * as filesTokens from "../../panel-files/client/tokens";
import * as terminalTokens from "../../panel-terminal/client/tokens";
import * as panelTokens from "../../panel/client/tokens";
import * as settingsTokens from "../../settings/client/tokens";
import * as sidebarTokens from "../../sidebar/client/tokens";
import * as shellTokens from "../client/tokens";

// A row walks every story of a part: on a loaded macOS runner one walk of the whole gallery took 9 s, past bun's 5 s default, and the row failed as a
// timeout with every check in it passing. The walks are given the time a slow runner needs.
setDefaultTimeout(60_000);

const outdir = mkdtempSync(join(tmpdir(), "lane-f-gallery-"));
const errors: string[] = [];
let root: HTMLElement | undefined;
let drawn = new Map<string, HTMLElement>();
/** A story as it is drawn, in the part that is up. A lookup from the page's root walks every element: the stories are found in one walk, and a row asks
 *  within the one it means. */
function storyOf(id: string): HTMLElement {
  if (drawn.get(id)?.isConnected !== true) drawn = new Map([...root!.querySelectorAll<HTMLElement>("[data-story]")].map((el) => [el.getAttribute("data-story")!, el] as const));
  const el = drawn.get(id);
  if (el === undefined) throw new Error(`the story ${id} is not in the part that is drawn (${up?.name})`);
  return el;
}
// The gallery pins the clock to its fixtures' day; the other test files get theirs back.
const realNow = Date.now;

async function until(check: () => boolean, ms = 10_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("the gallery did not finish rendering");
    await new Promise((r) => setTimeout(r, 20));
  }
}

// The test DOM refuses to load any image (every `Image` errors), which the bar's picture probe reads as a file that is gone: a picture
// that loads is what the page does in a browser, so the probe is given one here.
const RealImage = globalThis.Image;
beforeAll(async () => {
  globalThis.Image = class { onerror: (() => void) | null = null; onload: (() => void) | null = null; set src(_v: string) { /* loads */ } } as unknown as typeof Image;
  await buildGallery(outdir, { production: false });
}, 120_000);

const all = [
  ...screenStories, ...conversationStories, ...composerStories, ...sidebarStories, ...panelStories,
  ...terminalStories, ...diffStories, ...filesStories, ...settingsStories, ...settingsPages, ...voiceStories, ...pluginIndexStories,
  ...archiveStories, ...shellStories, ...startStories,
];

interface Part { name: string; ids: ReadonlySet<string> }
const partOf = (name: string, holds: (id: string) => boolean): Part => ({ name, ids: new Set(all.map((s) => s.id).filter(holds)) });
const isWindow = (id: string) => id.startsWith("screen/");
const isIcon = (id: string) => id.startsWith("icons/");
/** The windows the rows below ask for: every one at 1440 px (`frame`), and three others a row reads beside those. */
const AT_1440 = partOf("the whole windows at 1440 px", (id) => isWindow(id) && (id.endsWith("-1440") || ["screen/tab-titles-1024", "screen/settings-1024", "screen/card-under-bar-1512"].includes(id)));
const ICONS = partOf("the icon sheets", isIcon);
/** The parts no row names a story of: their stories are held to what every story is. */
const OTHERS = [
  partOf("the whole windows at 1024 px", (id) => id.endsWith("-1024") && isWindow(id) && !AT_1440.ids.has(id)),
  partOf("the whole windows at every other size", (id) => isWindow(id) && !id.endsWith("-1024") && !AT_1440.ids.has(id)),
  partOf("the parts by themselves", (id) => !isWindow(id) && !isIcon(id)),
];

let up: Part | undefined;
/** Draws one part on a page of its own and waits until all of it is there. The one that was up is taken down first. */
async function draw(part: Part): Promise<void> {
  if (up === part) return;
  await takeDown();
  up = part;
  (globalThis as { __galleryPart?: ReadonlySet<string> }).__galleryPart = part.ids;
  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  errors.length = 0;
  const original = console.error;
  console.error = (...args: unknown[]) => {
    const line = args.map(String).join(" ");
    // happy-dom loads no frame's page: a sealed card's frames (the app's own pages) are placed and left empty here.
    if (/Iframe page loading is disabled/.test(line)) return;
    errors.push(line);
  };
  try {
    (0, eval)(readFileSync(join(outdir, "main.js"), "utf8"));
    await until(() => root!.querySelector("[data-gallery-ready]") !== null, 30_000);
    // The screens that press their own way in (menus in menus) have pressed everything.
    const pressed = () => [...root!.querySelectorAll<HTMLElement>("[data-opens]")].filter((e) => e.dataset.opened !== e.dataset.opens).map((e) => `${e.closest("[data-story]")?.getAttribute("data-story")} ${e.dataset.opened ?? 0}/${e.dataset.opens}`);
    // Counted in looks: the gallery holds the clock still.
    for (let i = 0; pressed().length > 0; i++) {
      if (i === 600) throw new Error(`not all pressed: ${pressed().join(", ")}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    // What a story shows can come after its page is quiet (a request that ends without its note): its subject is waited for. One that never comes is
    // said by its own row.
    const missing = () => [...root!.querySelectorAll("[data-story][data-subject]")].some((el) => ([] as string[]).concat(JSON.parse(el.getAttribute("data-subject")!)).some((sel) => el.querySelector(sel) === null));
    for (let i = 0; i < 600 && missing(); i++) await new Promise((r) => setTimeout(r, 25));
    // Each screen's spots resolve through its layer, as in the app: a moment for every nested spot to answer.
    for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 10));
  } finally {
    console.error = original;
  }
}

/** Takes the part that is up off the page, and gives back what it held. */
async function takeDown(): Promise<void> {
  if (up === undefined) return;
  up = undefined;
  // Unmount the gallery's React tree (its effects, among them the document's Escape listener of every dialog story, are removed with it), then let
  // React run the cleanups it schedules; removing the node alone leaves them live for the next file (window.test.tsx's Escape test saw one).
  const seam = globalThis as { __galleryUnmount?: () => void; __galleryPart?: ReadonlySet<string> };
  const page = [...root!.querySelectorAll("*")];
  seam.__galleryUnmount?.();
  delete seam.__galleryUnmount;
  delete seam.__galleryPart;
  await new Promise((r) => setTimeout(r, 50));
  // Taken apart, not only taken off: something keeps a node or two of a window after its unmount, and a node holds the whole tree it is in (400 MB of a part's).
  for (const el of page) el.remove();
  root?.remove();
  root = undefined;
  drawn = new Map();
  document.documentElement.removeAttribute("data-theme");
  Bun.gc(true); // the next part is drawn in what this one held
}

/** The rows of a `describe` read this part. Past bun's 5 s default on a loaded runner, which failed the file as "(fail) (unnamed) [5001 ms]". (The gallery
 *  holds Date's clock still, so `until` never gives up on a page that has loaded: what ends its wait is this limit, or the row's.) */
const drawnFrom = (part: Part) => beforeAll(() => draw(part), 120_000);

// Every test file shares one document: take the gallery out of it, so no other file finds it.
afterAll(async () => {
  await takeDown();
  Date.now = realNow;
  globalThis.Image = RealImage;
  rmSync(outdir, { recursive: true, force: true });
}, 30_000);

/** The screens of a tab (a bot's, an agent's, a coding session's), not a page of its own. */
const PAGES = [...["folder", "start", "start-windows", "private-start", "library", "library-file"].map((id) => `screen/chat-${id}-1440`), "screen/refused-page-1440", "screen/refused-page-1024", "screen/plugins-installed-1440", "screen/plugins-detail-1440", "screen/plugin-index-1440", "screen/plugin-index-for-panel-1440", "screen/library-1440", "screen/library-file-1440", "screen/archive-1440", "screen/archive-session-1440", "screen/tabs-canvas-1440", "screen/tabs-canvas-900", ...["", "-news", "-waiting", "-folder", "-where", "-environment", "-model"].map((m) => `screen/new-session${m}-1440`), ...["", "-menu", "-none", "-new", "-edit"].map((m) => `screen/projects${m}`), ...["", "-runs", "-menu", "-none", "-new", "-edit"].map((m) => `screen/routines${m}`)];

/** What the parts have shown, for the rows over all of them at the end. */
const shownIn = new Map<string, string[]>();
const kindsOf = new Map<string, (string | null)[]>();

/** What holds for every story, asked of each part. */
function everyStory(part: Part): void {
  // (The small window in a corner has one line, the conversation and the box: its own rows are in small-window.test.tsx.)
  const windows = screenStories.filter((s) => part.ids.has(s.id) && !s.id.startsWith("screen/small-window"));

  test("shows its stories, in the gallery's order", () => {
    const shown = [...root!.querySelectorAll("[data-story]")].map((s) => s.getAttribute("data-story")!);
    expect(shown).toEqual(all.map((s) => s.id).filter((id) => part.ids.has(id)));
    expect(shown.length).toBeGreaterThan(0);
    expect(JSON.parse(root!.querySelector("[data-gallery-order]")!.getAttribute("data-gallery-order")!)).toEqual(all.map((s) => s.id));
    shownIn.set(part.name, shown);
  });

  test("no story failed, and nothing logged an error", () => {
    expect([...root!.querySelectorAll("[data-story-error]")].map((e) => e.getAttribute("data-story-error"))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("every story that names a subject draws it", () => {
    // The picture-taker fails the run otherwise. A subject is a selector or a list of them (JSON on the section).
    for (const el of root!.querySelectorAll("[data-story][data-subject]")) for (const sel of ([] as string[]).concat(JSON.parse(el.getAttribute("data-subject")!))) expect([el.getAttribute("data-story"), sel, el.querySelector(sel) !== null]).toEqual([el.getAttribute("data-story"), sel, true]);
  });

  test("every story the pointer rests on names something the picture knows to wait for", () => {
    for (const el of root!.querySelectorAll("[data-story] [data-act]")) {
      const act = JSON.parse(el.getAttribute("data-act")!) as { kind: string; target: string };
      if (act.kind === "hover") expect([act.target, BRINGS.filter(([of]) => of.test(act.target)).length]).toEqual([act.target, 1]);
    }
  });

  if (windows.length === 0) return;

  test("every whole-window screen holds the sidebar; every tab's, the toggles, the conversation and the composer", () => {
    // A hidden sidebar is drawn nowhere: no sidebar element and no strip, and the button that shows it again in the bar.
    // A session window starts with its sidebar hidden too.
    const hiddenSide = (id: string) => id.includes("polish-sidebar-hidden") || ["screen/search-narrow", "screen/places-hidden"].includes(id) || /^screen\/session-window-\d/.test(id);
    for (const story of windows.filter((s) => !hiddenSide(s.id))) expect([story.id, storyOf(story.id).querySelector(".cl-window .cl-sidebar") !== null]).toEqual([story.id, true]);
    for (const story of windows.filter((s) => hiddenSide(s.id))) {
      expect([story.id, storyOf(story.id).querySelector(".cl-window__sidebar, .cl-sidebar") === null]).toEqual([story.id, true]);
      expect([story.id, storyOf(story.id).querySelector(".cl-window__bar ~ .cl-window__reveal, .cl-window__main > .cl-window__reveal") !== null]).toEqual([story.id, true]);
    }
    for (const story of windows.filter((s) => !PAGES.includes(s.id))) {
      const frame = storyOf(story.id);
      if (!hiddenSide(story.id)) expect(frame.querySelector(".cl-window .cl-sidebar")).toBeTruthy();
      expect(frame.querySelector(".cl-window__toggles .cl-panel-toggles")).toBeTruthy();
      expect(frame.querySelector(".cl-window__content .cl-conv")).toBeTruthy();
      expect(frame.querySelector(".cl-window__content .cl-composer")).toBeTruthy();
    }
  });

  test("no screen shows a bot's tab (MOSS Code's window has none); a code session has the terminal, the changes and the files (the owner's scope ruling)", () => {
    // The bar draws only the shortcuts and the panel button: with the panel closed, Session, Terminal, Changes, Files and Panel; open, Session alone, and the
    // panel's sign is at the end of the panel's row. No plugin has a button of its own in the bar, and there is no "Other panels".
    const toggles = (story: Element) => [...story.querySelectorAll(".cl-window__toggles .cl-panel-toggles .cl-panel-toggle:not(.cl-panel-toggle--slot)")].map((b) => b.getAttribute("aria-label"));
    // A chat's bar has neither the terminal nor the changes: the panel's + still offers them.
    const CHATS = screenStories.map((s) => s.id).filter((id) => /^screen\/chat-(empty|file|code|edit|read-only|private-1)/.test(id));
    const OPEN_PANEL = ["screen/panel-options-1024", "screen/panel-options-1440", "screen/panel-tabs-1024", "screen/panel-tabs-1440"];
    for (const story of windows) {
      const frame = storyOf(story.id);
      kindsOf.set(story.id, [...frame.querySelectorAll(".cl-panel-toggles")].map((t) => t.getAttribute("data-kind")));
      const kind = frame.querySelector(".cl-panel-toggles")?.getAttribute("data-kind");
      expect([story.id, frame.querySelector(".cl-panel-toggles--own, [data-own-menu]") === null]).toEqual([story.id, true]);
      if (PAGES.includes(story.id)) {
        expect([story.id, kind]).toEqual([story.id, undefined]);
      } else if (kind === "agent") {
        expect([story.id, toggles(frame)]).toEqual([story.id, ["Session", "Browser", "Panel"]]);
      } else {
        const open = frame.querySelector(".cl-window__panel .cl-panel") !== null;
        expect([story.id, kind, toggles(frame)]).toEqual([story.id, "coding", open ? ["Session"] : ["Session", ...(CHATS.includes(story.id) ? [] : ["Terminal", "Changes"]), "Files", "Browser", "Panel"]]);
        // The panel's own sign is one: last in the bar while it is closed, last in the panel's row while it is open.
        expect([story.id, frame.querySelectorAll("[data-panel-button]").length, frame.querySelector(".cl-panel-tabs button:last-child[data-panel-button]") !== null]).toEqual([story.id, 1, open]);
        // The shortcuts are the bar's while the panel is closed; the panel's row draws none.
        if (open) expect([story.id, frame.querySelectorAll(".cl-panel-tabs [data-shortcut]").length]).toEqual([story.id, 0]);
        if (OPEN_PANEL.includes(story.id)) expect([story.id, open]).toEqual([story.id, true]);
      }
    }
    // Every screen names what it is a picture of (its subject).
    for (const story of windows) expect([story.id, story.subject !== undefined]).toEqual([story.id, true]);
  });
}

describe("the gallery", () => {
  test("waits longer for a tab's copy that must not come than the copy takes", () => {
    expect(COPY_WOULD_HAVE_COME_MS).toBeGreaterThan(TAB_FLOAT_DELAY_MS);
  });

  test("builds a page, a script and a stylesheet", () => {
    const html = readFileSync(join(outdir, "index.html"), "utf8");
    expect(html).toContain('<script src="main.js" defer></script>');
    expect(readFileSync(join(outdir, "main.css"), "utf8")).toContain(".cl-conv-approval__card");
  });

  test("it is drawn with every stylesheet the shell lists", () => {
    const shell = join(import.meta.dir, "..");
    const listed = (JSON.parse(readFileSync(join(shell, "moss.json"), "utf8")) as { client: { css: string[] } }).client.css;
    const main = readFileSync(join(shell, "gallery/main.tsx"), "utf8");
    expect(listed.filter((file) => !main.includes(`import "../${file}";`))).toEqual([]);
  });

  test("every catalog token a part names is in lane B's catalog; the rest are part-local requests", () => {
    const parts = { composerTokens, conversationTokens, diffTokens, filesTokens, terminalTokens, panelTokens, settingsTokens, shellTokens, sidebarTokens, pluginIndexTokens, archiveTokens };
    for (const [part, t] of Object.entries(parts)) {
      expect([part, t.CATALOG_TOKENS.filter((n: string) => !CATALOG_SNAPSHOT.has(n))]).toEqual([part, []]);
      expect([part, t.PART_TOKENS.filter((n: string) => !n.startsWith("plugin.moss."))]).toEqual([part, []]);
    }
  });

  test("the gallery theme sets every token any part wears", () => {
    const theme = readFileSync(join(import.meta.dir, "../gallery/theme.css"), "utf8");
    const parts = [composerTokens, conversationTokens, diffTokens, filesTokens, terminalTokens, panelTokens, settingsTokens, shellTokens, sidebarTokens, pluginIndexTokens, archiveTokens];
    const missing = parts.flatMap((t) => t.TOKENS.map(t.cssVariable)).filter((v) => !theme.includes(`${v}:`));
    expect(missing).toEqual([]);
  });

  test("the gallery's stand-in for the theme engine carries the base theme's two focus rules, word for word", () => {
    const gallery = readFileSync(join(import.meta.dir, "../gallery/theme.css"), "utf8");
    const theme = readFileSync(join(import.meta.dir, "../../base-theme/theme.css"), "utf8");
    const rules = (css: string) => [...css.matchAll(/^(:focus-visible|:where\(textarea[^\n]*:focus-visible) \{[^}]*\}/gm)].map((m) => m[0].replace(/\s+/g, " "));
    expect(rules(theme)).toHaveLength(2);
    expect(rules(gallery)).toEqual(rules(theme));
  });

  test("no part's source holds a raw hidden character (bidi controls, zero-width ones, tags, variation selectors): escapes only", () => {
    const parts = join(import.meta.dir, "../..");
    const hidden = /[\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?|css|json|md|mjs)$/.test(name) && hidden.test(readFileSync(path, "utf8"))) offenders.push(path.slice(parts.length + 1));
      }
    };
    walk(parts);
    expect(offenders).toEqual([]);
  });
});

describe("the icon sheets", () => {
  drawnFrom(ICONS);
  everyStory(ICONS);

  test("the overview and size proofs include each kit drawing exactly once", () => {
    const expected = [...mossIconNames].sort();
    expect(families.flatMap(family => family.names).sort()).toEqual(expected);
    for (const sheet of ["all", "sizes"]) {
      const actual = [...root!.querySelectorAll(`[data-icon-sheet="${sheet}"] [data-icon-masters] svg`)];
      expect(actual.map(el => el.getAttribute("data-moss-icon")).sort()).toEqual(expected);
    }
    const sizes = [...root!.querySelectorAll('[data-icon-sheet="sizes"] svg[data-moss-icon="share"]')];
    expect(sizes.map(el => Number(el.getAttribute("width")))).toEqual([
      8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32, 36, 40, 44, 48, 56, 64,
    ]);
  });

  test("the tool sheet exercises every family through a tool name", () => {
    const sheet = root!.querySelector('[data-icon-sheet="tool-motion"]')!;
    expect(sheet.querySelector('[data-terminal-example] svg[data-moss-icon="terminal"][width="16"]')).not.toBeNull();
    const shown = [...sheet.querySelectorAll('svg[width="56"], svg[width="24"]')];
    expect(shown.map(e => e.getAttribute("data-moss-icon")).sort()).toEqual([...toolIconNames].sort());
  });

  test("the two font rows show every button, including all seven menu arrows", () => {
    const group = root!.querySelector("[data-font-group]")!;
    expect([...group.querySelectorAll("svg")].map(node => node.getAttribute("data-moss-icon"))).toEqual([
      "chevron-down", "chevron-down", "font-increase", "font-decrease", "change-case", "chevron-down", "clear-format",
      "phonetic-guide", "bold", "italic", "underline", "chevron-down", "strikethrough", "sub-text", "super-text",
      "character-border", "enclose-character", "type-effects", "chevron-down", "highlighter", "chevron-down", "text-color", "chevron-down",
    ]);
  });

  test("the editor, 3D and browser references pair each drawing at button and inline size", () => {
    expect(panelSheets.map(p => p.title)).toEqual([
      "Shared editor controls", "Design", "Sheets", "Documents", "Slides", "Vector", "PDF", "Photo", "Photo library", "Video", "Motion", "3D", "Browser",
    ]);
    for (const { id, names } of panelSheets) {
      expect(new Set(names).size).toBe(names.length);
      const sheet = root!.querySelector(`[data-panel-icons="${id}"]`)!;
      for (const width of [24, 16]) {
        const row = [...sheet.querySelectorAll(`svg[width="${width}"]`)];
        expect(row.map(e => e.getAttribute("data-moss-icon"))).toEqual(names);
      }
    }
  });
});

describe("the whole windows at 1440 px", () => {
  drawnFrom(AT_1440);
  everyStory(AT_1440);

  test("the tab-titles screen: tabs named after what they show, a site's icon, and the sheet's document light", () => {
    for (const width of [1024, 1440]) {
      const frame = storyOf(`screen/tab-titles-${width}`);
      const tabs = [...frame.querySelectorAll<HTMLElement>(".cl-window__panel [data-panel-tab]")];
      const names = tabs.map((t) => t.querySelector("[role=tab]")!.getAttribute("aria-label") ?? t.querySelector("[role=tab]")!.textContent);
      // The terminal is named after the session's folder; the page the session's browser holds joins the row with its title.
      expect([width, names]).toEqual([width, ["moss", "MOSS Editor", "Spring campaign poster.design", "Budget.xlsx", "Example Domain"]]);
      const page = tabs.find((t) => t.textContent?.includes("Example Domain") || t.querySelector("[role=tab]")?.getAttribute("aria-label") === "Example Domain")!;
      expect(page.querySelector("img[data-site-icon]")?.getAttribute("src")).toStartWith("data:image/svg+xml;base64,");
      expect(frame.querySelector('[data-doc-area="Sheets"]')).toBeTruthy();
      // The sheet's header line is its folder, never the name the tab right above it already shows.
      expect(frame.querySelector('[data-doc-head="Sheets"]')?.textContent).toBe("moss / finance");
    }
  });

  test("each panel screen shows its panel; two-panels shows two; the dialogs and the card are there", () => {
    const frame = (id: string) => storyOf(`screen/${id}-1440`);
    expect(frame("terminal").querySelector(".cl-panel .cl-term")).toBeTruthy();
    expect(frame("diff").querySelector(".cl-panel .cl-diff")).toBeTruthy();
    // The browser screen has the Browser plugin on: its toggle, and its panel open with the tab row and the address line.
    expect(frame("browser").querySelector(".cl-panel .cl-browser-panel .cl-browser")).toBeTruthy();
    expect(frame("files").querySelector(".cl-panel .cl-files")).toBeTruthy();
    expect(frame("two-panels").querySelectorAll(".cl-panel__view")).toHaveLength(2);
    expect(frame("code").querySelector(".cl-window__side .cl-session")).toBeTruthy();
    expect(frame("settings").querySelector(".cl-window__dialog .cl-settings")).toBeTruthy();
    expect(frame("languages").querySelector(".cl-window__dialog .cl-languages")).toBeTruthy();
    // Settings asked for while a card waits: it opens, and the card stays in the conversation under it.
    const over = frame("settings-pending-card");
    expect(over.querySelector(".cl-window__dialog .cl-settings")).toBeTruthy();
    expect(over.querySelectorAll('.cl-window__content iframe[data-moss-sealed^="button:"]').length).toBe(2);
    // Removing an environment that is off: its card is in Settings, with what happens to it before the press.
    const removal = frame("settings-device-away").querySelector(".cl-window__dialog .cl-settings__card")!;
    expect([...removal.querySelectorAll("iframe")].map((f) => f.getAttribute("data-moss-sealed"))).toEqual(["field:title", "field:detail", "field:what", "button:deny", "button:approve"]);
    expect(sealedTextOf(removal.querySelector('iframe[data-moss-sealed="field:what"]')!)).toStartWith("It is off now: it loses access at once");
    expect(["button:deny", "button:approve"].map((b) => sealedTextOf(removal.querySelector(`iframe[data-moss-sealed="${b}"]`)!))).toEqual(["Keep it", "Remove"]);
    const approval = frame("approval");
    expect(approval.querySelectorAll('iframe[data-moss-sealed^="button:"]').length).toBe(2);
    expect(approval.querySelector(".cl-composer__pill")).not.toBeNull(); // the level, a label now
    // The line counts the actions. Hover and a screen reader also name the work.
    const folded = frame("code").querySelector(".cl-conv-tools__sentence")!;
    expect(folded.textContent).toBe("Ran 2 commands, made 2 edits, and 2 more");
    expect(folded.getAttribute("title")).toBe("git status · bun test · Ran 2 commands, made 2 edits, and 2 more");
    expect(folded.closest("button")?.getAttribute("aria-description")).toBe("git status · bun test");
    // The Files panel is the session's folder, named in its header with the computer that holds it.
    expect(frame("files").querySelector(".cl-panel__head .cl-files-title")?.getAttribute("aria-label")).toBe("Files in moss, on Studio");
  });

  test("a closed panel's signs in the bar, the options page and the mixed tabs", () => {
    const closed = storyOf("screen/polish-panel-closed-1440");
    expect(closed.querySelector('button[aria-expanded] svg[data-moss-icon="sidebar"]')?.getAttribute("aria-hidden")).toBe("true");
    expect(closed.querySelector('button[data-shortcut="browser"] svg[data-moss-icon="browser"]')?.getAttribute("aria-hidden")).toBe("true");
    // The options page lists every plugin's panel with its own picture, and the mixed tabs hold four.
    const options = storyOf("screen/panel-options-1440");
    expect(options.querySelectorAll("[data-panel-options] [data-panel-option]").length).toBeGreaterThan(5);
    expect(options.querySelector("[data-panel-options] [data-more-panels]")).not.toBeNull();
    expect(storyOf("screen/panel-tabs-1440").querySelectorAll(".cl-panel-tabs [role=tab]")).toHaveLength(4);
  });

  test("the page that starts a chat has the last three files under its box; a message written anew says which of its versions it is", () => {
    const at = (id: string) => root!.querySelector(`[data-story="screen/${id}-1440"]`)!;
    expect([...at("chat-start").querySelectorAll(".cl-recent-files__card")].length).toBe(3);
    expect(at("chat-code").querySelector(".cl-conv-user__versions")?.textContent).toBe("2 / 2");
  });

  test("the card-under-bar screen has a waiting card at the end of a transcript longer than the view", () => {
    const frame = storyOf("screen/card-under-bar-1512");
    // The waiting card is drawn once, in the stack at the end; the transcript goes on under it.
    expect(frame.querySelectorAll(".cl-window__content .cl-conv__stack .cl-conv__unit[data-pending]").length).toBe(1);
    expect(frame.querySelectorAll(".cl-window__content .cl-conv__column .cl-conv__unit[data-pending]").length).toBe(0);
    expect(frame.querySelectorAll(".cl-window__content .cl-conv__column .cl-conv__unit").length).toBeGreaterThan(3);
    expect(frame.querySelectorAll('iframe[data-moss-sealed^="button:"]').length).toBe(2);
  });
});

describe("F-M2's screens: the pages the runtime adds, and add-ons", () => {
  drawnFrom(AT_1440);
  const frame = (id: string) => storyOf(`screen/${id}-1440`);

  test("each page fills `main` from its own part", () => {
    expect(frame("plugin-index").querySelector(".cl-window__content .cl-plugin-index .cl-plugin-index__result")).toBeTruthy();
    expect(frame("plugin-index-for-panel").querySelector(".cl-plugin-index__looking")?.textContent).toContain("the terminal panel");
    // The Plugins page: what needs the person, their plugins, and one opened.
    expect([...frame("plugins-installed").querySelectorAll(".cl-plugin-index__subhead")].map((h) => h.textContent)).toEqual(["Needs you", "Your plugins", "Popular plugins"]);
    expect(frame("plugins-detail").querySelector(".cl-plugin-index__detail .cl-page__title")?.textContent).toBe("Alpha");
    // The sidebar's Library button leads to the page, and one file shows beside the list.
    expect(frame("library").querySelector('.cl-sidebar__action[aria-current="page"]')!.textContent).toBe("Library");
    expect([frame("library").querySelectorAll(".cl-library__file").length, frame("library").querySelector(".cl-library__beside")]).toEqual([9, null]);
    expect(frame("library-file").querySelector(".cl-library__beside-name")!.textContent).toBe("garden-plan.md");
    // From the chats' side the sidebar stays on the chats, the page's row lit; a chat's file leads to the chat.
    const chats = frame("chat-library-file");
    expect([chats.querySelector('.cl-sidebar__action[aria-current="page"]')!.textContent, chats.querySelector('.cl-sidebar [aria-label="Chats"][aria-pressed="true"]') !== null, chats.querySelector(".cl-library__act")!.textContent]).toEqual(["Library", true, "Go to chat"]);
    expect(frame("archive").querySelectorAll(".cl-archive__session")).toHaveLength(5);
    // The old session reads through the conversation part, its approval as a note.
    const old = frame("archive-session").querySelector(".cl-archive__transcript .cl-conv")!;
    expect(old.textContent).toContain("Draft the release notes for 0.123");
    expect(old.textContent).toContain("Asked to use Bash");
  });

  test("Settings shows the plugins' states and each environment's level from the core", () => {
    const plugins = frame("settings-plugins").querySelector(".cl-window__dialog .cl-settings")!;
    expect(plugins.textContent).toContain("Waits for your OK");
    expect(plugins.textContent).toContain("Stopped after three crashes in two minutes");
    // What each may do is the Plugins page's (one plugin opened), not Settings' list.
    expect(plugins.textContent).toContain("Details");
    // MOSS Code can't change a level (the core takes one only from MOSS): each is said, not drawn as a choice.
    const levels = [...frame("settings-levels").querySelectorAll(".cl-window__dialog [data-level]")].map((r) => r.textContent);
    expect(levels).toEqual(["Ask if risky", "Ask before every action", "Fully automatic"]);
    expect(frame("settings-levels").querySelector('.cl-window__dialog [role="radiogroup"]')).toBeNull();
    // Keys and sign-ins: the two connected listed, the rest behind Add a provider.
    const keys = frame("settings-keys").querySelector(".cl-window__dialog .cl-settings")!;
    expect([...keys.querySelectorAll("[data-key-row]")].map((r) => r.getAttribute("data-key-row"))).toEqual(["moss#0", "story-mode#0"]);
    expect(keys.querySelector("[data-keys-add-open]")).not.toBeNull();
    const devices = frame("settings-devices").querySelector(".cl-window__dialog .cl-settings")!;
    // Handing the main role on is offered on the main one's row, ending in the engine's own sealed card.
    expect([...devices.querySelectorAll("button")].some((b) => b.textContent === "Transfer main")).toBe(true);
    expect(devices.textContent).toContain("Laptop");
    const atItem = frame("settings-device-item").querySelector(".cl-window__dialog .cl-settings")!;
    expect([...atItem.querySelectorAll<HTMLElement>("[data-marked]")].map((el) => el.textContent)).toEqual([expect.stringContaining("Laptop")]);
  });

  test("an agent's live tab: no status line over the composer or in the title bar", () => {
    const tab = frame("agent-tab").querySelector('.cl-window__content .cl-agent-tab[data-place="main"]')!;
    expect(frame("agent-tab").querySelector(".cl-window__bar .cl-agent-tab__status")).toBeNull();
    expect(tab.querySelector(".cl-agent-tab__status")).toBeNull();
    expect(tab.querySelector(".cl-composer")).toBeTruthy();
  });

  test("the main environment can't be reached: the real sidebar says so and names it; the other screens show no such banner", () => {
    expect(frame("main-unreachable").querySelector(".cl-sidebar")?.textContent).toContain("Paused: can't reach Studio");
    expect(frame("code").querySelector(".cl-sidebar")?.textContent).not.toContain("Paused: can't reach");
  });

  test("a refused send: the real composer shows the engine's own sentence under the message and keeps the words; the other screens show no such notice", async () => {
    const f = () => frame("send-refused");
    await until(() => f().querySelector('.cl-composer [role="alert"]') !== null, 5_000);
    expect(f().querySelector('.cl-composer [role="alert"]')?.textContent).toBe("Not delivered: Laptop is off. Your message is still here.");
    expect(f().querySelector<HTMLTextAreaElement>(".cl-composer textarea")?.value).toBe("Run the tests again on the new branch");
    expect(frame("code").querySelector('.cl-composer [role="alert"]')).toBeNull();
  });

  test("a refused choice: the real conversation shows the engine's own sentence under it, the choice can be pressed again; the other screens show no such notice", async () => {
    const f = () => frame("choice-refused");
    const notice = () => [...f().querySelectorAll('.cl-conversation [role="status"], [role="status"]')].find((el) => el.textContent?.startsWith("Not delivered")) as HTMLElement | undefined;
    // The screen names its choice for the picture-taker (shoot.mjs clicks it for real); here it is pressed as the conversation's own
    // tests press a reply's button (test/openui.test.tsx: a click marked as the person's, which happy-dom lets a test make).
    const holder = f().querySelector("[data-press-choice]");
    expect(holder?.getAttribute("data-press-choice")).toBe("Open the pull request");
    const choiceButton = () => [...f().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Open the pull request" && !b.closest(".cl-composer"));
    await until(() => choiceButton() !== undefined, 5_000);
    const button = choiceButton()!;
    const View = (button.ownerDocument.defaultView ?? globalThis) as unknown as { MouseEvent: typeof MouseEvent };
    const click = new View.MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(click, "isTrusted", { value: true });
    button.dispatchEvent(click);
    await until(() => notice() !== undefined, 5_000);
    expect(notice()?.textContent).toBe("Not delivered: Laptop is off. You can press it again.");
    const choice = choiceButton();
    expect(choice?.disabled).toBe(false);
    expect([...frame("send-refused").querySelectorAll('[role="status"]')].some((el) => el.textContent?.startsWith("Not delivered"))).toBe(false);
  });

  test("add-ons: reactions under answers, a status line and an app button, beside the parts", () => {
    const f = frame("addons");
    expect(f.querySelectorAll(".story-addon-reactions").length).toBeGreaterThan(0);
    expect(f.querySelector(".cl-window__status")?.textContent).toContain("Usage today");
    expect([...f.querySelectorAll(".cl-sidebar button")].some((b) => b.textContent?.includes("Tarot"))).toBe(true);
  });
});

// The last rows of that part: the real Settings, in the window. A level change and making a computer the main are a sealed card the door doesn't
// raise from a part today (backlog), so Settings doesn't offer them. Pairing a device and removing one are offered (the part
// holds `devices.manage`; the engine raises each one's sealed card itself); the window's own handling of a card raised from a
// dialog is covered by window.test.tsx.
describe("Settings offers only the trust-changing controls the engine seals", () => {
  drawnFrom(AT_1440);
  test("levels are shown, not changed; a device can be removed or made the main from here (each card is the engine's)", async () => {
    const frame = storyOf("screen/settings-1024");
    expect(frame.querySelector(".cl-window__dialog .cl-settings")).toBeTruthy();
    fireEvent.click(within(frame).getByRole("tab", { name: "Approval level" }));
    // Said, not a choice: MOSS Code shows each computer's level as text, and offers no control that changes it.
    await until(() => frame.querySelector(".cl-window__dialog [data-level]") !== null, 2000);
    expect(within(frame).queryByRole("radiogroup", { name: "Studio's level" })).toBeNull();
    const wide = storyOf("screen/settings-1440");
    fireEvent.click(within(wide).getByRole("tab", { name: "Devices" }));
    // The session rows behind Settings also name their environment. Wait for the device in the dialog itself.
    const devices = within(wide.querySelector<HTMLElement>(".cl-window__dialog .cl-settings")!);
    await until(() => devices.queryByText(/Laptop/) !== null, 2000);
    expect(devices.queryByRole("button", { name: "Remove Laptop" })).not.toBeNull();
    // Transfer main is offered on the main one's row; it asks the engine (`main.set`), which raises its own sealed card.
    expect(devices.queryByRole("button", { name: "Transfer main" }) !== null).toBe(true);
  });
});

for (const part of OTHERS) {
  describe(part.name, () => {
    drawnFrom(part);
    everyStory(part);
  });
}

// (after every part: it reads what they showed)
describe("the parts together", () => {
  test("show every story of the gallery, each once, ids unique", () => {
    const shown = [...shownIn.values()].flat();
    expect([...shown].sort()).toEqual(all.map((s) => s.id).sort());
    expect(new Set(shown).size).toBe(shown.length);
  });

  test("hold as many windows as the gallery has, and as many of each kind", () => {
    expect(screenStories.length).toBe(303); // the card an agent leaves as its turn ends (12-31); session tab marks (12-29); four and seven sessions whose names begin alike, at two sizes (12-28); a page and a side panel the app refused, each at two sizes (12-28); the card that offers OpenSky for Chrome, and the one that says it is still to be added (12-27); a session that begins with the conversation, and a proposed one in a narrow window (12-26); a command that waits in the background: its step, opened, once it printed (12-26); commands without and with their short labels (12-26); the overview's sections: the grip, the person's own order (12-26); four question reminders; the small window while an agent works with the screen: as it runs, with a draft, and on a whole screen (12-26); an update over the account, its wait, and the account in the narrowest sidebar (12-26); private chats: chosen, open (12-24); a session put under another, its list and the way back, and what agents had outside MOSS, found, looked for and none (12-24); a card's note: written, just opened, and left behind, short and long (12-24); a session the agent proposes (12-24); a terminal the agent opened, and its sign on the closed panel (12-24); the pointer on another tab's cross, in both rows and on a narrow tab (12-24); Settings while a session waits under it (12-24); what the session made, in the panel, and one of its files shown there (12-24); a new session after an update (12-24); the pointer on a narrow tab (12-24); a message of a chat written anew (12-24); the whole window at three widths, alone and with two menus, the menus two presses deep, a command and a message opened (12-24); the library from the chats' side, and a chat's file shown (12-24); the library, and it with a file shown (12-23); six of the Routines page and ten of projects (12-23); the sidebar at its narrowest, at two sizes (12-24); the seven chats (12-23); the seven chats (12-23); the commands while a question waits (12-23); the two of the sign that floats a page (12-23); the search window's eleven and the two buttons with the sidebar hidden (12-23); the browser panel's dev servers, at two sizes; the card for removing an environment that is off, the menu of the environment under the box, at two sizes (12-23); the bell while a card waits (12-23); sessions under sessions, the person's menu, the changed files as a list and a file's menu, the panel's start page (12-23); messages to write next, one turn's changes, the short view and every step open (12-23); the side chat's five and the choice of a place for a new session from an answer (12-23); a page that didn't load, at two sizes (12-23); files the steps changed, more of them than the box shows, and the changes opened from it (12-23); a session with a level of its own (12-23); a Tab through the window and the pointer on an answer (12-23); the new session page at rest, with its four menus, and with a session that waits; the background tasks and a session's menu at two sizes (12-23)
    // the status-line screen (two sizes) removed 12-20: // with the project tab, a session window and the main window beside it (each at two sizes), with the panel tabs named after what they show (at 1024 and 1440), with settings-keys, the Files header at 460 px and the three-card stack at two sizes, with the hidden sidebar's three screens (each at two sizes), with the panel filling the area, alone and with a question waiting (each at two sizes), with the narrow compact row at 1440 and 1024, with the layers' four (a long card and two cards, at two sizes), the panel's options page and its four mixed tabs, each at 1024 and 1440, the panel edge's seven (rest, focused, kept width at 1024 and 1440, a narrow drawer), and the polish lane's eighteen at 1440 and 1024 with its frame series
    expect(M2_SCREENS).toHaveLength(20); // with the library's two, settings-device-away (the card for removing an environment that is off), settings-screen (the Devices page opened at the Screen row) and settings-keys
    expect(screenStories.filter((s) => s.width === 1512 && s.height === 950)).toHaveLength(82);
    const kinds = (k: string) => screenStories.filter((s) => kindsOf.get(s.id)?.includes(k)).length;
    expect([kinds("bot"), kinds("agent"), kinds("coding")]).toEqual([0, 1, 263]); // the card an agent leaves as its turn ends (12-31); session tab marks (12-29); names that begin alike (12-28); the side panel the app refused, at two sizes (12-28); OpenSky for Chrome offered, and still to be added (12-27); a proposed session in a narrow window (12-26); four question reminders; the update and the account (12-26); a private chat (12-24); a card's note, four (12-24); a session the agent proposes (12-24); a terminal the agent opened, and its sign on the closed panel (12-24); the pointer on another tab's cross, in both rows and on a narrow tab (12-24); Settings while a session waits under it (12-24); what the session made, in the panel, and one of its files shown there (12-24); the pointer on a narrow tab (12-24); a message of a chat written anew (12-24); the whole window at three widths, alone and with two menus, the menus two presses deep, a command and a message opened (12-24); six of the Routines page and ten of projects (12-23); the sidebar at its narrowest, at two sizes (12-24); the seven chats (12-23); the four chats (12-23); the commands while a question waits (12-23); the two of the sign that floats a page (12-23); the search window's eleven and the two buttons (12-23); the browser panel's dev servers, at two sizes; the card for removing an environment that is off, the menu of the environment under the box, at two sizes (12-23); messages to write next, one turn's changes and the two views of a transcript (12-23); the side chat's five and the new session's place (12-23); a page that didn't load, at two sizes (12-23); the three of changed files (12-23); a session with a level of its own (12-23); the open tab's picture and the two shards' (12-23); // the status-line screen (two sizes) removed 12-20; // with the project tab, the panel tabs named after what they show (two sizes), with settings-keys, the Files header at 460 px and the three-card stack's two, with the hidden sidebar's screens, with the panel-filling screens (two stories, two sizes), with the layers' four, the panel edge's seven and the tab strip's screens (seven stories, two sizes: the start-page one has no toggles), and the session window's two (a session window and the main window beside it, two sizes)
  });
});
