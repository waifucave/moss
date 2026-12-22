// A bot's start as one piece: the approval check with the real broker, the policy, the tool and the real manager with the scripted
// agent, as the bot's session runs them. First the chat of 2026-12-22 (the person said yes three times and no agent ran), replayed
// call for call; then what each part of it must do: nothing is asked that can't work, one yes is enough for one wish, a start that
// never ran isn't counted, the bot's own work folder, the environment on the card, and the limit.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentBackendOptions, Level, TurnOrigin } from "@waifucave/moss-protocol";
import { botApprovalCheck } from "../../approvals/bot-check";
import { MossApprovalBroker } from "../../approvals/broker";
import type { BotSessionContext } from "../../bots/service";
import type { ApprovalRequest } from "../../contracts/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { ContractError } from "../../contracts/common";
import { hostOsOf } from "../../runtime-sdk/turn-loop/home-deny";
import { botChildRunsLater, botChildSandboxSettings } from "../bot-child";
import { botChildPolicy } from "../manager";
import { AgentStarts, agentStartPolicy } from "../start-policy";
import { agentToolDefs } from "../tools";
import { treeRootOf } from "../work-folder";
import { deniesAround, withHomeDenied } from "../memory";
import { fileToolRefusal } from "../file-tool-fence";
import { writerDenials } from "../sandbox/writers";
import { closePair, make as makePair } from "./pair";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

const open: World[] = [];
afterEach(async () => {
  for (const w of open.splice(0)) await w.close();
  await closePair();
});

const list = (...ids: string[]) => async (backend: string): Promise<AgentBackendOptions> => ({ backend, known: true, source: "command", models: ids.map((id) => ({ id, name: id, efforts: [] })) });
const NO_LIST = async (backend: string): Promise<AgentBackendOptions> => ({ backend, known: false, source: "unknown", models: [] });

interface ChatOptions { level?: Level; answer?: "approve" | "always" | "deny"; models?: (backend: string, computer?: string) => Promise<AgentBackendOptions | undefined>; perBot?: () => number; contained?: boolean; computer?: string }

