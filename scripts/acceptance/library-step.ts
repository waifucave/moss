// The library's page beside the real editors (`file.view`) and with a page a session made, in the packaged app: files put in a coding
// session's outputs folder, pressed in the library, shown there and left on disk as they were.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, layerDocs, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames } from "./ui-steps";
import { shot } from "./window-open";

/** A page that says what it could do: run its script, read the window around it, reach the network. */
export const MADE_PAGE = `<!doctype html><title>Shop</title><body style="font:20px sans-serif;background:#fdf6ec"><h1>Made shop</h1><p id="said">no script</p><script>
(async () => {
  let around = "blocked", net = "blocked", kept = "blocked";
  try { if (parent.document.title !== undefined) around = "open"; } catch (e) {}
  try { await fetch("https://example.com/"); net = "open"; } catch (e) {}
  try { localStorage.setItem("a", "1"); kept = "open"; } catch (e) {}
  document.getElementById("said").textContent = "script=ran around=" + around + " net=" + net + " kept=" + kept;
})();
</script></body>`;

/** What the library's page shows, for a press that finds nothing: the window's size, the file beside the list, and each file listed with its place. */
async function listed(ctx: ExampleCtx): Promise<string> {
  const js = `(() => { const l = document.querySelector('.cl-library'); if (!l) return ''; const at = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); };
    return 'window ' + innerWidth + 'x' + innerHeight + '; the page at ' + at(l) + '; beside: ' + (document.querySelector('.cl-library__beside')?.getAttribute('aria-label') ?? 'nothing') + '; listed: ' + [...document.querySelectorAll('[data-item]')].slice(0, 12).map((e) => e.getAttribute('data-item') + ' at ' + at(e)).join(' | '); })()`;
  await shot(ctx, "library-press");
  const said = (await Promise.all((await treeDocs(ctx.cdp)).map((d) => ctx.cdp.evaluate(d.session, js).catch(() => "")))).filter((x) => typeof x === "string" && x !== "");
  return said.length === 0 ? `the library's page isn't there: ${await dumpFrames(ctx.cdp)}` : said.join(" || ");
}

/** Pressed once it stands still: at the same place in two looks (a list that has just changed its width moves everything in it). */
async function press(ctx: ExampleCtx, what: string, selector: string, text?: string): Promise<{ x: number; y: number }> {
  let last: { x: number; y: number } | undefined;
  const at = await until(what, 60_000, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c === undefined) continue;
      const still = last !== undefined && Math.abs(last.x - c.x) < 1 && Math.abs(last.y - c.y) < 1;
      last = c;
      return still ? { session: d.session, c } : undefined;
    }
    return undefined;
  }, () => listed(ctx));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  return at.c;
}

/** The list on show. In a narrow window (a runner's on Windows is 1024 wide) a picked file stands in the list's place, and closing it brings the list back. */
export const LIST_COVERED = "(() => { const page = document.querySelector('.cl-library[data-beside] > .cl-library__page'); return page !== null && getComputedStyle(page).display === 'none'; })()";
async function toList(ctx: ExampleCtx): Promise<void> {
  const covered = async (): Promise<boolean> => (await Promise.all((await treeDocs(ctx.cdp)).map((d) => ctx.cdp.evaluate(d.session, LIST_COVERED).catch(() => false)))).includes(true);
  if (!(await covered())) return;
  await press(ctx, "Close on the file that covers the list", ".cl-library__close");
  await until("the list back once the file is closed", 30_000, async () => ((await covered()) ? undefined : true));
}

/** A file pressed in the list, and there beside it. A press that opens nothing is said as that, with where it went and what stands there now. */
async function pressFile(ctx: ExampleCtx, session: string, name: string): Promise<void> {
  const item = `[data-item=${JSON.stringify(`o.${session}.${name}`)}]`;
  await toList(ctx);
  const at = await press(ctx, `${name} in the library`, item);
  const seen = async (js: string): Promise<string[]> => (await Promise.all((await treeDocs(ctx.cdp)).map((d) => ctx.cdp.evaluate(d.session, js).catch(() => "")))).filter((x): x is string => typeof x === "string" && x !== "");
  await until(`${name} beside the list after a press on it at ${Math.round(at.x)},${Math.round(at.y)}`, 30_000, async () => ((await seen("document.querySelector('.cl-library__beside')?.getAttribute('aria-label') ?? ''")).includes(name) ? true : undefined),
    async () => (await seen(`(() => { if (!document.querySelector('.cl-library')) return ''; const r = document.querySelector(${JSON.stringify(item)})?.getBoundingClientRect(), e = document.elementFromPoint(${at.x}, ${at.y}); return "beside: " + (document.querySelector('.cl-library__beside')?.getAttribute('aria-label') ?? "nothing") + "; the file stands at " + (r ? Math.round(r.top) + ".." + Math.round(r.bottom) : "no place") + "; at the press now: " + (e?.closest('[data-item]')?.getAttribute('data-item') ?? e?.className ?? "nothing"); })()`)).join(" || "));
}

