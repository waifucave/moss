// The first press of New session in an empty home, and the same window with finished sessions.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../acceptance/cdp";
import type { MossClient } from "../acceptance/client";
import type { FakeProvider } from "../acceptance/fake-anthropic";
import { cost, millis, report, sample, time } from "./meter";
import { MODEL } from "./seed";
import { until, Window } from "./window";

interface Context { cdp: Cdp; rpc: MossClient; root: string; dummyKey: string; again: { appPid(): number } }

export async function newPage(w: Window, n: number) {
  const { cdp, page } = w;
  const metrics = async () => {
    const { metrics } = await cdp.send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics", {}, page);
    return new Map(metrics.map(m => [m.name, m.value]));
  };
  const before = await metrics();
  const since = await w.press(".cl-sidebar__action", "New session");
  await w.paint("document.querySelector('.cv-start__field:enabled')?.clientWidth");
  report("new_" + n + "_paint_ms", millis(since));
  await w.press(".cv-start__field");
  await cdp.send("Input.insertText", { text: "notes" }, page);
  await w.paint("document.querySelector('.cv-start__field')?.value === 'notes'");
  report("new_" + n + "_edited_ms", millis(since));
  const after = await metrics();
  report("renderer_ms", Object.fromEntries([...after].filter(([k]) => /^(Task|Layout|RecalcStyle|Script)Duration$/.test(k)).map(([k, v]) => [k, Math.round((v - before.get(k)!) * 1000)])));
  await cdp.evaluate(page, "document.querySelector('.cv-start__field').select()");
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, page);
  await w.paint("document.querySelector('.cv-start__field')?.value === ''");
}

export async function begin({ cdp, rpc, root, dummyKey }: Context) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("GitHub only");
  const w = await Window.ready(cdp, "code", true);
  await cdp.send("Performance.enable", {}, w.page);
  await newPage(w, 1);
  const plugin = "moss/model-anthropic";
  const { auth } = await rpc.request<{ auth: { method: string; index: number }[] }>("plugin.auth.list", { id: plugin });
  await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.find(a => a.method === "api-key")!.index, key: dummyKey });
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  mkdirSync(join(root, "user", "notes"), { recursive: true });
  return { w, computer };
}

type Walk = Context & { fake: FakeProvider; again: {
  closeApp(quit: (app: { kill(): boolean }) => void): Promise<boolean>;
  stopEngine(): Promise<void>;
  openApp(): Promise<{ cdp: Cdp; rpc: MossClient }>;
} };

// Keep the plain reply separate from the first command. A fast text answer alone
// says nothing about when the person can get work done in the folder.
async function command(ctx: Walk, session: string, n: number) {
  const { rpc, fake } = ctx;
  const first = fake.requests.length;
  const sent = Date.now();
  const text = 'ACCEPTANCE-CALL Bash {"command":"echo moss-ready","description":"Check the shell"}';
  await rpc.request("session.send", { id: session, message: { text, clientMessageId: crypto.randomUUID() } });
  const call = await until("shell call", async () => fake.requests.slice(first).find(r => !r.job && r.toolUse?.endsWith("Bash")));
  const result = await until("command result", async () => fake.requests.slice(fake.requests.indexOf(call) + 1).find(r => !r.job && r.toolResult));
  if (!call?.at || !result.at || result.toolResult?.isError || !result.toolResult?.text.includes("moss-ready")) throw new Error("the shell did not answer");
  report("command_" + n + "_ms", { toCall: call.at - sent, tool: result.at - call.at, total: result.at - sent });
  await until("command finished", async () => (await rpc.request<{ session: { status: string } }>("session.get", { id: session })).session.status === "idle" ? true : undefined);
}

export async function run(ctx: Walk) {
  const { cdp, rpc, again } = ctx;
  const { w, computer } = await begin(ctx);
  async function measure(w: Window, rpc: MossClient, i: number) {
    const { cdp } = w;
    const prompt = "ACCEPTANCE-TAG-Day" + i;
    const first = ctx.fake.requests.length;
    const began = performance.now();
    const { session } = await time("agent_" + i, () => rpc.request<{ session: string }>("agent.start", {
      backend: "moss-code", computer, root: `home/${computer}/notes`, model: MODEL, prompt,
    }, 120_000));
    await until("session " + i + " listed", async () => (await cdp.sessionRowCenter(w.page, session)) ? true : undefined);
    await w.open(session, "prompt_" + i, prompt);
    report("start_to_open_" + i + "_ms", millis(began));
    await until("reply " + i, async () => (await cdp.evaluate(w.page, "document.querySelector('.cl-conv__viewport')?.innerText.includes('ACCEPTANCE-REPLY-OK')")) ? true : undefined, 100);
    report("start_to_answer_" + i + "_ms", millis(began));
    const request = ctx.fake.requests.slice(first).find(r => !r.job && r.stream && r.lastUserText.includes(prompt));
    if (!request?.tools.length) throw new Error("the coding request or its tools were absent");
    report("tools_" + i, request.tools.length);
    await until("session finished", async () => (await rpc.request<{ session: { status: string } }>("session.get", { id: session })).session.status === "idle" ? true : undefined);
    if (process.platform === "win32") await command({ ...ctx, rpc }, session, i);
  }
  for (let i = 1; i <= (process.platform === "win32" ? 2 : 5); i++) {
    await measure(w, rpc, i);
    if (i === 1) await newPage(w, 2);
  }
  if (process.platform === "win32") {
    // Fresh processes on the same home. The separate reopen acceptance unit
    // exercises the menu's Quit during a turn.
    rpc.close();
    if (!await again.closeApp(app => app.kill())) throw new Error("window did not close");
    await again.stopEngine();
    const next = await again.openApp();
    const reopened = await Window.ready(next.cdp, "code", true);
    await next.cdp.send("Performance.enable", {}, reopened.page);
    await newPage(reopened, 3);
    await measure(reopened, next.rpc, 3);
  }
  if (process.platform !== "darwin") return;
  await w.front();
  const marks = "Array.from(document.querySelectorAll('.cl-window__bar .moss-shard[data-mood=idle]')).flatMap(m => m.getAnimations({subtree:true}))";
  const stats = () => cdp.evaluate(w.page, `(() => { const motions = ${marks}; return { animations: motions.length, running: motions.filter(a => a.playState === 'running').length, tabs: document.querySelectorAll('.cl-tab').length, visibility: document.visibilityState }; })()`);
  const roots = { code: again.appPid() };
  const idle = async (label: string) => {
    await Bun.sleep(4000);
    report(label, await stats());
    const from = sample(roots);
    await Bun.sleep(15_000);
    cost(label, from, sample(roots));
  };
  for (const value of ["no-preference", "reduce"]) {
    for (const d of await cdp.documents()) await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] }, d.session);
    if (value === "no-preference") {
      await w.paint(marks + ".length > 0");
      await idle("finished_tabs");
      await idle("finished_tabs_again");
      await cdp.evaluate(w.page, "document.documentElement.toggleAttribute('data-moss-resting', true); document.dispatchEvent(new Event('moss:visibilitychange'))");
      await idle("at_rest");
      await cdp.evaluate(w.page, "document.documentElement.toggleAttribute('data-moss-resting', false); document.dispatchEvent(new Event('moss:visibilitychange'))");
    } else {
      await w.paint(marks + ".length === 0");
      await idle("reduced_motion");
    }
  }
}
