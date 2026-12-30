// The model MOSS runs itself: when it is there, who is answered by it, and what it is given. The rows that start the
// engine run a stand-in for it (`fake-llama-server.mjs`), never a model.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import type { SessionDriver, TurnControl, TurnEnd, TurnInput } from "../../src/contracts/session-host";
import { botPaths } from "../../src/bots/paths";
import { withBotReplies, withoutBotReplies } from "../../src/bots/basic-replies";
import { DEFAULT_BOT_INSTRUCTIONS } from "../../src/bots/default-bot";
import { removeSessionFiles } from "../../src/deletion/session-files";
import { isLocalModel, localAddress, localModel, setLocalModel, type LocalModelPresence } from "../../src/local-model/address";
import { LOCAL_MODEL_NOTE, withLocalModel, type LocalAwareDeps } from "../../src/local-model/bot-driver";
import { noConnectionTo, onAnyNetwork, remoteHost } from "../../src/local-model/link";
import { Offline } from "../../src/local-model/offline";
import { keptMeanwhile, meanwhilePath } from "../../src/local-model/meanwhile";
import { earlierBlock, earlierMessages, fittedResult, SMALL_RESULT_CHARS, SMALL_TOOL_WORDS, SMALL_TOOLS, smallPrompt } from "../../src/local-model/profile";
import { readingDir, readingPaths } from "../../src/local-model/reading";
import { FILES_GONE_TEXT, LocalModelService } from "../../src/local-model/service";
import { modelFolder } from "../../src/local-model/where";
import { smallSession } from "../../src/local-model/small-session";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { botDriverFactory, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { activeCatalog } from "../../src/runtime-sdk/model-plugins/catalog-source";
import { catalogModelListings } from "../../src/runtime-sdk/models-list";
import { isLocalServerProvider } from "../../src/runtime-sdk/model-plugins/local-servers";
import { providerFor } from "../../src/runtime-sdk/provider-selection";
import { canonicalizeModelTag, runtimeModelId, type ModelTag } from "../../src/runtime-sdk/model-tag";
import { pickerModels } from "../../src/ipc/picker-models";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";
import { cleanUp, cleanUpWith, fakeLocalModel, fileServer, madeUp, madeUpModel, stagedFolder, temp, until } from "./helpers";

afterEach(async () => { await cleanUp(); setLocalModel(undefined); });

const LOCAL: LocalModelPresence = { model: "local/small", name: "Small", baseUrl: "http://127.0.0.1:1/k/v1", catalog: { providers: [], models: [] } as never, file: { path: "/nowhere", sha256: "" } };
const wifi = () => ({ en0: [{ address: "192.168.1.5", family: "IPv4", internal: false }] }) as never;
const alone = () => ({ lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }], en0: [{ address: "169.254.3.4", family: "IPv4", internal: false }] }) as never;
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: 1, clientMessageId: crypto.randomUUID() });

function control(): TurnControl & { records: { type: string; [k: string]: unknown }[]; abort(): void } {
  const ac = new AbortController();
  const records: { type: string; [k: string]: unknown }[] = [];
  return { origin: "user", signal: ac.signal, records, record: (e) => { records.push(e); }, onFold: () => () => {}, inputsTaken: () => {}, abort: () => ac.abort() };
}

function context(home: string, model: string, over: Partial<EffectiveBot> = {}): BotSessionContext & { bot: EffectiveBot } {
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You like gardens.", model, modelFrom: "user", userLayer: [], ...over };
  return {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => true,
  } as BotSessionContext & { bot: EffectiveBot };
}

describe("whether there is a connection", () => {
  test("a computer with no address of its own but loopback and link-local is on no network", () => {
    expect(onAnyNetwork(alone())).toBe(false);
    expect(onAnyNetwork(wifi())).toBe(true);
  });
  test("a provider on this computer or the person's own network is never 'no connection'; one on the internet is, when its host doesn't answer", async () => {
    for (const near of ["http://localhost:11434/v1", "http://192.168.1.9/v1", "http://10.0.0.2:8080", "http://studio.local:1234/v1", "http://[::1]:9/v1"]) {
      expect(remoteHost(near)).toBeUndefined();
      expect(await noConnectionTo(near, { interfaces: alone })).toBe(false);
    }
    expect(remoteHost("https://api.example.com/v1")).toEqual({ host: "api.example.com", port: 443 });
    expect(await noConnectionTo("https://api.example.com/v1", { interfaces: wifi, reach: async () => false })).toBe(true);
    expect(await noConnectionTo("https://api.example.com/v1", { interfaces: wifi, reach: async () => true })).toBe(false);
    expect(await noConnectionTo("https://api.example.com/v1", { interfaces: alone, reach: async () => true })).toBe(true);
  });
  test("a provider that is down is not 'no internet': another host answers, or its own refuses", async () => {
    const asked: string[] = [];
    const reach = async (host: string) => { asked.push(host); return host !== "api.example.com"; };
    expect(await noConnectionTo("https://api.example.com/v1", { interfaces: wifi, reach, env: {} })).toBe(false);
    expect(asked).toEqual(["api.example.com", "handshake.waifucave.com"]);
  });
  test("where the requests go through a proxy, the proxy is what is asked", async () => {
    const asked: string[] = [];
    const reach = async (host: string, port: number) => { asked.push(`${host}:${port}`); return true; };
    expect(await noConnectionTo("https://api.example.com/v1", { interfaces: wifi, reach, env: { HTTPS_PROXY: "http://proxy.corp:3128" } })).toBe(false);
    expect(asked).toEqual(["proxy.corp:3128"]);
  });
});

