// Stop, the whole way: a script clicks in a loop in a made-up window that counts its clicks (fixtures/click-counter), Stop is pressed in the conversation, and
// the count stands still. Then the same for a bot, by pausing the bots: its call ends, and once they are let go it reads that it was paused. On a Mac also a
// key of the person's own keyboard (cua.screen) that is held down when Stop is pressed, and the Stop of the sign OpenSky draws at the top of the screen
// meanwhile (fixtures/click-counter/press-sign.swift presses it); the sign is photographed for a coding session and for a bot. Only on a runner of Linux or macOS, where nobody uses the screen; on macOS only where the run was given a MOSS
// Screen (MOSS_ACCEPTANCE_SCREEN_APP, .github/workflows/screen-joined.yml): an engine from source has none.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PAUSED_MID_ACT } from "../../packages/core/src/runtime-sdk/turn-loop/held-acts";
import { callTurn, clickTree, fail, pressSmallStop, sleep, toSessionTab, until, type ExampleCtx } from "./example-steps";
import { scaled } from "./time-scale";

export const STOP_CLICK_STEP = "Stop pressed in the conversation while a script clicks in a loop: the window's count of its clicks stands still from then on, and the next call works; pausing the bots ends a bot's clicking the same way, and it reads that it was paused once they are let go again; an area of the screen a session keeps is let go with its turn (Linux; a Mac with MOSS Screen, there also a held key)";

const FIXTURES = resolve(import.meta.dir, "fixtures", "click-counter");
const FIND = "const lineOf = (list, words) => { const line = list.split('\\n').find((text) => words.test(text)); const number = line && /^\\s*[~+]?\\s*(\\d+)\\s/.exec(line); if (!number) throw new Error('not in the list: ' + words + '\\n' + list.slice(0, 600)); return Number(number[1]); };";
/** The results a request to the model carried, with the input of the call each belongs to. */
function results(body: unknown): { input: string; text: string }[] {
  const messages = (body as { messages?: { content?: unknown }[] } | undefined)?.messages ?? [];
  const blocks = messages.flatMap((m) => (Array.isArray(m.content) ? m.content as Record<string, unknown>[] : []));
  const inputs = new Map(blocks.filter((b) => b.type === "tool_use").map((b) => [b.id, JSON.stringify(b.input)]));
  return blocks.filter((b) => b.type === "tool_result").map((b) => ({ input: inputs.get(b.tool_use_id) ?? "", text: typeof b.content === "string" ? b.content : JSON.stringify(b.content) }));
}

