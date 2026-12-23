// What a coding agent's edits did (`agents/edits.ts`): one count for every agent, from the text before and after. The frames are
// those the pinned adapters send (read from their source: claude-agent-acp 0.100.0, codex-acp 2.6.0, OpenCode 2.2.5), never run
// against an account.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_EDITS_MAX, FILE_EDITS_PATHS_MAX, SessionEvent } from "@waifucave/moss-protocol";
import type { AgentEvent, AgentStartSpec } from "../../contracts/agent-backend";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeFence } from "../../contracts/fakes/fence";
import type { SessionRecord, TurnControl } from "../../contracts/session-host";
import { COUNT_TEXT_MAX, countLines } from "../../diffs/count";
import { projectRecords } from "../../sessions/wire";
import { AgentDriver } from "../driver";
import { EDIT_LINES_EVENT } from "../../diffs/edit-lines";
import { EditWatch, editsOfCall, editsOfRecord, linesOfCall, placeOf } from "../edits";
import type { FakeAcpStep } from "../testing/fake-acp-agent";
import { acpHarness } from "../testing/harness";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-edits-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the lines a change added and removed", () => {
  test("a changed line is one of each; an added end, a new and an emptied file count their lines alone", () => {
    expect(countLines("a\nb\nc\n", "a\nB\nc\n")).toEqual({ added: 1, removed: 1 });
    expect(countLines("a\nb", "a\nb\nc")).toEqual({ added: 1, removed: 0 });
    expect(countLines("", "a\nb\n")).toEqual({ added: 2, removed: 0 });
    expect(countLines("a\nb\n", "")).toEqual({ added: 0, removed: 2 });
    expect(countLines("a\n", "a\n")).toEqual({ added: 0, removed: 0 });
  });

  test("the fewest there are, as the longest common part of the two says, on many mixed texts", () => {
    let seed = 7;
    const roll = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let round = 0; round < 200; round++) {
      const make = () => Array.from({ length: roll(24) }, () => "abcde"[roll(5)]!);
      const a = make();
      const b = make();
      const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
      const same = t[0]![0]!;
      expect(countLines(a.join("\n"), b.join("\n"))).toEqual({ added: b.length - same, removed: a.length - same });
    }
  });

  test("too large to count: no numbers, never wrong ones", () => {
    expect(countLines("x".repeat(COUNT_TEXT_MAX + 1), "")).toBeUndefined();
    const lines = (word: string) => Array.from({ length: 5_000 }, (_, i) => `${word}${i}`).join("\n");
    expect(countLines(`${lines("a")}\nsame\n${lines("b")}`, `${lines("c")}\nsame\n${lines("d")}`)).toBeUndefined();
    // A large new file has nothing to compare: its lines are counted.
    expect(countLines("", lines("a"))).toEqual({ added: 5_000, removed: 0 });
  });
});

const diff = (path: string, oldText: string | null, newText: string, kind?: string) => ({ type: "diff", path, oldText, newText, ...(kind === undefined ? {} : { _meta: { kind } }) });
const call = (content: unknown[], more: Record<string, unknown> = {}) => editsOfCall({ kind: "edit", fields: { content, ...more } }, "/p");

