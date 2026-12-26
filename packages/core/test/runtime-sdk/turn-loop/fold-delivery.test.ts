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
import { DurableSessionHost } from "../../../src/sessions/durable-host";
import { observeCounts, observeNamedSteps } from "../../../src/loop-watch";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import type { CoreToolDef } from "../../../src/runtime-sdk/turn-loop/servers";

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

/** What the scripted runtime reads of the options the driver opens it with: the hooks and the servers. */
interface ScriptedOptions {
  hooks?: Record<string, { hooks: ((input: unknown, id: string | undefined, o: { signal: AbortSignal }) => Promise<unknown>)[] }[]>;
  mcpServers?: Record<string, unknown>;
}

/** The agent runtime as the driver meets it, driven step by step by the test. `seen` is what reached the model. */
class ScriptedRuntime {
  /** Pushes that have neither started a turn nor been folded, oldest first. */
  readonly waiting: string[] = [];
  /** Every input the model was given, in order (a turn's own and each folded one). */
  readonly seen: string[] = [];
  /** Every runtime this scripted one stood for (a reopen, a new driver after a stop). */
  opened = 0;
  /** How long a closed runtime takes to end (its last turns, its exit). */
  closeDelayMs = 0;
  /** How long `clearQueuedInput`'s answer takes (the pushes are dropped at once). */
  clearDelayMs = 0;
  #options: ScriptedOptions = {};
  #frames: Record<string, unknown>[] = [];
  #wake: (() => void) | undefined;
  #running = false;
  #starting = false;
  #interruptAsked = false;
  #queueDone = false;
  #ended = false;
  #held = false;
  #crashed: Error | undefined;
  #notification: string | undefined;

