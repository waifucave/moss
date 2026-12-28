// pictures-code.yml: full_window_only=true full_window_scenes=large-home. Both windows on one
// GitHub Mac, the source engine and fake streaming provider from ui-probe, one disposable home.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { wakeupCounter } from "../check-idle-wakeups";
import { cpus } from "node:os";
import { join } from "node:path";
import type { Cdp } from "../acceptance/cdp";
import type { MossClient } from "../acceptance/client";
import type { FakeProvider } from "../acceptance/fake-anthropic";
import { engineBlocks, lateSyncClocks } from "../ci/acceptance-unit";
import { cost, disk, millis, report, sample, time } from "./meter";
import { MODEL, OTHER, seed, type Bot } from "./seed";
import { until, Window } from "./window";

interface Context {
  cdp: Cdp; rpc: MossClient; root: string; home: string; fake: FakeProvider; dummyKey: string;
  again: {
    closeApp(quit: (proc: ChildProcess) => void): Promise<boolean>;
    startWindow(bots?: boolean): Promise<{ cdp: Cdp; proc: ChildProcess }>;
    startEngine(): Promise<MossClient>;
    stopEngine(): Promise<void>;
    enginePid(): number;
  };
}

// Each coding session chooses a fresh bridge name. Compare the actual tool
// names across new homes as well as the unmodified sets within each session.
export function toolSet(names: string[], acrossHomes = false): string {
  const sorted = names.map(name => acrossHomes ? name.replace(/^mcp__moss_[0-9a-f]{16}__/, "mcp__moss__") : name).sort();
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex").slice(0, 16);
}

async function library(rpc: MossClient) {
  interface Page { items: { id: string }[]; asking: boolean; more: boolean; cursor?: string }
  const first = () => rpc.request<Page>("library.list", { limit: 100 });
  let page = await until("library read", async () => {
    const p = await first();
    return !p.asking && p.items.length ? p : undefined;
  }, 100);
  const files = new Set<string>();
  for (;;) {
    for (const f of page.items) {
      if (files.has(f.id)) throw new Error("duplicate library entry");
      files.add(f.id);
    }
    if (!page.more) break;
    if (!page.cursor) throw new Error("missing library cursor");
    page = await rpc.request<Page>("library.list", { limit: 100, cursor: page.cursor });
  }
  report("library_files", files.size);
  if (files.size !== 2000) throw new Error("library count");
}

async function start(ctx: Context) {
  const { rpc, again } = ctx;
  await Window.ready(ctx.cdp, "code", true);
  const plugin = "moss/model-anthropic";
  const { auth } = await rpc.request<{ auth: { method: string; index: number }[] }>("plugin.auth.list", { id: plugin });
  await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.find(a => a.method === "api-key")!.index, key: ctx.dummyKey });
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  const bots: Bot[] = [];
  for (const name of ["River", "Oak", "Dawn", "Moon"]) {
    bots.push((await rpc.request<{ bot: Bot }>("bot.create", { name, model: MODEL })).bot);
  }
  await again.closeApp(p => p.kill("SIGTERM"));
  await again.stopEngine();
  const ids = seed(ctx.home, join(ctx.root, "user"), computer, bots);
  report("disk_mib", { home: disk(ctx.home), repository: disk(join(ctx.root, "user/work/ledger")), codeBuild: disk("apps/desktop/out"), mossBuild: disk("apps/moss/out") });
  if (process.env.MEASURE_STORES) await (await import("./stores")).profile(ctx.root);
  const client = await time("engine_to_hello", () => again.startEngine());
  return { ids, bots, client };
}