describe("what a finished call did, from its diffs", () => {
  test("Codex: a stretch per place, a new, a removed and a renamed file, several files in one call", () => {
    expect(call([
      diff("/p/a.ts", "one\ntwo\nthree\n", "one\nTWO\nthree\n", "update"),
      diff("/p/a.ts", "seven\n", "seven\neight\n", "update"),
      diff("/p/new.ts", null, "x\ny\n", "add"),
      diff("/p/old.ts", "x\ny\nz\n", "", "delete"),
      diff("/p/moved.ts", "", "", "update"),
    ])).toEqual([
      { path: "a.ts", added: 2, removed: 1 },
      { path: "new.ts", added: 2, removed: 0, change: "added" },
      { path: "old.ts", added: 0, removed: 3, change: "deleted" },
      { path: "moved.ts", added: 0, removed: 0, change: "renamed" },
    ]);
  });

  test("OpenCode: whole files; one it removed is gone, one it emptied is not", () => {
    const files = [{ file: "src/gone.ts", status: "deleted", patch: "", additions: 9, deletions: 9 }, { file: "src/empty.ts", status: "modified", patch: "", additions: 9, deletions: 9 }];
    expect(call([diff("/p/src/gone.ts", "a\nb\n", ""), diff("/p/src/empty.ts", "a\n", "")], { rawOutput: { metadata: { files } } })).toEqual([
      { path: "src/gone.ts", added: 0, removed: 2, change: "deleted" },
      { path: "src/empty.ts", added: 0, removed: 1 },
    ]);
  });

  test("a file named with no diff has no numbers; one written as it was isn't there; another call says nothing", () => {
    expect(call([], { locations: [{ path: "/p/huge.json" }] })).toEqual([{ path: "huge.json" }]);
    expect(call([diff("/p/a.ts", "same\n", "same\n")])).toEqual([]);
    expect(editsOfCall({ kind: "read", fields: { locations: [{ path: "/p/a.ts" }] } }, "/p")).toBeUndefined();
    expect(editsOfCall({ kind: "execute", fields: { content: [{ type: "content", content: { type: "text", text: "ok" } }] } }, "/p")).toBeUndefined();
  });

  test("bounded: so many files, and so long all their paths together", () => {
    expect(call(Array.from({ length: FILE_EDITS_MAX + 20 }, (_, i) => diff(`/p/${i}.ts`, "a", "b")))).toHaveLength(FILE_EDITS_MAX);
    const long = call(Array.from({ length: 100 }, (_, i) => diff(`/p/${i}/${"d".repeat(900)}`, "a", "b")))!;
    expect(long.reduce((n, e) => n + e.path.length, 0)).toBeLessThanOrEqual(FILE_EDITS_PATHS_MAX);
    expect(call([diff(`/${"p".repeat(1100)}`, "a", "b"), diff("/p/b.ts", "a", "b")])).toEqual([{ path: "b.ts", added: 1, removed: 1 }]);
  });

  test("a path is its place in the session's folder, as its changes list it; one outside stays as it was written", () => {
    expect([join(root, "src", "a.ts"), "./src/a.ts", "src/a.ts"].map((p) => placeOf(root, p))).toEqual(["src/a.ts", "src/a.ts", "src/a.ts"]);
    for (const outside of [join(root, "..", "other", "a.ts"), `${root}-two/a.ts`, root]) expect(placeOf(root, outside)).toBe(outside);
  });

  test("a record's edits are read again: only a list that holds whole", () => {
    expect(editsOfRecord([{ path: "a.ts", added: 1, removed: 0 }])).toEqual([{ path: "a.ts", added: 1, removed: 0 }]);
    for (const bad of ["x", [], [{ path: "" }], [{ path: "/a", added: -1 }], [{ path: "/a", text: "secret" }]]) expect(editsOfRecord(bad)).toBeUndefined();
  });
});

describe("the lines a finished call changed", () => {
  const lines = (content: unknown[], more: Record<string, unknown> = {}) => {
    const fields = { content, ...more };
    return linesOfCall({ fields }, "/p", editsOfCall({ kind: "edit", fields }, "/p")!).map((l) => [l.path, l.file, l.patch]);
  };
  const ten = (word: string) => Array.from({ length: 10 }, (_, i) => (i === 4 ? word : `line ${i + 1}`)).join("\n") + "\n";

  test("OpenCode's whole file: the changed line with three around it, by its numbers", () => {
    expect(lines([diff("/p/a.ts", ten("old"), ten("new"))], { rawOutput: { metadata: { files: [] } } })).toEqual([["a.ts", "/p/a.ts", "@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-old\n+new\n line 6\n line 7\n line 8\n"]]);
  });

  test("Claude Code's stretches stand where its places say, the text before moved by what the earlier ones added", () => {
    expect(lines([diff("/p/a.ts", "a\n", "a\nb\nc\n"), diff("/p/a.ts", "x\ny\n", "x\nY\n")], { locations: [{ path: "/p/a.ts", line: 3 }, { path: "/p/a.ts", line: 40 }] })).toEqual([
      ["a.ts", "/p/a.ts", "@@ -3,1 +3,3 @@\n a\n+b\n+c\n@@ -38,2 +40,2 @@\n x\n-y\n+Y\n"],
    ]);
  });

  test("Codex says no place for a stretch, so it has no numbers; a new and a removed file have theirs; one without numbers has no lines", () => {
    expect(lines([diff("/p/a.ts", "a\n", "b\n", "update"), diff("/p/new.ts", null, "x\n", "add"), diff("/p/old.ts", "y\n", "", "delete")])).toEqual([
      ["a.ts", "/p/a.ts", "@@ @@\n-a\n+b\n"], ["new.ts", "/p/new.ts", "@@ -0,0 +1,1 @@\n+x\n"], ["old.ts", "/p/old.ts", "@@ -1,1 +0,0 @@\n-y\n"],
    ]);
    expect(lines([diff("/p/huge.ts", "x".repeat(COUNT_TEXT_MAX + 1), "y")])).toEqual([["huge.ts", "/p/huge.ts", undefined]]);
  });
});

