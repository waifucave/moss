// A file tool on a live folder's own path makes the folder again, or waits for it, exactly as a Bash command does, through
// the one rule in the driver (`#liveFoldersBefore`); an ordinary file tool does no mount work; a computer that is off fails
// at once, never waited for. The driver's own hooks, called as the runtime calls them; no runtime is started, the
// mount manager and the other computer's tools are fakes. (The real mount and the real link: the `computers` acceptance unit.)
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import type { SessionMounts } from "../../../src/mount/manager";
import { BotSessionDriver } from "../../../src/runtime-sdk/turn-loop/driver";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** One bot on Alpha with Beta paired. `listed`: whether Beta's live folder is listed as a mount (its end unlists it, its start lists it). */
function make(o: { betaOnline?: boolean; listed?: boolean; before?: (calls: string[]) => Promise<void>; shellMode?: string } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-file-tools-")));
  dirs.push(home);
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    ...(o.shellMode === undefined ? {} : { shellMode: o.shellMode }),
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const point = join(realpathSync(ctx.paths.scratch), "home", "Beta");
  const state = { betaOnline: o.betaOnline ?? true, listed: o.listed ?? false };
  const calls: string[] = [];
  const ran: string[] = [];
  const probes = { canMount: 0, names: 0 };
  const mounts: SessionMounts = {
    canMount: () => { probes.canMount++; return true; }, homeHeld: () => false, folders: () => (state.listed ? ["Beta"] : []),
    before: async (s, scratch, how) => {
      calls.push(`before ${s} ${scratch === ctx.paths.scratch} ${how?.forFileTool === true ? "file tool" : "command"}`);
      if (o.before !== undefined) await o.before(calls);
      if (state.betaOnline) state.listed = true; // the mount is made again: listed
    },
    notes: () => [], close: async () => {},
  };
  const d = new BotSessionDriver(ctx, {
    home, spawn: (() => { throw new Error("no runtime in this test"); }) as never, sandbox: () => ({}), log: () => {}, mounts,
    canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    tree: {
      directory: {
        self: () => "Alpha",
        get: (n: string) => (n === "Beta" ? { name: "Beta", aliases: [], online: state.betaOnline, level: "automatic" } : n === "Alpha" ? { name: "Alpha", aliases: [], online: true, level: "automatic" } : undefined),
      } as never,
      resolve: (p: string) => {
        const m = /^home\/([^/]+)(\/.*)?$/.exec(p);
        if (m?.[1] === "Beta") return { computer: "Beta", path: `/beta${m[2] ?? ""}` };
        throw new Error(`no such place ${p}`);
      },
      names: () => { probes.names++; return ["Alpha", "Beta"]; },
      // The live folder's own path is Beta's while the folder is listed (`LiveMounts.treePathOf`).
      mountTreePath: (p: string) => (state.listed && p.startsWith(`${point}/`) ? `home/Beta${p.slice(point.length)}` : undefined),
      tools: { run: async (tool: string) => { ran.push(tool); return { output: `${tool} answered by Beta`, isError: false, computer: "Beta" }; } } as never,
    },
  });
  return { d, h: d.treeHooksForTest(), ctx, calls, ran, state, point, probes };
}

const pre = (h: ReturnType<typeof make>["h"], tool: string, input: Record<string, unknown>, id = "t1") =>
  h.preTool({ hook_event_name: "PreToolUse", tool_name: tool, tool_use_id: id, tool_input: input }, id, new AbortController().signal);
const hand = (h: ReturnType<typeof make>["h"], tool: string, input: Record<string, unknown>, id = "t1") =>
  h.handOff({ hook_event_name: "PreToolUse", tool_name: tool, tool_use_id: id, tool_input: input }, id, new AbortController().signal) as Promise<{ hookSpecificOutput: { toolResult?: { content: string; isError: boolean }; permissionDecision?: string; permissionDecisionReason?: string } }>;
const denied = (r: Record<string, unknown>) => (r.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined);

test("a file tool on the live folder's own path after its mount ended calls before once, then goes to Beta and works", async () => {
  const t = make({ listed: false });
  for (const [i, [tool, input]] of ([
    ["Read", { file_path: join(t.point, "project", "notes.md") }],
    ["Glob", { pattern: "*.md", path: join(t.point, "project") }],
    ["Grep", { pattern: "alpha", path: join(t.point, "project") }],
    ["Write", { file_path: join(t.point, "project", "new.md"), content: "x" }],
  ] as [string, Record<string, unknown>][]).entries()) {
    t.state.listed = false; // its mount ended since the last call
    t.calls.length = 0;
    const id = `t${i}`;
    const r = await pre(t.h, tool, input, id);
    expect(denied(r)?.permissionDecision).toBeUndefined();
    expect(t.calls).toEqual(["before b_luna true file tool"]);
    const out = await hand(t.h, tool, input, id);
    expect(out.hookSpecificOutput.toolResult).toEqual({ content: expect.stringContaining(`${tool} answered by Beta`), isError: false });
  }
  expect(t.ran).toEqual(["Read", "Glob", "Grep", "Write"]);
  await t.d.stop();
});

test("a file tool on the live folder's path while the mount is listed needs no new mount work beyond the one rule, and still goes to Beta", async () => {
  const t = make({ listed: true });
  const input = { file_path: join(t.point, "project", "notes.md") };
  expect(denied(await pre(t.h, "Read", input))?.permissionDecision).toBeUndefined();
  // Called (the manager waits for a place being made or ended, and is quick for a live one), then the route is Beta's.
  expect(t.calls.length).toBeLessThanOrEqual(1);
  expect((await hand(t.h, "Read", input)).hookSpecificOutput.toolResult?.isError).toBe(false);
  await t.d.stop();
});

