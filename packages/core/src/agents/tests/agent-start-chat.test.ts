// A bot's start as one piece: the approval check with the real broker, the policy, the tool and the real manager with the scripted
// agent, as the bot's session runs them. First the chat of 2026-12-22 (the person said yes three times and no agent ran), replayed
// call for call; then what each part of it must do: nothing is asked that can't work, one yes is enough for one wish, a start that
// never ran isn't counted, the bot's own work folder, the environment on the card, and the limit.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentBackendOptions, CardSay, Level, TurnOrigin } from "@waifucave/moss-protocol";
import { botApprovalCheck } from "../../approvals/bot-check";
import { MossApprovalBroker } from "../../approvals/broker";
import type { BotSessionContext } from "../../bots/service";
import type { ApprovalRequest } from "../../contracts/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { ContractError } from "../../contracts/common";
import { hostOsOf } from "../../runtime-sdk/turn-loop/home-deny";
import { botChildFor, botChildRunsLater, botChildSandboxSettings } from "../bot-child";
import { botChildPolicy } from "../manager";
import { MossCodeBackend } from "../moss-code/backend";
import { AgentStarts, agentStartPolicy } from "../start-policy";
import { agentToolDefs } from "../tools";
import { treeRootOf } from "../work-folder";
import { deniesAround, withHomeDenied } from "../memory";
import { fileToolRefusal } from "../file-tool-fence";
import { writerDenials } from "../sandbox/writers";
import { closePair, make as makePair } from "./pair";
import { waitFor, World, type WorldOptions } from "./world";
import { MossSessionEvent } from "@waifucave/moss-protocol";
import { opensAt } from "../../fence/open-level";
import { projectRecords } from "../../sessions/wire";

setDefaultTimeout(60_000);

const open: World[] = [];
afterEach(async () => {
  for (const w of open.splice(0)) await w.close();
  await closePair();
});

const list = (...ids: string[]) => async (backend: string): Promise<AgentBackendOptions> => ({ backend, known: true, source: "command", models: ids.map((id) => ({ id, name: id, efforts: [] })) });
const NO_LIST = async (backend: string): Promise<AgentBackendOptions> => ({ backend, known: false, source: "unknown", models: [] });

interface ChatOptions { level?: Level; answer?: "approve" | "always" | "deny"; models?: (backend: string, computer?: string) => Promise<AgentBackendOptions | undefined>; perBot?: () => number; contained?: boolean; computer?: string; backend?: string; name?: string; botModel?: string; key?: "yes" | "no" }