  readonly query = ((args: { prompt: AsyncIterable<string>; options: ScriptedOptions & { abortController?: AbortController } }) => {
    this.opened += 1;
    this.#options = args.options;
    this.#running = false;
    this.#starting = false;
    this.#queueDone = false;
    this.#ended = false;
    this.#crashed = undefined;
    this.#frames = [];
    args.options.abortController?.signal.addEventListener("abort", () => this.#end(), { once: true });
    void (async () => {
      for await (const text of args.prompt) {
        this.waiting.push(text);
        void this.#startIfIdle();
      }
      this.#queueDone = true;
      // A closed queue's waiting pushes still run, each as its own turn (the real runtime drains them).
      while (this.waiting.length > 0) {
        this.seen.push(this.waiting.shift()!);
        this.#emit({ type: "result", subtype: "success", is_error: false, result: "drained", usage: {} });
      }
      if (this.closeDelayMs > 0) await new Promise((r) => setTimeout(r, this.closeDelayMs));
      this.#end();
    })();
    const self = this;
    const iterator: AsyncIterator<unknown> & AsyncIterable<unknown> = {
      async next() {
        for (;;) {
          const f = self.#held ? undefined : self.#frames.shift();
          if (f !== undefined) return { done: false, value: f };
          if (self.#crashed !== undefined) throw self.#crashed;
          if (self.#ended && self.#frames.length === 0) return { done: true, value: undefined };
          await new Promise<void>((r) => { self.#wake = r; });
        }
      },
      return: async () => ({ done: true, value: undefined }),
      [Symbol.asyncIterator]() { return this; },
    };
    return Object.assign(iterator, {
      interrupt: async () => {
        if (self.#starting) { self.#interruptAsked = true; return; }
        if (!self.#running) return;
        self.#running = false;
        self.#emit({ type: "result", subtype: "success", is_error: false, result: "interrupted", interrupted: true, usage: {} });
        void self.#startIfIdle();
      },
      clearQueuedInput: async () => {
        const cleared = self.waiting.splice(0).length;
        if (self.clearDelayMs > 0) await new Promise((r) => setTimeout(r, self.clearDelayMs));
        return { cleared };
      },
      stopTask: async () => {},
    });
  }) as unknown as NonNullable<BotDriverDeps["query"]>;

  #emit(frame: Record<string, unknown>): void {
    this.#frames.push({ uuid: crypto.randomUUID(), session_id: "s", parent_tool_use_id: null, ...frame });
    this.#poke();
  }

  #poke(): void {
    const w = this.#wake;
    this.#wake = undefined;
    w?.();
  }

  #end(): void {
    this.#ended = true;
    this.#poke();
  }

  /** The runtime's `UserPromptSubmit` hooks (the driver's pause among them) on a turn's prompt: false when one blocks it. */
  async #promptAllowed(prompt: string): Promise<boolean> {
    for (const m of this.#options.hooks?.UserPromptSubmit ?? []) {
      for (const h of m.hooks) {
        const r = await h({ hook_event_name: "UserPromptSubmit", prompt, session_id: "s", transcript_path: "", cwd: "/" }, undefined, { signal: new AbortController().signal }) as { decision?: string } | undefined;
        if (r?.decision === "block") return false;
      }
    }
    return true;
  }

  /** A waiting push starts its turn once none runs: its hooks first; let through, the model has it, and says so;
   *  blocked, its turn ends `hook_stopped` and it never enters the conversation. A background task's notification the
   *  runtime queued runs first, as a turn of its own. */
  async #startIfIdle(): Promise<void> {
    if (this.#running || this.#starting || this.#queueDone || this.waiting.length === 0) return;
    this.#starting = true;
    const note = this.#notification;
    this.#notification = undefined;
    if (note !== undefined) {
      this.#emit({ type: "system", subtype: "init" });
      if (await this.#promptAllowed(note)) {
        this.seen.push(note);
        this.say("noted");
        this.#emit({ type: "result", subtype: "success", is_error: false, result: "the notification's turn", usage: {} });
      } else this.#emit({ type: "result", subtype: "success", is_error: false, result: "", terminal_reason: "hook_stopped", usage: {} });
    }
    const text = this.waiting.shift();
    if (text === undefined) { this.#starting = false; return; }
    const allowed = await this.#promptAllowed(text);
    this.#starting = false;
    if (!allowed) {
      this.#emit({ type: "result", subtype: "success", is_error: false, result: "", terminal_reason: "hook_stopped", usage: {} });
      void this.#startIfIdle();
      return;
    }
    this.seen.push(text);
    if (this.#interruptAsked) {
      this.#interruptAsked = false;
      this.#emit({ type: "result", subtype: "success", is_error: false, result: "interrupted", interrupted: true, usage: {} });
      void this.#startIfIdle();
      return;
    }
    this.#running = true;
    this.say("on it");
  }

  get running(): boolean { return this.#running; }

  /** Frames wait, unread by the driver, until `release` (what the runtime did meanwhile, the driver hasn't heard yet). */
  hold(): void { this.#held = true; }
  release(): void { this.#held = false; this.#poke(); }

  /** A background task's notification the runtime runs as a turn of its own before the next push's. */
  notifyBeforeNext(text: string): void { this.#notification = text; }

  /** The model calls one of the core tools (`moss_core`). */
  async callTool(name: string): Promise<unknown> {
    const server = this.#options.mcpServers?.moss_core as { instance: { callTool(n: string, a: unknown): Promise<unknown> } };
    return server.instance.callTool(name, {});
  }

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

  /** The runtime's own compaction ended (its context was summarized). */
  compactBoundary(): void {
    this.#emit({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 1 } });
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
    void this.#startIfIdle();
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

/** What a row changes of the bot's session context and of the driver's deps. */
interface BotOver {
  ctx?: Partial<BotSessionContext>;
  deps?: Partial<BotDriverDeps>;
}

function bot(home: string, rt: ScriptedRuntime, hooks?: TurnHooks, sessionId = "b_luna", over: BotOver = {}): BotSessionDriver {
  const b: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot: b, botId: "luna", sessionId, kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId, sessionKind: "bot", bot: "luna" },
    current: () => b, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    ...over.ctx,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  return new BotSessionDriver(ctx, {
    home, query: rt.query, spawn: (() => { throw new Error("no runtime in this test"); }) as never,
    canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    sandbox: () => ({}), stopGraceMs: 500, log: () => {}, ...(hooks === undefined ? {} : { hooks }),
    ...over.deps,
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

test("the bot is told in the very next turn, with why, when a change of what its commands may use ended its background command", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  let folders = [join(home, "Documents")];
  const d = bot(home, rt, undefined, "b_luna", { deps: { sandbox: () => ({ enabled: true, filesystem: { allowWrite: folders, denyWrite: [], denyRead: [] } }) } });
  const turn = d.turn(user("start the dev server in the background"), control());
  await until("the turn starts", () => rt.seen.length === 1);
  rt.taskStarted("bash_1", "npm run dev");
  rt.finish();
  await turn;
  expect(rt.opened).toBe(1);
  folders = [...folders, join(home, "Projects")];
  const second = d.turn(user("is it up?"), control());
  await until("the next turn starts", () => rt.seen.length === 2);
  rt.finish();
  await second;
  expect(rt.opened).toBe(2);
  expect(rt.seen[1]).toContain("bash_1: npm run dev");
  expect(rt.seen[1]).toContain("MOSS also starts your runtime anew when what your commands may use changes: a folder or a plugin added or removed, or a setting.");
  expect(rt.seen[1]).toContain("start it again if you still need it");
  expect(rt.seen[1]).toContain("is it up?");
  await d.stop();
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

test("a fold pushed and not folded that the runtime starts as its own turn just as the person interrupts is waited for and told taken, never given back to the host as well", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  const d = bot(home, rt);
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  ctl.fold(fromBot("note from sol"));
  await until("it is pushed", () => rt.waiting.length === 1);
  // The runtime ends its turn and starts the fold as a turn of its own at once; the driver hasn't heard of either yet.
  rt.hold();
  rt.finish();
  await until("the fold's own turn has it", () => rt.seen.length === 2);
  // The person interrupts now: nothing is left to clear (the runtime began the fold's turn), and its turn is interrupted.
  ctl.abort();
  await until("the runtime is interrupted", () => !rt.running);
  rt.release();
  expect((await turn).reason).toBe("interrupted");
  expect(times(rt.seen, "note from sol")).toBe(1);
  expect(ctl.taken).toBe(2);
  expect(ctl.untaken()).toEqual([]);
  console.log(`[interrupt-race] the fold's own turn: told taken ${ctl.taken} of 2; given back to the host: ${ctl.untaken().length}`);
  await d.stop();
});

for (const wakes of [false, true]) {
  test(`a background task's notification the runtime starts just before the turn's own input is not taken for it (${wakes ? "handed to the host" : "run as the runtime's own"}): the turn's input reaches the model and ends the turn`, async () => {
    const home = tempHome();
    const rt = new ScriptedRuntime();
    const woken: unknown[] = [];
    const wake: NonNullable<BotSessionContext["wake"]> = async (w) => { woken.push(w); return { disposition: "folded", seq: 1 }; };
    const over: BotOver = wakes ? { ctx: { wake } } : {};
    const d = bot(home, rt, undefined, "b_luna", over);
    rt.notifyBeforeNext("<task-notification>bash_1 completed</task-notification>");
    const first = user("hello");
    const ctl = control(first);
    const turn = d.turn(first, ctl);
    await until("the turn's own input starts", () => rt.running);
    // The notification's turn ended before the input's began: nothing of the host turn was taken by it, and it ended nothing.
    expect(rt.seen.at(-1)).toContain("hello");
    rt.finish("the real reply");
    const end = await turn;
    expect(end.reason).toBe("end_turn");
    expect(end.text).toBe("the real reply");
    expect(ctl.taken).toBe(1);
    expect(times(rt.seen, "hello")).toBe(1);
    if (wakes) {
      expect(woken).toHaveLength(1);
      expect(times(rt.seen, "bash_1 completed")).toBe(0);
    } else expect(times(rt.seen, "bash_1 completed")).toBe(1);
    console.log(`[notification-first ${wakes ? "wake" : "own"}] the turn ended with: ${end.text}; wakes handed to the host: ${woken.length}`);
    await d.stop();
  });
}

test("a fold that comes between two runtime turns of one host turn (a core tool's go-on, the runtime reopening) follows the next one's start and is told taken once", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  rt.closeDelayMs = 80;
  const first = user("hello");
  const ctl = control(first);
  let opens = 0;
  const grant: CoreToolDef = { name: "Grant", description: "grants", inputSchema: { type: "object" }, run: async () => ({ text: "granted", isError: false, endTurn: { note: "Access granted; go on." } }) };
  const d = bot(home, rt, undefined, "b_luna", {
    // The second open is the go-on's: the fold comes then, and the cold cache reopens the runtime, a gap of its own.
    ctx: { cacheCold: () => { opens += 1; if (opens === 2) { ctl.fold(fromBot("note between turns")); return true; } return false; } },
    deps: { coreTools: () => [grant] },
  });
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  await rt.callTool("Grant");
  rt.finish("first part");
  await until("the go-on's turn starts", () => rt.seen.some((s) => s.includes("Access granted; go on.")));
  await until("the fold is pushed behind it", () => rt.waiting.length === 1);
  rt.fold();
  rt.finish("second part");
  const end = await turn;
  expect(end.reason).toBe("end_turn");
  expect(rt.opened).toBe(2);
  const goOn = rt.seen.findIndex((s) => s.includes("Access granted; go on."));
  const note = rt.seen.findIndex((s) => s.includes("note between turns"));
  expect(note).toBeGreaterThan(goOn);
  expect(times(rt.seen, "note between turns")).toBe(1);
  expect(ctl.taken).toBe(2);
  expect(ctl.untaken()).toEqual([]);
  console.log(`[between-turns] the model saw: ${rt.seen.map((s) => (s.includes("go on") ? "go-on note" : s.includes("between") ? "fold" : "hello")).join(", ")}; told taken ${ctl.taken}`);
  await d.stop();
});

test("a paused turn's start the pause stops (this environment no longer runs the bot) with a fold queued behind it: neither reaches the model, both go back to the host", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  let lost: (() => void) | undefined;
  let gone = false;
  const lease = new Promise<void>((_r, reject) => { lost = () => { gone = true; reject(new Error("the lease went elsewhere")); }; });
  lease.catch(() => {});
  const d = bot(home, rt, undefined, "b_luna", { ctx: { mayAct: () => false, whenMayAct: () => (gone ? Promise.reject(new Error("gone")) : lease) } });
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the pause holds the start", () => rt.waiting.length === 0 && !rt.running);
  ctl.fold(fromBot("note from sol"));
  await until("the fold is pushed", () => rt.waiting.length === 1);
  lost!();
  const end = await turn;
  expect(end.reason).toBe("stopped");
  expect(rt.seen).toEqual([]);
  expect(ctl.taken).toBe(0);
  expect(ctl.untaken().map((i) => (i as { text: string }).text)).toEqual(["hello", "note from sol"]);
  console.log(`[paused-start-blocked] the model saw ${rt.seen.length} input(s); given back to the host: ${ctl.untaken().length}`);
  await d.stop();
});

test("the person's interrupt whose clear answers late (past the driver's grace) and did drop the fold: the turn still ends, the fold not taken and given back to the host", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  rt.clearDelayMs = 2_600;
  const d = bot(home, rt);
  const first = user("hello");
  const ctl = control(first);
  const turn = d.turn(first, ctl);
  await until("the turn starts", () => rt.seen.length === 1);
  ctl.fold(fromBot("note from sol"));
  await until("it is pushed", () => rt.waiting.length === 1);
  const t0 = Date.now();
  ctl.abort();
  const end = await Promise.race([turn, new Promise<"never ended">((r) => setTimeout(() => r("never ended"), 10_000))]);
  expect(end).not.toBe("never ended");
  expect((end as { reason: string }).reason).toBe("interrupted");
  expect(times(rt.seen, "note from sol")).toBe(0);
  expect(ctl.taken).toBe(1);
  expect(ctl.untaken().map((i) => (i as { text: string }).text)).toEqual(["note from sol"]);
  console.log(`[slow-clear] the turn ended ${(end as { reason: string }).reason} after ${Date.now() - t0} ms; given back to the host: ${ctl.untaken().length}`);
  await d.stop();
}, 20_000);

test("a Stop during a reopen stops the turn: nothing reaches the runtime, no turn starts again, and the bot is idle", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  // The old runtime takes a while to end, so the reopen is still running when the person presses Stop.
  rt.closeDelayMs = 400;
  let cold = false;
  // The plugins' turn-start hooks: run for a turn that goes on, not for one stopped while its runtime opened.
  let turnStarts = 0;
  const hooks: TurnHooks = { ...NO_HOOKS, turnStart: async () => { turnStarts += 1; return []; } };
  const d = bot(home, rt, hooks, "b_luna", { ctx: { cacheCold: () => cold } });
  // The host on a clock of its own: the driver ends the stopped turn itself, well inside the host's grace.
  const host = new DurableSessionHost({ home: tempHome(), clock: new FakeClock(), warn: () => {} });
  host.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Alpha" }, d);
  const send = (text: string) => host.sendUser("b_luna", { text, device: "d_1", sentAt: Date.now(), clientMessageId: `m-${text}` });
  const records = (type: string) => host.history("b_luna").filter((r) => r.type === type);
  await send("hello");
  await until("the first turn starts", () => rt.seen.length === 1);
  rt.finish();
  await until("the first turn ends", () => records("turn_ended").length === 1 && host.get("b_luna")?.status === "idle");
  cold = true;
  await send("second message");
  await new Promise((r) => setTimeout(r, 60));
  expect(rt.opened).toBe(1);
  expect(host.get("b_luna")?.status).toBe("prompting");
  await host.interrupt("b_luna", { by: "user" });
  await until("the stopped turn ends", () => records("turn_ended").length === 2);
  // Past the reopen: whatever opened has had time to be given the message.
  await new Promise((r) => setTimeout(r, 900));
  expect(times(rt.seen, "second message")).toBe(0);
  expect(records("turn_started")).toHaveLength(2);
  expect(host.get("b_luna")?.status).toBe("idle");
  expect(turnStarts).toBe(1);
  console.log(`[stop-during-reopen] runtimes opened ${rt.opened}; the model saw ${rt.seen.length} input(s); turns started ${records("turn_started").length}`);
  await host.close();
}, 10_000);

/** One turn that ends at once, on the scripted runtime. */
async function oneTurn(d: BotSessionDriver, rt: ScriptedRuntime, text: string): Promise<void> {
  const ctl = control();
  const turn = d.turn(user(text), ctl);
  await until(`${text}: the model has it`, () => rt.seen.includes(text) || rt.seen.some((x) => x.includes(text)));
  rt.finish();
  await turn;
}

test("a runtime's opens are said and counted by reason: a first open says opening, a cold cache and a compaction's rebuild each say their own line, and no line holds a path", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  const lines: string[] = [];
  const counts: string[] = [];
  const stopCounts = observeCounts((n) => counts.push(n));
  let cold = false;
  const d = bot(home, rt, undefined, "b_luna", { ctx: { cacheCold: () => cold }, deps: { log: (l) => lines.push(l) } });
  try {
    await oneTurn(d, rt, "one");
    expect(lines.filter((l) => l.endsWith("bot driver b_luna: opening"))).toHaveLength(1);
    expect(lines.some((l) => l.includes("reopening"))).toBe(false);
    expect(counts.filter((n) => n === "bot runtime opened")).toHaveLength(1);
    expect(counts.includes("bot runtime reopened")).toBe(false);
    await oneTurn(d, rt, "two");
    expect(rt.opened).toBe(1);
    cold = true;
    await oneTurn(d, rt, "three");
    cold = false;
    expect(rt.opened).toBe(2);
    expect(lines.filter((l) => l.includes("reopening: the cache is cold"))).toHaveLength(1);
    // A compaction of the runtime's own (its boundary frame) rebuilds the harness blocks at the next turn.
    const ctl = control();
    const turn = d.turn(user("four"), ctl);
    await until("four reached the model", () => rt.seen.some((x) => x.includes("four")));
    rt.compactBoundary();
    rt.finish();
    await turn;
    await oneTurn(d, rt, "five");
    expect(rt.opened).toBe(3);
    expect(lines.filter((l) => l.includes("reopening: rebuilt after a compaction"))).toHaveLength(1);
    expect(counts.filter((n) => n === "bot runtime reopened")).toHaveLength(2);
    expect(counts).toContain("bot runtime reopen: the cache is cold");
    expect(counts).toContain("bot runtime reopen: rebuilt after a compaction");
    for (const l of lines.filter((x) => x.includes("opening"))) expect(l).not.toMatch(/\//);
  } finally {
    stopCounts();
    await d.stop();
  }
}, 15_000);

test("a reopen names its steps: the close (the wait for its loop, then the abort leg), the transcript check, the network namespace, the provider fill, the runtime's start", async () => {
  const home = tempHome();
  const rt = new ScriptedRuntime();
  // The old runtime outlasts the grace: the abort leg is taken.
  rt.closeDelayMs = 800;
  const names: string[] = [];
  const stop = observeNamedSteps((n) => names.push(n));
  let cold = false;
  const acme = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "acme/model", modelFrom: "user", userLayer: [] } as EffectiveBot;
  const d = bot(home, rt, undefined, "b_luna", {
    ctx: { cacheCold: () => cold, bot: acme, current: () => acme } as never,
    deps: { provider: async () => {}, localNetwork: { open: async () => undefined, close: () => {} } },
  });
  try {
    await oneTurn(d, rt, "one");
    names.length = 0;
    cold = true;
    await oneTurn(d, rt, "two");
    for (const n of ["bot runtime: close, wait for its loop", "bot runtime: close, abort leg", "bot runtime: transcript check", "bot runtime: network namespace", "bot runtime: provider fill", "bot runtime: query start"]) {
      expect([n, names.includes(n)]).toEqual([n, true]);
    }
    expect(names.indexOf("bot runtime: close, wait for its loop")).toBeLessThan(names.indexOf("bot runtime: close, abort leg"));
    expect(names.indexOf("bot runtime: close, abort leg")).toBeLessThan(names.indexOf("bot runtime: transcript check"));
    expect(names.indexOf("bot runtime: transcript check")).toBeLessThan(names.indexOf("bot runtime: query start"));
  } finally {
    stop();
    await d.stop();
  }
}, 15_000);

test("a copy with a task that waits for something it started hears it when its runtime ends, and goes on; a conversation hears it at its next turn, as before", async () => {
  for (const task of [{ title: "Watch the row" }, undefined]) {
    const rt = new ScriptedRuntime(), woken: { task: string; status: string }[] = [];
    const d = bot(tempHome(), rt, undefined, "t_task1", { ctx: {
      ...(task === undefined ? {} : { kind: "side-thread" as const, copyOf: "b_luna", copyInWords: true as const, task }),
      wake: async (w: { task: string; status: string }) => { woken.push({ task: w.task, status: w.status }); return { disposition: "turn" as const, seq: 1 }; },
    } as Partial<BotSessionContext> });
    const turn = d.turn(user("watch it"), control());
    await until("the turn starts", () => rt.seen.length === 1);
    rt.taskStarted("task_1", "a watch");
    rt.finish("I wait");
    await turn;
    expect(d.goesOn()).toBe(true);
    rt.crash();
    await until("the runtime's end", () => !d.goesOn());
    await new Promise((r) => setTimeout(r, 50));
    expect(woken).toEqual(task === undefined ? [] : [{ task: "task_1", status: "stopped" }]);
    await d.stop();
  }
});