/** A bot's own driver, scripted. */
function own(turn: (input: TurnInput, ctl: TurnControl, stopped: Promise<void>) => Promise<TurnEnd>): SessionDriver & { inputs: string[] } {
  let stop!: () => void;
  const inputs: string[] = [];
  return {
    canFold: true, inputs,
    turn: (input, ctl) => { inputs.push((input as { text: string }).text); return turn(input, ctl, new Promise((r) => { stop = r; })); },
    interrupt: async () => stop?.(), stop: async () => {},
  };
}

function aware(d: { own: SessionDriver; home: string; ctx: BotSessionContext; reach?: () => boolean; interfaces?: () => never; local?: boolean; endpoint?: string; silentMs?: number }) {
  const small: { input: string; model: string; effort?: string }[] = [];
  // The person chose "Always use the local model": what asks and what waits is in `offline.test.ts`.
  const offline = new Offline({
    home: d.home, setting: () => "always", canAnswer: () => true, ask: () => undefined, withdraw: () => {}, resume: () => {}, stillWaits: () => true,
    link: { interfaces: d.interfaces ?? wifi, reach: async () => d.reach?.() ?? true, env: {} },
  });
  cleanUpWith(() => offline.close());
  const deps: LocalAwareDeps = {
    own: () => d.own,
    small: (ctx) => ({
      canFold: true,
      turn: async (input) => {
        const bot = ctx.current();
        small.push({ input: (input as { text: string }).text, model: bot.model, ...(bot.effort === undefined ? {} : { effort: bot.effort }) });
        return { reason: "end_turn", text: "from the local model" };
      },
      interrupt: async () => {}, stop: async () => {},
    }),
    local: () => (d.local === false ? undefined : LOCAL),
    endpointOf: () => d.endpoint ?? "https://api.example.com/v1",
    meanwhile: (id) => keptMeanwhile(d.home, id),
    offline, routinesLocally: () => false,
    ...(d.silentMs === undefined ? {} : { silentMs: d.silentMs }),
  };
  return { driver: withLocalModel(deps)(d.ctx), small };
}
const notes = (ctl: { records: { type: string; [k: string]: unknown }[] }) => ctl.records.filter((r) => r.type === "continuity_warning" && r.warning === LOCAL_MODEL_NOTE);

