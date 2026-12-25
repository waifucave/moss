// The bot driver and the other computers' live folders (lane XC's engine slice 1, `BotDriverDeps.mounts`): a Bash
// command that runs here makes them first; the line for a computer whose folder can't be had is added to the result
// once; the "it is on another computer" hint stays quiet for a computer whose live folder the command had; the
// session's stop lets them go. The driver's own hooks, called as the runtime calls them; no runtime is started.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import type { SessionMounts } from "../../../src/mount/manager";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { openSandbox } from "../../../src/fence/open-level";
import { runtimeGit } from "../../../src/platform/git-program";
import { NO_HOOKS, type TurnHooks } from "../../../src/runtime-sdk/turn-loop/hooks";

function driver(mounts: SessionMounts, mountWrites?: BotDriverDeps["mountWrites"], extra: Partial<BotDriverDeps> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-notes-")));
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const d = new BotSessionDriver(ctx, {
    home, spawn: (() => { throw new Error("no runtime in this test"); }) as never, canUseTool: allow, sandbox: () => ({}), log: () => {}, mounts, ...(mountWrites ? { mountWrites } : {}),
    tree: { directory: { self: () => "Alpha", list: () => [], get: () => undefined } as never, resolve: () => { throw new Error("unused"); }, names: () => ["Alpha", "Studio", "Laptop"] },
    ...extra,
  });
  return { d, ctx };
}

const turnControl = () => ({
  origin: "user", signal: new AbortController().signal, records: [], onFold: () => () => {}, record: () => {}, fold: () => {}, abort() {},
}) as never;

