// Unsaved work that has its copy (plugins/office/client/kept.ts), with the real editors' pages: a page is stopped with a change in it, and the change is
// there again. The rows are the editors' own units' (office-step.ts, creative-step.ts, media-step.ts).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames } from "./ui-steps";
import { shot } from "./window-open";

export interface KeptPanel { plugin: string; /** The panel's root in the plugin's page. */ root: string; title: string }

/** A page's answer, or nothing when it gives none in a moment: one whose process ended keeps its session and never answers there. */
const said = (ctx: ExampleCtx, page: string, js: string): Promise<unknown> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([ctx.cdp.evaluate(page, js).catch(() => undefined), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 5_000); })]).finally(() => clearTimeout(timer));
};

/** The plugin's page that holds the panel. */
export async function pageOf(ctx: ExampleCtx, p: KeptPanel): Promise<string | undefined> {
  const at = [...ctx.cdp.frames.values()].filter((f) => f.type === "iframe" && f.url.startsWith(`moss-plugin://${p.plugin}/`)).map((f) => f.session);
  const has = await Promise.all(at.map((page) => said(ctx, page, `!!document.querySelector(${JSON.stringify(p.root)})`)));
  return at.find((_, i) => has[i] === true);
}

/** The process a page runs in: the one that worked while the page did nothing but count. */
async function processOf(ctx: ExampleCtx, page: string): Promise<number> {
  const worked = async () => new Map((await ctx.cdp.send<{ processInfo: { type: string; id: number; cpuTime: number }[] }>("SystemInfo.getProcessInfo")).processInfo.filter((x) => x.type === "renderer").map((x) => [x.id, x.cpuTime]));
  for (let i = 0; i < 5; i++) {
    const before = await worked();
    await ctx.cdp.evaluate(page, "(() => { const end = performance.now() + 1500; while (performance.now() < end); return 1; })()");
    const by = [...await worked()].map(([pid, t]) => ({ pid, t: t - (before.get(pid) ?? t) })).sort((a, b) => b.t - a.t);
    if (by[0] !== undefined && by[0].t > 0.7 && (by[1]?.t ?? 0) < by[0].t / 2) return by[0].pid;
  }
  return fail("the page's process couldn't be told from the others");
}

/** The unsaved work has its copy as it stands. How long it took from now. */
export async function copied(ctx: ExampleCtx, p: KeptPanel): Promise<number> {
  const from = Date.now();
  let is = "";
  await until(`${p.title}: a copy of the unsaved work`, 180_000, async () => {
    const page = await pageOf(ctx, p);
    is = page === undefined ? "no page" : String(await said(ctx, page, `document.querySelector(${JSON.stringify(p.root)}).getAttribute("data-kept")`));
    return is === "current" ? true : undefined;
  }, async () => `it says ${is}`);
  return Date.now() - from;
}

/** The panel's process ends, and another page stands in its place. */
export async function stopPage(ctx: ExampleCtx, p: KeptPanel): Promise<void> {
  const page = (await pageOf(ctx, p)) ?? fail(`the ${p.title} panel has no page to stop`), pid = await processOf(ctx, page);
  await ctx.cdp.evaluate(page, "(window.__before = true)");
  const log = ctx.appLog().length, from = Date.now();
  process.kill(pid, "SIGKILL");
  await until(`another page for ${p.title} after its own was stopped`, 60_000, async () => { const now = await pageOf(ctx, p); return now !== undefined && (await said(ctx, now, "window.__before === undefined")) === true ? true : undefined; }, async () => `the app says: ${ctx.appLog().slice(log).split("\n").filter((l) => /layer|window/.test(l)).slice(-6).join(" | ")}; ${await dumpFrames(ctx.cdp)}`);
  console.error(`kept: ${p.title}'s process ended, and another page was there after ${Date.now() - from} ms`);
}

/** What the panel says once the work is back by itself; the picture is kept. */
export async function cameBack(ctx: ExampleCtx, p: KeptPanel, note: string, label: string): Promise<string> {
  let last = "";
  const words = await until(`${p.title}: the unsaved changes back by themselves`, 240_000, async () => {
    const page = await pageOf(ctx, p);
    last = page === undefined ? "no page" : String(await said(ctx, page, `(document.querySelector(${JSON.stringify(note)}) || {}).textContent || ""`));
    return /^Your changes from .+ are back\. They aren't saved yet\.$/.test(last.trim()) ? last.trim() : undefined;
  }, async () => `it says "${last}"; ${await dumpFrames(ctx.cdp)}`);
  await shot(ctx, `kept-back-${label}`);
  return words;
}

async function pressIn(ctx: ExampleCtx, session: string, what: string, selector: string): Promise<void> {
  const c = await until(what, 30_000, () => ctx.cdp.centerOf(session, selector).catch(() => undefined));
  await ctx.cdp.click(session, c.x, c.y);
}