export interface Shown { name: string; bytes: Uint8Array; /** The viewer's element once the file shows in it. */ view: string }

/** Each file shown in its viewer, and with `page` a made page as the page; what is said of it. */
export async function showsInLibrary(ctx: ExampleCtx, session: string, plugin: string, files: readonly Shown[], page = false): Promise<string> {
  const folder = join(ctx.home, "outputs", session);
  mkdirSync(folder, { recursive: true });
  for (const f of files) writeFileSync(join(folder, f.name), f.bytes);
  if (page) writeFileSync(join(folder, "shop.html"), MADE_PAGE);
  await press(ctx, "the sidebar's Library", ".cl-sidebar__action", "=Library");
  const said: string[] = [];
  for (const f of files) {
    await pressFile(ctx, session, f.name);
    const started = Date.now();
    const refused = await until(`${f.name} in its viewer`, 240_000, async () => {
      for (const d of await layerDocs(ctx.cdp, plugin)) {
        const is = await ctx.cdp.evaluate(d.session, `(() => { const v = document.querySelector(${JSON.stringify(f.view)}); return v?.hasAttribute("data-shown") ? "shown" : v?.querySelector("[data-view-failed]")?.textContent ?? ""; })()`).catch(() => "");
        if (is === "shown") return { why: undefined };
        // What it says to the person is its last word until they press: no use in waiting on.
        if (typeof is === "string" && is !== "") return { why: is };
      }
      return undefined;
    }, async () => {
      await shot(ctx, `library-${f.name}`);
      const states: string[] = [];
      for (const d of await layerDocs(ctx.cdp, plugin)) states.push(String(await ctx.cdp.evaluate(d.session, "document.body.innerText.slice(0, 300)").catch(() => "no answer")));
      return states.join(" || ");
    });
    await shot(ctx, `library-${f.name}`);
    if (refused.why !== undefined) fail(`${f.name} in its viewer: ${refused.why}`);
    const now = readFileSync(join(folder, f.name));
    if (createHash("sha256").update(now).digest("hex") !== createHash("sha256").update(f.bytes).digest("hex")) fail(`${f.name} changed on disk while it was looked at`);
    said.push(`${f.name} shown in ${Date.now() - started} ms, unchanged on disk`);
  }
  if (page) {
    await pressFile(ctx, session, "shop.html");
    const doc = await until("the made page with its script run", 60_000, async () => (await ctx.cdp.documents()).find((d) => d.url.startsWith("moss-app://") && d.text.includes("script=ran")), () => dumpFrames(ctx.cdp));
    if (!doc.text.includes("Made shop") || !/around=blocked net=blocked kept=blocked/.test(doc.text)) fail(`the made page says: ${doc.text.slice(0, 200)}`);
    await shot(ctx, "library-shop");
    said.push(`shop.html shown as the page (${/script=.*/.exec(doc.text)?.[0] ?? ""})`);
    await press(ctx, "Source", ".cl-library__act", "=Source");
    await until("the page gone and its source there", 30_000, async () => {
      if ((await ctx.cdp.documents()).some((d) => d.url.startsWith("moss-app://") && d.text.includes("script=ran"))) return undefined;
      for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, "(document.querySelector('.cl-library__text') || {}).textContent || ''").catch(() => "")) === MADE_PAGE) return true;
      return undefined;
    }, async () => {
      const page = (await ctx.cdp.documents()).some((d) => d.url.startsWith("moss-app://") && d.text.includes("script=ran"));
      const text = (await Promise.all((await treeDocs(ctx.cdp)).map((d) => ctx.cdp.evaluate(d.session, "document.querySelector('.cl-library__text')?.textContent ?? ''").catch(() => "")))).join("");
      return `the page is ${page ? "still there" : "gone"}; beside the list: ${text === "" ? "no source" : text.slice(0, 200)}`;
    });
    said.push("its source shows in its place");
  }
  return said.join("; ");
}