test("lane XC: a per-command sandbox the deps give reaches the runtime's spawn (its answer from a fresh copy of the session's settings) and ends with the session; none given: the runtime's spawn is the base one", async () => {
  const opened: { gitProgram?: string; sandbox?: unknown; spawnClaudeCodeProcess?: (o: unknown) => unknown }[] = [];
  const query = ((args: { options: never }) => { opened.push(args.options); throw new Error("no runtime in this test"); }) as never;
  const spawned: unknown[][] = [];
  const spawn = ((...a: unknown[]) => { spawned.push(a); return {} as never; }) as never;
  const hooks: { session: { id: string; scratch: string; bot?: string; stop?: () => void }; base: () => unknown; ended: string[] }[] = [];
  const sandboxFor = async () => ({ enabled: true });
  const commandSandbox: BotDriverDeps["commandSandbox"] = (session, base) => {
    const h = { session, base: base as () => unknown, ended: [] as string[] };
    hooks.push(h);
    return { sandboxFor, end: (why) => { h.ended.push(why); } };
  };
  const { d, ctx } = driver(fakeMounts().m, undefined, { query, spawn, commandSandbox, sandbox: () => ({ enabled: true, filesystem: { allowWrite: [], denyWrite: [], denyRead: ["/x"] } }) });
  await d.turn({ from: "user", text: "hi", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never, turnControl()).catch(() => {});
  // The runtime asks MOSS's own git its questions, not whatever `git` is by name.
  expect(opened[0]!.gitProgram).toBe(runtimeGit().gitProgram);
  expect(hooks).toHaveLength(1);
  expect(hooks[0]!.session).toEqual({ id: "b_luna", scratch: ctx.paths.scratch, bot: "luna", stop: expect.any(Function) }); // the socket disk reads the bot and stops its commands through these
  const a = hooks[0]!.base(), b = hooks[0]!.base();
  expect(a).toEqual(opened[0]!.sandbox);
  expect(a).not.toBe(b); // each command's answer its own object
  opened[0]!.spawnClaudeCodeProcess!({ command: "x" });
  expect((spawned[0]![1] as { sandboxFor?: unknown }).sandboxFor).toBe(sandboxFor);
  await d.stop();
  expect(hooks[0]!.ended.length).toBeGreaterThan(0);
  // None given (the daemon on macOS, or with no per-command support): the base spawn, with no per-command sandbox.
  const none = driver(fakeMounts().m, undefined, { query, spawn, commandSandbox: () => undefined, sandbox: () => ({ enabled: true, filesystem: { allowWrite: [], denyWrite: [], denyRead: ["/x"] } }) });
  await none.d.turn({ from: "user", text: "hi", device: "d_1", sentAt: Date.now(), clientMessageId: "m2" } as never, turnControl()).catch(() => {});
  opened[1]!.spawnClaudeCodeProcess!({ command: "x" });
  expect(spawned[1]![1]).toBeUndefined();
});

test("lane XC: the per-command sandbox's end hook reaches the runtime's spawn as sandboxForEnded, and the whole sandbox ends when the runtime reopens, is let go, and when the session stops", async () => {
  const opened: { spawnClaudeCodeProcess?: (o: unknown) => unknown }[] = [];
  const query = ((args: { options: never }) => { opened.push(args.options); throw new Error("no runtime in this test"); }) as never;
  const spawned: unknown[][] = [];
  const spawn = ((...a: unknown[]) => { spawned.push(a); return {} as never; }) as never;
  const made: { ended: (s: object) => void; why: string[] }[] = [];
  const commandSandbox: BotDriverDeps["commandSandbox"] = () => {
    const h = { ended: (_s: object) => {}, why: [] as string[] };
    made.push(h);
    return { sandboxFor: async () => ({ enabled: true }), ended: h.ended, end: (why) => { h.why.push(why); } };
  };
  const { d } = driver(fakeMounts().m, undefined, { query, spawn, commandSandbox, sandbox: () => ({ enabled: true, filesystem: { allowWrite: [], denyWrite: [], denyRead: ["/x"] } }) });
  const turn = (id: string) => d.turn({ from: "user", text: "hi", device: "d_1", sentAt: Date.now(), clientMessageId: id } as never, turnControl()).catch(() => {});
  await turn("m1");
  opened[0]!.spawnClaudeCodeProcess!({ command: "x" });
  const handed = spawned[0]![1] as { sandboxFor?: unknown; sandboxForEnded?: unknown };
  expect(handed.sandboxForEnded).toBe(made[0]!.ended);
  // A new runtime (this one never opened, so the next turn opens again): the old sandbox ends, a fresh one is made.
  await turn("m2");
  expect(made).toHaveLength(2);
  expect(made[0]!.why).toEqual(["the runtime reopened"]);
  // Let go (a shutdown): the open one ends.
  await d.release();
  expect(made[1]!.why).toEqual(["the runtime was let go"]);
  // The session stops after another open: that one ends with the session.
  await turn("m3");
  await d.stop();
  expect(made[2]!.why).toEqual(["the session ended"]);
  // Each ended once, by the step that let it go.
  expect(made.map((h) => h.why.length)).toEqual([1, 1, 1]);
});

function fakeMounts(o: { folders?: string[]; notes?: string[]; held?: boolean } = {}) {
  const calls: string[] = [];
  let notes = o.notes ?? [];
  const m: SessionMounts = {
    canMount: () => true,
    homeHeld: () => o.held ?? false,
    before: async (s, scratch) => { calls.push(`before ${s} ${scratch}`); },
    notes: (s) => { calls.push(`notes ${s}`); const n = notes; notes = []; return n; },
    folders: () => o.folders ?? [],
    close: async (s) => { calls.push(`close ${s}`); },
  };
  return { m, calls };
}

const bash = (command: string, id = "t1") => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: id, tool_input: { command } });

test("a Bash command that runs here makes the live folders first; a file tool doesn't", async () => {
  const { m, calls } = fakeMounts();
  const { d, ctx } = driver(m);
  const h = d.treeHooksForTest();
  await h.preTool(bash("ls"), "t1", new AbortController().signal);
  expect(calls).toEqual([`before b_luna ${ctx.paths.scratch}`]);
  await h.preTool({ hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "t2", tool_input: { file_path: join(ctx.paths.scratch, "x") } }, "t2", new AbortController().signal);
  expect(calls.length).toBe(1);
});