/** A file of the person's own, changed in its editor beside the library's list, whose page is stopped: opened again it asks. Kept, the change is there
 *  and is saved into the file; the second time discarded, the file is as it was. */
export async function offeredInLibrary(ctx: ExampleCtx, o: { app: string; file: string; bytes: Uint8Array; /** A change, as a statement in the editor's page. */ edit(mark: string): string; has(bytes: Uint8Array, mark: string): boolean }): Promise<string> {
  const own = join(ctx.userHome, "MOSS", "Library"), at = join(own, o.file), p: KeptPanel = { plugin: "office", root: `[data-office-panel=${o.app}]`, title: o.file };
  mkdirSync(own, { recursive: true });
  writeFileSync(at, o.bytes);
  const pressTree = async (what: string, selector: string, text?: string) => {
    let last: { x: number; y: number } | undefined;
    const c = await until(what, 60_000, async () => {
      for (const d of await treeDocs(ctx.cdp)) {
        const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c === undefined) continue;
        const still = last !== undefined && Math.abs(last.x - c.x) < 1 && Math.abs(last.y - c.y) < 1;
        last = c;
        return still ? { session: d.session, c } : undefined;
      }
      return undefined;
    }, () => dumpFrames(ctx.cdp));
    await ctx.cdp.click(c.session, c.c.x, c.c.y);
  };
  const is = async (js: string): Promise<boolean> => { const page = await pageOf(ctx, p); return page !== undefined && (await said(ctx, page, js)) === true; };
  const open = () => until(`${o.file} open in its editor`, 240_000, async () => ((await is(`!!document.querySelector('${p.root}[data-office-state=ready] [data-quiet-main]:not([disabled])') && document.querySelector('${p.root} .office__name')?.textContent === ${JSON.stringify(o.file)}`)) ? true : undefined), () => dumpFrames(ctx.cdp));
  const change = async (mark: string) => {
    await ctx.cdp.evaluate((await pageOf(ctx, p))!, `(void ${o.edit(mark)}, true)`);
    await until("the unsaved mark after the change", 30_000, async () => ((await is(`!!document.querySelector('${p.root} [data-office-dirty]')`)) ? true : undefined));
    const ms = await copied(ctx, p);
    await stopPage(ctx, p);
    await until(`${o.file} asks about the changes that weren't saved`, 240_000, async () => ((await is("!!document.querySelector('[data-kept-offer]')")) ? true : undefined), () => dumpFrames(ctx.cdp));
    if (!Buffer.from(readFileSync(at)).equals(Buffer.from(before))) fail(`${o.file} on disk changed though nothing was saved`);
    return ms;
  };
  let before: Uint8Array = o.bytes;
  await pressTree("the sidebar's Library", ".cl-sidebar__action", "=Library");
  await pressTree(`${o.file} in the list`, ".cl-library__file", o.file);
  await open();
  const ms = await change("KEPT-ONE ");
  await shot(ctx, "kept-offer");
  await pressIn(ctx, (await pageOf(ctx, p))!, "Keep", "[data-kept-keep]");
  await until("the question gone and the change there, unsaved", 60_000, async () => ((await is(`!document.querySelector('[data-kept-offer]') && !!document.querySelector('${p.root} [data-office-dirty]')`)) ? true : undefined));
  const page = (await pageOf(ctx, p))!;
  await pressIn(ctx, page, "the file's name over the page", `${p.root} [data-quiet-file]`);
  await pressIn(ctx, page, "Save in its menu", "[data-office-save]");
  await until(`the kept change in ${o.file}`, 60_000, async () => (o.has(readFileSync(at), "KEPT-ONE") ? true : undefined), async () => String(await ctx.cdp.evaluate(page, "document.body.innerText.slice(0, 300)").catch(() => "no answer")));
  await until("no unsaved mark after the save", 30_000, async () => ((await is(`!document.querySelector('${p.root} [data-office-dirty]')`)) ? true : undefined));
  before = readFileSync(at);
  await change("KEPT-TWO ");
  await pressIn(ctx, (await pageOf(ctx, p))!, "Discard", "[data-kept-discard]");
  await until("the question gone and nothing unsaved", 30_000, async () => ((await is(`!document.querySelector('[data-kept-offer]') && !document.querySelector('${p.root} [data-office-dirty]')`)) ? true : undefined));
  await sleep(1_000);
  if (!Buffer.from(readFileSync(at)).equals(Buffer.from(before))) fail(`Discard changed ${o.file} on disk`);
  return `${o.file} in the library, its page stopped with a change in it (copied after ${ms} ms), asked when it opened again: Keep had the change and Save wrote it into the file; with another change Discard left the file as it was`;
}