describe("MOSS's own agent: the file just before and just after", () => {
  const dir = join(root, "own");
  mkdirSync(dir, { recursive: true });
  let n = 0;
  async function run(tool: string, input: Record<string, unknown>, act: () => void) {
    const watch = new EditWatch(dir);
    const id = `t${++n}`;
    const raw = { tool_name: tool, tool_input: input, tool_use_id: id } as never;
    const opts = { signal: new AbortController().signal };
    expect(await watch.before.hooks[0]!(raw, id, opts)).toEqual({});
    act();
    expect(await watch.after.hooks[0]!(raw, id, opts)).toEqual({});
    return { edits: watch.take(id, { kind: "edit", rawInput: input }), again: watch.take(id, { kind: "other" }), lines: watch.takeLines(id).map((l) => [l.path, l.file, l.patch]) };
  }

  test("an edit everywhere at once counts every place, a new file is new, an overwritten one is not; asked once", async () => {
    const path = join(dir, "a.ts");
    writeFileSync(path, "x\nkeep\nx\n");
    const all = await run("Edit", { file_path: path, old_string: "x", new_string: "y\nz", replace_all: true }, () => writeFileSync(path, "y\nz\nkeep\ny\nz\n"));
    expect(all).toEqual({ edits: [{ path: "a.ts", added: 4, removed: 2 }], again: undefined, lines: [["a.ts", path, "@@ -1,3 +1,5 @@\n-x\n+y\n+z\n keep\n-x\n+y\n+z\n"]] });
    expect((await run("Write", { file_path: path, content: "new\n" }, () => writeFileSync(path, "new\n"))).edits).toEqual([{ path: "a.ts", added: 1, removed: 5 }]);
    const fresh = join(dir, "b.ts");
    expect((await run("Write", { file_path: fresh, content: "1\n2\n" }, () => writeFileSync(fresh, "1\n2\n"))).edits).toEqual([{ path: "b.ts", added: 2, removed: 0, change: "added" }]);
    // Written as it was: no file changed.
    expect((await run("Write", { file_path: fresh, content: "1\n2\n" }, () => {})).edits).toEqual([]);
    // A path in the session's folder, as a tool takes it.
    expect((await run("Edit", { file_path: "b.ts", old_string: "1", new_string: "0" }, () => writeFileSync(fresh, "0\n2\n"))).edits).toEqual([{ path: "b.ts", added: 1, removed: 1 }]);
  });

  test("a call that ran on another environment: an Edit by its own two texts, a Write's file with no numbers", async () => {
    const there = "/home/Studio/away/a.ts";
    const away = await run("Edit", { file_path: there, old_string: "a\nb", new_string: "a\nc\nd" }, () => {});
    expect([away.edits, away.lines]).toEqual([[{ path: there, added: 2, removed: 1 }], [[there, there, "@@ @@\n a\n-b\n\\ No newline at end of file\n+c\n+d\n\\ No newline at end of file\n"]]]);
    expect((await run("Edit", { file_path: there, old_string: "a", new_string: "b", replace_all: true }, () => {})).edits).toEqual([{ path: there }]);
    expect((await run("Write", { file_path: there, content: "a\n" }, () => {})).edits).toEqual([{ path: there }]);
  });
});