test("the line for an environment whose folder can't be had is added to the command's result, once", async () => {
  const { m } = fakeMounts({ notes: ["The live folder for Laptop could not be made here (the helper exited at once); …"] });
  const { d } = driver(m);
  const h = d.treeHooksForTest();
  const first = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "ls" }, tool_response: "a\nb\n" }, "t1", new AbortController().signal);
  expect(JSON.stringify(first)).toContain("The live folder for Laptop could not be made here");
  const second = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t2", tool_input: { command: "ls" }, tool_response: "a\nb\n" }, "t2", new AbortController().signal);
  expect(JSON.stringify(second)).not.toContain("live folder");
});

test("a result the driver changes (the dropped-roots note) still carries the once-said line, never losing it", async () => {
  const { m } = fakeMounts({ notes: ["The live folder for Laptop could not be made here (x); …"] });
  const { d } = driver(m);
  const h = d.treeHooksForTest();
  const response = "done\n[sandbox] not writable this run, too large to check for protected paths (budget): /home/u/big\n[exit 0]";
  const out = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "ls" }, tool_response: response }, "t1", new AbortController().signal);
  const text = JSON.stringify(out);
  expect(text).toContain("couldn't finish checking");
  expect(text).toContain("The live folder for Laptop could not be made here");
});

test("the 'that path is on another environment' hint stays quiet for an environment whose live folder the command had", async () => {
  const failed = (id: string) => ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: id, tool_input: { command: "cat home/Studio/p/a.txt" }, tool_response: "cat: home/Studio/p/a.txt: No such file or directory\n[exit 1]" });
  const withFolder = driver(fakeMounts({ folders: ["Studio"] }).m).d.treeHooksForTest();
  expect(JSON.stringify(await withFolder.postTool(failed("t1"), "t1", new AbortController().signal))).not.toContain("is on Studio");
  const without = driver(fakeMounts().m).d.treeHooksForTest();
  expect(JSON.stringify(await without.postTool(failed("t1"), "t1", new AbortController().signal))).toContain("is on Studio");
});

test("the session's stop lets its live folders go", async () => {
  const { m, calls } = fakeMounts();
  const { d } = driver(m);
  await d.stop();
  expect(calls).toContain("close b_luna");
});

test("write grants: asked before a command that runs here for its very text, let go after it with the note, dropped at stop", async () => {
  const seen: string[] = [];
  const writes: NonNullable<BotDriverDeps["mountWrites"]> = {
    before: async (s) => { seen.push(`before ${s.session} ${s.toolUseId} ${s.command}`); },
    after: async (s) => { seen.push(`after ${s.toolUseId}`); return "1 change through the live folder was refused (home/Studio/x)."; },
    dropSession: async (s) => { seen.push(`drop ${s}`); },
  };
  const { d } = driver(fakeMounts().m, writes);
  const h = d.treeHooksForTest();
  await h.preTool(bash("make -C home/Studio/proj"), "t1", new AbortController().signal);
  const out = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "make -C home/Studio/proj" }, tool_response: "ok\n[exit 0]" }, "t1", new AbortController().signal);
  expect(JSON.stringify(out)).toContain("change through the live folder was refused");
  await d.stop();
  expect(seen).toEqual(["before b_luna t1 make -C home/Studio/proj", "after t1", "drop b_luna"]);
});

