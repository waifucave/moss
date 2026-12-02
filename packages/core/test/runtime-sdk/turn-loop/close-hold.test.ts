// The pause at a turn's start while the session's runtime is closing (`#promptHold`, the race seen on a macOS runner:
// a hold the runtime made after the close had let every hold go waited out the whole stop grace). A turn start the
// runtime reaches once its close has begun, or after it completed, is REFUSED at once: blocked (no request goes out,
// the model never runs) with the session-ended reason, and the pause is never even asked. The driver's own hook, called
// as the runtime calls it; no runtime is started.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookJSONOutput, UserPromptSubmitHookInput } from "@waifucave/clover-agent-sdk";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps, type IncarnationLife } from "../../../src/runtime-sdk/turn-loop/driver";

function driver() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "close-hold-")));
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const asked: AbortSignal[] = [];
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    // Paused: a hold waits on the pause until its signal ends it.
    mayAct: () => false,
    whenMayAct: (signal) => { if (signal) asked.push(signal); return new Promise<void>((_r, j) => signal?.addEventListener("abort", () => j(new Error("aborted")), { once: true })); },
    cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const d = new BotSessionDriver(ctx, { home, spawn: (() => { throw new Error("no runtime in this test"); }) as never, canUseTool: allow, sandbox: () => ({}), log: () => {} });
  return { d, asked };
}

const start: UserPromptSubmitHookInput = { hook_event_name: "UserPromptSubmit", prompt: "hello", session_id: "x", transcript_path: "", cwd: "/" };
const ENDED: HookJSONOutput = { decision: "block", reason: "The session ended while the bots were paused." };

const REOPENED: HookJSONOutput = { decision: "block", reason: "The bot's runtime restarted while the bots were paused; this is kept for the next turn." };

test("a turn start reached while the runtime's close (the session's end) is under way, or after it completed, is refused at once: blocked, the pause never asked, nothing carried", async () => {
  const { d, asked } = driver();
  const life: IncarnationLife = { closing: "end" };
  const hook = d.promptHoldForTest(life).hooks[0]!;
  // During the close (and, as `closing` is never cleared, after it): at once, no wait on the pause.
  expect(await hook(start, "t1", { signal: new AbortController().signal })).toEqual(ENDED);
  expect(await hook(start, "t2", { signal: new AbortController().signal })).toEqual(ENDED);
  expect(asked).toHaveLength(0);
  expect(d.carriedForTest()).toEqual([]);
});

test("a REOPEN (the session goes on): the start is refused all the same (paused: nothing runs), worded for a restart, and its prompt is carried to lead the next turn, never lost", async () => {
  const { d, asked } = driver();
  const life: IncarnationLife = { closing: "reopen" };
  const hook = d.promptHoldForTest(life).hooks[0]!;
  expect(await hook(start, "t1", { signal: new AbortController().signal })).toEqual(REOPENED);
  expect(asked).toHaveLength(0);
  expect(d.carriedForTest()).toEqual(["hello"]);
});

test("a hold made BEFORE the close is let go by it: refused, and on a reopen carried too", async () => {
  for (const kind of ["reopen", "end"] as const) {
    const { d, asked } = driver();
    const life: IncarnationLife = { closing: false };
    const hook = d.promptHoldForTest(life).hooks[0]!;
    const p = hook(start, "t1", { signal: new AbortController().signal });
    await Bun.sleep(20);
    expect(asked).toHaveLength(1); // held
    d.closeHoldsForTest(life, kind);
    expect(await p).toEqual(kind === "reopen" ? REOPENED : ENDED);
    expect(d.carriedForTest()).toEqual(kind === "reopen" ? ["hello"] : []);
  }
});

test("control: the same start on a runtime that isn't closing is held by the pause (it waits), and the hold's end refuses it too", async () => {
  const { d, asked } = driver();
  const life: IncarnationLife = { closing: false };
  const hook = d.promptHoldForTest(life).hooks[0]!;
  const ac = new AbortController();
  let settled = false;
  const p = hook(start, "t1", { signal: ac.signal }).then((r) => { settled = true; return r; });
  await Bun.sleep(50);
  expect(settled).toBe(false);
  expect(asked).toHaveLength(1); // the pause was asked: it holds
  ac.abort(); // the runtime's own end of the hook
  const r = await p as { decision?: string };
  expect(r.decision).toBe("block"); // never let through while paused
});