describe("who answers a bot's turn", () => {
  test("with a connection, the bot's own model; nothing is said and the local model isn't touched", async () => {
    const mine = own(async () => ({ reason: "end_turn", text: "mine" }));
    const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude") });
    const ctl = control();
    expect((await driver.turn(user("hi"), ctl)).text).toBe("mine");
    expect(small).toEqual([]);
    expect(notes(ctl)).toEqual([]);
  });

  test("a bot on the local model, picked or for want of any other, is answered by it, with no note and no effort", async () => {
    const mine = own(async () => ({ reason: "end_turn", text: "mine" }));
    const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "local/small", { effort: "high" }) });
    const ctl = control();
    expect((await driver.turn(user("hi"), ctl)).text).toBe("from the local model");
    expect(small).toEqual([{ input: "hi", model: "local/small" }]);
    expect(notes(ctl)).toEqual([]);
    expect(mine.inputs).toEqual([]);
  });

  test("on no network at all: the local model answers and it is said; once the network is back the bot's own model answers, told what was said", async () => {
    let up = false;
    const home = temp();
    const mine = own(async () => ({ reason: "end_turn", text: "mine" }));
    const ctx = context(home, "anthropic/claude", { effort: "high" });
    const { driver, small } = aware({ own: mine, home, ctx, interfaces: () => (up ? wifi() : alone()) });
    const ctl = control();
    expect((await driver.turn(user("what's a leek?"), ctl)).text).toBe("from the local model");
    expect(small).toEqual([{ input: "what's a leek?", model: "local/small" }]);
    expect(notes(ctl).map((n) => n.text)).toEqual(["No internet: answered by Small on this environment. Your own model is back when the connection is."]);
    // The bot's own choice is as it was.
    expect(ctx.current()).toMatchObject({ model: "anthropic/claude", effort: "high" });
    up = true;
    const next = control();
    expect((await driver.turn(user("and a chive?"), next)).text).toBe("mine");
    expect(mine.inputs[0]).toContain("User: what's a leek?\nAnswer: from the local model");
    expect(mine.inputs[0]!.endsWith("and a chive?")).toBe(true);
    expect(notes(next)).toEqual([]);
    // Said once.
    await driver.turn(user("thanks"), control());
    expect(mine.inputs[1]).toBe("thanks");
    expect(existsSync(meanwhilePath(home, "b_luna"))).toBe(false);
  });

  test("what a person wrote to the local model itself stays here: another model picked later isn't told of it", async () => {
    const home = temp();
    const first = aware({ own: own(async () => ({ reason: "end_turn", text: "mine" })), home, ctx: context(home, "local/small") });
    await first.driver.turn(user("a private thing"), control());
    const mine = own(async () => ({ reason: "end_turn", text: "mine" }));
    await aware({ own: mine, home, ctx: context(home, "anthropic/claude") }).driver.turn(user("hello"), control());
    expect(mine.inputs).toEqual(["hello"]);
  });

  test("what the local model answered is still told after a restart", async () => {
    const home = temp();
    const first = aware({ own: own(async () => ({ reason: "end_turn", text: "mine" })), home, ctx: context(home, "anthropic/claude"), interfaces: alone });
    await first.driver.turn(user("remember seven"), control());
    const mine = own(async () => ({ reason: "end_turn", text: "mine" }));
    await aware({ own: mine, home, ctx: context(home, "anthropic/claude") }).driver.turn(user("which number?"), control());
    expect(mine.inputs[0]).toContain("remember seven");
  });

  test("a turn whose provider gives no answer while its host can't be reached is taken over, its failure never shown", async () => {
    const mine = own(async (_i, ctl, stopped) => {
      ctl.record({ type: "provider_retry", threadId: "b_luna", attempt: 1, maxRetries: 10, retryDelayMs: 500, status: null, message: "unknown" });
      await stopped;
      ctl.record({ type: "agent_error", threadId: "b_luna", message: "connection error" });
      return { reason: "interrupted" };
    });
    const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => false });
    const ctl = control();
    expect((await driver.turn(user("hello"), ctl)).text).toBe("from the local model");
    expect(small.length).toBe(1);
    expect(notes(ctl).length).toBe(1);
    expect(ctl.records.some((r) => r.type === "agent_error")).toBe(false);
  });

  test("a network that swallows the request: the provider's silence is looked into, and the local model answers", async () => {
    const mine = own(async (_i, _ctl, stopped) => { await stopped; return { reason: "interrupted" }; });
    const { driver } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => false, silentMs: 20 });
    expect((await driver.turn(user("hello"), control())).text).toBe("from the local model");
  });

  test("a provider that is only slow is waited for", async () => {
    const mine = own(async () => { await Bun.sleep(80); return { reason: "end_turn", text: "mine, slowly" }; });
    const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), silentMs: 10 });
    expect((await driver.turn(user("hello"), control())).text).toBe("mine, slowly");
    expect(small).toEqual([]);
  });

  test("a turn that failed outright for want of a connection is taken over too", async () => {
    const mine = own(async (_i, ctl) => {
      ctl.record({ type: "agent_error", threadId: "b_luna", message: "Unable to connect" });
      return { reason: "failed", failure: "error", text: "API Error: Unable to connect" };
    });
    const { driver } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => false });
    const ctl = control();
    expect((await driver.turn(user("hello"), ctl)).text).toBe("from the local model");
    expect(ctl.records.some((r) => r.type === "agent_error")).toBe(false);
  });

  test("a wrong key, an empty account or a busy provider is the person's to hear of: the local model never steps in", async () => {
    for (const [status, text] of [[401, "invalid api key"], [402, "your credit balance is too low"], [429, "rate limited"], [529, "overloaded"]] as const) {
      const mine = own(async (_i, ctl) => {
        ctl.record({ type: "provider_retry", threadId: "b_luna", attempt: 1, maxRetries: 1, retryDelayMs: 1, status, message: "x" });
        ctl.record({ type: "agent_error", threadId: "b_luna", message: text });
        return { reason: "failed", failure: "error", text };
      });
      const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => false });
      const ctl = control();
      expect(await driver.turn(user("hello"), ctl)).toMatchObject({ reason: "failed", text });
      expect(small).toEqual([]);
      expect(ctl.records.map((r) => r.type)).toEqual(["provider_retry", "agent_error"]);
    }
  });

  test("a turn that had already said or done something is never begun again elsewhere", async () => {
    // By an event, or in a bot's own thread, where its words and its messages are none.
    for (const begins of [(ctl: TurnControl) => { ctl.record({ type: "assistant_delta", threadId: "b_luna", delta: "Let me" }); }, (ctl: TurnControl) => { ctl.alive!(); }]) {
      const mine = own(async (_i, ctl) => {
        begins(ctl);
        ctl.record({ type: "provider_retry", threadId: "b_luna", attempt: 1, maxRetries: 1, retryDelayMs: 1, status: null, message: "unknown" });
        return { reason: "failed", failure: "error", text: "Unable to connect" };
      });
      const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => false });
      expect((await driver.turn(user("hello"), control())).reason).toBe("failed");
      expect(small).toEqual([]);
    }
  });

  test("turned off or not possible here: with no internet a message to a bot with its own model waits, and one to the local model says why it can't", async () => {
    const mine = own(async () => ({ reason: "failed", failure: "error", text: "Unable to connect" }));
    const off = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => false, local: false });
    const waits = control();
    expect(await off.driver.turn(user("hello"), waits)).toMatchObject({ reason: "interrupted", held: true });
    expect(waits.records.map((r) => r["warning"] ?? r.type)).toEqual(["waiting_for_internet"]);
    const ctl = control();
    const on = aware({ own: mine, home: temp(), ctx: context(temp(), "local/small"), local: false });
    expect((await on.driver.turn(user("hello"), ctl)).reason).toBe("failed");
    expect(ctl.records[0]).toMatchObject({ type: "agent_error", code: "local_model_unavailable" });
  });

  test("a stop while the connection is looked at ends the turn; nothing else answers", async () => {
    const mine = own(async (_i, ctl, stopped) => {
      ctl.record({ type: "provider_retry", threadId: "b_luna", attempt: 1, maxRetries: 10, retryDelayMs: 500, status: null, message: "unknown" });
      await stopped;
      return { reason: "interrupted" };
    });
    const ctl = control();
    const { driver, small } = aware({ own: mine, home: temp(), ctx: context(temp(), "anthropic/claude"), reach: () => { ctl.abort(); void driver.interrupt(); return false; } });
    expect((await driver.turn(user("hello"), ctl)).reason).toBe("interrupted");
    expect(small).toEqual([]);
  });
});

