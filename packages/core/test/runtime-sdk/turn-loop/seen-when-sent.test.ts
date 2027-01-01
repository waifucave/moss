// "Seen" under a person's message in a bot's conversation: the message went out to the model. The bot's real driver on the real host, over a scripted
// runtime that says what the agent runtime says, frame by frame; what clients get is read off the log as they get it (`projectRecords`), with the phones'
// own rule for the mark. No runtime is started and no model is asked.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPaths } from "../../../src/bots/paths";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { withLocalModel } from "../../../src/local-model/bot-driver";
import { keptMeanwhile } from "../../../src/local-model/meanwhile";
import { localSent } from "../../../src/local-model/sent";
import { BotSessionDriver, saysSent, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { DurableSessionHost } from "../../../src/sessions/durable-host";
import { projectRecords } from "../../../src/sessions/wire";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tempHome = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "seen-"))); temps.push(d); return d; };
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 3_000; !ok(); await tick()) if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
}

/** The runtime as the driver meets it: what was pushed to it, and the frames the test lets it say. */
class Runtime {
  readonly pushed: string[] = [];
  #frames: Record<string, unknown>[] = [];
  #wake: (() => void) | undefined;
  #over = false;
  readonly query = ((args: { prompt: AsyncIterable<string>; options: { abortController?: AbortController } }) => {
    this.#over = false;
    const end = () => { this.#over = true; this.#wake?.(); };
    args.options.abortController?.signal.addEventListener("abort", end, { once: true });
    void (async () => { for await (const text of args.prompt) this.pushed.push(text); end(); })();
    const self = this;
    return {
      async next() {
        for (;;) {
          const f = self.#frames.shift();
          if (f !== undefined) return { done: false, value: f };
          if (self.#over) return { done: true, value: undefined };
          await new Promise<void>((r) => { self.#wake = r; });
        }
      },
      return: async () => ({ done: true, value: undefined }),
      [Symbol.asyncIterator]() { return this; },
      interrupt: async () => { self.end({ interrupted: true }); },
      clearQueuedInput: async () => ({ cleared: 0 }),
      stopTask: async () => {},
    };
  }) as unknown as NonNullable<BotDriverDeps["query"]>;

  say(frame: Record<string, unknown>): void {
    this.#frames.push({ uuid: crypto.randomUUID(), session_id: "s", parent_tool_use_id: null, ...frame });
    this.#wake?.();
  }
  /** The provider has the request (agent SDK 0.0.172). */
  sent(more: Record<string, unknown> = {}): void { this.say({ type: "system", subtype: "request_sent", ...more }); }
  /** The first of an answer, as every runtime says it. */
  begins(more: Record<string, unknown> = {}): void { this.say({ type: "stream_event", event: { type: "message_start", message: { id: "m" } }, ...more }); }
  says(text: string): void { this.say({ type: "assistant", message: { id: crypto.randomUUID(), role: "assistant", model: "winter-test/calls", content: [{ type: "text", text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }); }
  retries(status: number | null): void { this.say({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 10, error_status: status, error: status === null ? "server_error" : "overloaded" }); }
  folds(count: number): void { this.say({ type: "system", subtype: "host_input_folded", count }); }
  end(more: Record<string, unknown> = {}): void { this.say({ type: "result", subtype: "success", is_error: false, result: "done", usage: { input_tokens: 1, output_tokens: 1 }, ...more }); }
  /** The turn fails at the provider: `null`, for want of any answer. */
  fails(status: number | null): void { this.end({ is_error: true, result: "provider request failed", terminal_reason: "api_error", api_error_status: status }); }
}

const ID = "b_luna";
function session(o: { home?: string; small?: boolean; wrapped?: boolean } = {}) {
  const home = o.home ?? tempHome(), rt = new Runtime();
  const b: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot: b, botId: "luna", sessionId: ID, kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: ID, sessionKind: "bot", bot: "luna" },
    current: () => b, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const small = { tools: [], coreTools: new Set<string>(), toolWords: {}, renewAt: 1e9, prompt: () => "You are Luna.", fitted: (t: string) => t, picture: () => "" } as unknown as BotDriverDeps["small"];
  const make = (c: BotSessionContext) => new BotSessionDriver(c, {
    home, query: rt.query, spawn: (() => { throw new Error("no runtime in this test"); }) as never,
    canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: () => ({}), stopGraceMs: 500, log: () => {}, ...(o.small === true ? { small } : {}),
  });
  const driver = o.wrapped !== true ? make(ctx) : withLocalModel({
    own: make, small: make, local: () => undefined, endpointOf: () => undefined, meanwhile: () => keptMeanwhile(home, ID),
    offline: { likely: () => false, none: async () => false, decide: () => "wait", hold: () => "wait" } as never, routinesLocally: () => false,
  })(ctx);
  const clock = new FakeClock(), host = new DurableSessionHost({ home, clock, warn: () => {} });
  host.open({ id: ID, kind: "bot", bot: "luna", computer: "Alpha" }, driver);
  const events = () => projectRecords(host.history(ID), { kind: "bot" });
  return {
    home, rt, host, events,
    send: async (text: string) => (await host.sendUser(ID, { text, device: "d_1", sentAt: clock.now(), clientMessageId: `m-${text}` })).disposition,
    /** What the phones show under a message, by their own rule (`DeliveryTracker`). */
    mark: (text: string) => marks(events()).get(events().find((e) => e.type === "user_message" && e["text"] === text)!.seq) ?? null,
    ends: (n: number) => until(`${n} turn(s) ended`, () => events().filter((e) => e.type === "turn_completed").length === n),
    at: (n: number) => until(`${n} push(es)`, () => rt.pushed.length === n),
  };
}

type Mark = "seen" | "queued" | "not_delivered" | null;
/** The phones' rule, old ones' too with `old`: an old one doesn't know `tellsSent`. */
function marks(events: readonly { type: string; seq: number; [k: string]: unknown }[], old = false): Map<number, Mark> {
  const out = new Map<number, Mark>();
  for (const e of events) {
    if (e.type === "user_message") out.set(e.seq, e["disposition"] === "queued" ? "queued" : null);
    const now: Mark | undefined = e.type === "turn_started" ? (e["tellsSent"] === true && !old ? null : "seen")
      : e.type !== "message_delivery" ? undefined : e["state"] === "taken" ? "seen" : e["state"] === "waiting" ? "queued" : "not_delivered";
    if (now !== undefined) for (const seq of (e["messages"] as number[] | undefined) ?? []) out.set(seq, now);
  }
  return out;
}

test("a message is seen once its request went out, not as its turn starts", async () => {
  const s = session();
  await s.send("hello");
  await s.at(1);
  // The turn runs, and nothing was asked of the provider yet: what an older phone shows now, a new one doesn't.
  expect(s.events().find((e) => e.type === "turn_started")).toMatchObject({ messages: [s.events()[0]!.seq], tellsSent: true });
  expect(s.mark("hello")).toBeNull();
  expect([...marks(s.events(), true).values()]).toEqual(["seen"]);
  s.rt.sent();
  await until("seen", () => s.mark("hello") === "seen");
  // Once, however much of the answer follows.
  s.rt.begins(); s.rt.says("hi"); s.rt.sent(); s.rt.end();
  await s.ends(1);
  expect(s.events().filter((e) => e.type === "message_delivery")).toHaveLength(1);
  await s.host.close();
});

test("with a runtime that doesn't say it, the first of the answer does", async () => {
  const s = session();
  await s.send("hello");
  await s.at(1);
  s.rt.say({ type: "system", subtype: "init" });
  // A subagent's answer is no word about the session's own request.
  s.rt.begins({ parent_tool_use_id: "toolu_1" });
  await tick(); await tick();
  expect(s.mark("hello")).toBeNull();
  s.rt.begins();
  await until("seen", () => s.mark("hello") === "seen");
  s.rt.end();
  await s.ends(1);
  await s.host.close();
});

test("a message whose request got no answer is never seen: no connection, no key", async () => {
  const s = session();
  await s.send("hello");
  await s.at(1);
  s.rt.retries(null);
  s.rt.fails(null);
  await s.ends(1);
  expect(s.mark("hello")).toBeNull();
  // The next one goes out.
  await s.send("again");
  await s.at(2);
  s.rt.sent();
  await until("seen", () => s.mark("again") === "seen");
  s.rt.end();
  await s.ends(2);
  await s.host.close();
});

test("a provider that answers with an error has it: seen, and it stays so while the request is sent again and when the turn fails", async () => {
  const s = session();
  await s.send("hello");
  await s.at(1);
  s.rt.retries(529);
  await until("seen", () => s.mark("hello") === "seen");
  s.rt.retries(null);
  s.rt.fails(529);
  await s.ends(1);
  expect(s.mark("hello")).toBe("seen");
  // Refused at once, with no try before.
  await s.send("more");
  await s.at(2);
  s.rt.fails(401);
  await s.ends(2);
  expect(s.mark("more")).toBe("seen");
  await s.host.close();
});

test("a message folded into a running turn is seen when the next request after it went out", async () => {
  const s = session();
  await s.send("hello");
  await s.at(1);
  s.rt.sent();
  await until("the first is seen", () => s.mark("hello") === "seen");
  await s.host.deliver(ID, { from: "plugin", pluginId: "weather", text: "Rain at four" });
  await s.at(2);
  const fold = s.host.history(ID).find((r) => r.type === "input" && r.disposition === "folded")!.seq;
  const went = () => s.events().filter((e) => e.type === "message_delivery").flatMap((e) => e["messages"] as number[]);
  // The answer that was under way doesn't hold it, nor does the round that took it in.
  s.rt.begins(); s.rt.says("one moment"); s.rt.folds(1);
  await until("it is taken", () => s.host.history(ID).some((r) => r.type === "driver" && r.event.type === "inputs_taken" && r.event["count"] === 2));
  expect(went()).not.toContain(fold);
  s.rt.sent();
  await until("it went out", () => went().includes(fold));
  s.rt.end();
  await s.ends(1);
  await s.host.close();
});

test("the person's next message before anything went out: the step that is stopped marks nothing, and the new one is seen by its own request", async () => {
  const s = session();
  await s.send("first");
  await s.at(1);
  expect(await s.send("second")).toBe("interrupted");
  await s.ends(1);
  await s.at(2);
  expect([s.mark("first"), s.mark("second")]).toEqual([null, null]);
  s.rt.sent();
  await until("the second is seen", () => s.mark("second") === "seen");
  s.rt.end();
  await s.ends(2);
  await s.host.close();
});

test("read again after a restart, each message stands as it did; a log from before reads as it always has", async () => {
  const s = session();
  await s.send("hello");
  await s.at(1);
  s.rt.sent(); s.rt.begins(); s.rt.end();
  await s.ends(1);
  await s.send("lost");
  await s.at(2);
  s.rt.fails(null);
  await s.ends(2);
  const before = [...marks(s.events())];
  await s.host.close();
  const again = session({ home: s.home });
  expect([...marks(again.events())]).toEqual(before);
  expect([again.mark("hello"), again.mark("lost")]).toEqual(["seen", null]);
  // An older log has neither the word on the start nor the record.
  const old = again.events().filter((e) => e.type !== "message_delivery").map(({ tellsSent: _new, ...e }) => e as { type: string; seq: number });
  expect([...marks(old).values()]).toEqual(["seen", "seen"]);
  await again.host.close();
});

test("behind the drivers every bot has, the same is said", async () => {
  const s = session({ wrapped: true });
  await s.send("hello");
  await s.at(1);
  expect(s.events().find((e) => e.type === "turn_started")).toMatchObject({ tellsSent: true });
  s.rt.sent();
  await until("seen", () => s.mark("hello") === "seen");
  s.rt.end();
  await s.ends(1);
  await s.host.close();
});

test("the local model has the message when its door says so; one it couldn't load never does", async () => {
  const s = session({ small: true });
  await s.send("hello");
  await s.at(1);
  // Another session's request, and a refusal by the door itself, say nothing of it.
  localSent("b_other"); s.rt.retries(502);
  await tick(); await tick();
  expect(s.mark("hello")).toBeNull();
  localSent(ID);
  expect(s.mark("hello")).toBe("seen");
  s.rt.begins(); s.rt.end();
  await s.ends(1);
  await s.send("more");
  await s.at(2);
  s.rt.fails(422);
  await s.ends(2);
  expect(s.mark("more")).toBeNull();
  await s.host.close();
});

test("the local model's request for a shorter conversation is not the message's", async () => {
  const s = session({ small: true });
  await s.send("hello");
  await s.at(1);
  s.rt.say({ type: "system", subtype: "status", status: "compacting" });
  await tick(); await tick();
  localSent(ID);
  expect(s.mark("hello")).toBeNull();
  s.rt.say({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 1 } });
  await tick(); await tick();
  localSent(ID);
  expect(s.mark("hello")).toBe("seen");
  s.rt.end();
  await s.ends(1);
  await s.host.close();
});

test("what counts as a provider's sign", () => {
  const sys = (subtype: string, more: Record<string, unknown> = {}) => ({ type: "system", subtype, ...more });
  for (const m of [sys("request_sent"), sys("api_retry", { error_status: 503 }), sys("model_refusal_no_fallback"), { type: "stream_event" }, { type: "assistant", message: {} }, { type: "result", api_error_status: 400 }]) expect([m, saysSent(m)]).toEqual([m, true]);
  for (const m of [sys("init"), sys("status", { status: "compacting" }), sys("host_input_folded"), sys("api_retry", { error_status: null }), { type: "user" }, { type: "assistant", error: "authentication_failed" }, { type: "result", api_error_status: null }, { type: "result" }]) expect([m, saysSent(m)]).toEqual([m, false]);
});
