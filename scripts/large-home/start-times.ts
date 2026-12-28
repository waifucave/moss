// One fresh home and the same home after an app and engine restart. The
// provider answers locally. First prompt, first request and first command
// share the same clock, so a response arriving before paint still counts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { ensureOutdir } from "../../packages/core/src/sessions/outdir";
import type { Cdp } from "../acceptance/cdp";
import type { MossClient } from "../acceptance/client";
import type { FakeProvider } from "../acceptance/fake-anthropic";
import { MODEL } from "./seed";
import { until, Window } from "./window";

type Live = { cdp: Cdp; rpc: MossClient };
function appMarks(home: string, start: number) {
  const marks: Record<string, number> = {};
  const wanted: Record<string, RegExp> = {
    main: /start-time: main process running/, ready: /start-time: ready at/, secured: /start-time: session hardened/,
    dial: /start-time: first dial/, connected: /start-time: pair connected/, show: /start-time: window ready to show/,
    ui: /layers: [1-9]\d* plugin\(s\) with UI/, shell: /moss\/shell's layer connected to the core/,
  };
  for (const line of readFileSync(join(home, "logs", "app.log"), "utf8").split("\n")) {
    const at = Date.parse(line.slice(0, 24));
    if (!Number.isFinite(at) || at < start) continue;
    for (const [k, match] of Object.entries(wanted)) if (match.test(line)) marks[k] ??= at - start;
  }
  return marks;
}
interface Walk extends Live {
  home: string; root: string; fake: FakeProvider; dummyKey: string;
  again: {
    launched: { daemon: number; app: number };
    busyPercent(): number | undefined;
    closeApp(quit: (app: { kill(): boolean }) => void): Promise<boolean>;
    stopEngine(): Promise<void>;
    openApp(): Promise<Live>;
  };
}

async function checkFiles(rpc: MossClient) {
  type Page = { items: { id: string; name: string }[]; more: boolean; cursor?: string; asking: boolean };
  const files = new Set<string>();
  let page = await until("complete Library listing", async () => {
    const p = await rpc.request<Page>("library.list", { limit: 100 });
    return p.asking ? undefined : p;
  });
  for (;;) {
    for (const file of page.items) if (file.name.startsWith("review-")) {
      if (files.has(file.id)) throw new Error("duplicate Library file");
      files.add(file.id);
    }
    if (!page.more) break;
    if (!page.cursor) throw new Error("missing Library cursor");
    page = await rpc.request<Page>("library.list", { limit: 100, cursor: page.cursor });
  }
  if (files.size !== 300) throw new Error("expected 300 review files, saw " + files.size);
  return files.size;
}

export async function run(ctx: Walk) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("GitHub only");
  const { again, fake } = ctx;
  const folder = "notes";
  mkdirSync(join(ctx.root, "user", folder), { recursive: true });
  async function sample({ cdp, rpc }: Live, state: "fresh" | "warm") {
    const w = await Window.ready(cdp, "code", true);
    const sidebar = Date.now() - again.launched.app;
    const click = await w.press(".cl-sidebar__action", "New session");
    await w.paint("document.querySelector('.cv-start__field:enabled')?.clientWidth");
    const field = Date.now() - again.launched.app;
    await w.press(".cv-start__field");
    await cdp.send("Input.insertText", { text: "notes" }, w.page);
    await w.paint("document.querySelector('.cv-start__field')?.value === 'notes'");
    const edited = Date.now(), input = Math.round(performance.now() - click);
    const app = edited - again.launched.app, engine = edited - again.launched.daemon;
    console.log("[opening]", JSON.stringify({ state, cores: cpus().length, busy: again.busyPercent(), launch: again.launched.app, daemon: again.launched.daemon, sidebar, field, app, engine, input }));
    await cdp.evaluate(w.page, "document.querySelector('.cv-start__field').select()");
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, w.page);
    await w.paint("document.querySelector('.cv-start__field')?.value === ''");
    if (state === "fresh") {
      const id = "moss/model-anthropic";
      const { auth } = await rpc.request<{ auth: { method: string; index: number }[] }>("plugin.auth.list", { id });
      await rpc.request("plugin.auth.signIn", { id, index: auth.find(a => a.method === "api-key")!.index, key: ctx.dummyKey });
    }
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
    const prompt = 'ACCEPTANCE-CALL Bash {"command":"echo moss-ready","description":"Check the shell"}';
    const first = fake.requests.length, sent = Date.now();
    const { session } = await rpc.request<{ session: string }>("agent.start", {
      backend: "moss-code", computer, root: `home/${computer}/${folder}`, model: MODEL, prompt,
    }, 120_000);
    const accepted = Date.now() - sent;
    await until("the session in the sidebar", () => cdp.sessionRowCenter(w.page, session));
    await w.open(session, "first_prompt", "ACCEPTANCE-CALL");
    const visible = Date.now() - sent;
    const call = await until("first command", async () => fake.requests.slice(first).find(r => !r.job && r.toolUse?.endsWith("Bash")));
    const result = await until("command answer", async () => fake.requests.slice(fake.requests.indexOf(call) + 1).find(r => !r.job && r.toolResult));
    const request = fake.requests.slice(first).find(r => !r.job && r.stream && r.lastUserText.includes("ACCEPTANCE-CALL"));
    if (!request?.at || !request.tools.length || !call.at || !result.at || result.toolResult?.isError || !result.toolResult?.text.includes("moss-ready"))
      throw new Error("missing coding request, tools or successful shell result");
    await until("finished", async () => (await rpc.request<{ session: { status: string } }>("session.get", { id: session })).session.status === "idle" ? true : undefined);
    if (state === "fresh") {
      const dir = ensureOutdir(ctx.home, session);
      for (let i = 0; i < 300; i++) writeFileSync(join(dir, `review-${i}.txt`), "Reviewed.\n");
    }
    const library = await w.library();
    const files = await checkFiles(rpc);
    console.log("[app-marks]", JSON.stringify({ state, ...appMarks(ctx.home, again.launched.app) }));
    console.log("[start-times]", JSON.stringify({ state, app, engine, input, accepted, visible, model: request.at - sent,
      command: result.at - sent, shell: result.at - call.at, library, files, tools: request.tools.length }));
    rpc.close();
  }
  await sample(ctx, "fresh");
  if (!await again.closeApp(app => app.kill())) throw new Error("app did not close");
  await again.stopEngine();
  await sample(await again.openApp(), "warm");
}