export async function run(ctx: Context) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.platform !== "darwin") throw new Error("GitHub Mac only");
  report("runner", { cores: cpus().length, head: process.env.MEASURE_HEAD ?? process.env.GITHUB_SHA, pair: process.env.MEASURE_PAIR });
  const { ids, bots, client } = await start(ctx);
  const errors: string[] = [];
  async function measure(label: string, f: () => Promise<void>) {
    try { await f(); }
    catch (e) {
      errors.push(label);
      report("failed", { label, reason: (e as Error).message.slice(0, 250) });
    }
  }
  const launch = async (name: "code" | "moss") => time(name + "_launch", async () => {
    const { cdp, proc } = await ctx.again.startWindow(name === "moss");
    return { window: await Window.ready(cdp, name), pid: proc.pid! };
  });
  const opened = performance.now();
  const { window: code, pid: codePid } = await launch("code");
  const firstRow = code.paint(`document.querySelector('.cl-sidebar__row[data-session="${ids[0]}"]')?.clientWidth`)
    .then(() => millis(opened), () => undefined);
  const sessions = async () => (await client.request<{ sessions: { id: string; status: string }[] }>("session.list", { kinds: ["coding"] })).sessions;
  const list = await time("engine_list", sessions);
  report("code_launch_through_list_ms", millis(opened));
  const shown = await firstRow;
  report("code_launch_through_row_ms", shown ?? null);
  const startup = await Bun.file(join(ctx.home, "logs", "app.log")).text().catch(() => "");
  report("startup", startup.split("start-time: main process running").at(-1)?.match(/start-time: [a-z -]+ (?:at|took) \d+ ms/g) ?? []);
  if (shown === undefined) errors.push("first session row");
  const count = (await client.request<{ bots: Bot[] }>("bot.list", {})).bots.length;
  report("loaded", { coding: list.length, bots: count });
  if (list.length !== 300 || count !== 5) throw new Error("wrong home");
  await measure("code conversation", () => code.conversation(ids[0]!, ids[1]!));
  await measure("changes", () => code.changes());
  await measure("search", () => code.search());
  await measure("library", () => code.library());
  await measure("library count", () => time("engine_library_walk", () => library(client)));
  await measure("engine history", () => time("engine_history", async () => {
    const { events, hasMore } = await client.request<{ events: { type: string }[]; hasMore: boolean }>("session.history", { id: ids[0], limit: 200 });
    if (!hasMore || !events.some(e => e.type === "tool_result")) throw new Error("missing history");
  }));
  await measure("engine changes", () => time("engine_changes", async () => {
    const diff = await client.request<{ files: { path: string }[] }>("session.diff", { id: ids[0] });
    if (!diff.files.some(f => f.path === "part-0/page-0.txt")) throw new Error("missing change");
  }));
  await measure("code for work", () => code.open(ids[1]!, "prepare", OTHER));
  const { window: moss, pid: mossPid } = await launch("moss");
  const roots = { engine: ctx.again.enginePid(), code: codePid, moss: mossPid };
  await measure("moss conversation", () => moss.conversation(bots[0]!.id, bots[1]!.id));
  await measure("moss for work", () => moss.open(bots[1]!.id, "prepare", OTHER));
  if (!process.env.MEASURE_PAIR || process.env.MEASURE_INSTANT) {
    await Bun.sleep(20_000);
    const footprint = wakeupCounter();
    const used = () => Math.round(footprint(roots.engine).footprint / 104857.6) / 10;
    let before = sample(roots);
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(10_000);
      const after = sample(roots);
      cost("idle", before, after);
      report("before_mib", used());
      before = after;
    }
    if (process.env.MEASURE_STORES) {
      const read = async (label: string) => {
        await Bun.sleep(2000);
        const from = sample(roots);
        await Bun.sleep(10_000);
        cost(label, from, sample(roots));
      };
      for (const value of ["no-preference", "reduce", undefined]) {
        await moss.cdp.send("Emulation.setEmulatedMedia", { features: value ? [{ name: "prefers-reduced-motion", value }] : [] }, moss.page);
        if (value) await read(value);
      }
      await code.front();
      await read("code_front");
      await moss.front();
    }
    const working = [...ids.slice(1, 10), bots[1]!.mainSession];
    const running = async () => {
      const { sessions } = await client.request<{ sessions: { id: string; status: string }[] }>("session.list", {});
      return sessions.filter(s => working.includes(s.id) && s.status === "prompting").length;
    };
    if (process.env.MEASURE_INSTANT) {
      // Unlike the overlap test below, wait for ten distinct answers in the histories.
      // Send a second round to the same ten to separate startup from the cost of a turn.
      for (const round of ["COLD", "WARM"]) await measure("ten " + round, async () => {
        const from = ctx.fake.requests.length;
        const sent = Date.now();
        const tag = (i: number) => "ACCEPTANCE-TAG-" + round + i;
        const requests = () => ctx.fake.requests.slice(from).filter(r => r.stream && !r.job);
        const seen = new Map<number, number>();
        await time("ten_" + round.toLowerCase(), async () => {
          await Promise.all(working.map((id, i) => client.request("session.send", { id, message: { text: tag(i), clientMessageId: crypto.randomUUID() } }, 60_000)));
          await until("ten " + round + " answers", async () => {
            if (!requests().length) return;
            const { sessions } = await client.request<{ sessions: { id: string; status: string }[] }>("session.list", {});
            await Promise.all(working.map(async (id, i) => {
              if (seen.has(i) || !sessions.some(s => s.id === id && s.status === "idle")) return;
              const { events } = await client.request<{ events: { type: string; text?: string }[] }>("session.history", { id, limit: 30 });
              if (events.some(e => e.type === "assistant_message" && e.text?.includes("ACCEPTANCE-REPLY-OK " + tag(i)))) seen.set(i, Date.now() - sent);
            }));
            return seen.size === working.length ? true : undefined;
          }, 250);
        });
        report(round + "_requests_ms", requests().map(r => (r.at ?? sent) - sent));
        report(round + "_answers_ms", working.map((_, i) => seen.get(i)));
        report(round + "_tool_counts", requests().map(r => r.tools.length).sort((a, b) => a - b));
        report(round + "_tool_sets", requests().map(r => toolSet(r.tools)).sort());
        report(round + "_tool_names", requests().map(r => toolSet(r.tools, true)).sort());
      });
      if (process.env.MEASURE_POINTS) await measure("both rewind points", async () => {
        const { git, points } = await client.request<{ git: boolean; points: { text: string }[] }>("session.points", { id: working[0] });
        if (!git || !["COLD", "WARM"].every(name => points.some(p => p.text === "ACCEPTANCE-TAG-" + name + "0"))) throw new Error("missing pre-turn snapshot");
        report("turn_points", points.length);
        await Bun.sleep(5_000);
        const from = sample(roots);
        await Bun.sleep(10_000);
        cost("ten_rest", from, sample(roots));
        report("ten_mib", used());
        if (process.env.FULL_WINDOW_SCENES === "compare-rest") {
          // Also sample after the 30-second rewind cleanup has run.
          await Bun.sleep(20_000);
          let previous = sample(roots);
          for (let i = 0; i < 3; i++) {
            await Bun.sleep(10_000);
            const next = sample(roots);
            cost("settled", previous, next);
            report("settled_mib", used());
            previous = next;
          }
        }
      });
    } else await measure("ten replies", async () => {
      const from = ctx.fake.requests.length;
      const sent = Date.now();
      const streams = () => ctx.fake.requests.slice(from).filter(r => r.stream && r.answered === "stream" && !r.job);
      await time("requests_to_ten_streams", async () => {
        await Promise.all(working.map(id => client.request("session.send", { id, message: { text: "ACCEPTANCE-STREAM-8", clientMessageId: crypto.randomUUID() } }, 60_000)));
        await until("ten active replies", async () => streams().length >= 10 && await running() === 10 ? true : undefined, 250);
      });
      report("model_requests_ms", streams().map(r => (r.at ?? sent) - sent));
      const first = sample(roots);
      await measure("typing in MOSS", () => moss.type());
      await measure("typing in MOSS Code", () => code.type());
      await Bun.sleep(5000);
      cost("working", first, sample(roots));
      const active = await running();
      report("still_working", { active, streams: streams().length });
      if (active !== 10) throw new Error("incomplete overlap");
    });
  }
  client.close();
  await ctx.again.stopEngine();
  checkEngine(ctx.home, errors);
}