describe("what the small model is given", () => {
  test("a bot's own words without the forms for interactive replies: a default bot's stay the short ones", () => {
    for (const own of ["You like gardens.", DEFAULT_BOT_INSTRUCTIONS.trim(), ""]) { expect(withoutBotReplies(withBotReplies(own))).toBe(own); expect(withoutBotReplies(withBotReplies(own, false))).toBe(own); }
  });
  const base = { name: "Luna", userHome: "/home/sam", cwd: "/home/sam/.moss/bots/luna", os: "linux" as const, now: new Date("2026-12-22T10:00:00Z") };
  test("a prompt of a few lines, with the bot's own words and memory in bounds", () => {
    const text = smallPrompt({ ...base, instructions: "You like gardens.", memory: "# Memory\n\n- [Sam](sam.md): likes tea" });
    expect(text).toContain("You are Luna");
    expect(text).toContain("You like gardens.");
    expect(text).toContain("likes tea");
    expect(text).toContain("/home/sam");
    expect(text).toContain("can't open web pages");
    expect(text.length).toBeLessThan(2_200);
    expect(smallPrompt({ ...base, instructions: "x".repeat(50_000), memory: "y".repeat(50_000) }).length).toBeLessThan(5_000);
  });
  test("the default bot's long instructions, which speak of tools this model hasn't got, become a line of her manner", () => {
    const text = smallPrompt({ ...base, name: "MOSS", instructions: DEFAULT_BOT_INSTRUCTIONS });
    expect(text).toContain("quietly playful");
    expect(text).not.toContain("SettingsSearch");
  });
  test("the last few finished turns of the conversation, never the message being answered", () => {
    const records = [
      { type: "input", input: { from: "user", text: "my dog is Biscuit" } }, { type: "turn_started" },
      { type: "driver", event: { type: "assistant_message", text: "Noted." } }, { type: "turn_ended" },
      { type: "input", input: { from: "user", text: "what is his name?" } }, { type: "turn_started" },
    ];
    expect(earlierMessages(records)).toEqual([{ from: "user", text: "my dog is Biscuit" }, { from: "you", text: "Noted." }]);
    expect(earlierBlock(earlierMessages(records))).toBe("Earlier in this conversation:\nUser: my dog is Biscuit\nYou: Noted.");
    expect(earlierBlock([])).toBeUndefined();
  });
  test("a message that waited while a turn ran is said where its own turn begins, and isn't there while it is being answered; so is one put back in line", () => {
    const input = (seq: number, text: string, more: object) => ({ type: "input", seq, input: { from: "user", text }, ...more });
    const said = (text: string) => ({ type: "driver", event: { type: "assistant_message", text } });
    const first = [input(1, "one", { disposition: "turn" }), { type: "turn_started", inputSeq: 1 }, input(3, "two", { disposition: "queued" }), said("1"), { type: "turn_ended" }];
    const begun = [...first, { type: "turn_started", inputSeq: 3 }];
    for (const records of [first, begun]) expect(earlierMessages(records)).toEqual([{ from: "user", text: "one" }, { from: "you", text: "1" }]);
    const both = [{ from: "user", text: "one" }, { from: "you", text: "1" }, { from: "user", text: "two" }, { from: "you", text: "2" }] as const;
    expect(earlierMessages([...begun, said("2"), { type: "turn_ended" }])).toEqual([...both]);
    // Joined the first turn, which ended without taking it: asked again now, and then said once.
    const back = [input(1, "one", { disposition: "turn" }), { type: "turn_started", inputSeq: 1 }, input(3, "two", { disposition: "folded" }), said("1"), input(5, "two", { disposition: "queued", requeues: 3 }), { type: "turn_ended" }, { type: "turn_started", inputSeq: 5 }];
    expect(earlierMessages(back)).toEqual([{ from: "user", text: "one" }, { from: "you", text: "1" }]);
    expect(earlierMessages([...back, said("2"), { type: "turn_ended" }])).toEqual([...both]);
  });
  test("a long result is cut and says so; a short one and a picture are left as they are", () => {
    expect(fittedResult("short")).toBeUndefined();
    expect(fittedResult("[image: " + "x".repeat(SMALL_RESULT_CHARS))).toBeUndefined();
    const cut = fittedResult("x".repeat(SMALL_RESULT_CHARS + 500))!;
    expect(cut).toContain("500 more characters");
    expect(cut.length).toBeLessThan(SMALL_RESULT_CHARS + 200);
  });
});

