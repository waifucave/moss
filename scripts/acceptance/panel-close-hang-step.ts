// Lane CE12: the window keeps answering when a coding session starts just after the person closes the MOSS Editor panel. On a Linux
// runner (CE9's runs 49819402413 and 49823829691) a session started from outside about 2.5 s after that close left the app's window
// answering nothing, for good, in two runs out of three. This row does what those runs did, several times over: the panel opened on
// the session's folder (its frame on the editor's server), closed by the person's press, and a new coding session started from
// outside (`agent.start`, straight to the engine) between 1 and 3 s later; then the window must answer the run's DevTools within a
// bound, over and over for a while. A window that stops answering fails the row, which then prints the main process's JavaScript
// stack the test build wrote (hang-stack.ts) and points at the stall report's native stacks (stall-watch.ts).
//
// Runs in the editor unit right after its folder row, where CE9's runs hung. Evidence lines are `hang <os> <fact>=<value>`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { ensureCodingSession, toCodingSession } from "./ui-steps";

export const PANEL_CLOSE_HANG_STEP = "editor: the window keeps answering when a coding session starts from outside one to three seconds after the person closes the MOSS Editor panel (five times over, each time the window answers within the bound for ten seconds after the start)";

const TITLE = "MOSS Editor";
const ROUNDS = 5;
/** The longest a window may take to answer one plain question (a person's window that stops answering for this long looks frozen). */
export const ANSWER_BOUND_MS = 5_000;
/** How long after each start the window is asked, again and again. */
const WATCH_MS = 10_000;

const osName = (): string => (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux");
const out = (line: string): void => console.error(`hang ${osName()} ${line.replace(/\s+/g, " ").slice(0, 900)}`);

/** The gap between the close and the start in round `i` (1-based): spread over 1 to 3 s, where CE9's start came at about 2.5 s. */
export const gapFor = (i: number, rounds = ROUNDS): number => Math.round(1_000 + ((i - 1) * 2_000) / Math.max(1, rounds - 1));

/** The test build's stack file (run.ts gives every app `<root>/logs/main-hang-stacks.txt`; the MOSS home is `<root>/user/.moss`). */
const stackFile = (ctx: ExampleCtx): string => join(dirname(dirname(ctx.home)), "logs", "main-hang-stacks.txt");

/** One plain question to a document, answered within `ms` or not. */
async function answers(ctx: ExampleCtx, session: string, ms: number): Promise<boolean> {
  const asked = ctx.cdp.evaluate(session, "1 + 1").then((v) => v === 2, () => false);
  return Promise.race([asked, sleep(ms).then(() => false)]);
}

/** The panel's frame on the editor's server, once the panel has one. */
async function frameOn(ctx: ExampleCtx): Promise<string | undefined> {
  for (const d of await layerDocs(ctx.cdp, "vscode")) {
    const v = await ctx.cdp.evaluate(d.session, "(document.querySelector('iframe[data-vscode=frame]') || {}).src || ''").catch(() => "");
    if (typeof v === "string" && /^http:\/\/127\.0\.0\.1:\d+\//.test(v)) return v;
  }
  return undefined;
}

export async function panelCloseHangStep(ctx: ExampleCtx): Promise<string> {
  const code = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("no coding session");
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  const stacksBefore = existsSync(stackFile(ctx)) ? readFileSync(stackFile(ctx), "utf8").length : 0;
  out(`stack_file_watching=${existsSync(stackFile(ctx)) && readFileSync(stackFile(ctx), "utf8").includes("watching the main thread")}`);
  const seen: string[] = [];
  for (let i = 1; i <= ROUNDS; i++) {
    await toCodingSession(ctx.cdp, code, async (what, selector, text, ms) => {
      const at = await until(what, ms ?? 30_000, async () => { for (const d of await treeDocs(ctx.cdp)) { const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined); if (c !== undefined) return { s: d.session, c }; } return undefined; });
      await ctx.cdp.click(at.s, at.c.x, at.c.y);
      await sleep(500);
    });
    await openOwnPanel(ctx.cdp, TITLE, 60_000);
    await until("the panel's frame on the editor's server", 60_000, () => frameOn(ctx));
    // The window's own document, read before the close: asked after it, it must answer.
    const root = (await treeDocs(ctx.cdp))[0]?.session ?? fail("the window has no document");
    await closeOwnPanel(ctx.cdp, TITLE, 30_000);
    const gap = gapFor(i);
    await sleep(gap);
    const folder = `alpha-hang-${i}`;
    mkdirSync(join(dirname(ctx.home), folder), { recursive: true });
    writeFileSync(join(dirname(ctx.home), folder, "a.txt"), "a\n");
    const t0 = Date.now();
    const started = await ctx.rpc.request<{ session?: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}` }, 60_000);
    const startMs = Date.now() - t0;
    let worst = 0;
    let asked = 0;
    for (const end = Date.now() + WATCH_MS; Date.now() < end;) {
      const a0 = Date.now();
      const ok = await answers(ctx, root, ANSWER_BOUND_MS);
      asked++;
      worst = Math.max(worst, Date.now() - a0);
      if (!ok) {
        const stacks = existsSync(stackFile(ctx)) ? readFileSync(stackFile(ctx), "utf8").slice(stacksBefore) : "";
        out(`round=${i} gap_ms=${gap} start_ms=${startMs} answered=false after_asks=${asked}`);
        // Give the test build's watch time to take its stacks (it pauses the thread 2 s into a stall), then print them.
        await sleep(6_000);
        const later = existsSync(stackFile(ctx)) ? readFileSync(stackFile(ctx), "utf8").slice(stacksBefore) : stacks;
        out(`main_js_stacks=${later === "" ? "none written" : later.replace(/\n/g, " | ").slice(0, 3000)}`);
        fail(`round ${i}: the window didn't answer within ${ANSWER_BOUND_MS / 1000} s, ${Date.now() - t0 - 6_000} ms after a coding session (${started.session ?? "?"}) was started ${gap} ms after the panel's close; the main process's JavaScript stacks are in the log (hang ${osName()} main_js_stacks) and the stall report holds its native stacks`);
      }
      await sleep(300);
    }
    seen.push(`round ${i}: start ${gap} ms after the close, answered ${asked} times, slowest ${worst} ms`);
    out(`round=${i} gap_ms=${gap} start_ms=${startMs} answered=true asks=${asked} slowest_ms=${worst}`);
  }
  return `editor ${osName()}: ${ROUNDS} times the MOSS Editor panel was opened and closed by a press and a coding session started from outside 1 to 3 s later; the window answered every time (${seen.join("; ")})`;
}
