// The bot driver's messages folded into a running turn, on a scripted runtime (`BotDriverDeps.query`): what the model
// sees, in what order, how often. The scripted runtime keeps the agent runtime's contract (fold.ts): a push that comes
// while a turn runs waits; the runtime folds every waiting one in after a tool round and says how many
// (`host_input_folded`); one still waiting when the turn ends starts its own turn; `clearQueuedInput` drops the waiting
// ones; a closed queue's waiting pushes still run. No runtime is started, no model is asked.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { NO_HOOKS, type TurnHooks } from "../../../src/runtime-sdk/turn-loop/hooks";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tempHome(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "fold-delivery-")));
  temps.push(d);
  return d;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 5));
async function until(what: string, ok: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await tick();
  }
}

/** The agent runtime as the driver meets it, driven step by step by the test. `seen` is what reached the model. */
class ScriptedRuntime {
  /** Pushes that have neither started a turn nor been folded, oldest first. */
  readonly waiting: string[] = [];
  /** Every input the model was given, in order (a turn's own and each folded one). */
  readonly seen: string[] = [];
  /** Every runtime this scripted one stood for (a reopen, a new driver after a stop). */
  opened = 0;
  #frames: Record<string, unknown>[] = [];
  #wake: (() => void) | undefined;
  #running = false;
  #queueDone = false;
  #ended = false;
  #crashed: Error | undefined;