test("with no sandbox, at a level that judges risk: the other environment is asked for write access once this one's own check let the command run, and not for one that waits or is refused here", async () => {
  const seen: string[] = [];
  const writes: NonNullable<BotDriverDeps["mountWrites"]> = { before: async (s) => { seen.push(`grants ${s.toolUseId}`); }, after: async () => undefined, dropSession: async () => {} };
  const query = (() => { throw new Error("no runtime in this test"); }) as never;
  const at = async (judges: boolean, id: string, behavior: "allow" | "deny") => {
    const { d } = driver(fakeMounts().m, writes, { open: () => true, judges: () => judges, sandbox: () => openSandbox(), query, spawn: (() => ({})) as never });
    await d.turn({ from: "user", text: "hi", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never, turnControl()).catch(() => {});
    const h = d.treeHooksForTest(), command = "make -C home/Studio/proj", signal = new AbortController().signal;
    await h.preTool(bash(command, id), id, signal);
    if (judges) await h.canUse(async (_n, input) => { seen.push(`check ${id}`); return behavior === "allow" ? { behavior, updatedInput: input } : { behavior, message: "Waiting for the person's approval" }; })("Bash", { command }, { signal, toolUseID: id } as never);
    await d.stop();
  };
  await at(true, "t1", "allow");
  await at(true, "t2", "deny");
  await at(false, "t3", "allow");
  expect(seen).toEqual(["check t1", "grants t1", "check t2", "grants t3"]);
});

test("a refusal at or under the scratch folder's held home/ says why, once per session, paired or not; never where it isn't held", async () => {
  const line = "`home/` in your scratch folder is where other environments' folders appear; only MOSS makes entries there";
  const failed = (id: string, command: string) => ({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: id, tool_input: { command }, tool_response: `mkdir: home/x: Operation not permitted\n[exit 1]` });
  const held = driver(fakeMounts({ held: true }).m);
  const h = held.d.treeHooksForTest();
  // A command that didn't touch home/ and failed: nothing.
  expect(JSON.stringify(await h.postTool(failed("t0", "make all"), "t0", new AbortController().signal))).not.toContain("only MOSS makes entries");
  expect(JSON.stringify(await h.postTool(failed("t1", "mkdir home/x"), "t1", new AbortController().signal))).toContain("only MOSS makes entries");
  expect(JSON.stringify(await h.postTool(failed("t2", "mkdir -p ./home/y"), "t2", new AbortController().signal))).not.toContain("only MOSS makes entries");
  // A file tool refused there (a fresh session): the refusal's own message carries it, once.
  const fresh = driver(fakeMounts({ held: true }).m);
  const deny: Parameters<ReturnType<typeof fresh.d.treeHooksForTest>["canUse"]>[0] = async () => ({ behavior: "deny", message: "That path is outside what this session can change." });
  const canUse = fresh.d.treeHooksForTest().canUse(deny);
  const write = { file_path: join(fresh.ctx.paths.scratch, "home", "a.txt"), content: "x" };
  const opts = { signal: new AbortController().signal, toolUseID: "w1" } as never;
  expect(JSON.stringify(await canUse("Write", write, opts))).toContain(line.slice(0, 40));
  expect(JSON.stringify(await canUse("Write", write, opts))).not.toContain("only MOSS makes entries");
  // A failure inside a LIVE folder is that computer's: never this line, and the line isn't spent on it.
  const live = driver(fakeMounts({ held: true, folders: ["Studio"] }).m).d.treeHooksForTest();
  expect(JSON.stringify(await live.postTool(failed("t1", "cat home/Studio/missing.txt"), "t1", new AbortController().signal))).not.toContain("only MOSS makes entries");
  expect(JSON.stringify(await live.postTool(failed("t2", "cat home/studio/x /tmp/y"), "t2", new AbortController().signal))).not.toContain("only MOSS makes entries");
  expect(JSON.stringify(await live.postTool(failed("t3", "cat home/Studio/a && mkdir home/Laptop"), "t3", new AbortController().signal))).toContain("only MOSS makes entries");
  // Not held (a home whose patterns can't be drawn): a bot's own home/ is just a folder, nothing said.
  const plain = driver(fakeMounts({ held: false }).m).d.treeHooksForTest();
  expect(JSON.stringify(await plain.postTool(failed("t1", "mkdir home/x"), "t1", new AbortController().signal))).not.toContain("only MOSS makes entries");
});

test("a command run outside the sandbox that names a live folder's path: its result says it doesn't get the live folder", async () => {
  const { d } = driver(fakeMounts({ folders: ["Studio"] }).m);
  const h = d.treeHooksForTest();
  const input = { command: "cat home/Studio/proj/a.txt", dangerouslyDisableSandbox: true };
  await h.preTool({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: input }, "t1", new AbortController().signal);
  const out = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: input, tool_response: "x\n[exit 0]" }, "t1", new AbortController().signal);
  expect(JSON.stringify(out)).toContain("ran outside the sandbox, where the live folder for Studio isn't there for it");
  // In the sandbox, or naming no live path: nothing said.
  await h.preTool(bash("cat home/Studio/proj/a.txt", "t2"), "t2", new AbortController().signal);
  const quiet = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t2", tool_input: { command: "cat home/Studio/proj/a.txt" }, tool_response: "x\n[exit 0]" }, "t2", new AbortController().signal);
  expect(JSON.stringify(quiet)).not.toContain("outside the sandbox");
});

