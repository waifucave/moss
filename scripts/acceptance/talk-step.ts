// A talk with a coding session, aloud (spec §5.4 `user.send`, "A talk"), in a real window: opened by the wave in the box, shown over the box and on the session's row,
// ended there. The fixture voice (`acceptance-voice`: no key, no network) stands in for the provider and a test build's generated clip for the microphone, so no run
// opens a device. The microphone turned off and on again plays that clip once more: one thing said.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { picture } from "./code-voice-step";
import { escape, fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const TALK_STEP = "a talk with a coding session, aloud: no button while it is switched off; with nobody to talk through a press leads to Settings, Voice, where the switch and the pick are; the wave in the box opens one, the line over the box and the session's row show it, what is said arrives as the person's message and the answer sounds; the voice stops and the microphone goes off on a press; in another session a press moves the talk there; the row's mark and End end it, what it cost goes by itself and a reason stays until it is closed";

const VOICE = "acceptance-voice", STOPPED = "The stand-in stopped by itself.", STAND_IN = "=Acceptance conversation Stand-in";
/** What the stand-in hears each time, and what it says it cost (its host half's TALK_HEARD and TALK_COST). */
const HEARD = "Say hello to the talk", COST = "Estimated cost: $0.12";
const WAVE = ".cl-composer .cl-voice-wave", ROW = ".cl-sidebar__talk";
/** In Settings, Voice: the switch, and the stand-in among who one can talk through. */
const SWITCH = "[data-item=talk] [role=switch]", PICK = "[data-item=talk] .cl-voice-choice__pick[role=radio]";

export async function talkStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let installed = false;
  const sessions: string[] = [];
  const find = async (selector: string, text?: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  const press = async (selector: string, text?: string) => {
    const at = await until(`${selector} to press`, 20_000, () => find(selector, text), async () => `the line says ${JSON.stringify(await line())}`);
    await cdp.click(at.doc, at.x, at.y);
  };
  const labelled = (name: string) => `.cl-talk [aria-label="${name}"]`;
  /** The line over the box, each of them there is; and what the player counted. */
  const line = async () => {
    const out: string[] = [];
    for (const d of await treeDocs(cdp)) out.push(...((await cdp.evaluate(d.session, "[...document.querySelectorAll('.cl-talk')].map((e) => e.innerText.replace(/\\s+/g, ' '))").catch(() => [])) as string[]));
    return out;
  };
  const says = (words: string, ms = 30_000) => until(`the line over the box saying ${JSON.stringify(words)}`, ms, async () => { const all = await line(); if (all.length > 1) fail(`two lines at once: ${JSON.stringify(all)}`); return all[0]?.includes(words) === true ? true : undefined; },
    async () => `it says ${JSON.stringify(await line())}; engine: ${(ctx.daemonLog?.() ?? "").split("\n").filter((l) => /talk/i.test(l)).slice(-6).join(" | ").slice(-900)}`);
  const none = (ms = 15_000) => until("no line over the box", ms, async () => ((await line()).length === 0 ? true : undefined), async () => JSON.stringify(await line()));
  const played = async () => { let n = 0; for (const d of await treeDocs(cdp)) n = Math.max(n, Number(await cdp.evaluate(d.session, "document.documentElement.dataset.voiceTalkPlayed ?? 0").catch(() => 0))); return n; };
  const open = async () => (await rpc.request<{ talks: { session: string }[] }>("talk.list", {})).talks.map((t) => t.session);
  const switchedOn = async () => (await rpc.request<{ on: boolean }>("talk.list", {})).on;
  const said = async (id: string) => (await ctx.history(id)).filter((e) => (e as { type?: unknown; text?: unknown }).type === "user_message" && (e as { text?: unknown }).text === HEARD) as { spoken?: { cut?: { heard?: string } } }[];
  /** One thing said: the microphone off (the line says so) and on again. */
  const speak = async (id: string) => {
    const had = (await said(id)).length;
    await press(labelled("Microphone off"));
    await says("Microphone off");
    await sleep(700);
    if ((await said(id)).length !== had) fail("something was said while the microphone was off");
    await press(labelled("Microphone on"));
    return until("what was said as the person's message", 40_000, async () => { const all = await said(id); return all.length === had + 1 ? all.at(-1) : undefined; }, async () => `${(await said(id)).length} of them, ${had} before; the line says ${JSON.stringify(await line())}`);
  };
  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the coding sessions");
    for (const title of ["Talk one", "Talk two"]) {
      const folder = title.toLowerCase().replace(" ", "-");
      mkdirSync(join(ctx.userHome, folder), { recursive: true });
      const { session } = await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}`, model }, 60_000);
      sessions.push(session);
      await rpc.request("session.organize", { id: session, edit: { title } });
    }
    const [one, two] = sessions as [string, string];
    const r = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: resolve(import.meta.dir, "fixtures", VOICE) } }, 60_000);
    installed = true;
    await ctx.pressCard(`${r.id}'s OK card`, (c) => c.kind === "plugin-ok" && c.pluginId === VOICE);
    await until(`${VOICE} running`, 30_000, async () => ((await rpc.request<{ plugin: { state: string } }>("plugin.get", { id: VOICE })).plugin.state === "running" ? true : undefined));
    // What was picked is gone: nobody is set up to talk through.
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "conversation", value: "nobody#none#none" });
    await toSessionTab(ctx, one);
    await until("the session's box", 30_000, () => find(".cl-composer textarea"));
    if ((await find(WAVE)) !== undefined) fail("the wave is in the box while talks are switched off");
    await rpc.request("talk.allow", { on: true });
    await until("the wave in the box once talks are switched on", 30_000, () => find(WAVE));
    if ((await line()).length > 0) fail("a line stands over the box before a talk is open");
    // Beside the microphone as in the look reference: the middles 36 apart.
    const apart = await until("the wave 36 from the microphone", 10_000, async () => {
      const [w, m] = [await find(WAVE), await find(".cl-composer .cl-voice-talk__button")];
      return w !== undefined && m !== undefined && Math.abs(m.x - w.x - 36) <= 1 ? m.x - w.x : undefined;
    }, async () => `${(await find(".cl-composer .cl-voice-talk__button"))?.x} less ${(await find(WAVE))?.x}`);
    await picture(ctx, "talk-button");
    done.push(`the wave came with the switch, ${Math.round(apart)} from the microphone`);

    // Nobody to talk through: a press leads to where one is picked, beside the switch itself.
    await press(WAVE);
    await until("Settings at who one talks through", 20_000, () => find(PICK, STAND_IN), async () => `${JSON.stringify(await line())}; app: ${ctx.appLog().split("\n").slice(-4).join(" | ")}`);
    if ((await open()).length > 0 || (await line()).length > 0) fail("a talk opened with nobody to hold it");
    await picture(ctx, "talk-settings");
    await press(SWITCH);
    await until("talks switched off by the press", 10_000, async () => (!(await switchedOn()) ? true : undefined));
    await until("the list gone with it", 10_000, async () => ((await find(PICK)) === undefined ? true : undefined));
    await press(SWITCH);
    await until("talks switched on by the press", 10_000, async () => ((await switchedOn()) ? true : undefined));
    await press(PICK, STAND_IN);
    await until("the pick kept", 10_000, () => find(`${PICK}[aria-checked=true]`, STAND_IN));
    await picture(ctx, "talk-settings-picked");
    await escape(cdp);
    await until("Settings closed", 10_000, async () => ((await find(".cl-settings__sections")) === undefined ? true : undefined));
    done.push("with nobody to talk through a press led to Settings, where the switch and the pick were kept");

    await press(WAVE);
    await says("Listening");
    if ((await open()).join() !== one) fail(`the engine has ${JSON.stringify(await open())} open, not the session's`);
    await until("the mark on the session's row", 10_000, () => find(ROW));
    await picture(ctx, "talk-listening");
    if ((await speak(one)).spoken === undefined) fail("the message doesn't say that it was spoken");
    await says("Speaking");
    await picture(ctx, "talk-speaking");
    await until("the answer's sound", 20_000, async () => ((await played()) > 0 ? true : undefined));
    await says("Listening", 60_000);
    done.push("what was said was the person's message, and the answer sounded");

    // The voice stopped: what wasn't heard goes along with what is said next.
    await speak(one);
    await says("Speaking");
    await press(labelled("Stop speaking"));
    await says("Listening");
    const next = await speak(one);
    if (next.spoken?.cut === undefined) fail(`what the person didn't hear isn't with their next message: ${JSON.stringify(next)}`);
    done.push("stopped, the voice was quiet and the next message says what wasn't heard");

    await toSessionTab(ctx, two);
    await says("Talking with Talk one");
    await picture(ctx, "talk-elsewhere");
    await press(WAVE);
    await until("the talk moved to the other session", 20_000, async () => ((await open()).join() === two ? true : undefined), async () => JSON.stringify(await open()));
    await says("Moved here from \u201cTalk one\u201d");
    await says("Listening");
    done.push("a press in another session moved it there");

    await press(ROW);
    await until("no talk open after the press on the row's mark", 10_000, async () => ((await open()).length === 0 ? true : undefined));
    await says(COST);
    await none();
    await press(WAVE);
    await says("Listening");
    await press(".cl-talk .cl-talk__press");
    await until("no talk open after End", 10_000, async () => ((await open()).length === 0 ? true : undefined));
    // Its last line comes a moment after the engine's word that it is over. The microphone is back in the box by then, where the wave stood while the
    // talk was open: a press aimed in between, before that line, landed on the microphone and opened no talk (runs 51586816112 and 51592041645).
    await says(COST);
    await none(25_000);
    done.push("the row's mark and End each ended it, and its cost went by itself");

    // One that ends by itself: why stays, until it is closed.
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "conversation", value: `${VOICE}#stand-in#stops` });
    await press(WAVE);
    await says(STOPPED);
    await picture(ctx, "talk-why");
    await sleep(10_000);
    await says(STOPPED);
    await press(labelled("Dismiss"));
    await none();
    if ((await open()).length > 0) fail("a talk that ended is still open");
    done.push("a reason stayed until it was closed");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    await rpc.request("talk.end", {}).catch(() => undefined);
    await rpc.request("talk.allow", { on: false }).catch(() => undefined);
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "conversation", value: null }).catch(() => undefined);
    for (const id of sessions) await rpc.request("session.stop", { id }).catch(() => undefined);
    if (installed) {
      const rm = await rpc.request<{ card?: string }>("plugin.remove", { id: VOICE }).catch(() => undefined);
      if (rm?.card !== undefined) await ctx.approveCard(rm.card).catch(() => undefined);
    }
    await toSessionTab(ctx).catch(() => undefined);
  }
}
