// What the person says to a bot in MOSS reaches that bot and nobody else (spec §6.6, item 113), in the `host` unit: the engine, the background host it started
// (which records, with MOSS Voice's background part), MOSS, and MOSS Code with a coding session in front, then closed.
//
// No real microphone: a test build records a generated 1.2 s tone clip (MOSS Voice's `clipSource`), so no run opens a device or raises a system prompt. Who writes
// it down is the run's fixture voice (no key, no network), picked as the person picks one: its words say how many bytes reached it.
import type { ChildProcess } from "node:child_process";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";
import { Doc, type SetupUnitCtx } from "./setup-step";

export const BOT_HOLD_STEP = "talking to a bot in MOSS: its microphone, held with a coding session in front in MOSS Code and again with MOSS Code closed, is recorded by the background host (a generated clip, never the microphone) and the words are the person's message to that bot; with the pointer on the microphone it stays where it is when the bot's answer ends (Stop's room stays empty until the pointer has left), and a hold outlives the button moving from under the pointer; the coding session gets nothing";

const VOICE = "acceptance-voice";
/** What the fixture writes down for the whole clip: 1.2 s of 16 kHz 16-bit PCM. */
const CLIP_BYTES = 38_400;
const HEARD = `heard ${CLIP_BYTES} bytes of pcm16-16k`;
const MIC = "button.mic";

export interface BotHoldCtx extends Pick<SetupUnitCtx, "until" | "fail" | "freePort" | "alive" | "readLog"> {
  c: MossClient;
  hostCdp: Cdp;
  /** The coding session in front in MOSS Code. */
  session: string;
  installVoice(): Promise<void>;
  connect(port: number): Promise<Cdp>;
  startCodeApp(port: number): { proc: ChildProcess; log: string };
  startMossApp(port: number): { proc: ChildProcess; log: string };
  endChild(proc: ChildProcess): Promise<unknown>;
}