test("a command that names a folder of an environment that is off is not run, and says so at once, with a sandbox or without; one that names none runs", async () => {
  const tree = { directory: { self: () => "Alpha", list: () => [], get: (c: string) => ({ online: c !== "Studio" }) } as never, resolve: () => { throw new Error("unused"); }, names: () => ["Alpha", "Studio", "Laptop"] } as never;
  const query = (() => { throw new Error("no runtime in this test"); }) as never;
  for (const open of [true, false]) {
    const m = fakeMounts({ folders: ["Laptop"] });
    const { d } = driver(m.m, undefined, { tree, open: () => open, ...(open ? { sandbox: () => openSandbox() } : {}), query, spawn: (() => ({})) as never });
    if (open) await d.turn({ from: "user", text: "hi", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never, turnControl()).catch(() => {});
    const h = d.treeHooksForTest();
    const said = JSON.stringify(await h.preTool(bash("ls home/Studio/proj", "t1"), "t1", signalOf()));
    expect(said).toContain("Studio is offline, so nothing in home/Studio can be read or written until it is back");
    expect(said).toContain('"deny"');
    expect(m.calls.filter((c) => c.startsWith("before"))).toEqual([]);
    expect(JSON.stringify(await h.preTool(bash("ls home/Laptop/proj", "t2"), "t2", signalOf()))).not.toContain('"deny"');
    await d.stop();
  }
});

test("with no sandbox: a command that names another environment's folder is told why it isn't there; sudo that fails beside one is told how to run it; no other command is told anything", async () => {
  const tree = { directory: { self: () => "Alpha", list: () => [], get: () => ({ online: true }) } as never, resolve: () => { throw new Error("unused"); }, names: () => ["Alpha", "Studio"] } as never;
  const query = (() => { throw new Error("no runtime in this test"); }) as never;
  const said = async (mounts: Partial<SessionMounts>, command: string, result: string) => {
    const { d } = driver({ ...fakeMounts().m, ...mounts }, undefined, { tree, open: () => true, sandbox: () => openSandbox(), query, spawn: (() => ({})) as never });
    await d.turn({ from: "user", text: "hi", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never, turnControl()).catch(() => {});
    const h = d.treeHooksForTest();
    await h.preTool(bash(command, "t1"), "t1", signalOf());
    const out = JSON.stringify(await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command }, tool_response: result }, "t1", signalOf()));
    await d.stop();
    return out;
  };
  const none = { canMount: () => false, whyNone: () => "bubblewrap isn't installed" };
  expect(await said(none, "ls home/Studio/proj", "[exit 0]")).toContain("home/Studio isn't there for a command here: bubblewrap isn't installed.");
  expect(await said(none, "ls", "x")).not.toContain("bubblewrap");
  const SUDO = 'sudo: The "no new privileges" flag is set, which prevents sudo from running as root.\n[exit 1]';
  expect(await said({}, "cp home/Studio/a.conf /tmp && sudo cp /tmp/a.conf /etc", SUDO)).toContain("sudo doesn't work in a command that uses another environment's folder");
  expect(await said({}, "sudo cp /tmp/a.conf /etc", SUDO)).not.toContain("another environment's folder");
});