describe("the local model on this computer", () => {
  const listed = () => catalogModelListings(activeCatalog(), new Set(), new Map()).filter((m) => isLocalModel(m.id));

  test("here and on: listed once, as the build carries it, with nothing started", async () => {
    const f = fakeLocalModel();
    expect(listed()).toEqual([]);
    await f.service.apply();
    expect(f.service.state()).toMatchObject({ state: "ready", model: localModel()!.model });
    expect(listed()).toHaveLength(1);
    expect(listed()[0]).toMatchObject({ id: localModel()!.model, provider: "local", signedIn: true, efforts: [] });
    expect(isLocalServerProvider(loadCatalog(), "local")).toBe(false);
    expect(f.starts()).toBe(0);
  });

  test("in the command line's own list too (`sync.config`), with no provider added, and one a session may be started on", async () => {
    const f = fakeLocalModel();
    const picker = () => pickerModels({ credentials: { byProvider: {} }, home: temp() });
    expect(picker()).toEqual([]);
    await f.service.apply();
    const { model, name } = localModel()!;
    expect(picker()).toEqual([{ id: model, providerId: "local", displayName: name, efforts: [], supportsImages: true }]);
    expect(canonicalizeModelTag(model)).toBe(model as ModelTag);
  });

  test("turned off in Settings: gone from the lists at once, and back when turned on", async () => {
    let on = true;
    const f = fakeLocalModel({ enabled: () => on });
    await f.service.apply();
    on = false;
    await f.service.apply();
    expect(f.service.state().state).toBe("off");
    expect(localModel()).toBeUndefined();
    expect(listed()).toEqual([]);
    on = true;
    await f.service.apply();
    expect(listed()).toHaveLength(1);
  });

  test("asked before the files are looked at: an answer at once, and the files are looked at beside it", async () => {
    const service = new LocalModelService({ dir: stagedFolder(), model: madeUpModel(), home: temp(), enabled: () => true, engine: { memory: () => ({ totalBytes: 16 * 1024 ** 3, freeBytes: 8 * 1024 ** 3 }) } });
    cleanUpWith(() => service.close());
    expect(service.state()).toEqual({ state: "unavailable", reason: "MOSS is still starting." });
    await service.apply();
    expect(service.state().state).toBe("ready");
  });

  test("files that come after the engine started are found, with no restart", async () => {
    const dir = temp();
    const service = new LocalModelService({ dir, model: madeUpModel(), home: temp(), enabled: () => true, engine: { memory: () => ({ totalBytes: 16 * 1024 ** 3, freeBytes: 8 * 1024 ** 3 }) } });
    cleanUpWith(() => service.close());
    await service.apply();
    expect(service.state()).toEqual({ state: "unavailable", reason: "This build of MOSS has no local model." });
    cpSync(stagedFolder(), dir, { recursive: true });
    await service.apply();
    expect(service.state().state).toBe("ready");
  });

  test("files moved or deleted by hand while the engine runs: the next turn says so, Settings no longer says they are here, and they come again with no restart", async () => {
    const home = temp(), model = madeUpModel(), dir = modelFolder(home, model);
    const s = await fileServer({ "small.gguf": madeUp("small.gguf"), "eyes.gguf": madeUp("eyes.gguf") });
    const f = fakeLocalModel({ home, files: { fetch: s.fetch, conditions: async () => undefined, free: async () => 100 * 1024 ** 3, waits: { firstMs: 1, lookMs: 1 } } });
    await f.service.apply();
    const ask = () => fetch(`${localModel()!.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }) });
    await until(() => existsSync(join(dir, "model.json")) && localModel() !== undefined);
    rmSync(dir, { recursive: true });
    s.status = 503;
    const no = await ask();
    expect([no.status, ((await no.json()) as { error: { message: string } }).error.message]).toEqual([422, FILES_GONE_TEXT]);
    expect(f.starts()).toBe(0);
    await until(() => f.service.state().state === "coming");
    expect(f.service.files()?.at).not.toBe("here");
    s.status = undefined;
    await f.service.filesAre("on");
    await until(() => f.service.state().state === "ready" && localModel() !== undefined);
    expect((await ask()).status).toBe(200);
  }, 60_000);

  test("Download again while the model answers: it goes on answering until the new copy is whole, and then the new one answers", async () => {
    const home = temp(), model = madeUpModel(), dir = modelFolder(home, model);
    const s = await fileServer({ "small.gguf": madeUp("small.gguf"), "eyes.gguf": madeUp("eyes.gguf") });
    const f = fakeLocalModel({ home, files: { fetch: s.fetch, conditions: async () => undefined, free: async () => 100 * 1024 ** 3, waits: { firstMs: 1, lookMs: 1, brokeMs: 60_000 } } });
    await f.service.apply();
    const ask = async () => (await fetch(`${localModel()!.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }) })).status;
    await until(() => existsSync(join(dir, "model.json")) && localModel() !== undefined);
    const first = statSync(join(dir, "small.gguf")).ino;
    s.status = 503;
    await f.service.filesAre("again");
    await until(() => (f.service.files() as { why?: string }).why !== undefined);
    expect([await ask(), f.service.state().state, f.service.files()]).toMatchObject([200, "ready", { at: "waiting", beside: true }]);
    s.status = undefined;
    await f.service.filesAre("on");
    await until(() => existsSync(join(dir, "small.gguf")) && statSync(join(dir, "small.gguf")).ino !== first && localModel() !== undefined && f.service.files()?.at === "here");
    expect(await ask()).toBe(200);
  }, 60_000);

  test("while it looks for its files, at each change of a setting, Settings has the download's row all along, and a press counts", async () => {
    const s = await fileServer({ "small.gguf": madeUp("small.gguf"), "eyes.gguf": madeUp("eyes.gguf") });
    s.status = 503;
    const f = fakeLocalModel({ files: { fetch: s.fetch, conditions: async () => undefined, free: async () => 100 * 1024 ** 3, waits: { firstMs: 60_000, lookMs: 1, brokeMs: 60_000 } } });
    await f.service.apply();
    expect(f.service.files()?.at).toBe("waiting");
    let over = false;
    const seen = new Set<string>();
    const looking = f.service.apply().finally(() => { over = true; });
    while (!over) { seen.add(`${f.service.state().state} ${f.service.files()?.at}`); await new Promise<void>((next) => setImmediate(next)); }
    await looking;
    expect([...seen]).toEqual(["coming waiting"]);
    s.status = undefined;
    const press = [f.service.apply(), f.service.filesAre("on")];
    await Promise.all(press);
    await until(() => f.service.files()?.at === "here" && localModel() !== undefined);
    expect(f.service.state().state).toBe("ready");
  }, 30_000);

  test("an app that is moved or being replaced when a turn comes: its engine is found again by itself, and the next turn is answered", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const ask = () => fetch(`${localModel()!.baseUrl}/chat/completions`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }) });
    renameSync(f.program, `${f.program}.away`);
    expect((await ask()).status).toBe(422);
    await until(() => localModel() === undefined);
    renameSync(`${f.program}.away`, f.program);
    await until(() => localModel() !== undefined);
    expect([f.service.state().state, (await ask()).status]).toEqual(["ready", 200]);
  }, 30_000);

  test("a computer with too little memory: never offered, and the reason in plain words", async () => {
    const f = fakeLocalModel({ totalGb: 4 });
    await f.service.apply();
    const now = f.service.state();
    expect(now.state).toBe("unavailable");
    expect((now as { reason: string }).reason).toContain("too little memory");
    expect(listed()).toEqual([]);
    expect(f.starts()).toBe(0);
  });
});