/** Alpha's conversation in `w`: `call` is one `Agent` call of its model, through the check and then, allowed, the tool. */
function chat(w: World, o: ChatOptions = {}) {
  const level = o.level ?? "ask-risky";
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: w.computer });
  const cards: ApprovalRequest[] = [];
  const told: string[] = [];
  let answer = o.answer ?? "approve";
  broker.watch((e) => {
    if (e.type !== "requested") return;
    const card = e.card;
    const pick = answer === "deny" ? card.options.find((x) => x.kind === "deny")! : answer === "always" ? card.options.find((x) => x.remember === "always")! : card.options.find((x) => x.kind === "approve" && x.remember === undefined)!;
    queueMicrotask(() => void broker.answer(card.id, { optionId: pick.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" }));
  });
  const request = broker.request.bind(broker);
  // Each card as it was asked for; a decision with no card isn't one.
  broker.request = ((r: ApprovalRequest, x: Parameters<typeof request>[1]) => request(r, { ...x, onCard: () => void cards.push(r) })) as typeof broker.request;
  const starts = new AgentStarts({ ...(o.perBot === undefined ? {} : { perBot: o.perBot }) });
  starts.turnStarted("s_alpha", "user");
  let origin: TurnOrigin = "user";
  const models = o.models ?? NO_LIST;
  const ctx = { botId: "alpha", sessionId: "s_alpha", kind: "bot", computer: o.computer ?? w.computer, paths: { scratch: join(w.mossHome, "scratch", "alpha") }, caller: { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } } as unknown as BotSessionContext;
  const check = botApprovalCheck(broker, {
    hostTools: () => ["Agent"], levelOf: () => level, localComputer: w.computer,
    recordCore: (_s, e) => void told.push(String(e.reason)),
    agentStart: agentStartPolicy({
      contained: async () => o.contained === true, backends: () => ["fake"], starts, running: (bot) => w.manager.running(bot),
      look: (q) => w.manager.lookAtStart(q), modelsOf: models,
    }),
  })(ctx, () => origin);
  const [agent, agentModels] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, {
    backends: () => ["fake"], modelsOf: models, opened: () => starts.opened("s_alpha"), settled: (s, end) => starts.settled("s_alpha", s, end),
  });
  const TASK = "Say hello.";
  return {
    broker, cards, told, starts,
    answerWith: (a: typeof answer) => { answer = a; },
    turn: (from: TurnOrigin) => { origin = from; starts.turnStarted("s_alpha", from); },
    models: (input: Record<string, unknown>) => agentModels!.run(input),
    async call(input: Record<string, unknown>): Promise<{ asked: number; ok: boolean; text: string }> {
      const before = cards.length;
      const full = { prompt: TASK, description: "Say hello", ...input };
      const r = (await check("Agent", full, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never)) as { behavior: string; message?: string; updatedInput?: unknown };
      if (r.behavior !== "allow") return { asked: cards.length - before, ok: false, text: r.message! };
      const out = await agent!.run(r.updatedInput);
      return { asked: cards.length - before, ok: !out.isError, text: out.text };
    },
  };
}
const world = (o: WorldOptions = {}): World => {
  const w = new World({ level: "ask-risky", sandbox: "none", script: [[{ wait: true }]], ...o });
  open.push(w);
  return w;
};
const running = (w: World) => w.manager.sessionHooks().agents.list().filter((v) => v.status === "prompting");
/** The folder as the bot wrote it in that chat: its absolute path behind `home/<Environment>/`. */
const asWritten = (w: World) => `home/${w.computer}${join(w.mossHome, "scratch", "alpha")}`;

describe("the chat of 2026-12-22, the same calls in the same order", () => {
  test("the agent has several models with those words: two refusals with no card that name them, then one card and a running agent", async () => {
    const w = world();
    const c = chat(w, { answer: "always", models: list("opencode-go/muse-ember-1.1", "opencode/muse-ember-1.1-free", "openrouter/meta/muse-ember", "x/other") });
    const lines = await c.models({ agent: "fake", search: "ember" });
    expect(lines.text.split("\n").slice(2)).toEqual(["fake/opencode-go/muse-ember-1.1", "fake/opencode/muse-ember-1.1-free", "fake/openrouter/meta/muse-ember"]);
    const first = await c.call({ worker: "fake/ember", root: asWritten(w) });
    expect(first).toMatchObject({ asked: 0, ok: false });
    expect(first.text).toBe(`Not started: "ember" fits 3 of fake's models; use one of these lines, or ask the person which they mean: fake/opencode-go/muse-ember-1.1, fake/opencode/muse-ember-1.1-free, fake/openrouter/meta/muse-ember.`);
    const second = await c.call({ worker: "fake/opencode/ember", root: asWritten(w) });
    expect(second).toMatchObject({ asked: 0, ok: false });
    expect(second.text).toContain("fits 2 of fake's models");
    const third = await c.call({ worker: "fake", root: asWritten(w) });
    expect(third).toMatchObject({ asked: 1, ok: true });
    expect(third.text).toContain("in home/Studio/.moss/scratch/alpha.");
    expect(c.cards).toHaveLength(1);
    await waitFor(() => running(w).length === 1, "the agent running");
    // The person wasn't told of the bot's own tries.
    expect(c.told).toEqual([]);
  });

  test("only one model has that word: the first call is the one card and the running agent, on that model", async () => {
    const w = world();
    const c = chat(w, { models: list("opencode/muse-fake-ember", "x/other") });
    expect(await c.call({ worker: "fake/ember", root: asWritten(w) })).toMatchObject({ asked: 1, ok: true, text: expect.stringContaining("(fake/opencode/muse-fake-ember)") });
    expect(running(w)).toHaveLength(1);
    expect(w.report("config")).toMatchObject([{ option: "model", value: "opencode/muse-fake-ember" }]);
  });

  test("no list can be had: the model is tried as named, one card and a running agent", async () => {
    const w = world();
    const c = chat(w);
    expect((await c.models({ agent: "fake" })).text).toContain(`or "fake/<model>" when the person named one: it is tried as you write it`);
    expect(await c.call({ worker: "fake/fake-model-b", root: asWritten(w) })).toMatchObject({ asked: 1, ok: true });
    expect(running(w)).toHaveLength(1);
    expect(w.report("config")).toMatchObject([{ option: "model", value: "fake-model-b" }]);
  });
});

describe("nothing is asked that can't work", () => {
  test("a folder that isn't there, a file, another environment's folder, an environment nobody has: refused in one line, no card", async () => {
    const w = world();
    writeFileSync(join(w.project, "notes.txt"), "x");
    const c = chat(w);
    for (const [input, says] of [
      [{ root: "home/Studio/nowhere" }, "there is no folder home/Studio/nowhere. Leave root out for your own work folder on Studio"],
      [{ root: "home/Studio/project1/notes.txt" }, "is a file; name the folder it is in"],
      [{ root: "home/Studio/project1", computer: "Laptop" }, "is on Studio, not on Laptop"],
      [{ computer: "Laptop" }, "has no link to Laptop; start the agent on Studio"],
      [{ model: "ember" }, `Agent takes no model: name the agent and its model in worker`],
    ] as const) {
      const r = await c.call({ worker: "fake", ...input });
      expect([says, r.asked, r.ok]).toEqual([says, 0, false]);
      expect(r.text).toContain(says);
      expect(r.text).not.toContain("\n");
    }
    expect(running(w)).toEqual([]);
    expect(c.told).toEqual([]);
  });

  test("a start the person declines is told to them and to the bot, and uses nothing up", async () => {
    const w = world();
    const c = chat(w, { answer: "deny", perBot: () => 1 });
    expect(await c.call({ worker: "fake" })).toMatchObject({ asked: 1, ok: false, text: "Agent was refused: the person declined it." });
    expect(c.told).toHaveLength(1);
    // The next try asks again: a no is no yes.
    c.answerWith("approve");
    expect(await c.call({ worker: "fake" })).toMatchObject({ asked: 1, ok: true });
  });
});

describe("one yes is enough for one wish", () => {
  /** A world whose agent's program is broken until `mend`: the start fails by itself after the card. */
  const failing = (w: World, times = 1) => {
    const start = w.manager.start.bind(w.manager);
    let left = times;
    w.manager.start = async (req) => { if (left-- > 0) throw new ContractError("failed", "its program stopped at once"); return start(req); };
  };

  test("the start they allowed failed by itself: the corrected try (another model, the bot's own folder) raises no card and runs", async () => {
    const w = world();
    failing(w);
    const c = chat(w, { models: list("a", "b") });
    expect(await c.call({ worker: "fake/a", root: "home/Studio/project1" })).toMatchObject({ asked: 1, ok: false });
    expect(await c.call({ worker: "fake/b" })).toMatchObject({ asked: 0, ok: true });
    expect(running(w)).toHaveLength(1);
    // The yes is used up by the start that ran.
    expect(await c.call({ worker: "fake/b" })).toMatchObject({ asked: 1 });
  });

  test("another task, another folder or the next turn asks again", async () => {
    for (const next of [{ prompt: "Delete everything." }, { root: "home/Studio/other" }, "turn"] as const) {
      const w = world();
      mkdirSync(join(w.userHome, "other"));
      failing(w);
      const c = chat(w);
      expect(await c.call({ worker: "fake", root: "home/Studio/project1" })).toMatchObject({ asked: 1, ok: false });
      if (next === "turn") c.turn("user");
      expect(await c.call({ worker: "fake", root: "home/Studio/project1", ...(next === "turn" ? {} : next) })).toMatchObject({ asked: 1, ok: true });
    }
  });

  test("an agent that doesn't come up after the card is told to the bot at once, isn't counted, and its yes stands for the next try", async () => {
    const w = world();
    const c = chat(w, { perBot: () => 1 });
    // Signed out: nothing but the start itself can tell.
    const signedIn = (yes: boolean) => writeFileSync(w.agent.config, JSON.stringify({ ...JSON.parse(readFileSync(w.agent.config, "utf8")), signedIn: yes }));
    signedIn(false);
    const r = await c.call({ worker: "fake" });
    expect(r).toMatchObject({ asked: 1, ok: false });
    expect(r.text).toStartWith("Not started: fake didn't come up: ");
    signedIn(true);
    expect(await c.call({ worker: "fake" })).toMatchObject({ asked: 0, ok: true });
  });
});

describe("Agents per bot", () => {
  test("at the limit a start is refused at once with no card, naming the agents; the person is told in the conversation; nothing starts later", async () => {
    const w = world({ script: [[{ wait: true }], [{ wait: true }], [{ wait: true }]] });
    let n = 2;
    const c = chat(w, { level: "automatic", perBot: () => n });
    for (const title of ["Tidy notes", "Write tests"]) expect((await c.call({ worker: "fake", description: title })).ok).toBe(true);
    const full = await c.call({ worker: "fake" });
    expect(full).toEqual({ asked: 0, ok: false, text: `Not started: 2 of 2 agents are running (Tidy notes, Write tests). Wait for one to finish (its report comes to you) or stop one with TaskStop, or the person can raise "Agents per bot" in Settings.` });
    expect(c.told).toEqual([`2 of 2 agents are running (Tidy notes, Write tests). Stop one, or raise "Agents per bot" in Settings.`]);
    await w.manager.stop(running(w)[0]!.id, { bot: "alpha" });
    await Bun.sleep(300);
    expect(running(w)).toHaveLength(1);
    // Raised while it runs: the next start sees it.
    n = 3;
    expect((await c.call({ worker: "fake" })).ok).toBe(true);
  });

  test("starts that never ran leave the whole number", async () => {
    const w = world({ script: [[{ wait: true }], [{ wait: true }]] });
    const start = w.manager.start.bind(w.manager);
    w.manager.start = async () => { throw new ContractError("failed", "no"); };
    const c = chat(w, { level: "automatic", perBot: () => 2 });
    for (let i = 0; i < 5; i++) expect((await c.call({ worker: "fake" })).ok).toBe(false);
    w.manager.start = start;
    for (let i = 0; i < 2; i++) expect((await c.call({ worker: "fake" })).ok).toBe(true);
  });

  test("several calls in one round never pass it", async () => {
    const w = world({ script: Array.from({ length: 5 }, () => [{ wait: true as const }]) });
    const c = chat(w, { level: "automatic", perBot: () => 2 });
    const all = await Promise.all(Array.from({ length: 5 }, () => c.call({ worker: "fake" })));
    expect(all.filter((r) => r.ok)).toHaveLength(2);
    expect(running(w)).toHaveLength(2);
  });
});

describe("the bot's own work folder", () => {
  test("no folder named: the agent works in the bot's work folder there, made if it wasn't, and may write in it", async () => {
    const edit = (path: string) => ({ tool: { kind: "edit", title: "Write a file", paths: [path], rawInput: { file_path: path }, ask: true } });
    const w = world({ level: "automatic", script: [[edit("notes.md"), edit("../beta/notes.md"), edit("../../bots/alpha/memory/MEMORY.md"), edit("home/Laptop/x"), { wait: true }]] });
    const own = join(w.mossHome, "scratch", "alpha");
    expect(existsSync(own)).toBe(false);
    const c = chat(w, { level: "automatic" });
    expect((await c.call({ worker: "fake" })).ok).toBe(true);
    expect(existsSync(own)).toBe(true);
    expect(running(w)[0]!.root).toBe("home/Studio/.moss/scratch/alpha");
    await waitFor(() => w.report("blocked").some((r) => r["on"] === "wait"), "its four edits to be answered");
    expect(w.report("session")[0]!["cwd"]).toBe(own);
    // Its own folder is written; another bot's, the bot's memory and the live folders are refused with no card, as before.
    expect(w.report("answer").map((r) => r["kind"])).toEqual(["allow_once", "reject_once", "reject_once", "reject_once"]);
    expect(w.approvals.cards()).toEqual([]);
  });

  test("another bot's work folder, the bot's own memory, the live folders in it, a link out of it and the home itself stay refused", async () => {
    const w = world();
    for (const d of ["scratch/beta", "bots/alpha/memory", "scratch/alpha/home/Laptop", "scratch/alpha/site"]) mkdirSync(join(w.mossHome, d), { recursive: true });
    symlinkSync(join(w.mossHome, "bots"), join(w.mossHome, "scratch/alpha/link"));
    const look = (root: string) => w.manager.lookAtStart({ backend: "fake", bot: "alpha", root });
    for (const at of ["scratch/beta", "bots/alpha/memory", "scratch/alpha/home", "scratch/alpha/home/Laptop", "scratch/alpha/link", "scratch/alpha/link/alpha/memory", "scratch", "scratch/alpha/../beta", ""]) {
      expect([at, await look(`home/Studio/.moss/${at}`.replace(/\/$/, "")).then(() => "allowed", () => "refused")]).toEqual([at, "refused"]);
    }
    expect(await look("home/Studio/.moss/scratch/alpha")).toEqual({ computer: "Studio", root: "home/Studio/.moss/scratch/alpha", own: true });
    // A folder in it is a folder of its own choosing, not the work folder itself.
    expect(await look("home/Studio/.moss/scratch/alpha/site")).toEqual({ computer: "Studio", root: "home/Studio/.moss/scratch/alpha/site" });
  });

  test("the fence of such an agent opens that folder alone: its file tools and its denials", () => {
    const w = world();
    const own = join(w.mossHome, "scratch", "alpha");
    for (const d of [own, join(own, "home/Laptop"), join(w.mossHome, "scratch/beta"), join(w.mossHome, "bots/alpha/memory")]) mkdirSync(d, { recursive: true });
    symlinkSync(join(w.mossHome, "scratch/beta"), join(own, "link"));
    const fence = withHomeDenied(w.fence.policy(), w.mossHome, own);
    const refused = (tool_name: string, file_path: string) => fileToolRefusal({ tool_name, tool_input: { file_path } }, fence, own) !== undefined;
    for (const tool of ["Read", "Write", "Edit"]) {
      for (const p of ["a.md", "site/new.ts"]) expect([tool, p, refused(tool, join(own, p))]).toEqual([tool, p, false]);
      for (const p of ["link/x", "home/Laptop/x", "../beta/x", "../new-later/x", "../../bots/alpha/memory/MEMORY.md", "../../settings.json"]) expect([tool, p, refused(tool, join(own, p))]).toEqual([tool, p, true]);
    }
    const around = deniesAround([w.mossHome], own);
    expect(around).toContain(join(w.mossHome, "bots"));
    expect(around).toContain(join(w.mossHome, "scratch/beta"));
    expect(around.some((d) => own === d || own.startsWith(`${d}/`))).toBe(false);
  });

  test("the sandbox drawn for its commands writes that folder and temp, and no other part of the home", () => {
    const w = world();
    const own = join(w.mossHome, "scratch", "alpha");
    for (const d of [own, join(w.mossHome, "scratch/beta"), join(w.mossHome, "bots/alpha/memory")]) mkdirSync(d, { recursive: true });
    const homes = { mossHome: w.mossHome, userHome: w.userHome, os: hostOsOf(), pathFolders: () => [], root: own, level: "ask-risky" as const };
    const policy = withHomeDenied(botChildPolicy(w.fence.policy(), own, w.userHome), w.mossHome, own);
    const fs = botChildSandboxSettings(policy, homes).filesystem!;
    expect(fs.allowWrite!.filter((p) => p.startsWith(w.userHome))).toEqual([own]);
    expect(fs.denyRead).toContain(join(w.mossHome, "bots"));
    expect(fs.denyRead).toContain(join(w.mossHome, "scratch/beta"));
    expect(fs.denyRead!.some((p) => own === p || own.startsWith(`${p}/`))).toBe(false);
    expect(botChildRunsLater(policy, homes, join(own, "notes.md"))).toBe(false);
    expect(botChildRunsLater(policy, homes, join(own, ".git/hooks/post-commit"))).toBe(true);
  });

  test("Claude Code's and Codex's own sandboxes, when one is admitted, leave that folder open too and nothing else of the home", () => {
    const w = world();
    const own = join(w.mossHome, "scratch", "alpha");
    for (const d of [own, join(w.mossHome, "scratch/beta"), join(w.mossHome, "bots/alpha/memory")]) mkdirSync(d, { recursive: true });
    const { denyRead, denyWrite } = writerDenials(withHomeDenied(w.fence.policy(), w.mossHome, own), { root: own, home: w.userHome, env: { PATH: "" } });
    for (const list of [denyRead, denyWrite]) {
      expect(list.filter((d) => own === d || own.startsWith(`${d}/`))).toEqual([]);
      for (const d of ["bots", "scratch/beta"]) expect(list).toContain(join(w.mossHome, d));
    }
    // Any other root: the home whole, as before.
    expect(writerDenials(withHomeDenied(w.fence.policy(), w.mossHome), { root: w.project, home: w.userHome, env: { PATH: "" } }).denyRead).toContain(w.mossHome);
  });

  test("at read-only no agent outside MOSS's sandbox starts there, and no card is raised", async () => {
    const w = world({ level: "read-only" });
    expect(await chat(w, { level: "read-only" }).call({ worker: "fake" })).toMatchObject({ asked: 0, ok: false, text: "Agent was refused: this environment's level doesn't allow it." });
    expect(running(w)).toEqual([]);
  });

  test("a folder as a bot may write it is read as the tree path it means; anything else stays as written", () => {
    const o = { computer: "Studio", userHome: "/Users/someone" };
    const want = "home/Studio/Projects/site";
    for (const said of ["~/Projects/site", "/Users/someone/Projects/site", "/Users/someone/Projects/site/", "home/Studio/Users/someone/Projects/site"]) expect([said, treeRootOf(said, o)]).toEqual([said, want]);
    for (const said of ["home/Studio/Projects/site", "home/Laptop/Users/someone/x", "/etc", "/Users/someone", "/Users/someone-else/x", "home/Studio/Users/other/x"]) expect(treeRootOf(said, o)).toBe(said);
  });
});

describe("another environment", () => {
  test("the folder and the models are looked at there before the card, the card and what Always keeps name it, and the agent runs there", async () => {
    const p = makePair({ a: { level: "ask-risky" }, b: { level: "automatic", script: [[{ wait: true }]] } });
    const c = chat(p.a, { answer: "always", models: (b, computer) => p.a.manager.startOptions(b, computer) });
    expect(await c.call({ worker: "fake", root: "home/Laptop/nowhere" })).toMatchObject({ asked: 0, ok: false, text: expect.stringContaining("there is no folder home/Laptop/nowhere") });
    const r = await c.call({ worker: "fake", computer: "Laptop" });
    expect(r).toMatchObject({ asked: 1, ok: true });
    expect(r.text).toContain("in home/Laptop/.moss/scratch/alpha.");
    expect(c.cards[0]!.computers).toEqual(["Laptop"]);
    expect(c.cards[0]!.fields.computer).toEqual({ type: "code", code: "Laptop" });
    expect(c.broker.rules().map((x) => x.computers)).toEqual([["Laptop"]]);
    await waitFor(() => p.b.report("blocked").length > 0, "the agent at work on Laptop");
    expect(realpathSync(join(p.b.mossHome, "scratch/alpha"))).toBe(join(p.b.mossHome, "scratch/alpha"));
  });

  test("only a paired environment is answered, and only what an agent offers or whether it can start there", async () => {
    const p = makePair({ b: { level: "automatic" } });
    const ask = async (from: string, method: string, params: Record<string, unknown>) => (await p.net.endpoint(from).connect("dev-laptop")).request(method, { ...params, fence: p.fenceA.token() }).then(() => "answered", (e: { code?: string }) => e.code);
    for (const [method, params] of [["agent.look", { backend: "fake", bot: "alpha" }], ["agent.startOptions", { backend: "fake" }]] as const) {
      expect([method, await ask("dev-studio", method, params), await ask("dev-stranger", method, params)]).toEqual([method, "answered", "refused"]);
    }
    expect(await ask("dev-studio", "agent.look", { backend: "fake", bot: "../../x" })).toBe("invalid");
    expect(p.b.manager.sessionHooks().agents.list()).toEqual([]);
  });

  test("a root alone says which environment it is", async () => {
    const p = makePair({ a: { level: "automatic" }, b: { level: "automatic", script: [[{ wait: true }]] } });
    const c = chat(p.a, { level: "automatic" });
    expect(await c.call({ worker: "fake", root: "home/Laptop/project1" })).toMatchObject({ asked: 0, ok: true });
    expect(p.a.manager.sessionHooks().agents.list().map((v) => v.computer)).toEqual(["Laptop"]);
  });
});