  readonly query = ((args: { prompt: AsyncIterable<string>; options: { abortController?: AbortController } }) => {
    this.opened += 1;
    this.#running = false;
    this.#queueDone = false;
    this.#ended = false;
    this.#crashed = undefined;
    this.#frames = [];
    args.options.abortController?.signal.addEventListener("abort", () => this.#end(), { once: true });
    void (async () => {
      for await (const text of args.prompt) {
        this.waiting.push(text);
        this.#startIfIdle();
      }
      this.#queueDone = true;
      // A closed queue's waiting pushes still run, each as its own turn (the real runtime drains them).
      while (this.waiting.length > 0) {
        this.seen.push(this.waiting.shift()!);
        this.#emit({ type: "result", subtype: "success", is_error: false, result: "drained", usage: {} });
      }
      this.#end();
    })();
    const self = this;
    const iterator: AsyncIterator<unknown> & AsyncIterable<unknown> = {
      async next() {
        for (;;) {
          const f = self.#frames.shift();
          if (f !== undefined) return { done: false, value: f };
          if (self.#crashed !== undefined) throw self.#crashed;
          if (self.#ended) return { done: true, value: undefined };
          await new Promise<void>((r) => { self.#wake = r; });
        }
      },
      return: async () => ({ done: true, value: undefined }),
      [Symbol.asyncIterator]() { return this; },
    };
    return Object.assign(iterator, {
      interrupt: async () => {
        if (!self.#running) return;
        self.#running = false;
        self.#emit({ type: "result", subtype: "success", is_error: false, result: "interrupted", interrupted: true, usage: {} });
        self.#startIfIdle();
      },
      clearQueuedInput: async () => ({ cleared: self.waiting.splice(0).length }),
      stopTask: async () => {},
    });
  }) as unknown as NonNullable<BotDriverDeps["query"]>;

  #emit(frame: Record<string, unknown>): void {
    this.#frames.push({ uuid: crypto.randomUUID(), session_id: "s", parent_tool_use_id: null, ...frame });
    const w = this.#wake;
    this.#wake = undefined;
    w?.();
  }

  #end(): void {
    this.#ended = true;
    const w = this.#wake;
    this.#wake = undefined;
    w?.();
  }

  /** A waiting push starts its turn once none runs: the model has it, and says so. */
  #startIfIdle(): void {
    if (this.#running || this.#queueDone || this.waiting.length === 0) return;
    this.#running = true;
    this.seen.push(this.waiting.shift()!);
    this.say("on it");
  }

  get running(): boolean { return this.#running; }

  /** The model's text in the running turn. */
  say(text: string): void {
    this.#emit({ type: "assistant", message: { id: crypto.randomUUID(), role: "assistant", model: "winter-test/calls", content: [{ type: "text", text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  }

  /** A tool round ended: every waiting push is folded into the running turn. */
  fold(): void {
    const n = this.waiting.length;
    if (n === 0) return;
    this.seen.push(...this.waiting.splice(0));
    this.#emit({ type: "system", subtype: "host_input_folded", count: n });
  }

  /** A background task of the model's starts. */
  taskStarted(id: string, description: string): void {
    this.#emit({ type: "system", subtype: "task_started", task_id: id, description, is_backgrounded: true });
  }

  /** The runtime dies: what it had waiting dies with it. */
  crash(): void {
    this.#crashed = new Error("the runtime crashed");
    this.waiting.splice(0);
    this.#running = false;
    this.#end();
  }

  /** The running turn ends; a push still waiting starts the next. */
  finish(text = "done"): void {
    this.#running = false;
    this.#emit({ type: "result", subtype: "success", is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 } });
    this.#startIfIdle();
  }
}

/** The host's side of one turn, as the durable host keeps it: folds that come before the driver subscribes are held for
 *  it, and given to every subscriber after (none subscribed then: given to nobody). An acking driver says how many of
 *  the turn's inputs (its own first, then each fold as given) the model took; the rest the host puts back in line. */
interface Control extends TurnControl {
  fold(input: TurnInput): void;
  abort(): void;
  /** How many inputs the driver said were taken. */
  readonly taken: number;
  /** What the host puts back in line at the turn's end: every input past `taken`, in order. */
  untaken(): TurnInput[];
}
function control(first?: TurnInput): Control {
  const ac = new AbortController();
  const listeners = new Set<(i: TurnInput) => void>();
  let held: TurnInput[] | undefined = [];
  const given: TurnInput[] = first === undefined ? [] : [first];
  let taken = 0;
  return {
    origin: "user", signal: ac.signal,
    get taken() { return taken; },
    inputsTaken(n: number) { taken = Math.max(taken, n); },
    untaken: () => given.slice(taken),
    abort: () => ac.abort(),
    onFold(fn) {
      listeners.add(fn);
      const h = held;
      held = undefined;
      for (const i of h ?? []) fn(i);
      return () => { listeners.delete(fn); };
    },
    record() {},
    fold(i) {
      given.push(i);
      if (held !== undefined) held.push(i);
      else for (const l of listeners) l(i);
    },
  };
}

function bot(home: string, rt: ScriptedRuntime, hooks?: TurnHooks, sessionId = "b_luna"): BotSessionDriver {
  const b: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot: b, botId: "luna", sessionId, kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId, sessionKind: "bot", bot: "luna" },
    current: () => b, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  return new BotSessionDriver(ctx, {
    home, query: rt.query, spawn: (() => { throw new Error("no runtime in this test"); }) as never,
    canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: () => ({}), stopGraceMs: 500, log: () => {}, ...(hooks === undefined ? {} : { hooks }),
  });
}

const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const fromBot = (text: string): TurnInput => ({ from: "bot", bot: "sol", session: "b_sol", text } as TurnInput);
const statePath = (home: string) => join(home, "sessions-runtime", "b_luna.json");

test("two folds with a slow message.in hook reach the model in the order they came, and one whose hook fails keeps its place", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  // The first fold's hook is slow, the second's is quick, the third's fails after a while.
  const hooks: TurnHooks = {
    ...NO_HOOKS,
    messageIn: async (_s, text) => {
      if (text.includes("first fold")) await new Promise((r) => setTimeout(r, 150));
      if (text.includes("third fold")) {
        await new Promise((r) => setTimeout(r, 60));
        throw new Error("the hook crashed");
      }
      return text.replace("fold", "fold (seen by the hook)");
    },
  };
  const d = bot(home, rt, hooks);
  const ctl = control();
  const turn = d.turn(user("hello"), ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  ctl.fold(fromBot("first fold"));
  ctl.fold(fromBot("second fold"));
  ctl.fold(fromBot("third fold"));
  await until("all three are pushed", () => rt.waiting.length === 3);
  rt.fold();
  rt.finish();
  await turn;
  expect(rt.seen).toHaveLength(4);
  expect(rt.seen[1]).toContain("first fold (seen by the hook)");
  expect(rt.seen[2]).toContain("second fold (seen by the hook)");
  expect(rt.seen[3]).toContain("third fold");
  expect(rt.seen[3]).not.toContain("seen by the hook");
  console.log(`[fold-order] the model saw: ${rt.seen.slice(1).map((s) => /(first|second|third) fold/.exec(s)?.[0]).join(", ")}`);
  await d.stop();
});

test("the bot is told, once, at its next turn after MOSS stopped, of the background command the stop cut off", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  const d = bot(home, rt);
  const turn = d.turn(user("start the dev server in the background"), control());
  await until("the turn starts", () => rt.seen.length === 1);
  rt.taskStarted("bash_1", "npm run dev");
  rt.finish();
  await turn;
  // MOSS stops: the session's driver is stopped with its runtime, and the task with it.
  await d.stop();
  expect(JSON.parse(readFileSync(statePath(home), "utf8")).tasks).toEqual([{ id: "bash_1", what: "npm run dev" }]);
  // The next MOSS: a new driver for the same session.
  const again = bot(home, rt);
  const second = again.turn(user("is it up?"), control());
  await until("the next turn starts", () => rt.seen.length === 2);
  rt.finish();
  await second;
  expect(rt.seen[1]).toContain("cut off when your runtime stopped");
  expect(rt.seen[1]).toContain("bash_1: npm run dev");
  expect(rt.seen[1]).toContain("is it up?");
  console.log(`[cut-off] the next turn's input began: ${rt.seen[1]!.split("\n").slice(0, 3).join(" | ")}`);
  // Said once: the turn after says nothing of it, and the state keeps nothing.
  const third = again.turn(user("thanks"), control());
  await until("the third turn starts", () => rt.seen.length === 3);
  rt.finish();
  await third;
  expect(rt.seen[2]).not.toContain("cut off");
  const state = JSON.parse(readFileSync(statePath(home), "utf8")) as Record<string, unknown>;
  expect(state.tasks).toBeUndefined();
  expect(state.cut).toBeUndefined();
  await again.stop();
  expect(existsSync(statePath(home))).toBe(true);
});

const times = (seen: readonly string[], text: string) => seen.filter((s) => s.includes(text)).length;

/** The host's next turn for what it put back in line: the first such input starts it, the rest fold in as it starts. */
async function nextTurn(d: BotSessionDriver, rt: ScriptedRuntime, inputs: TurnInput[]): Promise<Control> {
  const [first, ...rest] = inputs;
  const ctl = control(first);
  for (const i of rest) ctl.fold(i);
  const before = rt.seen.length;
  const p = d.turn(first!, ctl);
  await until("the next turn starts", () => rt.seen.length > before);
  await until("its folds are pushed", () => rt.waiting.length === rest.length);
  rt.fold();
  rt.finish();
  await p;
  return ctl;
}

test("a message that arrives as the bot's turn is ending reaches the model once, in the next turn", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  // The turn's end is slow (a plugin's turn.end hook): the runtime's turn is over, the host turn not yet.
  let ending: (() => void) | undefined;
  const ended = new Promise<void>((r) => { ending = r; });
  const hooks: TurnHooks = { ...NO_HOOKS, turnEnd: async () => { ending?.(); await new Promise((r) => setTimeout(r, 150)); } };
  const d = bot(home, rt, hooks);
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  rt.finish();
  await ended;
  ctl.fold(fromBot("late note from sol"));
  await turn;
  // Not given to a runtime turn that had ended, and not told taken: the host has it back.
  expect(rt.waiting).toEqual([]);
  expect(times(rt.seen, "late note from sol")).toBe(0);
  expect(ctl.taken).toBe(1);
  expect(ctl.untaken().map((i) => (i as { text: string }).text)).toEqual(["late note from sol"]);
  await nextTurn(d, rt, ctl.untaken());
  expect(times(rt.seen, "late note from sol")).toBe(1);
  console.log(`[turn-end] the late message reached the model ${times(rt.seen, "late note from sol")} time(s), in turn 2`);
  await d.stop();
});

test("a fold not yet taken when the engine stops reaches the model after the restart, once; one already taken is not given again", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  const d = bot(home, rt);
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  ctl.fold(fromBot("taken note"));
  await until("it is pushed", () => rt.waiting.length === 1);
  rt.fold();
  ctl.fold(fromBot("waiting note"));
  await until("the second is pushed", () => rt.waiting.length === 1);
  // The engine stops: the host ends the turn (its signal), the driver stops with its runtime.
  ctl.abort();
  await d.stop();
  await turn;
  expect(ctl.taken).toBe(2);
  // Cleared before the close: the closed runtime never ran it.
  expect(times(rt.seen, "waiting note")).toBe(0);
  expect(ctl.untaken().map((i) => (i as { text: string }).text)).toEqual(["waiting note"]);
  // The next engine: the host's line gives it to a new driver of the same session.
  const again = bot(home, rt);
  await nextTurn(again, rt, ctl.untaken());
  expect(times(rt.seen, "waiting note")).toBe(1);
  expect(times(rt.seen, "taken note")).toBe(1);
  console.log(`[engine-stop] after the restart: waiting note seen ${times(rt.seen, "waiting note")} time(s), taken note ${times(rt.seen, "taken note")} time(s)`);
  await again.stop();
});

test("a fold not yet taken when the runtime crashes is the host's again, and reaches the model once", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  const d = bot(home, rt);
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  ctl.fold(fromBot("note before the crash"));
  await until("it is pushed", () => rt.waiting.length === 1);
  rt.crash();
  const end = await turn;
  expect(end.reason).toBe("failed");
  expect(ctl.taken).toBe(1);
  expect(ctl.untaken().map((i) => (i as { text: string }).text)).toEqual(["note before the crash"]);
  await nextTurn(d, rt, ctl.untaken());
  expect(times(rt.seen, "note before the crash")).toBe(1);
  console.log(`[runtime-crash] the note reached the model ${times(rt.seen, "note before the crash")} time(s), after the crash`);
  await d.stop();
});

test("the person's interrupt: a fold not yet taken is cleared from the runtime and given back to the host, never carried by the driver", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  const d = bot(home, rt);
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  ctl.fold(fromBot("note from sol"));
  await until("it is pushed", () => rt.waiting.length === 1);
  ctl.abort();
  expect((await turn).reason).toBe("interrupted");
  expect(rt.waiting).toEqual([]);
  expect(ctl.untaken().map((i) => (i as { text: string }).text)).toEqual(["note from sol"]);
  // The driver's next turn carries nothing of it: the host's line decides where it goes.
  const next = control(user("stop that"));
  const p = d.turn(user("stop that"), next);
  await until("the next turn starts", () => rt.seen.length === 2);
  rt.finish();
  await p;
  expect(times(rt.seen, "note from sol")).toBe(0);
  await d.stop();
});
