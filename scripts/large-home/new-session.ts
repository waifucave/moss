// The first press of New session in an empty home, and the same window with finished sessions.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../acceptance/cdp";
import type { MossClient } from "../acceptance/client";
import { cost, millis, report, sample, time } from "./meter";
import { MODEL } from "./seed";
import { until, Window } from "./window";

interface Context { cdp: Cdp; rpc: MossClient; root: string; dummyKey: string; again: { appPid(): number } }

async function newPage(w: Window, n: number) {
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

export async function firstPage(cdp: Cdp) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("GitHub only");
  const w = await Window.ready(cdp, "code", true);
  await cdp.send("Performance.enable", {}, w.page);
  await newPage(w, 1);
  return w;
}

export async function begin({ cdp, rpc, root, dummyKey }: Context) {
  const w = await firstPage(cdp);
  const plugin = "moss/model-anthropic";
  const { auth } = await rpc.request<{ auth: { method: string; index: number }[] }>("plugin.auth.list", { id: plugin });
  await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.find(a => a.method === "api-key")!.index, key: dummyKey });
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  mkdirSync(join(root, "user", "notes"), { recursive: true });
  return { w, computer };
}

export async function run(ctx: Context) {
  const { cdp, rpc, again } = ctx;
  const { w, computer } = await begin(ctx);
  for (let i = 1; i <= (process.platform === "win32" ? 2 : 5); i++) {
    const prompt = "ACCEPTANCE-TAG-Day" + i;
    const began = performance.now();
    const { session } = await time("agent_" + i, () => rpc.request<{ session: string }>("agent.start", {
      backend: "moss-code", computer, root: `home/${computer}/notes`, model: MODEL, prompt,
    }, 120_000));
    await until("session " + i + " listed", async () => (await cdp.sessionRowCenter(w.page, session)) ? true : undefined);
    await w.open(session, "prompt_" + i, prompt);
    report("start_to_open_" + i + "_ms", millis(began));
    await until("reply " + i, async () => (await cdp.evaluate(w.page, "document.querySelector('.cl-conv__viewport')?.innerText.includes('ACCEPTANCE-REPLY-OK')")) ? true : undefined, 100);
    report("start_to_answer_" + i + "_ms", millis(began));
    await until("session finished", async () => (await rpc.request<{ session: { status: string } }>("session.get", { id: session })).session.status === "idle" ? true : undefined);
    if (i === 1) await newPage(w, 2);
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
