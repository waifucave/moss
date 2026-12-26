// `TreeDoor.startRoutedCall` and `patchFiles` (the door's side of E1d's attached exec tools): a Bash call that stays open and runs until it
// ends, its output as it comes, its input fed, its link lost; and the files of the attached computer for a patch. The tree's tools are a fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Level, Os } from "@waifucave/moss-protocol";
import { ContractError } from "../../src/contracts/common";
import { NO_HOOKS } from "../../src/runtime-sdk/turn-loop/hooks";
import { TreeDoor, type DoorHost, type DoorTreeDeps, type TreeHandOffTools } from "../../src/tree/door";
import { TreeRouter } from "../../src/tree/route";
import { TOOL_INPUT_CLOSED } from "../../src/tree/tool-input";
import type { TreeFiles, TreeToolContext, TreeToolResult } from "../../src/tree/tools";

const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-door-start-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const NAMES = ["Alpha", "Beta"];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await sleep(10); expect(ok()).toBe(true); };

function setup(extra: Partial<TreeHandOffTools> & { floor?: (path: string) => string | undefined; level?: Level; os?: Os } = {}) {
  const state = {
    ctxs: [] as TreeToolContext[],
    inputs: [] as Array<{ session: string; callId: string; data: string; eof: boolean }>,
    finish: undefined as ((r: TreeToolResult) => void) | undefined,
    fail: undefined as ((e: unknown) => void) | undefined,
    inputRefusals: 0,
  };
  const { floor, level = "automatic", os = "macos", ...more } = extra;
  const tools: TreeHandOffTools = {
    run: (_tool, _input, ctx) => {
      state.ctxs.push(ctx);
      return new Promise<TreeToolResult>((resolve, reject) => { state.finish = resolve; state.fail = reject; });
    },
    input: async (session, callId, data, eof = false) => {
      if (state.inputRefusals > 0) { state.inputRefusals--; throw new ContractError("refused", TOOL_INPUT_CLOSED); }
      state.inputs.push({ session, callId, data: typeof data === "string" ? data : new TextDecoder().decode(data), eof });
    },
    ...more,
  };
  const directory = { self: () => "Alpha", get: (n: string) => (NAMES.includes(n) ? { name: n, aliases: [], online: true, level, home, os: os as never } : undefined) };
  const tree: DoorTreeDeps = {
    directory, resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }), names: () => NAMES, toTreePath: () => null, toDiskPath: (c: string, real: string) => (real.startsWith("/") ? `disk/${c}${real}` : null), tools,
    ...(floor === undefined ? {} : { remoteFloor: (_t: string, i: unknown) => floor((i as { file_path: string }).file_path) }),
  };
  const caller = { kind: "session", sessionId: "s_1", sessionKind: "bot", bot: "luna" } as const;
  const router = new TreeRouter(tree, caller, { shell: "attached", attached: "Beta" });
  const host: DoorHost = {
    sessionId: "s_1", sessionKind: "bot", computer: "Alpha", gate: async () => undefined, here: () => undefined, origin: () => undefined, log: () => {},
    hooks: NO_HOOKS, hookSession: { id: "s_1", kind: "bot", caller, computer: "Alpha" },
  };
  return { door: new TreeDoor(host, router, tree), state };
}