describeWithEmbeddedRuntime("a bot on the local model, through the real runtime", (spawn) => {
  const fill: NonNullable<BotDriverDeps["provider"]> = async (model, options) => {
    options.model = runtimeModelId(model);
    options.provider = { ...providerFor(model, "/nowhere")!, connection: { baseUrl: localAddress("b_luna"), endpointOrigin: "user", local: true } } as never;
    options.modelProviders = { catalog: localModel()!.file };
  };
  const driverFor = (home: string, records: { type: string; [k: string]: unknown }[] = [], over: Partial<BotDriverDeps> = {}) => {
    const ctx = context(home, localModel()!.model);
    const deps: BotDriverDeps = {
      home, spawn, provider: fill, sandbox: () => ({ enabled: false }), stopGraceMs: 5_000,
      canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      log: (l) => { if (process.env.A3_DEBUG) console.error(l); },
      small: smallSession({ home, os: "linux", records: () => records }),
      ...over,
    };
    return botDriverFactory(deps)(ctx);
  };

  test("answers; two bots share one engine; the prompt is short and the tools are few, in few words", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const a = driverFor(temp()), b = driverFor(temp());
    const [x, y] = await Promise.all([a.turn(user("hello"), control()), b.turn(user("good day"), control())]);
    expect([x.text, y.text]).toEqual(["Local: hello", "Local: good day"]);
    expect(f.starts()).toBe(1);
    const ask = f.asked()[0]!;
    expect(ask.tools!.map((t) => t.function.name).sort()).toEqual([...SMALL_TOOLS].sort());
    expect(JSON.stringify(ask).length).toBeLessThan(6_000);
    expect(JSON.stringify(ask)).not.toContain("auto memory");
    await a.stop();
    await b.stop();
  }, 60_000);

  test("on Windows, where the shells are MOSS's own, it is given PowerShell alone of them, in a few words", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const home = temp();
    const d = driverFor(home, [], {
      small: { ...smallSession({ home, os: "windows", records: () => [] }), coreTools: new Set(["PowerShell"]) },
      coreTools: (ctx) => windowsShellTools({
        spawner: { run: async () => ({ kind: "exited", code: 0, stdout: "", stderr: "" }) } as never, caller: ctx.caller as never, kind: "bot",
        cwd: () => home, sandbox: () => ({ enabled: false }) as never, userHome: home, temp: home, mossHome: home,
      }),
    });
    await d.turn(user("hello"), control());
    const ask = f.asked()[0]!;
    expect(ask.tools!.map((t) => t.function.name).sort()).toEqual([...SMALL_TOOLS, "PowerShell"].sort());
    const shell = ask.tools!.find((t) => t.function.name === "PowerShell")!.function as unknown as { description: string; parameters: { properties: object } };
    expect(shell.description).toBe(SMALL_TOOL_WORDS["PowerShell"]!.description!);
    expect(Object.keys(shell.parameters.properties)).toEqual(["command"]);
    expect(JSON.stringify(ask).length).toBeLessThan(6_000);
    await d.stop();
  }, 60_000);

  test("uses a tool, and a long result reaches it cut", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const home = temp();
    const file = join(temp(), "note.txt");
    writeFileSync(file, `Milk and bread\n${"more of it\n".repeat(4_000)}`);
    const d = driverFor(home);
    const end = await d.turn(user(`read ${file}`), control());
    expect(end.text).toContain("Milk and bread");
    const result = f.asked().at(-1)!.messages.at(-1)!;
    expect(result.role).toBe("tool");
    expect(String(result.content).length).toBeLessThan(SMALL_RESULT_CHARS + 300);
    expect(String(result.content)).toContain("more characters");
    await d.stop();
  }, 60_000);

  test("sees a picture the person attached: the picture itself is in their message, never its path", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const d = driverFor(temp());
    const path = join(import.meta.dir, "note.png");
    await d.turn({ from: "user", text: "what does [Image #1] say?", images: [{ n: 1, path }] } as never, control());
    await d.turn(user("and who is it for?"), control());
    for (const ask of f.asked()) {
      const said = JSON.stringify(ask.messages);
      expect(said).not.toContain("note.png");
      expect(said).not.toContain("[[picture:");
      const first = ask.messages.find((m) => m.role === "user")!.content as { type: string; text?: string; image_url?: { url: string } }[];
      expect(first.filter((p) => p.type === "image_url").map((p) => p.image_url!.url)).toEqual([`data:image/png;base64,${readFileSync(path).toString("base64")}`]);
    }
    expect(f.asked()).toHaveLength(2);
    await d.stop();
  }, 60_000);

  test("comes back to a long chat after the engine was let go: the conversation goes on, and what was read of it is brought back, not read again", async () => {
    const home = temp();
    const f = fakeLocalModel({ home, idleMs: 100 });
    await f.service.apply();
    const d = driverFor(home);
    await d.turn(user("my dog is Biscuit"), control());
    const kept = () => readingPaths(home, "b_luna").filter((p) => existsSync(p));
    for (let i = 0; i < 200 && f.ended() < 1; i++) await Bun.sleep(20);
    expect(kept()).toHaveLength(1);
    if (process.platform !== "win32") expect([statSync(readingDir(home)).mode & 0o777, statSync(kept()[0]!).mode & 0o777]).toEqual([0o700, 0o600]);
    await d.turn(user("his name?"), control());
    expect(f.orders()).toEqual(["start", "save b_luna.new", "start", "restore b_luna.kv"]);
    // The whole conversation, not a new one with its last messages.
    expect(f.asked().at(-1)!.messages.filter((m) => m.role !== "system")).toHaveLength(3);
    // Deleted with its session, an engine that holds it included.
    await removeSessionFiles({ home }, [{ id: "b_luna", kind: "bot" }]);
    for (let i = 0; i < 200 && f.ended() < 2; i++) await Bun.sleep(20);
    expect(kept()).toEqual([]);
    await d.stop();
  }, 60_000);

  test("turned off, and when the engine ends or starts: nothing of what was read stays", async () => {
    const home = temp();
    let on = true;
    mkdirSync(join(readingDir(home), "an older engine"), { recursive: true });
    const f = fakeLocalModel({ home, idleMs: 100, enabled: () => on });
    expect(existsSync(readingDir(home))).toBe(false);
    await f.service.apply();
    const d = driverFor(home);
    await d.turn(user("hello"), control());
    for (let i = 0; i < 200 && f.ended() < 1; i++) await Bun.sleep(20);
    expect(existsSync(readingDir(home))).toBe(true);
    on = false;
    await f.service.apply();
    expect(existsSync(readingDir(home))).toBe(false);
    await d.stop();
  }, 60_000);

  test("keeps the conversation over turns, and begins a new one with its last messages when its context is nearly full", async () => {
    const f = fakeLocalModel({ promptTokens: 9_000 });
    await f.service.apply();
    const records: { type: string; [k: string]: unknown }[] = [];
    const d = driverFor(temp(), records);
    const first = await d.turn(user("my dog is Biscuit"), control());
    records.push({ type: "input", input: { from: "user", text: "my dog is Biscuit" } }, { type: "driver", event: { type: "assistant_message", text: first.text! } }, { type: "turn_ended" });
    await d.turn(user("his name?"), control());
    const messages = f.asked().at(-1)!.messages.filter((m) => m.role !== "system");
    expect(messages).toHaveLength(1);
    // Said in the prompt, once; the person's message is theirs alone.
    expect(JSON.stringify(f.asked().at(-1)!.messages[0]!.content).split("User: my dog is Biscuit")).toHaveLength(2);
    expect(JSON.stringify(messages[0]!.content)).not.toContain("Biscuit");
    // The next runtime of the same conversation is told the newest messages, not those the last one began with.
    records.push({ type: "input", input: { from: "user", text: "his name?" } }, { type: "driver", event: { type: "assistant_message", text: "Biscuit, you said." } }, { type: "turn_ended" });
    await d.turn(user("and his age?"), control());
    const [prompt, ...asked] = f.asked().at(-1)!.messages;
    expect(JSON.stringify(prompt!.content)).toContain("User: his name?\\nYou: Biscuit, you said.");
    expect(JSON.stringify(prompt!.content)).not.toContain("and his age?");
    expect(asked).toHaveLength(1);
    await d.stop();
  }, 60_000);

  test("a message too long for its window: said in words that help, and the next one is answered", async () => {
    const f = fakeLocalModel({ window: 9_000 });
    await f.service.apply();
    const d = driverFor(temp());
    const c = control();
    expect((await d.turn(user(`${"word ".repeat(2_500)}end`), c)).reason).toBe("failed");
    expect(c.records.find((r) => r.type === "agent_error")).toMatchObject({ code: "bad_request", message: "That was too much for the local model at once. Send less, or choose another model." });
    expect((await d.turn(user("short"), control())).text).toBe("Local: short");
    await d.stop();
  }, 60_000);

  test("too little free memory, and an engine that doesn't start: said as that", async () => {
    for (const [o, message] of [
      [{ freeGb: 1 }, "There isn't enough free memory for the local model right now. Close something, then try again."],
      [{ dies: "error loading model: failed to allocate buffer" }, "The local model couldn't start on this environment. Try again, or choose another model."],
    ] as const) {
      const f = fakeLocalModel(o);
      await f.service.apply();
      const d = driverFor(temp());
      const c = control();
      expect((await d.turn(user("hello"), c)).said).toBe(message);
      expect(c.records.find((r) => r.type === "agent_error")!["message"]).toBe(message);
      await d.stop();
      await f.service.close();
    }
  }, 60_000);

  test("an engine that ends each time it answers, and one this system can't start: said soon and as that, not after a dozen starts", async () => {
    const other = join(temp(), "another-system");
    writeFileSync(other, "\x7fELF of another system", { mode: 0o755 });
    for (const [o, message, starts] of [
      [{ crashes: true }, "The local model stopped while it was answering. Try again, or choose another model.", 3],
      [{ program: other }, "The local model couldn't start on this environment. Try again, or choose another model.", 0],
    ] as const) {
      const f = fakeLocalModel(o);
      await f.service.apply();
      const d = driverFor(temp());
      const c = control();
      expect((await d.turn(user("hello"), c)).said).toBe(message);
      expect(c.records.find((r) => r.type === "agent_error")!["message"]).toBe(message);
      expect(f.starts()).toBe(starts);
      await d.stop();
      await f.service.close();
    }
  }, 60_000);

  test("two chats ask when the engine has ended: that is one start that ended, not two", async () => {
    const f = fakeLocalModel({ crashes: true });
    await f.service.apply();
    // An answer that breaks off is asked again by the runtime; a 422 is the last word on it.
    const ask = async (): Promise<number | undefined> => {
      const res = await fetch(`${localModel()!.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "small", messages: [{ role: "user", content: "hello" }] }) }).catch(() => undefined);
      await res?.text().catch(() => "");
      return res?.status;
    };
    const stopped = (answers: (number | undefined)[]) => answers.includes(422);
    // A broken HTTP connection can be observed before the host receives the child's exit.
    // Ask both chats together on each ended start, never while it is still running.
    for (const n of [1, 2, 3]) {
      const answers = n === 1 ? [await ask()] : await Promise.all([ask(), ask()]);
      expect(stopped(answers)).toBe(false);
      await until(() => f.exits() >= n);
      expect([f.starts(), f.exits()]).toEqual([n, n]);
    }
    expect(f.starts()).toBe(3);
    expect(stopped([await ask()])).toBe(true);
    expect(f.starts()).toBe(3);
  }, 60_000);

  test("a picture in the first message of a conversation begun anew: it comes with the person's words alone, what was said before is in the prompt", async () => {
    const f = fakeLocalModel();
    await f.service.apply();
    const d = driverFor(temp(), [{ type: "input", input: { from: "user", text: "my dog is Biscuit" } }, { type: "driver", event: { type: "assistant_message", text: "Noted." } }, { type: "turn_ended" }]);
    const path = join(import.meta.dir, "note.png");
    await d.turn({ from: "user", text: "what does [Image #1] say?", images: [{ n: 1, path }] } as never, control());
    const [prompt, ...rest] = f.asked()[0]!.messages;
    expect(JSON.stringify(prompt!.content)).toContain("Earlier in this conversation:\\nUser: my dog is Biscuit\\nYou: Noted.");
    expect(rest).toHaveLength(1);
    const parts = rest[0]!.content as { type: string; text?: string }[];
    expect(parts.filter((p) => p.type === "image_url")).toHaveLength(1);
    // The real model says it can't see a picture that stands in one message with the words of earlier ones.
    expect(JSON.stringify(parts)).not.toContain("Biscuit");
    expect(JSON.stringify(parts)).not.toContain("Earlier in this conversation");
    await d.stop();
  }, 60_000);
});

test("the record of what was said meanwhile keeps its last part only", () => {
  const home = temp();
  const kept = keptMeanwhile(home, "s/1");
  // (Each is on the disk before the next: no more of them than it takes to go past the most that is kept.)
  for (let i = 0; i < 15; i++) kept.add({ asked: `q${i} ${"a".repeat(200)}`, answered: "b".repeat(300) });
  expect(kept.list().at(-1)!.asked).toStartWith("q14");
  expect(kept.list()[0]!.asked).not.toStartWith("q0 ");
  expect(kept.list().reduce((n, e) => n + e.asked.length + e.answered.length, 0)).toBeLessThanOrEqual(6_000);
  expect(JSON.parse(readFileSync(meanwhilePath(home, "s/1"), "utf8")).said.length).toBe(kept.list().length);
  expect(keptMeanwhile(home, "s/1").list().length).toBe(kept.list().length);
});