const spec = (): AgentStartSpec => ({
  sessionId: "s_agent", root: "/p", fence: new FakeFence({ home: "/Users/me", mossHome: "/Users/me/.moss" }).policy(),
  bridge: { name: "moss-bridge", command: "/opt/moss/moss-core", args: ["bridge"], env: { MOSS_BRIDGE_TOKEN: "placeholder" }, tools: ["SendMessage", "Glossary"] },
});
let agents = 0;
/** What the last run's driver handed on to be kept beside the record. */
let kept: { [key: string]: unknown }[] = [];
/** The frames through MOSS's ACP client, its driver and the log, as a client reads them. */
async function told(updates: Record<string, unknown>[], keepsLines?: (file: string) => boolean) {
  const folder = join(root, `agent-${++agents}`);
  // The suite's agent runs in a folder of its own: its frames name files there.
  const script: FakeAcpStep[] = [{ raw: JSON.parse(JSON.stringify(updates).replaceAll('"/p/', `"${folder}/work/`)) as Record<string, unknown>[] }];
  const h = acpHarness(folder, { id: "fake", clock: new FakeClock(), quirks: WELL_BEHAVED_QUIRKS, script: [script] as never });
  const recorded: { type: string; [k: string]: unknown }[] = [];
  const driver = new AgentDriver({ start: () => h.start(spec()), promptOf: async () => ({ text: "go" }), coalesceMs: 5, threadId: "s_agent", ...(keepsLines === undefined ? {} : { keepsLines }) });
  const ctl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: { type: string }) => recorded.push(e as never) } as unknown as TurnControl;
  await driver.turn({ from: "user", text: "go", device: "d", sentAt: 1, clientMessageId: "m1" } as never, ctl);
  await driver.stop();
  const records = JSON.parse(JSON.stringify(recorded.map((event, seq) => ({ type: "driver", seq, sessionId: "s_agent", ts: 1, event })))) as SessionRecord[];
  kept = recorded.filter((e) => e.type === EDIT_LINES_EVENT).map((e) => ({ ...e }));
  return projectRecords(records.filter((r) => (r as { event?: { type: string } }).event?.type !== EDIT_LINES_EVENT), { kind: "coding" }).filter((e) => e.type === "tool_result" || e.type === "assistant_message");
}
const say = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const started = (content: unknown[], title = "Write a.ts") => ({ sessionUpdate: "tool_call", toolCallId: "t1", title, kind: "edit", status: "pending", content, locations: [{ path: "/p/a.ts" }] });

describe("from the agent's frames to the conversation", () => {
  test("Claude Code: what its edit did replaces what was asked for, whether it comes before the call's end or after it", async () => {
    const asked = started([diff("/p/a.ts", null, "1\n2\n3\n")]);
    const did = { sessionUpdate: "tool_call_update", toolCallId: "t1", content: [diff("/p/a.ts", "1\n2", "1\n2\n3")], locations: [{ path: "/p/a.ts", line: 1 }] };
    const end = { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: "The file has been updated." };
    const before = await told([asked, did, end]);
    expect(before.map((e) => e["edits"])).toEqual([[{ path: "a.ts", added: 1, removed: 0 }]]);
    const after = await told([asked, end, say("Don"), did, say("e.")]);
    // Said again for its call, and never through the middle of a reply.
    expect(after.map((e) => [e.type, e["callId"] ?? e["text"], e["edits"]])).toEqual([
      ["tool_result", "t1", [{ path: "a.ts", added: 3, removed: 0, change: "added" }]],
      ["tool_result", "t1", [{ path: "a.ts", added: 1, removed: 0 }]],
      ["assistant_message", "Done.", undefined],
    ]);
    expect(after[1]).toMatchObject({ isError: false, output: "The file has been updated." });
    for (const e of [...before, ...after]) expect(SessionEvent.safeParse({ ...e, threadId: "s_agent" }).success).toBe(true);
  });

  test("Codex: the diffs come with the call's start and count once it ended well; a failed one changed nothing", async () => {
    const start = started([diff("/p/a.ts", "a\n", "b\n", "update")], "Editing files");
    expect((await told([start, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }])).map((e) => e["edits"])).toEqual([[{ path: "a.ts", added: 1, removed: 1 }]]);
    const failed = await told([start, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" }]);
    expect(failed.map((e) => [e["isError"], e["edits"]])).toEqual([[true, undefined]]);
  });

  test("the lines go to the host after the numbers, again once they are known better; none of a file the session may not read", async () => {
    const asked = started([diff("/p/a.ts", "2", "3"), diff("/p/closed.ts", "k", "l")]);
    const end = { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" };
    const did = { sessionUpdate: "tool_call_update", toolCallId: "t1", content: [diff("/p/a.ts", "1\n2\n", "1\n3\n")], locations: [{ path: "/p/a.ts", line: 7 }] };
    const files: string[] = [];
    const heard = await told([asked, end, did], (file) => { files.push(file); return !file.endsWith("closed.ts"); });
    expect(files.every((f) => f.startsWith("/"))).toBe(true);
    expect(kept.map(({ call, n, path, patch }) => [call, n, path, patch])).toEqual([
      ["t1", 0, "a.ts", "@@ @@\n-2\n\\ No newline at end of file\n+3\n\\ No newline at end of file\n"], ["t1", 0, "a.ts", "@@ -7,2 +7,2 @@\n 1\n-2\n+3\n"],
    ]);
    expect(JSON.stringify(heard)).not.toContain("patch");
    await told([asked, end]);
    expect(kept).toEqual([]);
  });
});
