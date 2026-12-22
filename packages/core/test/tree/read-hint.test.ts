// A READ that misses on the attached computer but whose path is on this one says so, and where; a write is never redirected and
// nothing is guessed. The two computers share one `home` string (the same user name on both), which is when the same path means
// two files. The look at this computer is asynchronous (`fs/promises`). The tools are a fake that answers `not_found`.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { NO_HOOKS } from "../../src/runtime-sdk/turn-loop/hooks";
import { TreeDoor, type DoorHost, type DoorTreeDeps } from "../../src/tree/door";
import { TreeRouter } from "../../src/tree/route";

const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-read-hint-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const NAMES = ["Alpha", "Beta"];
// Both spelt with "/" so the test holds on Windows, where a real path has "\\".
const slashed = (p: string): string => p.replaceAll("\\", "/");
const toTreePath = (c: string, real: string): string | null => {
  const r = slashed(real), h = slashed(home);
  return r === h ? `home/${c}` : r.startsWith(`${h}/`) ? `home/${c}/${slashed(relative(home, real))}` : null;
};

function setup() {
  const asked: { tool: string; input: Record<string, unknown> }[] = [];
  const directory = { self: () => "Alpha", get: (n: string) => (NAMES.includes(n) ? { name: n, aliases: [], online: true, level: "automatic" as never, home, os: "macos" as never } : undefined) };
  const tree: DoorTreeDeps = {
    directory, resolve: (p) => ({ computer: p.split("/")[1]!, path: `/${p}` }), names: () => NAMES, toTreePath,
    tools: { run: async (tool, input) => { asked.push({ tool, input: input as Record<string, unknown> }); return { output: { error: "not_found", message: "no such file" }, isError: true, computer: "Beta" }; } },
  };
  const router = new TreeRouter(tree, { kind: "session", sessionId: "s_1", sessionKind: "bot", bot: "luna" }, { shell: "attached", attached: "Beta" });
  const host: DoorHost = {
    sessionId: "s_1", sessionKind: "bot", computer: "Alpha", gate: async () => undefined, here: () => undefined, origin: () => undefined, log: () => {},
    hooks: NO_HOOKS, hookSession: { id: "s_1", kind: "bot", caller: { kind: "session", sessionId: "s_1", sessionKind: "bot", bot: "luna" }, computer: "Alpha" },
    // This computer's side: a path it holds, as its tree path; asynchronous.
    hereHint: async (path) => { try { await stat(path); } catch { return undefined; } return toTreePath("Alpha", path) ?? undefined; },
  };
  return { door: new TreeDoor(host, router, tree), asked };
}
const sig = new AbortController().signal;

test("a read that misses on Beta but exists on this computer: told where; one that exists nowhere: no hint", async () => {
  const { door, asked } = setup();
  mkdirSync(join(home, "proj"), { recursive: true });
  writeFileSync(join(home, "proj", "only-here.txt"), "kept on Alpha");
  const hit = await door.dispatchRoutedCall({ name: "Read", input: { file_path: join(home, "proj", "only-here.txt") }, callId: "r1" }, sig);
  expect(hit.kind === "answered" && hit.isError).toBe(true);
  expect((hit as { text: string }).text).toContain(`${join(home, "proj", "only-here.txt")} is not on Beta; where this session runs it is home/Alpha/proj/only-here.txt.`);
  // The read went to Beta, as the tree path Beta's home gives it.
  expect(asked[0]).toEqual({ tool: "Read", input: { file_path: "home/Beta/proj/only-here.txt" } });
  const nowhere = await door.dispatchRoutedCall({ name: "Read", input: { file_path: join(home, "proj", "nowhere.txt") }, callId: "r2" }, sig);
  expect((nowhere as { text: string }).text).not.toContain("where this session runs it is");
  // A search that misses says it too (its path), and a call that failed some other way says nothing.
  const search = await door.dispatchRoutedCall({ name: "Grep", input: { pattern: "x", path: join(home, "proj") }, callId: "r3" }, sig);
  expect((search as { text: string }).text).toContain("is not on Beta; where this session runs it is home/Alpha/proj.");
});

test("a write to a missing path is never redirected: no hint, nothing written on this environment, the call goes to Beta as asked", async () => {
  const { door, asked } = setup();
  const target = join(home, "newdir", "made.txt");
  const out = await door.dispatchRoutedCall({ name: "Write", input: { file_path: target, content: "x" }, callId: "w1" }, sig);
  expect(out.kind === "answered" && out.isError).toBe(true);
  expect((out as { text: string }).text).not.toContain("on this environment");
  expect(asked.at(-1)).toEqual({ tool: "Write", input: { file_path: "home/Beta/newdir/made.txt", content: "x" } });
  expect(existsSync(target)).toBe(false);
  expect(existsSync(join(home, "newdir"))).toBe(false);
  void readFileSync;
});
