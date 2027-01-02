// A walk through MOSS Code's real window as a person makes it, with the ordinary mishaps: a long draft in Japanese with emoji and one very long word, the
// window loaded again in the middle of it, Return and Escape while a word is still being converted (a composition the browser itself holds), and the
// pages in a narrow and a very wide window. It goes on past what it finds and fails once, with all of it. What the two sizes show (controls cut off at a
// side) and what a part of the window threw are said in the row's words and fail nothing: they are looked at, not gated.
import { picture } from "./code-voice-step";
import { clickTree, fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { ensureCodingSession, toCodingSession } from "./ui-steps";

export const CODE_WALK_STEP = "a walk through MOSS Code's window: a long draft in Japanese with emoji and one very long word is still in the box after the window is loaded again; Return while a word is being converted sends nothing; Escape while one is being converted leaves the New project window and Settings open; its pages are walked in a window 800 wide and in one 2560 wide";

const DRAFT = `長い下書きです。あとで送ります 🎉👩‍💻 ${"nagainamae".repeat(30)} おわり`;
const BOX = ".cl-composer textarea";
const SIZES = [{ width: 800, height: 600 }, { width: 2560, height: 1440 }];
/** The window's pages, by what their button in the sidebar says. */
const PAGES = ["New session", "Projects", "Routines", "Library", "Plugins"];

/** Controls and headings that reach past their document's side, outside anything that scrolls sideways. */
const CUT = `(() => {
  const scrolls = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const x = getComputedStyle(p).overflowX; if ((x === 'auto' || x === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  return [...document.querySelectorAll('button, input, textarea, select, h1, h2, h3, [role=tab], [role=menuitem]')].filter((e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width === 0 || r.height === 0 || s.visibility === 'hidden' || e.closest('[hidden], [inert], [aria-hidden=true]')) return false;
    return (r.right > innerWidth + 1 || r.left < -1) && !scrolls(e);
  }).slice(0, 6).map((e) => (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 40));
})()`;

export async function codeWalkStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [], found: string[] = [];
  const session = (await ensureCodingSession(ctx)) ?? fail("this run could not start a coding session");
  const toSession = async () => { await toSessionTab(ctx); await toCodingSession(cdp, session, (what, selector, text, ms) => clickTree(cdp, what, selector, text, ms)); };
  /** The first tree document where `selector` is drawn. */
  const holding = async (selector: string): Promise<string | undefined> => {
    for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e !== null && e.getClientRects().length > 0; })()`).catch(() => false)) === true) return d.session;
    return undefined;
  };
  const drawn = (what: string, selector: string) => until(what, 30_000, () => holding(selector));
  const value = async (selector: string): Promise<string | undefined> => {
    const doc = await holding(selector);
    return doc === undefined ? undefined : String(await cdp.evaluate(doc, `document.querySelector(${JSON.stringify(selector)}).value`));
  };
  const focus = async (doc: string, selector: string) => { await cdp.evaluate(doc, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select?.(); })()`); };
  /** Whether the page saw the last key press as one made while a word was being converted: without that a check below proves nothing. */
  const watchKeys = (doc: string) => cdp.evaluate(doc, "(() => { window.__walkComposing = undefined; addEventListener('keydown', (e) => { window.__walkComposing = e.isComposing || e.keyCode === 229; }, { capture: true, once: true }); })()");
  const sawComposing = async (doc: string) => { const saw = await cdp.evaluate(doc, "window.__walkComposing").catch(() => undefined); if (saw !== true) fail(`the driver's key didn't reach the page as one made during a conversion (${saw === false ? "it arrived as a plain key" : "no key arrived"})`); };
  const page = (name: string, ms?: number) => clickTree(cdp, `the sidebar's ${name}`, ".cl-sidebar__action", name, ms);
  const key = async (doc: string, name: "Enter" | "Escape" | "Backspace") => {
    const code = name === "Enter" ? 13 : name === "Escape" ? 27 : 8;
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code }, doc);
  };
  /** A word on its way through the input method: the browser holds it as a composition until `insertText` ends it. */
  const composing = async (doc: string, word: string) => cdp.send("Input.imeSetComposition", { text: word, selectionStart: word.length, selectionEnd: word.length }, doc);
  const turns = async () => (await rpc.request<{ events: { type: string }[] }>("session.history", { id: session, limit: 200 })).events.filter((e) => e.type === "user_message").length;
  const part = async (what: string, run: () => Promise<string>) => {
    try { done.push(await run()); }
    catch (err) { found.push(`${what}: ${err instanceof Error ? err.message.slice(0, 400) : String(err)}`); await picture(ctx, `walk-${what.replace(/\W+/g, "-")}`).catch(() => undefined); }
  };
  const errorsBefore = cdp.console.length;

  await part("a draft and a reload", async () => {
    await toSession();
    const doc = await drawn("the message box", BOX);
    await focus(doc, BOX);
    await cdp.send("Input.insertText", { text: DRAFT }, doc);
    await until("the draft in the box", 10_000, async () => ((await value(BOX)) === DRAFT ? true : undefined));
    const wide = await cdp.evaluate(doc, `(() => { const e = document.querySelector('${BOX}'); const r = e.getBoundingClientRect(); return e.scrollWidth - e.clientWidth > 1 || r.right > innerWidth + 1; })()`);
    if (wide === true) fail("the very long word pushes the message box sideways");
    await picture(ctx, "walk-draft");
    const own = cdp.mainPage() ?? fail("the window's own page isn't there");
    await cdp.send("Page.reload", {}, own);
    await sleep(3_000);
    await toSession();
    await until("the draft after the reload", 30_000, async () => ((await value(BOX)) === DRAFT ? true : undefined), async () => `the box holds ${JSON.stringify(await value(BOX))?.slice(0, 120)}`);
    return "a long draft stayed in the box through a reload of the window";
  });

  await part("Return while a word is converted", async () => {
    await toSession();
    const doc = await drawn("the message box", BOX);
    await focus(doc, BOX);
    await key(doc, "Backspace");
    const before = await turns();
    await composing(doc, "てんき");
    await watchKeys(doc);
    await key(doc, "Enter");
    await sleep(2_000);
    await sawComposing(doc);
    if ((await turns()) !== before) fail("Return while the word was being converted sent the message");
    // (A DevTools key is not one main counts as the person's: a box that did try to send would be refused, and would say so.)
    if ((await cdp.evaluate(doc, "/wasn[’']t sent/.test(document.body.innerText)")) === true) fail("Return while the word was being converted tried to send the message");
    await cdp.send("Input.insertText", { text: "天気" }, doc);
    const held = (await value(BOX)) ?? "";
    await focus(doc, BOX);
    await key(doc, "Backspace");
    if (!held.includes("天気")) fail(`after the conversion the box holds ${JSON.stringify(held)}`);
    return "Return during a conversion sent nothing and the word stayed";
  });

  await part("Escape while a word is converted, in New project", async () => {
    await toSessionTab(ctx);
    await page("Projects");
    await clickTree(cdp, "New project", "button", "New project");
    const doc = await drawn("the New project window", "#cv-project-name");
    await focus(doc, "#cv-project-name");
    await composing(doc, "おみせ");
    await watchKeys(doc);
    await key(doc, "Escape");
    await sleep(800);
    await sawComposing(doc);
    if ((await holding("#cv-project-name")) === undefined) fail("Escape that cancelled the conversion closed the window");
    await cdp.send("Input.insertText", { text: "お店" }, doc);
    await key(doc, "Escape");
    await sleep(800);
    if ((await value("#cv-project-name")) !== "お店") fail("Escape with a name typed lost it");
    await clickTree(cdp, "its cross", ".cl-over__close");
    await until("the window closed", 10_000, async () => ((await holding("#cv-project-name")) === undefined ? true : undefined));
    return "the New project window stayed through both, with the name, and its cross closed it";
  });

  await part("Escape while a word is converted, in Settings", async () => {
    await toSessionTab(ctx);
    await clickTree(cdp, "the Settings button", "button[aria-label=Settings]");
    const search = "[data-code-settings] .cl-settings__nav .cl-settings__search-input";
    const doc = await drawn("Settings' search", search);
    await focus(doc, search);
    await composing(doc, "もじ");
    await watchKeys(doc);
    await key(doc, "Escape");
    await sleep(800);
    await sawComposing(doc);
    if ((await holding(search)) === undefined) fail("Escape that cancelled the conversion closed Settings");
    await cdp.send("Input.insertText", { text: "文字" }, doc);
    await focus(doc, search);
    await key(doc, "Backspace");
    await key(doc, "Escape");
    await until("Settings closed by Escape", 10_000, async () => ((await holding(search)) === undefined ? true : undefined));
    return "Settings stayed open through it";
  });

  /** Looked at, not gated: said in the row's words. */
  const seen: string[] = [];
  await part("narrow and very wide windows", async () => {
    await toSessionTab(ctx);
    const root = (await cdp.documents()).find((d) => d.url === "moss-core://app/")?.session ?? fail("the window's own document isn't there");
    const cut: string[] = [];
    try {
      for (const size of SIZES) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: false }, root);
        await sleep(1_500);
        for (const name of ["the session", ...PAGES]) {
          if (name === "the session") await toSession();
          // (A narrow window may fold the sidebar away: a page whose button isn't on screen is left out and said.)
          else if (!(await page(name, 8_000).then(() => true, () => false))) { cut.push(`${size.width}: no "${name}" button on screen`); continue; }
          await sleep(1_200);
          for (const d of await treeDocs(cdp)) {
            const over = (await cdp.evaluate(d.session, CUT).catch(() => [])) as string[];
            if (over.length > 0) cut.push(`${size.width} ${name}: ${over.join(", ")}`);
          }
          await picture(ctx, `walk-${size.width}-${name.replace(/\W+/g, "-")}`);
        }
      }
    } finally {
      await cdp.send("Emulation.clearDeviceMetricsOverride", {}, root).catch(() => undefined);
    }
    if (cut.length > 0) seen.push(`cut off: ${[...new Set(cut)].join("; ")}`);
    return `walked the session and ${PAGES.join(", ")} at ${SIZES.map((s) => s.width).join(" and ")} wide`;
  });

  const thrown = cdp.console.slice(errorsBefore).filter((c) => c.level.startsWith("exception"));
  if (thrown.length > 0) seen.push(`thrown in the window: ${[...new Set(thrown.map((c) => c.text.slice(0, 200)))].slice(0, 6).join(" | ")}`);
  await toSessionTab(ctx).catch(() => undefined);
  if (found.length > 0) fail(`${found.join(" || ")} (passed: ${done.join("; ") || "nothing"}${seen.length > 0 ? `; looked at: ${seen.join("; ")}` : ""})`);
  return `${done.join("; ")}${seen.length > 0 ? `; looked at: ${seen.join("; ")}` : ""}`;
}