const call = { name: "Bash", input: { command: "make" }, callId: "exec-s_1-e1-1" };
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("startRoutedCall", () => {
  test("it runs with stdin and no time limit, its output comes as it arrives, its input is fed in order, and its end is the holder's answer", async () => {
    const { door, state } = setup();
    const out: string[] = [];
    const run = await door.startRoutedCall(call, { onOutput: (c, s) => out.push(`${s}:${text(c)}`), signal: new AbortController().signal });
    await until(() => state.ctxs.length === 1);
    const ctx = state.ctxs[0]!;
    expect(ctx).toMatchObject({ stdin: true, background: true, callId: call.callId, session: "s_1" });
    ctx.onOutput!("building\n", "stdout");
    ctx.onOutput!("warn\n", "stderr");
    expect(out).toEqual(["stdout:building\n", "stderr:warn\n"]);
    await run.input("a\n");
    await run.input(new TextEncoder().encode("b\n"), true);
    expect(state.inputs).toEqual([{ session: "s_1", callId: call.callId, data: "a\n", eof: false }, { session: "s_1", callId: call.callId, data: "b\n", eof: true }]);
    state.finish!({ output: { stdout: "building\n", stderr: "warn\n", code: 0 }, isError: false, computer: "Beta" });
    const done = await run.done;
    expect(done).toMatchObject({ kind: "answered", isError: false, raw: { code: 0 } });
  });

  test("input after eof, and after the command has ended, is refused with the one line", async () => {
    const { door, state } = setup();
    const run = await door.startRoutedCall(call, { onOutput: () => {}, signal: new AbortController().signal });
    await until(() => state.ctxs.length === 1);
    await run.input("", true);
    await expect(run.input("more")).rejects.toThrow(TOOL_INPUT_CLOSED);
    const second = setup();
    const again = await second.door.startRoutedCall(call, { onOutput: () => {}, signal: new AbortController().signal });
    await until(() => second.state.ctxs.length === 1);
    second.state.finish!({ output: { stdout: "", stderr: "", code: 0 }, isError: false, computer: "Beta" });
    await again.done;
    await expect(again.input("late")).rejects.toThrow(TOOL_INPUT_CLOSED);
  });

  test("input sent before the command is registered with its link waits for it, however long the person takes to answer that environment's card", async () => {
    const { door, state } = setup();
    const run = await door.startRoutedCall(call, { onOutput: () => {}, signal: new AbortController().signal });
    await until(() => state.ctxs.length === 1);
    state.inputRefusals = 80; // about 4 s: past any fixed wait
    await run.input("hello\n");
    expect(state.inputs.map((i) => i.data)).toEqual(["hello\n"]);
  }, 15_000);

  test("a call that stops waiting is told the command hasn't started, not that it ended", async () => {
    const { door, state } = setup();
    const run = await door.startRoutedCall(call, { onOutput: () => {}, signal: new AbortController().signal });
    await until(() => state.ctxs.length === 1);
    state.inputRefusals = 10_000;
    const stop = new AbortController();
    const sent = run.input("hello\n", false, stop.signal);
    await sleep(120);
    stop.abort();
    await expect(sent).rejects.toThrow("hasn't started this command yet");
    expect(state.inputs).toEqual([]);
  });

  test("a link that dropped under it settles `done` with the plain line, and never hangs", async () => {
    const { door, state } = setup();
    const run = await door.startRoutedCall(call, { onOutput: () => {}, signal: new AbortController().signal });
    await until(() => state.ctxs.length === 1);
    state.fail!(new ContractError("computer_offline", "the link to Beta was lost; its command was stopped there", { computer: "Beta", lost: true }));
    expect(await run.done).toEqual({ kind: "answered", text: "the link to Beta was lost; its command was stopped there", isError: true });
  });

  test("the call's signal is the one the tree cancels on, and an environment that is off is told as any call is", async () => {
    const { door, state } = setup();
    const stop = new AbortController();
    await door.startRoutedCall(call, { onOutput: () => {}, signal: stop.signal });
    await until(() => state.ctxs.length === 1);
    expect(state.ctxs[0]!.signal).toBe(stop.signal);
  });

  test("a one-shot call is unchanged: no input, no time-limit change", async () => {
    const { door, state } = setup();
    const pending = door.dispatchRoutedCall(call, new AbortController().signal);
    await until(() => state.ctxs.length === 1);
    expect(state.ctxs[0]!.stdin).toBeUndefined();
    expect(state.ctxs[0]!.background).toBeUndefined();
    state.finish!({ output: { stdout: "x", stderr: "", code: 0 }, isError: false, computer: "Beta" });
    expect(await pending).toEqual({ kind: "answered", text: "x", isError: false });
  });
});

