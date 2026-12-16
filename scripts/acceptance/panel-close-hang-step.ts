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

export const PANEL_CLOSE_HANG_STEP = "editor: the window keeps answering when the person closes the MOSS Editor panel just after the look changed (light, dark, back to the system's) with its workbench drawn, and when a coding session starts from outside after the close (six times over, the window answering each plain question within the bound for eight seconds from the close)";

const TITLE = "MOSS Editor";
/** The delays between the look's last change and the person's press on the panel's close, one per round: row 209 ends with a look
 *  change and the next row closes the panel at once (CE9's hung runs: the stall began at that close). */
export const CLOSE_DELAYS_MS = [0, 300, 700, 1_200, 2_000, 3_000] as const;
/** The longest a window may take to answer one plain question (a person's window that stops answering for this long looks frozen). */
export const ANSWER_BOUND_MS = 5_000;
/** How long from each close the window is asked, again and again. */
const WATCH_MS = 8_000;

const osName = (): string => (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux");
const out = (line: string): void => console.error(`hang ${osName()} ${line.replace(/\s+/g, " ").slice(0, 3200)}`);

/** The test build's stack file (run.ts gives every app `<root>/logs/main-hang-stacks.txt`; the MOSS home is `<root>/user/.moss`). */
const stackFile = (ctx: ExampleCtx): string => join(dirname(dirname(ctx.home)), "logs", "main-hang-stacks.txt");
const stacksNow = (ctx: ExampleCtx): string => (existsSync(stackFile(ctx)) ? readFileSync(stackFile(ctx), "utf8") : "");

/** One plain question to a document, answered within `ms` or not. */
async function answers(ctx: ExampleCtx, session: string, ms: number): Promise<boolean> {
  const asked = ctx.cdp.evaluate(session, "1 + 1").then((v) => v === 2, () => false);
  return Promise.race([asked, sleep(ms).then(() => false)]);
}

/** The editor's workbench drawn in a frame on its server (a webview of the editor is on the same origin but holds none). */
async function workbench(ctx: ExampleCtx): Promise<string | undefined> {
  for (const f of ctx.cdp.frames.values()) {
    if ((f.type !== "iframe" && f.type !== "page") || !/^http:\/\/127\.0\.0\.1:\d+\//.test(f.url)) continue;
    if ((await ctx.cdp.evaluate(f.session, "!!document.querySelector('.monaco-workbench .part.editor')").catch(() => false)) === true) return f.session;
  }
  return undefined;
}

export async function panelCloseHangStep(ctx: ExampleCtx): Promise<string> {
  const code = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("no coding session");
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  const from = stacksNow(ctx).length;
  out(`stack_file_watching=${stacksNow(ctx).includes("watching the main thread")}`);
  const seen: string[] = [];
  for (let i = 0; i < CLOSE_DELAYS_MS.length; i++) {
    const delay = CLOSE_DELAYS_MS[i]!;
    await toCodingSession(ctx.cdp, code, async (what, selector, text, ms) => {
      const at = await until(what, ms ?? 30_000, async () => { for (const d of await treeDocs(ctx.cdp)) { const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined); if (c !== undefined) return { s: d.session, c }; } return undefined; });
      await ctx.cdp.click(at.s, at.c.x, at.c.y);
      await sleep(500);
    });
    await openOwnPanel(ctx.cdp, TITLE, 60_000);
    await until("the editor's workbench drawn in the panel", 60_000, () => workbench(ctx));
    // The look changes as row 209's do: dark, then back to the system's; the close follows the last change after `delay`.
    ctx.setAppearance?.("dark");
    await sleep(3_000);
    ctx.setAppearance?.("system");
    await sleep(delay);
    const root = (await treeDocs(ctx.cdp))[0]?.session ?? fail("the window has no document");
    const t0 = Date.now();
    await closeOwnPanel(ctx.cdp, TITLE, 30_000);
    const closeMs = Date.now() - t0;
    // A coding session started from outside 2.5 s after the close, as CE9's rows did; the window is asked all the while.
    const folder = `alpha-hang-${i + 1}`;
    mkdirSync(join(dirname(ctx.home), folder), { recursive: true });
    writeFileSync(join(dirname(ctx.home), folder, "a.txt"), "a\n");
    let started = false;
    let worst = 0;
    let asked = 0;
    for (const end = t0 + WATCH_MS; Date.now() < end;) {
      if (!started && Date.now() - t0 >= 2_500) { started = true; void ctx.rpc.request("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}` }, 60_000).catch(() => undefined); }
      const a0 = Date.now();
      const ok = await answers(ctx, root, ANSWER_BOUND_MS);
      asked++;
      worst = Math.max(worst, Date.now() - a0);
      if (!ok) {
        const at = a0 - t0;
        out(`round=${i + 1} close_after_look_ms=${delay} close_press_ms=${closeMs} answered=false first_unanswered_ask_at_ms=${at} session_started_before_it=${started}`);
        // The test build's watch pauses the thread 2 s into a stall and again 1.5 s later: give it the time, then print what it wrote.
        await sleep(7_000);
        const stacks = stacksNow(ctx).slice(from);
        out(`main_js_stacks=${stacks === "" ? "none written" : stacks.replace(/\n/g, " | ")}`);
        fail(`round ${i + 1}: the window didn't answer within ${ANSWER_BOUND_MS / 1000} s, asked ${at} ms after the person's press closed the MOSS Editor panel ${delay} ms after the look changed (a session started from outside before it: ${started}); the main process's JavaScript stacks are in the log (hang ${osName()} main_js_stacks) and the stall report holds its native stacks`);
      }
      await sleep(250);
    }
    seen.push(`round ${i + 1}: closed ${delay} ms after the look changed, answered ${asked} times, slowest ${worst} ms`);
    out(`round=${i + 1} close_after_look_ms=${delay} close_press_ms=${closeMs} answered=true asks=${asked} slowest_ms=${worst}`);
  }
  ctx.setAppearance?.("system");
  return `editor ${osName()}: ${CLOSE_DELAYS_MS.length} times the MOSS Editor panel's workbench was drawn, the look changed and the panel was closed by a press 0 to 3 s later, and a session started from outside 2.5 s after the close; the window answered every time (${seen.join("; ")})`;
}