// A command that exits nonzero is a failed tool call to the runtime since 0.0.115 (`PostToolUseFailure`, its text still ending
// `[exit N]`). It gets what a command that exits 0 gets: its write-root notes logged, the dropped roots told the model, the
// plugins' `tool.after` hooks and the observers. Another tool's failure reaches neither hook nor observer, as before.
const LEFT_OUT = "[sandbox: left out of this command's writable folders (read-only to it): /h/a (too many protected paths for one command's sandbox), /h/b (not a folder)]";
const DROPPED = "[sandbox] not writable this run, too large to check for protected paths (budget): /home/u/big";
const failedCall = (name: string, error: string, id = "t1") => ({ hook_event_name: "PostToolUseFailure", tool_name: name, tool_use_id: id, tool_input: { command: "make" }, error });
const signalOf = () => new AbortController().signal;

function watching() {
  const logs: string[] = [];
  const after: { tool: string; callId: string; result: unknown }[] = [];
  const observed: { tool: string; response: unknown }[] = [];
  const hooks: TurnHooks = { ...NO_HOOKS, toolAfter: async (_s, tool, _i, result) => { after.push({ tool: tool.name, callId: tool.callId, result }); return result; } };
  const { d } = driver(fakeMounts().m, undefined, { log: (l) => logs.push(l), hooks, observe: { toolResult: (_c, tool, response) => observed.push({ tool, response }) } });
  return { h: d.treeHooksForTest(), logs, after, observed };
}

test("a failing Bash still logs its left-out roots (too-many-mounts included)", async () => {
  const { h, logs } = watching();
  await h.postToolFailure(failedCall("Bash", `make: *** Error 2\n${LEFT_OUT}\n[exit 2]`), "t1", signalOf());
  expect(logs.filter((l) => l.includes("write roots left out of its sandbox"))).toEqual([
    "bot driver b_luna: a command ran with write roots left out of its sandbox: /h/a (too-many-mounts), /h/b (not-a-folder)",
  ]);
});

test("a failing Bash still tells the model its dropped roots, in the call's added context", async () => {
  const { h } = watching();
  const out = await h.postToolFailure(failedCall("Bash", `boom\n${DROPPED}\n[exit 1]`), "t1", signalOf());
  const hso = (out as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }).hookSpecificOutput;
  expect(hso.hookEventName).toBe("PostToolUseFailure");
  expect(hso.additionalContext).toContain("couldn't finish checking /home/u/big");
  // The same line as a command that exits 0 gets in its result.
  const ok = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t2", tool_input: { command: "ls" }, tool_response: `done\n${DROPPED}\n[exit 0]` }, "t2", signalOf());
  const line = (s: string) => /\[MOSS\] This environment's sandbox[^\n"]*/.exec(s)?.[0];
  expect(line(hso.additionalContext)).toBeDefined();
  expect(line(hso.additionalContext)).toBe(line(JSON.stringify(ok)));
});

