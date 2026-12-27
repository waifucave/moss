// One fresh coding session and its second answer. Use the same window and
// instant provider as the multi-session walk, in a separate disposable home.
import type { FakeProvider } from "../acceptance/fake-anthropic";
import { begin } from "./new-session";
import { checkEngine } from "./run";
import { join } from "node:path";
import { MODEL, repository } from "./seed";
import { cost, millis, report, sample } from "./meter";
import { until } from "./window";

type One = Parameters<typeof begin>[0] & {
  home: string; fake: FakeProvider;
  again: { enginePid(): number; stopEngine(): Promise<void> };
};

export async function run(ctx: One) {
  if (process.platform !== "darwin") throw new Error("Mac only");
  const checkout = process.env.FULL_WINDOW_SCENES === "compare-checkout";
  if (checkout) repository(join(ctx.root, "user"));
  const { w, computer } = await begin(ctx);
  const { cdp, rpc, fake } = ctx;
  report("single", { pair: process.env.MEASURE_PAIR, head: process.env.MEASURE_HEAD, checkout });
  let session = "";
  for (const round of ["cold", "warm"]) {
    const tag = "ACCEPTANCE-TAG-" + round.toUpperCase();
    const first = fake.requests.length;
    const sent = Date.now(), began = performance.now();
    if (round === "cold") {
      ({ session } = await rpc.request<{ session: string }>("agent.start", {
        backend: "moss-code", computer, root: `home/${computer}/${checkout ? "work/ledger" : "notes"}`, model: MODEL, prompt: tag,
      }, 120_000));
      await until("first session", async () => (await cdp.sessionRowCenter(w.page, session)) ? true : undefined);
      await w.open(session, "first_prompt", tag);
    } else await rpc.request("session.send", { id: session, message: { text: tag, clientMessageId: crypto.randomUUID() } });
    await w.paint(`[...document.querySelectorAll(".cl-conv__viewport")].some(v => v.clientWidth && v.innerText.includes(${JSON.stringify("ACCEPTANCE-REPLY-OK " + tag)}))`);
    const visible = millis(began);
    const req = fake.requests.slice(first).find(r => !r.job && r.stream && r.lastUserText.includes(tag));
    if (!req?.at || !req.tools.length) throw new Error("the coding request or its tools were absent");
    report("one_" + round, { visible, provider: req.at - sent, tools: req.tools.length });
    await until("finished", async () => (await rpc.request<{ session: { status: string } }>("session.get", { id: session })).session.status === "idle" ? true : undefined);
  }
  if (checkout) {
    const { git, points } = await rpc.request<{ git: boolean; points: { text: string }[] }>("session.points", { id: session });
    if (!git || !["COLD", "WARM"].every(name => points.some(p => p.text === "ACCEPTANCE-TAG-" + name))) throw new Error("missing pre-turn snapshot");
    report("turn_points", points.length);
  }
  await Bun.sleep(5_000);
  const roots = { engine: ctx.again.enginePid(), code: ctx.again.appPid() };
  const from = sample(roots);
  await Bun.sleep(10_000);
  cost("one_rest", from, sample(roots));
  rpc.close();
  await ctx.again.stopEngine();
  checkEngine(ctx.home);
}