test("an ordinary file tool calls nothing: a path in the scratch folder, one elsewhere, another folder under home/, a tree path", async () => {
  const t = make({ listed: false });
  const own = t.ctx.paths.scratch;
  for (const [i, [tool, input]] of ([
    ["Read", { file_path: join(own, "notes.md") }],
    ["Write", { file_path: join(own, "out", "a.txt"), content: "x" }],
    ["Glob", { pattern: "*.md", path: own }],
    ["Grep", { pattern: "x" }],
    ["Read", { file_path: join(tmpdir(), "elsewhere.txt") }],
    ["Read", { file_path: join(own, "home", "Gamma", "x.txt") }], // no such computer
    ["Read", { file_path: "home/Beta/project/notes.md" }], // a tree path: by name to Beta, no mount needed
    ["Glob", { pattern: "**/*.md" }],
  ] as [string, Record<string, unknown>][]).entries()) {
    await pre(t.h, tool, input, `o${i}`);
  }
  expect(t.calls).toEqual([]);
  // An ordinary file tool asks nothing of the mounts' support or the computers' names (no file system or mount work).
  const before = { ...t.probes };
  for (const [i, [tool, input]] of ([
    ["Read", { file_path: join(own, "notes.md") }],
    ["Write", { file_path: join(own, "out", "a.txt"), content: "x" }],
    ["Glob", { pattern: "*.md", path: own }],
    ["Grep", { pattern: "x" }],
    ["Read", { file_path: "/home/runner/work/project/x.txt" }], // an ordinary path with a home folder in it (Linux's own home)
    ["Write", { file_path: "C:\\Users\\me\\home\\notes.txt", content: "x" }],
    ["Glob", { pattern: "/home/runner/**/*.ts", path: "/home/runner/work" }],
    ["Read", { file_path: "homework/a.txt" }],
  ] as [string, Record<string, unknown>][]).entries()) await pre(t.h, tool, input, `p${i}`);
  expect(t.probes).toEqual(before);
  // A Bash command still makes the folders first, as before.
  await pre(t.h, "Bash", { command: "ls home/Beta" }, "b1");
  expect(t.calls).toEqual(["before b_luna true command"]);
  await t.d.stop();
});

test("a file tool on the path of an environment that is off fails at once with environment offline, and nothing waits", async () => {
  const t = make({ betaOnline: false, listed: false, before: () => new Promise(() => {}) /* would wait forever */ });
  const t0 = Date.now();
  for (const [tool, input] of ([
    ["Read", { file_path: join(t.point, "project", "notes.md") }],
    ["Glob", { pattern: "*.md", path: join(t.point, "project") }],
    ["Write", { file_path: join(t.point, "project", "new.md"), content: "x" }],
  ] as [string, Record<string, unknown>][])) {
    const r = denied(await pre(t.h, tool, input));
    expect(r?.permissionDecision).toBe("deny");
    expect(r?.permissionDecisionReason).toBe("environment offline: Beta is offline");
  }
  expect(Date.now() - t0).toBeLessThan(500);
  expect(t.calls).toEqual([]);
  // The tree path form says the same through the hand-off, as before.
  const treePath = { file_path: "home/Beta/project/notes.md" };
  await pre(t.h, "Read", treePath, "tp");
  expect((await hand(t.h, "Read", treePath, "tp")).hookSpecificOutput.toolResult?.content).toContain("environment offline");
  await t.d.stop();
});

test("a file tool that arrives while the folder is being made waits for it, then goes to Beta", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const t = make({ listed: false, before: () => gate });
  const input = { file_path: join(t.point, "project", "notes.md") };
  let done = false;
  const call = pre(t.h, "Read", input).then((r) => { done = true; return r; });
  await Bun.sleep(30);
  expect(done).toBe(false);
  release();
  expect(denied(await call)?.permissionDecision).toBeUndefined();
  expect((await hand(t.h, "Read", input)).hookSpecificOutput.toolResult?.content).toContain("Read answered by Beta");
  await t.d.stop();
});

test("an attached session (its recorded mode) starts no live folder: a command, and a file tool whose path is under <scratch>/home, call no `before`", async () => {
  const t = make({ listed: false, shellMode: "attached" });
  expect(denied(await pre(t.h, "Bash", { command: "ls home/Beta/project" }, "a1"))?.permissionDecision).toBeUndefined();
  expect(denied(await pre(t.h, "Read", { file_path: join(t.point, "project", "notes.md") }, "a2"))?.permissionDecision).toBeUndefined();
  expect(denied(await pre(t.h, "Glob", { pattern: "*.md", path: join(t.point, "project") }, "a3"))?.permissionDecision).toBeUndefined();
  expect(t.calls).toEqual([]);
  await t.d.stop();
});

test("a by-folder session of the same kind still calls `before`, as today (a session with no recorded mode is by-folder)", async () => {
  for (const shellMode of ["by-folder", undefined]) {
    const t = make({ listed: false, ...(shellMode === undefined ? {} : { shellMode }) });
    await pre(t.h, "Bash", { command: "ls home/Beta/project" }, "b1");
    expect(t.calls).toEqual(["before b_luna true command"]);
    await t.d.stop();
  }
});