/** Alpha's conversation in `w`: `call` is one `Agent` call of its model, through the check and then, allowed, the tool. */
function chat(w: World, o: ChatOptions = {}) {
  const level = o.level ?? "ask-risky";
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: w.computer });
  broker.setBotNames((id) => (id === "alpha" ? "Alpha" : undefined));
  const cards: ApprovalRequest[] = [];
  const said: CardSay[] = [];
  let answer = o.answer ?? "approve";
  broker.watch((e) => {
    if (e.type !== "requested") return;
    const card = e.card;
    said.push(card.say!);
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
  const backends = () => [o.backend ?? "fake"];
  /** The models a card of the key alone was asked for (`BotProviderConsent.checkAgentModel`'s place). */
  const keyAsked: string[] = [];
  const ctx = { botId: "alpha", sessionId: "s_alpha", kind: "bot", computer: o.computer ?? w.computer, paths: { scratch: join(w.mossHome, "scratch", "alpha") }, caller: { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } } as unknown as BotSessionContext;
  const check = botApprovalCheck(broker, {
    hostTools: () => ["Agent"], levelOf: () => level, localComputer: w.computer,
    agentStart: agentStartPolicy({
      contained: async () => o.contained === true, backends, starts, running: (bot) => w.manager.running(bot),
      look: (q) => w.manager.lookAtStart(q), modelsOf: models, botModel: () => o.botModel,
      name: () => o.name, providerName: (p) => ({ acme: "Acme" })[p],
    }),
  })(ctx, () => origin);
  const [agent, agentModels] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, {
    backends, modelsOf: models, botModel: () => o.botModel, keyShown: (s) => starts.keyShown("s_alpha", s),
    checkModel: async (m) => { keyAsked.push(m); return o.key === "no" ? { ok: false, reason: "The person said no." } : { ok: true }; },
    opened: () => starts.opened("s_alpha"), settled: (s, end) => starts.settled("s_alpha", s, end),
  });
  const TASK = "Say hello.";
  return {
    broker, cards, starts, keyAsked,
    /** The last card's sentence. */
    said: () => said.at(-1)!,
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
    const c = chat(w, { answer: "always", models: list("acme-go/nova-ember-2", "acme/nova-ember-2-free", "relay/nova/ember", "x/other") });
    const lines = await c.models({ agent: "fake", search: "ember" });
    expect(lines.text.split("\n").slice(2)).toEqual(["fake/acme-go/nova-ember-2", "fake/acme/nova-ember-2-free", "fake/relay/nova/ember"]);
    const first = await c.call({ worker: "fake/ember", root: asWritten(w) });
    expect(first).toMatchObject({ asked: 0, ok: false });
    expect(first.text).toBe(`Not started: "ember" fits 3 of fake's models; use one of these lines, or ask the person which they mean: fake/acme-go/nova-ember-2, fake/acme/nova-ember-2-free, fake/relay/nova/ember.`);
    const second = await c.call({ worker: "fake/acme/ember", root: asWritten(w) });
    expect(second).toMatchObject({ asked: 0, ok: false });
    expect(second.text).toContain("fits 2 of fake's models");
    const third = await c.call({ worker: "fake", root: asWritten(w) });
    expect(third).toMatchObject({ asked: 1, ok: true });
    expect(third.text).toContain("\nfolder: home/Studio/.moss/scratch/alpha\n");
    expect(c.cards).toHaveLength(1);
    await waitFor(() => running(w).length === 1, "the agent running");
  });

  test("only one model has that word: the first call is the one card and the running agent, on that model", async () => {
    const w = world();
    const c = chat(w, { models: list("acme/nova-ember", "x/other") });
    expect(await c.call({ worker: "fake/ember", root: asWritten(w) })).toMatchObject({ asked: 1, ok: true, text: expect.stringContaining("\nworker: fake/acme/nova-ember\n") });
    expect(running(w)).toHaveLength(1);
    expect(w.report("config")).toMatchObject([{ option: "model", value: "acme/nova-ember" }]);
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

describe("the card of a started agent, in the conversation that started it", () => {
  const signedIn = (w: World, yes: boolean) => writeFileSync(w.agent.config, JSON.stringify({ ...JSON.parse(readFileSync(w.agent.config, "utf8")), signedIn: yes }));
  test("it comes from the start itself, once, when the agent is up; a declined start and one that doesn't come up leave nothing the chat shows", async () => {
    const w = world({ durableHost: true });
    const shown = () => projectRecords(w.host.history("s_alpha"), { kind: "bot" }).filter((e) => e.type.startsWith("agent"));
    const c = chat(w, { answer: "deny" });
    expect((await c.call({ worker: "fake" })).ok).toBe(false);
    c.answerWith("approve");
    signedIn(w, false);
    expect((await c.call({ worker: "fake" })).text).toStartWith("Not started: fake didn't come up: ");
    await Bun.sleep(50);
    expect(shown()).toEqual([]);
    signedIn(w, true);
    expect((await c.call({ worker: "fake", description: "Move the settings page" })).ok).toBe(true);
    await waitFor(() => shown().length > 0, "the agent's card");
    expect(shown()).toEqual([expect.objectContaining({ type: "agent_opened", agent: running(w)[0]!.id, backend: "fake", computer: "Studio", title: "Move the settings page", sessionId: "s_alpha" })]);
    expect(MossSessionEvent.safeParse(shown()[0]).success).toBe(true);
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
  });

  test("a start the person declines is told to the bot, and uses nothing up", async () => {
    const w = world();
    const c = chat(w, { answer: "deny", perBot: () => 1 });
    expect(await c.call({ worker: "fake" })).toMatchObject({ asked: 1, ok: false, text: "Agent was refused: the person declined it." });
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

describe("the model on the card", () => {
  const row = (id: string, name = id) => ({ id, name, efforts: [] });
  const offers = (models: { id: string; name: string; efforts: string[] }[], own?: string) => async (backend: string): Promise<AgentBackendOptions> => ({ backend, known: true, source: "command", models, ...(own === undefined ? {} : { default: { model: own } }) });

  test("a model the bot named is in the sentence by its plain name; what Always keeps names the agent alone", async () => {
    const c = chat(world(), { name: "Fake Agent", models: offers([row("acme/nova-ember-2")]) });
    expect(await c.call({ worker: "fake/ember" })).toMatchObject({ asked: 1, ok: true });
    expect(c.said()).toMatchObject({ ask: "Alpha wants to start Fake Agent with Nova Ember 2 on Studio", always: "Always: Alpha may start Fake Agent on Studio" });
    expect(c.cards[0]!.fields.command).toBeUndefined();
    // An outside agent runs on its own sign-in: no key of the person's is asked about.
    expect(c.keyAsked).toEqual([]);
  });

  test("no model named: the card names none", async () => {
    const c = chat(world(), { name: "Fake Agent", botModel: "acme/nova-ember-2", models: offers([row("acme/nova-ember-2")]) });
    await c.call({ worker: "fake" });
    expect(c.said().ask).toBe("Alpha wants to start Fake Agent on Studio");
  });

  test("a model no list has, and one whose name isn't a plain one, are said by their id as one word, and are a field as they are", async () => {
    for (const [models, asked, said] of [[NO_LIST, "nova on Laptop", "nova_on_Laptop"], [offers([row("acme/x", "Nova on Laptop")]), "acme/x", "acme/x"]] as const) {
      const c = chat(world(), { name: "Fake Agent", models });
      await c.call({ worker: `fake/${asked}` });
      expect(c.said()).toMatchObject({ ask: `Alpha wants to start Fake Agent with ${said} on Studio`, labels: { command: "Model" } });
      expect(c.cards[0]!.fields.command).toEqual({ type: "code", code: asked });
    }
  });

  test("the same model at several providers: the one at the agent's own provider is taken, and the card and the answer say which", async () => {
    const rows = [row("acme/nova-ember-2"), row("relay/nova/nova-ember-2"), row("other/nova-ember-2")];
    const c = chat(world(), { name: "Fake Agent", models: offers(rows, "relay/anything") });
    const r = await c.call({ worker: "fake/ember" });
    expect(r).toMatchObject({ asked: 1, ok: true, text: expect.stringContaining("\nworker: fake/relay/nova/nova-ember-2\n") });
    expect(c.said().ask).toBe("Alpha wants to start Fake Agent with Nova Ember 2 on Studio");
    expect(c.cards[0]!.fields.command).toEqual({ type: "code", code: "relay/nova/nova-ember-2" });
  });

  test("an agent's own default is what its new session came up on, whatever model the start asked for", async () => {
    const w = world();
    const start = w.backend.start.bind(w.backend);
    const own: (string | undefined)[] = [];
    w.backend.start = async (spec) => { const s = await start(spec); own.push(s.ownModel?.()); return s; };
    expect(await chat(w).call({ worker: "fake/fake-model-b" })).toMatchObject({ ok: true });
    expect(w.report("config")).toMatchObject([{ option: "model", value: "fake-model-b" }]);
    expect(own).toEqual(["fake-model-a"]);
  });

  test("where that doesn't decide it the lines are named and nothing is asked: no own provider known, none of the lines at it, or different models", async () => {
    const same = [row("acme/nova-ember-2"), row("other/nova-ember-2")];
    for (const models of [offers(same), offers(same, "relay/anything"), offers([row("acme/nova-ember-2"), row("other/nova-ember-3")], "acme/anything")]) {
      expect(await chat(world(), { models }).call({ worker: "fake/ember" })).toMatchObject({ asked: 0, ok: false, text: expect.stringContaining("fits 2 of fake's models") });
    }
  });
});

describe("a start that uses a key MOSS holds for the person", () => {
  const models = async (backend: string): Promise<AgentBackendOptions> => ({ backend, known: true, source: "catalog", models: [{ id: "acme/nova-ember-2", name: "Nova Ember 2", efforts: [] }, { id: "acme/other-1", name: "Other 1", efforts: [] }] });
  /** A world with MOSS's own coding agent over a stand-in runtime; `filled` holds the models the provider fill was asked for. */
  function own(o: Omit<ChatOptions, "backend" | "models"> = {}) {
    const filled: string[] = [];
    const w = world({
      extraBackends: (wire, self) => [new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, defaultModel: () => "winter-test/calls", sandboxReady: () => true, pause: { mayAct: () => true },
        botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
        baseOptions: (x) => ({ model: x.model, cwd: x.cwd, env: {}, settingSources: [] }),
        fillProvider: (m) => void filled.push(m),
        query: ((q: { prompt: AsyncIterable<string> }) => Object.assign((async function* () { yield { type: "system", subtype: "init", model: "m", permissionMode: "default" }; for await (const _ of q.prompt) yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } }; })(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] })) as never,
      })],
    });
    return { w, filled, c: chat(w, { ...o, backend: "moss-code", models }) };
  }

  test("one card names the model and the key, and its yes covers both: the key isn't asked about again", async () => {
    const { c, filled } = own();
    expect(await c.call({ worker: "moss-code/acme/nova-ember-2" })).toMatchObject({ asked: 1, ok: true });
    expect(c.said()).toMatchObject({ ask: "Alpha wants to start a coding agent with Nova Ember 2, with your Acme key, on Studio", always: "Always: Alpha may start moss-code on Studio" });
    expect(c.keyAsked).toEqual([]);
    await waitFor(() => filled.length > 0, "the provider fill");
    expect(filled).toEqual(["acme/nova-ember-2"]);
  });

  test("the bot's own model, when it names none, is on the card with its key", async () => {
    const { c } = own({ botModel: "acme/other-1" });
    await c.call({ worker: "moss-code" });
    expect(c.said().ask).toBe("Alpha wants to start a coding agent with Other 1, with your Acme key, on Studio");
    expect(c.keyAsked).toEqual([]);
  });

  test("a corrected try with the same model needs no second yes; one with another model asks again", async () => {
    for (const [next, asked] of [["acme/nova-ember-2", 0], ["acme/other-1", 1]] as const) {
      const { w, c } = own();
      const start = w.manager.start.bind(w.manager);
      let broken = true;
      w.manager.start = async (req) => { if (broken) { broken = false; throw new ContractError("failed", "it stopped at once"); } return start(req); };
      expect(await c.call({ worker: "moss-code/acme/nova-ember-2" })).toMatchObject({ asked: 1, ok: false });
      expect(await c.call({ worker: `moss-code/${next}` })).toMatchObject({ asked, ok: true });
      expect(c.keyAsked).toEqual([]);
    }
  });

  test("a start with no card asks about the key alone: at fully automatic, under a kept Always, and MOSS's own sandboxed agent; a no there starts nothing", async () => {
    const auto = own({ level: "automatic" });
    expect(await auto.c.call({ worker: "moss-code/acme/nova-ember-2" })).toMatchObject({ asked: 0, ok: true });
    expect(auto.c.keyAsked).toEqual(["acme/nova-ember-2"]);

    const kept = own({ answer: "always" });
    await kept.c.call({ worker: "moss-code/acme/nova-ember-2" });
    expect(kept.c.keyAsked).toEqual([]);
    expect(await kept.c.call({ worker: "moss-code/acme/nova-ember-2", prompt: "Something else." })).toMatchObject({ asked: 0, ok: true });
    expect(kept.c.keyAsked).toEqual(["acme/nova-ember-2"]);

    const contained = own({ contained: true, key: "no" });
    expect(await contained.c.call({ worker: "moss-code/acme/nova-ember-2" })).toEqual({ asked: 0, ok: false, text: "The person said no." });
    expect(contained.c.keyAsked).toEqual(["acme/nova-ember-2"]);
    expect(contained.filled).toEqual([]);
  });
});

describe("Agents at once", () => {
  test("at the limit a start is refused at once with no card, naming the agents; nothing starts later", async () => {
    const w = world({ script: [[{ wait: true }], [{ wait: true }], [{ wait: true }]] });
    let n = 2;
    const c = chat(w, { level: "automatic", perBot: () => n });
    for (const title of ["Tidy notes", "Write tests"]) expect((await c.call({ worker: "fake", description: title })).ok).toBe(true);
    const full = await c.call({ worker: "fake" });
    expect(full).toEqual({ asked: 0, ok: false, text: `Not started: 2 of 2 agents are running (Tidy notes, Write tests). Wait for one to finish (its report comes to you) or stop one with TaskStop, or the person can raise "Agents at once" in Settings.` });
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
    // With no sandbox at this level its own folder is written, and its bot's other places as its bot writes them; the live folders are refused with no card.
    const open = opensAt("automatic") ? "allow_once" : "reject_once";
    expect(w.report("answer").map((r) => r["kind"])).toEqual(["allow_once", open, open, "reject_once"]);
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
    expect(r.text).toContain("\nenvironment: Laptop\nfolder: home/Laptop/.moss/scratch/alpha\n");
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
    const p = makePair({ a: { level: "automatic", durableHost: true }, b: { level: "automatic", script: [[{ wait: true }]] } });
    const c = chat(p.a, { level: "automatic" });
    expect(await c.call({ worker: "fake", root: "home/Laptop/project1" })).toMatchObject({ asked: 0, ok: true });
    expect(p.a.manager.sessionHooks().agents.list().map((v) => v.computer)).toEqual(["Laptop"]);
    // Its card is in the conversation here, and names the environment it runs on.
    const shown = () => projectRecords(p.a.host.history("s_alpha"), { kind: "bot" }).filter((e) => e.type === "agent_opened");
    await waitFor(() => shown().length > 0, "the agent's card");
    expect(shown()).toMatchObject([{ agent: p.a.manager.sessionHooks().agents.list()[0]!.id, backend: "fake", computer: "Laptop" }]);
  });
});