export function checkEngine(home: string, errors: string[] = []) {
  const file = join(home, "logs", "daemon.log");
  const logs = [{ file: "daemon.log", text: readFileSync(file, "utf8") }];
  const blocks = engineBlocks(logs);
  for (const line of logs[0]!.text.split("\n")) {
    if (line.includes("[loop] sync callers")) {
      const where = line.match(/realpathSync: [^;]+/)?.[0];
      if (where) report("resolutions", where);
    }
    if (line.includes("[loop] named step totals")) report("costs", line.slice(line.indexOf("named step totals"), line.indexOf("named step totals") + 650));
    const start = line.match(/(?:moss-code start|first turn) took [\d ]+ms: [\w ,()-]+/);
    if (start) report("agent", start[0]);
    const setup = line.match(/setup clocks (\{["\w:,]+\})/);
    if (setup) report("setup", JSON.parse(setup[1]!));
    const phase = line.match(/worker load \d+ ms, handshake \d+ ms|rewind: (?:prepare \d+ ms, snapshot|git [a-z-]+) \d+ ms/);
    if (phase) report("phase", phase[0]);
  }
  report("main_thread", blocks.lines);
  errors.push(...blocks.problems, ...lateSyncClocks(logs));
  if (errors.length) throw new Error(errors.join(", "));
}