/** New, from the library's page: a sheet saved once lies in the person's own folder, and is listed as theirs. The page is up. */
export async function makesInLibrary(ctx: ExampleCtx): Promise<string> {
  // As on a person's own computer: the run's home is `.moss` in its user's home (`ownFolder`).
  const own = join(ctx.userHome, "MOSS", "Library");
  if (existsSync(own)) fail(`${own} is there before anything was saved`);
  await toList(ctx);
  await press(ctx, "New", ".cl-library .cl-page__button[data-main]", "New");
  await press(ctx, "Sheets in the New menu", "[role=menuitem]", "Sheets");
  const editor = await until("the new sheet's editor", 240_000, async () => {
    for (const d of await layerDocs(ctx.cdp, "office")) if ((await ctx.cdp.evaluate(d.session, "!!document.querySelector('[data-office-panel=gridcraft][data-office-state=ready] [data-quiet-main]:not([disabled])')").catch(() => false)) === true) return d.session;
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await shot(ctx, "library-new");
  if (existsSync(own)) fail("the folder was made before the first save");
  const file = join(own, "Untitled sheet.xlsx");
  // Save is in the menu of the file's name.
  for (const [what, selector] of [["the menu of the new sheet's name", "[data-quiet-file]"], ["Save in it", "[data-office-save]"]] as const) {
    const at = await until(what, 30_000, () => ctx.cdp.centerOf(editor, selector).catch(() => undefined));
    await ctx.cdp.click(editor, at.x, at.y);
  }
  await until("the saved sheet on disk", 60_000, async () => (existsSync(file) ? true : undefined), async () => String(await ctx.cdp.evaluate(editor, "document.body.innerText.slice(0, 300)").catch(() => "no answer")));
  await until("the new sheet without its unsaved mark", 30_000, async () => ((await ctx.cdp.evaluate(editor, "!document.querySelector('[data-office-dirty]')").catch(() => false)) === true ? true : undefined));
  // The page hears of the save a moment later: closed before that, it would ask about it.
  await sleep(1_000);
  await toList(ctx);
  await press(ctx, "the saved sheet in the list", ".cl-library__file", "Untitled sheet.xlsx");
  if (readFileSync(file).subarray(0, 2).toString() !== "PK") fail("what was saved isn't a workbook");
  return `New: Sheets saved ${readFileSync(file).length} bytes as "Untitled sheet.xlsx" in the person's own folder, made at that save, and the library lists it`;
}

export interface Renamed {
  plugin: "office" | "creative"; /** The editor's id. */ app: string;
  /** The file, the name typed for it, and one that is taken; each with the ending `ext`. */
  name: string; to: string; taken: string; ext: string; bytes: Uint8Array;
  /** A change made in the open editor, as a statement in its page. */
  edit: string;
  /** Whether the saved file has the change. */
  has(bytes: Uint8Array): boolean;
}

/** A file of the person's own, renamed in its editor beside the library's list while a change in it isn't saved: the page, the list, the disk and a
 *  later opening go by the new name, the change stays and is saved there; a taken name is said and changes nothing. */
export async function renamesInLibrary(ctx: ExampleCtx, r: Renamed): Promise<string> {
  const own = join(ctx.userHome, "MOSS", "Library"), at = (stem: string) => join(own, `${stem}.${r.ext}`);
  const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  mkdirSync(own, { recursive: true });
  writeFileSync(at(r.name), r.bytes);
  writeFileSync(at(r.taken), r.bytes);
  const before = hash(at(r.name)), root = `[data-${r.plugin}-panel=${r.app}]`;
  const shell = async <T>(js: string): Promise<T | undefined> => {
    for (const d of await treeDocs(ctx.cdp)) { const v = await ctx.cdp.evaluate(d.session, `document.querySelector('.cl-library') ? (${js}) : null`).catch(() => null); if (v !== null && v !== undefined) return v as T; }
    return undefined;
  };
  const page = async () => ({ beside: await shell<string>("document.querySelector('.cl-library__beside')?.getAttribute('aria-label') ?? ''"), list: await shell<string[]>("[...document.querySelectorAll('.cl-library__name')].map((e) => e.textContent)") });
  const saying = async () => JSON.stringify(await page());
  /** The editor once it shows the file of that name. */
  const editorOf = (name: string) => until(`${name} open in its editor`, 240_000, async () => {
    for (const d of await layerDocs(ctx.cdp, r.plugin)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector('${root}[data-${r.plugin}-state=ready] [data-quiet-main]:not([disabled])') && document.querySelector('${root} .${r.plugin}__name')?.textContent === ${JSON.stringify(name)}`).catch(() => false)) === true) return d.session;
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  const inEditor = (session: string, js: string) => ctx.cdp.evaluate(session, js).catch(() => undefined);
  const pressIn = async (session: string, what: string, selector: string) => {
    const c = await until(what, 30_000, () => ctx.cdp.centerOf(session, selector).catch(() => undefined));
    await ctx.cdp.click(session, c.x, c.y);
  };
  const rename = async (session: string, to: string) => {
    await pressIn(session, "the file's name over the page", `${root} [data-quiet-file]`);
    await pressIn(session, "Rename…", `${root} [data-quiet-rename]`);
    await until("the name to write in", 10_000, async () => ((await inEditor(session, `document.activeElement instanceof HTMLInputElement && !!document.activeElement.closest('${root}')`)) === true ? true : undefined));
    // The name is selected without its ending: typing replaces it.
    await ctx.cdp.send("Input.insertText", { text: to }, session);
    for (const type of ["keyDown", "keyUp"]) await ctx.cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, session);
  };
  const dirty = async (session: string) => (await inEditor(session, `!!document.querySelector('${root} [data-${r.plugin}-dirty]')`)) === true;
  const [was, now, other] = [`${r.name}.${r.ext}`, `${r.to}.${r.ext}`, `${r.taken}.${r.ext}`];

  await press(ctx, "the sidebar's Library", ".cl-sidebar__action", "=Library");
  await press(ctx, `${was} in the list`, ".cl-library__file", was);
  const editor = await editorOf(was);
  await ctx.cdp.evaluate(editor, `(void ${r.edit}, true)`);
  await until("the unsaved mark after the change", 30_000, async () => ((await dirty(editor)) ? true : undefined));

  await rename(editor, r.taken);
  const refused = await until("what is said of the taken name", 30_000, async () => { const s = await inEditor(editor, `(document.querySelector('${root} [data-${r.plugin}-note]') || {}).textContent || ''`); return typeof s === "string" && s.includes("Not renamed") ? s : undefined; });
  if (!refused.includes(`there is already a ${other}`)) fail(`of the taken name it says: ${refused}`);
  if (hash(at(r.name)) !== before || hash(at(r.taken)) !== before) fail("a refused rename changed a file");

  await rename(editor, r.to);
  await until(`the page and its list with ${now}`, 30_000, async () => { const p = await page(); return p.beside === now && p.list?.includes(now) === true && !p.list.includes(was) ? true : undefined; }, saying);
  if ((await editorOf(now)) !== editor) fail("the editor was started again by the rename");
  if (!(await dirty(editor))) fail("the change that wasn't saved is gone after the rename");
  if (existsSync(at(r.name)) || !existsSync(at(r.to))) fail(`on disk ${was} is ${existsSync(at(r.name)) ? "still there" : "gone"} and ${now} ${existsSync(at(r.to)) ? "there" : "missing"}`);
  if (hash(at(r.to)) !== before) fail("the rename wrote the change that wasn't saved");
  await shot(ctx, `library-renamed-${r.app}`);

  await pressIn(editor, "the file's name over the page", `${root} [data-quiet-file]`);
  await pressIn(editor, "Save in its menu", `[data-${r.plugin}-save]`);
  await until(`the change in ${now}`, 60_000, async () => (hash(at(r.to)) !== before && r.has(readFileSync(at(r.to))) && !(await dirty(editor)) ? true : undefined), async () => String(await inEditor(editor, "document.body.innerText.slice(0, 300)")));
  if (existsSync(at(r.name))) fail(`the save wrote ${was} again`);

  // Left and opened again from the list, long enough for the engine to have looked at the folder. (The page hears of the save a moment later.)
  await sleep(1_000);
  await toList(ctx);
  await press(ctx, `${other} in the list`, ".cl-library__file", other);
  await editorOf(other);
  await toList(ctx);
  await press(ctx, `${now} in the list`, ".cl-library__file", now);
  await editorOf(now);
  const end = await page();
  if (end.beside !== now || end.list?.includes(was) !== false || end.list.filter((n) => n === now).length !== 1) fail(`at the end the page says ${JSON.stringify(end)}`);
  return `${was}, changed and not saved, renamed in its editor: "${refused.trim()}" for a taken name, then ${now} on the page, in the list and on disk with the change kept, saved there and opened again from the list`;
}