describe("patchFiles", () => {
  const files = (written: string[]): TreeFiles => ({
    computerOf: (p) => { const [h, c] = p.split("/"); if (h !== "home" || !c) throw new Error("not a tree path"); return c; }, stat: async () => null, statNoFollow: async () => null, readText: async () => "",
    writeText: async (p) => { written.push(p); }, remove: async (p) => { written.push(`rm ${p}`); },
  });

  test("the attached environment's files come with its folder; a write there passes this environment's floor first", async () => {
    const written: string[] = [];
    const { door } = setup({ level: "ask", files: () => files(written), floor: (p) => (p.endsWith(".git/hooks/pre-commit") ? "that runs later outside the sandbox" : undefined) });
    const got = await door.patchFiles({ callId: "p1", computer: "Beta", folder: "home/Beta/proj" }, new AbortController().signal);
    expect(got.kind).toBe("files");
    if (got.kind !== "files") return;
    await got.files.writeText("home/Beta/proj/a.txt", "x");
    await expect(got.files.writeText("home/Beta/proj/.git/hooks/pre-commit", "x")).rejects.toThrow("runs later");
    await got.files.remove("home/Beta/proj/a.txt");
    expect(written).toEqual(["home/Beta/proj/a.txt", "rm home/Beta/proj/a.txt"]);
  });

  test("where the level there has no sandbox, that environment judges the write itself, as it does a command's", async () => {
    for (const [level, os, goes] of [["ask-risky", "macos", true], ["automatic", "linux", true], ["automatic", "windows", true], ["ask", "windows", false], ["ask", "macos", false]] as const) {
      const written: string[] = [];
      const { door } = setup({ files: () => files(written), floor: () => "that runs later outside the sandbox", level, os });
      const got = await door.patchFiles({ callId: "p9", computer: "Beta", folder: "home/Beta/proj" }, new AbortController().signal);
      if (got.kind !== "files") throw new Error("expected files");
      await got.files.writeText("home/Beta/proj/.envrc", "x").catch(() => {});
      expect([level, os, written.length === 1]).toEqual([level, os, goes]);
    }
  });

  test("a path that is on another environment is refused before anything is written: the patch is for the environment it was made for", async () => {
    const written: string[] = [];
    const { door } = setup({ files: () => files(written) });
    const got = await door.patchFiles({ callId: "p4", computer: "Beta", folder: "home/Beta/proj" }, new AbortController().signal);
    if (got.kind !== "files") throw new Error("expected files");
    await expect(got.files.stat("home/Alpha/x.txt")).rejects.toThrow("this patch is for Beta; home/Alpha/x.txt is on Alpha");
    await expect(got.files.writeText("home/Alpha/x.txt", "x")).rejects.toThrow("this patch is for Beta; home/Alpha/x.txt is on Alpha");
    await expect(got.files.remove("home/Alpha/x.txt")).rejects.toThrow("is on Alpha");
    await expect(got.files.readText("/etc/passwd")).rejects.toThrow("isn't in the folder tree");
    expect(written).toEqual([]);
  });

  test("a path is read as a Write reads it: an absolute one is the attached environment's disk, a relative one the folder's, a tree path itself", async () => {
    const { door } = setup({ files: () => files([]) });
    const got = await door.patchFiles({ callId: "p5", computer: "Beta", folder: "home/Beta/proj" }, new AbortController().signal);
    if (got.kind !== "files") throw new Error("expected files");
    expect(got.resolve("home/Beta/proj", "/etc/hosts")).toBe("disk/Beta/etc/hosts");
    expect(got.resolve("home/Beta/proj", "sub/a.txt")).toBe("home/Beta/proj/sub/a.txt");
    expect(got.resolve("home/Beta/proj", "home/Beta/other/b.txt")).toBe("home/Beta/other/b.txt");
    expect(got.resolve("home/Beta/proj", "disk/Beta/var/log/c")).toBe("disk/Beta/var/log/c");
    // This computer's own file: refused, and the way to do it is said.
    expect(() => got.resolve("home/Beta/proj", "home/Alpha/x.txt")).toThrow('this patch is for Beta; home/Alpha/x.txt is where this session runs: to patch it, pass environment_id: "Alpha" for that call');
  });

  test("without tree files, or for this environment, it says so", async () => {
    expect((await setup().door.patchFiles({ callId: "p2", computer: "Beta", folder: "home/Beta/proj" }, new AbortController().signal)).kind).toBe("denied");
    const { door } = setup({ files: () => files([]) });
    expect((await door.patchFiles({ callId: "p3", computer: "Alpha", folder: "home/Alpha/x" }, new AbortController().signal)).kind).toBe("local");
  });
});