export async function stopClickStep(ctx: ExampleCtx, session: string, bot: string): Promise<string> {
  const mac = process.platform === "darwin";
  if (process.env.CI !== "true" || process.platform === "win32") return "not run: it needs a screen that nobody uses (a runner of Linux or macOS)";
  if (mac && !process.env.MOSS_ACCEPTANCE_SCREEN_APP) return "not run: this run has no MOSS Screen";
  if (!mac && spawnSync("python3", ["-c", "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk"], { timeout: 20_000 }).status !== 0) return "not run: GTK for Python is not installed";
  const dir = join(ctx.root, "click-counter"), file = join(dir, "seen.json");
  mkdirSync(dir, { recursive: true });
  let program = join(FIXTURES, "counter.py");
  const sign = join(dir, "press-sign");
  if (mac) {
    const pressing = spawnSync("swiftc", ["-o", sign, join(FIXTURES, "press-sign.swift")], { encoding: "utf8", timeout: 300_000 });
    if (pressing.status !== 0) fail(`the program that presses the sign didn't build: ${pressing.stderr.slice(-300)}`);
    program = join(dir, "Counter");
    const built = spawnSync("swiftc", ["-o", program, join(FIXTURES, "counter.swift")], { encoding: "utf8", timeout: 300_000 });
    if (built.status !== 0) fail(`the counting window didn't build: ${built.stderr.slice(-300)}`);
  }
  const child = mac ? spawn(program, [file], { stdio: "ignore" }) : spawn("python3", [program, file], { stdio: "ignore" });
  const seen = (): { clicks: number; held?: boolean } => { try { return JSON.parse(readFileSync(file, "utf8")) as { clicks: number; held?: boolean }; } catch { return { clicks: 0 }; } };
  /** What is counted now, and that it is the same six seconds later. */
  const still = async (what: string, count: () => number): Promise<number> => {
    const at = count();
    await sleep(6_000);
    if (count() !== at) fail(`${what}: ${at} at first and ${count()} six seconds later`);
    return at;
  };
  // Five a second at most: two minutes of them, had nothing ended the call.
  const loop = (mark: string) => `${FIND}
    const app = await cua.getApp(${JSON.stringify(program)});
    const at = lineOf(await app.getAXState({ emit: false, disableDiffing: true }), /button[^\\n]*Count me/i);
    for (let i = 0; i < 600; i++) {
      try { await app.click(at); }
      catch (err) { nodeRepl.write("click " + (i + 1) + " on element " + at + " failed at " + Date.now()); throw err; }
      await new Promise((r) => setTimeout(r, 200));
    }
    nodeRepl.write("${mark} RAN TO ITS END");`;
  const call = (text: string, input: Record<string, unknown>) => `${text} ${JSON.stringify(input)}`;
  /** A card is answered for this session, where it can be. */
  const forSession = (card: unknown): string => ((card as { options: { id: string }[] }).options.some((o) => o.id === "session") ? "session" : "refuse");
  const lines: string[] = [];
  let row = "";
  try {
    await until("the counting window", scaled(20_000), () => { try { return readFileSync(file, "utf8").length > 0 ? true : undefined; } catch { return undefined; } });
    await sleep(1_500);
    // Asked once, allowed for good, so that neither call below waits for a card.
    const opened = await callTurn(ctx, session, "js", { code: `await cua.getApp(${JSON.stringify(program)}); nodeRepl.write("OPENED");` }, { answer: (card) => { row = (card as unknown as { accessRow?: string }).accessRow ?? ""; return "always"; } });
    if (opened.result.isError || !opened.result.text.includes("OPENED")) fail(`the counting window can't be used: ${opened.result.text.slice(0, 500)}`);

    if (mac && process.env.MOSS_ACCEPT_POINTER === "1") {
      const probe = join(dir, "pointer");
      const built = spawnSync("swiftc", ["-o", probe, join(FIXTURES, "pointer.swift")], { encoding: "utf8", timeout: 300_000 });
      if (built.status !== 0) fail(`the pointer probe did not build: ${built.stderr.slice(-500)}`);
      const here = (await ctx.rpc.request<{ computers: { self: boolean; computer: string }[] }>("settings.list", {})).computers.find((c) => c.self);
      const computer = here?.computer ?? fail("no local environment");
      const set = (value: boolean) => ctx.rpc.request("settings.set", { computer, id: "computer.attachedPointer", value });
      /** What the person's phone asks for its Screen page, while the bot's call still runs: the picture it took, and its pointer on the button in it. */
      const onItsPage = async (id: string): Promise<void> => {
        const named = (await ctx.rpc.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {})).bots.find((b) => b.mainSession === id)?.id ?? fail("the bot isn't listed");
        type Page = { now: { app?: string; doing?: string; pointer?: { x: number; y: number }; picture?: number } | null; image?: { width: number; height: number; data: string } };
        const page = await until("the bot's page to have its picture and pointer", scaled(5_000), async () => {
          const p = await ctx.rpc.request<Page>("screen.bot", { bot: named });
          return p.now?.pointer !== undefined && p.image !== undefined ? p : undefined;
        });
        const { width, height, data } = page.image!, at = [page.now!.pointer!.x * width, page.now!.pointer!.y * height] as const;
        writeFileSync(join(process.env.MOSS_ACCEPT_RENDERS ?? dir, "pointer-page.jpeg"), Buffer.from(data, "base64"));
        // The window is 360 wide; the middle of "Count me" is 96 from its left and 92 from its foot (fixtures/click-counter/counter.swift).
        const scale = width / 360, there = [96 * scale, height - 92 * scale] as const;
        if (Math.abs(at[0] - there[0]) > 4 * scale || Math.abs(at[1] - there[1]) > 4 * scale) fail(`the bot's pointer is at ${at.map(Math.round)} in a picture of ${width} by ${height}, not on the button at ${there.map(Math.round)}`);
        if (page.now!.doing !== "Counting in the window") fail(`its page says ${JSON.stringify(page.now)}`);
        lines.push(`on the bot's page: "${page.now!.doing}", its pointer at ${at.map(Math.round)} of ${width} by ${height}, on the button`);
      };
      const attached = async (id: string, role: "session" | "bot" | "off") => {
        // Keep the fixture in view. The session itself acts through the
        // engine, the bundled js tool, its access card and MOSS Screen.
        writeFileSync(`${file}.front`, "");
        await until("the counting window in front", scaled(5_000), () => existsSync(`${file}.front`) ? undefined : true);
        const before = seen().clicks;
        const code = `${FIND}
          const app = await cua.getApp(${JSON.stringify(program)});
          const at = lineOf(await app.getAXState({ emit: false, disableDiffing: true }), /button[^\\n]*Count me/i);
          ${role === "bot" ? "await app.getScreenshot({ emit: false });" : ""}
          await app.click(at);
          await new Promise((r) => setTimeout(r, 4800));
          nodeRepl.write("COUNTED");`;
        const take = async () => {
          await until(`${role} to click`, scaled(20_000), () => seen().clicks > before ? true : undefined);
          await sleep(1900); // One press and one complete sway, then at rest.
          const picture = join(process.env.MOSS_ACCEPT_RENDERS ?? dir, `pointer-${role}.png`);
          const r = spawnSync(probe, [String(child.pid), role, picture], { encoding: "utf8", timeout: 20_000 });
          if (r.status !== 0) fail(`${role} pointer: ${r.stderr.slice(-500)}`);
          lines.push(r.stdout.trim());
          if (role === "bot") await onItsPage(id);
        };
        const [turn, shot] = await Promise.allSettled([callTurn(ctx, id, "js", { code, title: "Counting in the window" }, { answer: forSession }), take()]);
        if (turn.status === "rejected") throw turn.reason;
        if (turn.value.result.isError || !turn.value.result.text.includes("COUNTED")) fail(`${role} click: ${turn.value.result.text.slice(0, 400)}`);
        if (shot.status === "rejected") throw shot.reason;
      };
      await attached(session, "session");
      await set(false);
      try { await attached(session, "off"); } finally { await set(true); }
      await attached(bot, "bot");
    }

    const pressStop = () => clickTree(ctx.cdp, "Stop", ".cl-composer__stop");
    const pressSmall = async (): Promise<void> => { lines.push(`pressed in the small window (${await pressSmallStop(ctx.cdp)})`); };
    /** A call that runs in the coding session until Stop is pressed in its window; then what the model reads of it, and the next call. */
    const stopped = async (what: string, mark: string, code: string, count: () => number, atLeast: number, rest?: number, press: () => Promise<void> = pressStop): Promise<string> => {
      await toSessionTab(ctx, session);
      const before = count();
      const turn = ctx.answerTurn!(session, call("ACCEPTANCE-CALL js", { code, timeout_ms: 180_000 }), 150_000, forSession).then(() => undefined, (e: unknown) => e as Error);
      await until(`${what} to be under way`, scaled(30_000), () => (count() - before >= atLeast ? true : undefined), async () => `counted ${count() - before}; ${JSON.stringify(ctx.requests().at(-1)?.toolResult ?? "no result yet").slice(0, 400)}`);
      await press();
      const pressed = Date.now(), then = count();
      await sleep(1_000);
      if (rest !== undefined && count() !== rest) fail(`${what}: ${count()} a second after Stop, not ${rest}`);
      const end = await still(`${what} went on after Stop`, count);
      const failed = await turn;
      if (failed !== undefined) fail(`${what}: the stopped turn didn't end: ${failed.message.slice(0, 300)}`);
      const from = ctx.requests().length;
      const next = await callTurn(ctx, session, "js", { code: 'nodeRepl.write("NEXT WORKS");' }, { answer: () => "refuse" });
      if (!next.result.text.includes("NEXT WORKS")) fail(`${what}: the call after Stop said: ${next.result.text.slice(0, 300)}`);
      const read = ctx.requests().slice(from).flatMap((r) => results(r.body)).find((r) => r.input.includes(mark));
      if (read === undefined) fail(`${what}: the model was given no result for the stopped call`);
      if (/RAN TO ITS END/.test(read!.text)) fail(`${what}: the model reads that the call ran to its end`);
      return `${what}: ${then - before} when Stop was pressed, ${end - before} at rest and the same ${Math.round((Date.now() - pressed) / 1000)} s later; the model reads ${JSON.stringify(read!.text.slice(0, 300))}; the next call works`;
    };
    lines.push(await stopped("clicks", "CLICKS", loop("CLICKS"), () => seen().clicks, 5));
    if (mac) {
      writeFileSync(`${file}.front`, "");
      await sleep(1_500);
      // The most a key can be held is ten seconds; it has to be up long before.
      const held = () => (seen().held === true ? 1 : 0);
      lines.push(await stopped("a held key", "HELD", 'await cua.screen.pressKey("x", { durationMs: 10000 }); nodeRepl.write("HELD RAN TO ITS END");', held, 1, 0, pressSmall));
      const signAt = (how: "look" | "press") => spawnSync(sign, [how], { encoding: "utf8", timeout: 20_000 }).stdout.trim();
      const photo = (name: string) => { spawnSync("screencapture", ["-x", "-t", "png", join(process.env.MOSS_ACCEPT_RENDERS ?? dir, `${name}.png`)], { timeout: 20_000 }); };
      let pressedAt = "";
      lines.push(await stopped("a held key, Stop on the sign at the top of the screen", "SIGN", 'await cua.screen.pressKey("x", { durationMs: 10000 }); nodeRepl.write("SIGN RAN TO ITS END");', held, 1, 0, async () => {
        photo("sign-session");
        pressedAt = signAt("press");
        if (pressedAt === "none") fail("no sign stood at the top of the screen while the session held a key");
        await sleep(1_000);
        if (signAt("look") !== "none") fail("the sign was still there a second after its Stop");
      }));
      lines.push(`the sign stood with its Stop at ${pressedAt}`);
      // A bot is named in its own colour, and the sign goes with its turn.
      for (let n = 0, looked = ""; !looked.includes("LOOKED"); n++) {
        if (n === 4) fail(`the bot never saw the screen: ${looked.slice(0, 300)}`);
        const turn = callTurn(ctx, bot, "js", { code: 'await cua.screen.getScreenshot({ emit: false }); await new Promise((r) => setTimeout(r, 4000)); nodeRepl.write("LOOKED");' }, { answer: forSession });
        await sleep(3_000);
        if (signAt("look") !== "none") photo("sign-bot");
        looked = (await turn).result.text;
      }
      await until("the sign to go with the bot's turn", scaled(10_000), () => (signAt("look") === "none" ? true : undefined));
      lines.push("a bot's stood while it looked, and went with its turn");
    }

    // An area of the screen that a session keeps for its pictures is kept through a turn and let go with it: MOSS says when the session is done with the screen.
    const look = async (code: string) => (await callTurn(ctx, session, "js", { code }, { answer: forSession })).result.text.replace(/\s+/g, " ");
    const kept = await look("await cua.screen.getScreenshot({ area: [40, 40, 300, 200], lock: true }); await cua.screen.getScreenshot();");
    if ((kept.match(/Area \[40,40,300,200\] locked on display/g) ?? []).length !== 2) fail(`an area kept for a turn: js said ${kept.slice(0, 500)}`);
    const whole = await look("await cua.screen.getScreenshot();");
    if (!/Area unlocked \(screen use ended\)\. Whole display/.test(whole)) fail(`the turn after it: js said ${whole.slice(0, 500)}`);
    lines.push("an area of the screen kept for a session's pictures: kept for its whole turn, let go when the turn ended");

    // The bots paused while one clicks.
    const before = seen().clicks;
    let ended = false;
    const turn = callTurn(ctx, bot, "js", { code: loop("BOT"), timeout_ms: 180_000 }, { answer: () => "refuse" }).finally(() => { ended = true; });
    turn.catch(() => undefined);
    await until("the bot to click", scaled(30_000), () => (ended || seen().clicks - before >= 5 ? true : undefined));
    if (ended) {
      const result = (await turn).result;
      if (!mac && child.pid !== undefined) {
        // The driver doesn't report which field changed. Keep the fixture's own events and
        // distinguish them from what X11 and accessibility can still see AFTER the failure.
        let events = "no window events recorded";
        try { events = readFileSync(`${file}.window`, "utf8").trim().split("\n").slice(-8).join("\n"); } catch { /* the counter may have exited */ }
        const probe = spawnSync("python3", [join(FIXTURES, "window-state.py"), String(child.pid)], { encoding: "utf8", timeout: 5_000 });
        const sizes = ctx.appLog().split("\n").filter((line) => /^\d{4}-.*Z window: (small while an agent works with the screen|at its own size again)$/.test(line)).slice(-2);
        console.error(`click counter events (epoch ms):\n${events}\nAfter the failure (probe exit ${probe.status ?? probe.signal}): ${probe.stdout?.trim() || "probe unavailable"}\nMOSS Code: ${sizes.join(", ") || "no resize logged"}`);
      }
      fail(`the bot's call ended by itself after ${seen().clicks - before} clicks: ${result.text.slice(0, 400)}`);
    }
    let end = 0;
    await ctx.rpc.request("bots.pause", { paused: true });
    try {
      await sleep(1_000);
      end = await still("the bot clicked on while the bots were paused", () => seen().clicks);
      if (ended) fail("the bot's turn went on while the bots were paused");
    } finally {
      await ctx.rpc.request("bots.pause", { paused: false });
    }
    const told = (await turn).result.text;
    if (!told.includes(PAUSED_MID_ACT)) fail(`let go again, the bot read: ${told.slice(0, 400)}`);
    if (seen().clicks !== end) fail(`let go again, the ended call clicked on: ${end} and then ${seen().clicks}`);
    const next = await callTurn(ctx, bot, "js", { code: `await cua.getApp(${JSON.stringify(program)}); nodeRepl.write("NEXT WORKS");` }, { answer: () => "refuse" });
    if (!next.result.text.includes("NEXT WORKS")) fail(`the bot's next call said: ${next.result.text.slice(0, 300)}`);
    lines.push(`the bots paused: the bot's clicks stood still at ${end - before}, its turn waited, and let go again it read that it was paused; its next call works`);
    return lines.join("; ");
  } finally {
    child.kill();
    if (row !== "") {
      const here = (await ctx.rpc.request<{ computers: { self: boolean; computer: string }[] }>("settings.list", {}).catch(() => undefined))?.computers.find((c) => c.self);
      if (here !== undefined) await ctx.rpc.request("settings.set", { computer: here.computer, id: row, value: "ask" }).catch(() => undefined);
    }
  }
}