test("a failing Bash is seen by the plugins' tool.after and by observe.toolResult, with the text the model reads", async () => {
  const { h, after, observed } = watching();
  const text = `make: *** Error 3\n[exit 3]`;
  expect(await h.postToolFailure(failedCall("Bash", text, "t9"), "t9", signalOf())).toEqual({});
  expect(after).toEqual([{ tool: "Bash", callId: "t9", result: text }]);
  expect(observed).toEqual([{ tool: "Bash", response: text }]);
  // With the dropped-roots line, a hook sees what it sees for a command that exits 0: the text with the line after it.
  after.length = 0;
  await h.postToolFailure(failedCall("Bash", `x\n${DROPPED}\n[exit 1]`, "t10"), "t10", signalOf());
  expect(String(after[0]!.result)).toContain("couldn't finish checking /home/u/big");
});

test("a hook or an observer that throws never fails a failing Bash's call", async () => {
  const hooks: TurnHooks = { ...NO_HOOKS, toolAfter: async () => { throw new Error("boom"); } };
  const { d } = driver(fakeMounts().m, undefined, { hooks, observe: { toolResult: () => { throw new Error("boom"); } } });
  expect(await d.treeHooksForTest().postToolFailure(failedCall("Bash", "no\n[exit 1]"), "t1", signalOf())).toEqual({});
});

test("a succeeding Bash is unchanged: the same hook and observer, once, and its result is the runtime's", async () => {
  const { h, after, observed, logs } = watching();
  const response = `ok\n${LEFT_OUT}\n[exit 0]`;
  const out = await h.postTool({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "ls" }, tool_response: response }, "t1", signalOf());
  expect(out).toEqual({});
  expect(after).toEqual([{ tool: "Bash", callId: "t1", result: response }]);
  expect(observed).toEqual([{ tool: "Bash", response }]);
  expect(logs.filter((l) => l.includes("left out of its sandbox"))).toHaveLength(1);
});

test("another tool's failure reaches neither tool.after nor the observers (as before)", async () => {
  const { h, after, observed, logs } = watching();
  await h.postToolFailure(failedCall("Read", `File not found\n${LEFT_OUT}`), "t1", signalOf());
  expect([after, observed, logs]).toEqual([[], [], []]);
});

test("a plugin's tool.after replacement of a failing Bash's text goes back as the failure hook's updatedToolOutput; an unchanged text returns none", async () => {
  const hooks: TurnHooks = { ...NO_HOOKS, toolAfter: async (_s, _t, _i, result) => String(result).replace("secret", "[redacted]") };
  const { d } = driver(fakeMounts().m, undefined, { hooks });
  const h = d.treeHooksForTest();
  const out = await h.postToolFailure(failedCall("Bash", "token=secret\n[exit 2]"), "t1", signalOf());
  expect(out).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUseFailure", updatedToolOutput: "token=[redacted]\n[exit 2]" } });
  expect(await h.postToolFailure(failedCall("Bash", "nothing to hide\n[exit 2]"), "t2", signalOf())).toEqual({});
});

test("a plugin replacement that keeps the dropped-roots line shows it once; one that drops it still gets it in the added context", async () => {
  const text = `boom\n${DROPPED}\n[exit 1]`;
  const line = "couldn't finish checking /home/u/big";
  const run = async (replace: (shown: string) => string) => {
    const hooks: TurnHooks = { ...NO_HOOKS, toolAfter: async (_s, _t, _i, result) => replace(String(result)) };
    const out = await driver(fakeMounts().m, undefined, { hooks }).d.treeHooksForTest().postToolFailure(failedCall("Bash", text), "t1", signalOf());
    return (out as { hookSpecificOutput: { additionalContext?: string; updatedToolOutput?: string } }).hookSpecificOutput;
  };
  const keeps = await run((shown) => shown.replace("boom", "BOOM"));
  expect(keeps.updatedToolOutput).toContain(line);
  expect(keeps.additionalContext ?? "").not.toContain(line);
  const drops = await run((shown) => shown.split("\n").filter((l) => !l.includes("MOSS")).join("\n").replace("boom", "BOOM"));
  expect(drops.updatedToolOutput).not.toContain(line);
  expect(drops.additionalContext).toContain(line);
});
