// The library's page beside the real editors (`file.view`) and with a page a session made, in the packaged app: files put in a coding
// session's outputs folder, pressed in the library, shown there and left on disk as they were.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, layerDocs, treeDocs, until, type ExampleCtx } from "./example-steps";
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

async function press(ctx: ExampleCtx, what: string, selector: string, text?: string): Promise<void> {
  const at = await until(what, 60_000, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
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
    await press(ctx, `${f.name} in the library`, `[data-item=${JSON.stringify(`o.${session}.${f.name}`)}]`);
    const started = Date.now();
    await until(`${f.name} in its viewer`, 240_000, async () => {
      for (const d of await layerDocs(ctx.cdp, plugin)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(`${f.view}[data-shown]`)})`).catch(() => false)) === true) return true;
      return undefined;
    }, async () => {
      await shot(ctx, `library-${f.name}`);
      const states: string[] = [];
      for (const d of await layerDocs(ctx.cdp, plugin)) states.push(String(await ctx.cdp.evaluate(d.session, "document.body.innerText.slice(0, 300)").catch(() => "no answer")));
      return states.join(" || ");
    });
    await shot(ctx, `library-${f.name}`);
    const now = readFileSync(join(folder, f.name));
    if (createHash("sha256").update(now).digest("hex") !== createHash("sha256").update(f.bytes).digest("hex")) fail(`${f.name} changed on disk while it was looked at`);
    said.push(`${f.name} shown in ${Date.now() - started} ms, unchanged on disk`);
  }
  if (page) {
    await press(ctx, "shop.html in the library", `[data-item=${JSON.stringify(`o.${session}.shop.html`)}]`);
    const doc = await until("the made page with its script run", 60_000, async () => (await ctx.cdp.documents()).find((d) => d.url.startsWith("moss-app://") && d.text.includes("script=ran")), () => dumpFrames(ctx.cdp));
    if (!doc.text.includes("Made shop") || !/around=blocked net=blocked kept=blocked/.test(doc.text)) fail(`the made page says: ${doc.text.slice(0, 200)}`);
    await shot(ctx, "library-shop");
    said.push(`shop.html shown as the page (${/script=.*/.exec(doc.text)?.[0] ?? ""})`);
    await press(ctx, "Source", ".cl-library__act", "=Source");
    await until("the page gone and its source there", 30_000, async () => {
      if ((await ctx.cdp.documents()).some((d) => d.url.startsWith("moss-app://") && d.text.includes("script=ran"))) return undefined;
      for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, "(document.querySelector('.cl-library__text') || {}).textContent || ''").catch(() => "")) === MADE_PAGE) return true;
      return undefined;
    });
    said.push("its source shows in its place");
  }
  return said.join("; ");
}

/** New, from the library's page: a sheet saved once lies in the person's own folder, and is listed as theirs. The page is up. */
export async function makesInLibrary(ctx: ExampleCtx): Promise<string> {
  const own = `${ctx.home}-library`;
  if (existsSync(own)) fail(`${own} is there before anything was saved`);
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
  await press(ctx, "the saved sheet in the list", ".cl-library__file", "Untitled sheet.xlsx");
  if (readFileSync(file).subarray(0, 2).toString() !== "PK") fail("what was saved isn't a workbook");
  return `New: Sheets saved ${readFileSync(file).length} bytes as "Untitled sheet.xlsx" in the person's own folder, made at that save, and the library lists it`;
}
