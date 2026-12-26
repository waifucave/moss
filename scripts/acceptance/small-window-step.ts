// The window that goes small while an agent works with the screen the person sits at (packages/app-release/src/small-window.ts), on the real path: a coding
// session's js takes a picture of the whole screen through OpenSky, the engine says who has the screen, and MOSS Code's window, which shows that session, is
// measured before, meanwhile and after. On a runner of Linux or Windows: on a Mac a picture of the screen needs the person's own permission, which none has.
import { callTurn, clickTree, fail, pluginsListing, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { scaled } from "./time-scale";
import { ensureCodingSession, toCodingSession } from "./ui-steps";

export const SMALL_WINDOW_STEP = "the small window: while a coding session's agent works with the whole screen, MOSS Code's window that shows it is 380 by 520 with the conversation, its box and Stop, and is back at its own size with its list and tabs once the turn is over; its Stop pressed there ends the turn at once; made large by a press it stays large for that turn; with the switch in Settings off it stays as it is";

const ROW = "opensky:foreground", SWITCH = "computer.smallWindow";
/** One look at the screen, and then the turn's own work for a while. */
const lookFor = (ms: number) => `await cua.screen.getScreenshot({ emit: false }); await new Promise((r) => setTimeout(r, ${ms})); nodeRepl.write("LOOKED");`;

/** `first`: the run's own coding session, whose tab is in front again afterwards, as the rows that follow expect. */
export async function smallWindowStep(ctx: ExampleCtx, first: string): Promise<string> {
  if (process.platform === "darwin" || process.env.CI !== "true") return "not run: a picture of the whole screen is taken only on a runner of Linux or Windows";
  try { await until("a plugin to list js (tool.permissions)", scaled(20_000), async () => ((await pluginsListing(ctx, "js").catch(() => [])).length > 0 ? true : undefined)); } catch { return "not run: no OpenSky plugin lists js in this run"; }
  const session = (await ensureCodingSession(ctx)) ?? fail("this run could not start a coding session");
  await toCodingSession(ctx.cdp, session, (what, selector, text, ms) => clickTree(ctx.cdp, what, selector, text, ms));
  const look = async () => {
    const docs = await treeDocs(ctx.cdp);
    for (const d of docs) {
      const seen = await ctx.cdp.evaluate(d.session, `(() => { const w = document.querySelector(".cl-window"); if (!w) return null; const has = (s) => { const e = document.querySelector(s); return e !== null && e.getClientRects().length > 0; };
        return { size: innerWidth + "x" + innerHeight, small: w.hasAttribute("data-small"), stop: has(".cl-small__stop"), list: has(".cl-window__sidebar"), tabs: has(".cl-tabs"), box: has(".cl-composer"), end: (() => { const v = document.querySelector(".cl-conv__viewport"); return v === null || v.scrollHeight - v.clientHeight - v.scrollTop < 40; })() }; })()`).catch(() => null) as { size: string; small: boolean; stop: boolean; list: boolean; tabs: boolean; box: boolean; end: boolean } | null;
      if (seen !== null) return seen;
    }
    return undefined;
  };
  const here = (await ctx.rpc.request<{ computers: { self: boolean; computer: string }[] }>("settings.list", {})).computers.find((c) => c.self)?.computer ?? fail("settings.list names no environment of its own");
  const set = (id: string, value: unknown) => ctx.rpc.request("settings.set", { computer: here, id, value });
  const own = (await look()) ?? fail("MOSS Code's window shows no shell");
  if (own.small || !own.list) fail(`before anything the window is ${JSON.stringify(own)}`);
  const back = () => until("the window back at its own size", scaled(20_000), async () => { const now = await look(); return now?.size === own.size && !now.small && now.list && now.tabs ? now : undefined; });
  await set(ROW, "always");
  try {
    const during = async (ms: number, meanwhile: () => Promise<void>): Promise<void> => {
      const turn = callTurn(ctx, session, "js", { code: lookFor(ms) });
      // Both are waited for, so that a failure of one leaves no turn running into the next row.
      const [done, seen] = await Promise.allSettled([turn, meanwhile()]);
      if (done.status === "rejected") throw done.reason;
      if (done.value.result.isError || !done.value.result.text.includes("LOOKED")) fail(`js said: ${done.value.result.text.slice(0, 300)}`);
      if (seen.status === "rejected") throw seen.reason;
    };
    const small = () => until("the window small", scaled(20_000), async () => { const now = await look(); return now?.small === true && now.size !== own.size ? now : undefined; });
    let was = "";
    await during(8_000, async () => {
      const now = await small();
      was = now.size;
      await until("the small window's conversation at its end", scaled(5_000), async () => ((await look())?.end === true ? true : undefined));
      if (now.size !== "380x520" || !now.stop || !now.box || now.list || now.tabs) fail(`small, the window is ${JSON.stringify(now)}`);
    });
    await back();
    // Its Stop, pressed for real: the call that would go on for a minute ends, and the next one works.
    const began = Date.now();
    const stopped = ctx.answerTurn!(session, `ACCEPTANCE-CALL js ${JSON.stringify({ code: lookFor(60_000), timeout_ms: 90_000 })}`, 120_000, () => "refuse").then(() => undefined, (e: unknown) => e as Error);
    const pressed = await small().then(async (now) => {
      if (!now.stop) fail("the small window has no Stop while the turn runs");
      await clickTree(ctx.cdp, "the small window's Stop", ".cl-small__stop");
      return Date.now();
    }).catch((e: unknown) => e as Error);
    const ended = await stopped;
    if (pressed instanceof Error) throw pressed;
    if (ended !== undefined) fail(`the turn stopped in the small window didn't end: ${ended.message.slice(0, 300)}`);
    if (Date.now() - began > 45_000) fail(`Stop in the small window did nothing: the turn ended ${Math.round((Date.now() - pressed) / 1000)} s after it`);
    const stopTook = Date.now() - pressed;
    await back();
    const next = await callTurn(ctx, session, "js", { code: 'nodeRepl.write("NEXT WORKS");' });
    if (!next.result.text.includes("NEXT WORKS")) fail(`the call after Stop said: ${next.result.text.slice(0, 300)}`);
    await during(10_000, async () => {
      await small();
      await clickTree(ctx.cdp, "the way back to its size", ".cl-small__large");
      await until("the window large after the press", scaled(3_000), async () => ((await look())?.size === own.size ? true : undefined));
      await new Promise((r) => setTimeout(r, 1_500));
      if ((await look())?.size !== own.size) fail("made large by the person, the window went small again in the same turn");
    });
    await back();
    await set(SWITCH, false);
    await during(3_000, async () => {
      const end = Date.now() + 2_500;
      while (Date.now() < end) { if ((await look())?.small === true) fail("with the switch off the window went small"); await new Promise((r) => setTimeout(r, 200)); }
    });
    return `${own.size}, then ${was} with the conversation, its box and Stop while the agent had the screen, then ${own.size} again with its list and tabs; Stop pressed in it ended the turn after ${stopTook} ms, and the next call works; made large by a press it stayed large; with the switch off it stayed ${own.size}`;
  } finally {
    await set(SWITCH, true).catch(() => undefined);
    await set(ROW, "ask").catch(() => undefined);
    await toSessionTab(ctx, first).catch(() => undefined);
  }
}