export async function botHoldStep(x: BotHoldCtx): Promise<string> {
  const { c } = x;
  const apps: { proc: ChildProcess; log: string }[] = [];
  const cdps: Cdp[] = [];
  const done: string[] = [];
  const open = async (app: { proc: ChildProcess; log: string }, port: number, name: string): Promise<Cdp> => {
    apps.push(app);
    const cdp = await x.until(`${name}'s DevTools port`, 120_000, async () => { try { return await x.connect(port); } catch { return x.alive(app.proc) ? undefined : x.fail(`${name} exited: ${x.readLog(app.log).split("\n").slice(-4).join(" | ")}`); } }, 300);
    cdps.push(cdp);
    return cdp;
  };
  const said = async (session: string): Promise<number> =>
    (await c.request<{ events: { type: string }[] }>("session.history", { id: session, limit: 200 })).events.filter((e) => e.type === "user_message" && JSON.stringify(e).includes(HEARD)).length;
  try {
    await x.installVoice();
    await c.request("plugin.settings.set", { id: "moss/voice", key: "listener", value: `${VOICE}#${VOICE}` });
    const bot = (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {})).bots[0] ?? x.fail("no bot to talk to");

    const codePort = x.freePort();
    const codeApp = x.startCodeApp(codePort);
    const codeCdp = await open(codeApp, codePort, "MOSS Code");
    await x.until("the coding session in front with its microphone", 90_000, async () => {
      for (const d of (await codeCdp.documents()).filter((x) => x.url.startsWith("moss-plugin://"))) {
        if ((await codeCdp.evaluate(d.session, "!!document.querySelector('.cl-agent-tab .cl-voice-talk__button')").catch(() => false)) === true) return true;
        const row = await codeCdp.sessionRowCenter(d.session).catch(() => undefined);
        if (row !== undefined) await codeCdp.click(d.session, row.x, row.y);
      }
      return undefined;
    }, 1_500);
    const mossPort = x.freePort();
    const mossApp = x.startMossApp(mossPort);
    const moss = new Doc(x, await open(mossApp, mossPort, "MOSS"), (u) => u.startsWith("moss-app://app/"), "MOSS's window");
    await moss.click(`[data-bot-row="${bot.id}"]`);
    await moss.waitFor("the bot's conversation with its microphone", `!!document.querySelector('[data-bot-row="${bot.id}"][aria-current=true]') && !!document.querySelector('${MIC}[data-talk=ready]')`, 60_000);

    /** What the background part recorded of the hold that is on. */
    const recorded = async (): Promise<number> => {
      let most = 0;
      for (const d of await x.hostCdp.documents()) most = Math.max(most, Number(await x.hostCdp.evaluate(d.session, "document.documentElement.dataset.voiceHoldBytes ?? 0").catch(() => 0)) || 0);
      return most;
    };
    const line = (): Promise<string> => moss.eval<string>("document.querySelector('.composer__why')?.textContent ?? ''").catch(() => "?");
    /** `moves`: the microphone is moved from under the pointer while it is held, as a reply's end moves it. */
    const hold = async (moves: boolean): Promise<void> => {
      const s = await moss.session();
      const at = await moss.cdp.centerOf(s, MIC) ?? x.fail("MOSS shows no microphone");
      const press = (type: "mouseMoved" | "mousePressed" | "mouseReleased") => moss.cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 }) }, s);
      // The count of the hold before stands there until this one's microphone opens.
      for (const d of await x.hostCdp.documents()) await x.hostCdp.evaluate(d.session, "delete document.documentElement.dataset.voiceHoldBytes").catch(() => undefined);
      await press("mouseMoved");
      await press("mousePressed");
      try {
        await x.until("the whole clip recorded in the background", 30_000, async () => ((await recorded()) >= CLIP_BYTES ? true : undefined), 200);
      } catch (err) {
        await press("mouseReleased");
        x.fail(`${err instanceof Error ? err.message : String(err)}: ${await recorded()} of ${CLIP_BYTES} bytes; MOSS says "${await line()}"; ${x.readLog(mossApp.log).split("\n").filter((l) => /voice:/.test(l)).slice(-3).join(" | ")}`);
      }
      try {
        if (!moves) return;
        await moss.eval(`document.querySelector('${MIC}').style.translate = '-120px 0'`);
        await moss.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "left", buttons: 1 }, s);
        await new Promise((r) => setTimeout(r, 600));
        if ((await moss.eval<string | null>(`document.querySelector('${MIC}').getAttribute('aria-pressed')`)) !== "true") x.fail(`the hold ended when the microphone moved from under the pointer; MOSS says "${await line()}"`);
      } finally {
        await press("mouseReleased");
        if (moves) await moss.eval(`document.querySelector('${MIC}').style.translate = ''`).catch(() => undefined);
      }
    };
    const talk = async (times: number, how: string): Promise<void> => {
      await hold(times === 2);
      try {
        await x.until(`the words as his message to ${bot.id}, ${how}`, 40_000, async () => ((await said(bot.mainSession)) === times ? true : undefined), 300);
      } catch (err) {
        x.fail(`${err instanceof Error ? err.message : String(err)}; MOSS says "${await line()}"`);
      }
      // The first answer takes a second and more (its session starts): the pointer is put on the microphone while Stop shows, and it must still be under
      // it when the answer is over, Stop's room empty behind it; once the pointer leaves, the room is given up.
      if (times === 1) {
        const s = await moss.session();
        const mic = async () => await moss.cdp.centerOf(s, MIC) ?? x.fail("MOSS shows no microphone");
        const move = (p: { x: number; y: number }) => moss.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
        await moss.waitFor("Stop, while the bot answers", "document.querySelector('[data-stop]') !== null", 20_000);
        const during = await mic();
        await move(during);
        await moss.waitFor("the answer over", "document.querySelector('[data-stop]') === null", 40_000);
        const after = await mic();
        if (Math.round(after.x) !== Math.round(during.x)) x.fail(`the microphone moved from under the pointer when the answer ended: from ${Math.round(during.x)} to ${Math.round(after.x)}`);
        if ((await moss.eval<boolean>("document.querySelector('[data-stop-room]') !== null")) !== true) x.fail("Stop's room is not kept under the pointer (or the answer was over before the pointer got there)");
        await move({ x: during.x, y: during.y - 200 });
        await moss.waitFor("Stop's room given up once the pointer has left", "document.querySelector('[data-stop-room]') === null", 5_000);
      }
      await moss.waitFor("nothing left to say by the box", "document.querySelector('.composer__why') === null", 20_000);
      if ((await said(x.session)) !== 0) x.fail(`the coding session got what he said to ${bot.id}, ${how}`);
      done.push(`${how}, "${HEARD}" was sent to ${bot.id} once and the coding session got nothing`);
    };
    await talk(1, "with a coding session in front in MOSS Code");
    codeCdp.close();
    await x.endChild(codeApp.proc);
    await talk(2, "with MOSS Code closed");
    return done.join("; ");
  } finally {
    await c.request("plugin.settings.set", { id: "moss/voice", key: "listener", value: null }).catch(() => undefined);
    for (const cdp of cdps) cdp.close();
    for (const app of apps) if (x.alive(app.proc)) await x.endChild(app.proc);
  }
}
