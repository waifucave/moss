import { readFileSync } from "node:fs";
import { join } from "node:path";
import { begin, newPage } from "./new-session";
import { checkEngine, toolSet } from "./run";
import { MODEL } from "./seed";
import { millis, report } from "./meter";
import { Window, until } from "./window";

export async function run(ctx: Parameters<typeof import("./new-session").run>[0] & { home: string }) {
  const { w, computer } = await begin(ctx);
  let hash = "";
  let lines = 0;
  async function measure(window: Window, rpc: typeof ctx.rpc, phase: string) {
    for (const round of ["cold", "warm"]) {
      const tag = "ACCEPTANCE-TAG-" + (phase + round).toUpperCase();
      const first = ctx.fake.requests.length;
      const sent = Date.now(), began = performance.now();
      if (round === "cold") {
        const { session } = await rpc.request<{ session: string }>("agent.start", {
          backend: "moss-code", computer, root: "home/" + computer + "/notes", model: MODEL, prompt: tag,
        }, 120_000);
        id = session;
        await until("first session", async () => (await window.cdp.sessionRowCenter(window.page, id)) ? true : undefined);
        await window.open(id, "first_prompt", tag);
      } else await rpc.request("session.send", { id, message: { text: tag, clientMessageId: crypto.randomUUID() } });
      await window.paint(`[...document.querySelectorAll(".cl-conv__viewport")].some(v => v.clientWidth && v.innerText.includes(${JSON.stringify("ACCEPTANCE-REPLY-OK " + tag)}))`);
      const visible = millis(began);
      const req = ctx.fake.requests.slice(first).find(r => !r.job && r.stream && r.lastUserText.includes(tag));
      if (!req?.at || !req.tools.length) throw new Error("Missing provider request");
      const names = toolSet(req.tools, true);
      report("answer", { phase, round, sent, visible, provider: req.at - sent, tools: req.tools.length, names });
      if (hash && names !== hash) throw Error("Tool names changed between turns");
      hash = names;
      await until("idle", async () => (await rpc.request<{ session: { status: string } }>("session.get", { id })).session.status === "idle" ? true : undefined);
    }
    const log = readFileSync(join(ctx.home,"logs","daemon.log"), "utf8").split("\n");
    const modules: unknown[] = [];
    for (const line of log.slice(lines)) {
      const clock = line.match(/toolclocks (\[\[.*\]\])/);
      if (clock) report("discovery", JSON.parse(clock[1]!));
      const module = line.match(/moduleclock (\[.*\])/);
      if (module) modules.push(JSON.parse(module[1]!));
    }
    report("modules", modules);
    lines = log.length - 1;
    rpc.close();
    if (!await ctx.again.closeApp(app => app.kill())) throw Error("window did not close");
    await ctx.again.stopEngine();
  }
  let id = "";
  await measure(w, ctx.rpc, "fresh");
  const next = await ctx.again.openApp();
  const back = await Window.ready(next.cdp, "code", true);
  await next.cdp.send("Performance.enable", {}, back.page);
  await newPage(back, 2);
  await measure(back, next.rpc, "restart");
  checkEngine(ctx.home);
}
