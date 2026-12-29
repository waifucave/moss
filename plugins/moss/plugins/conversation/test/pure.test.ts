import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterContentChange, distanceFromBottom, FOLLOW_THRESHOLD_PX, isAtBottom } from "../client/follow";
import { basename, clip, dayKey, dayLabel, firstLine, formatAgo, formatDuration, formatTime, hostOf, minutesUntil } from "../client/format";
import { safeLink, targetOf, wordsShowTarget } from "../client/links";
import { toolFacts } from "../client/project";
import { buildTimeline, streamingText } from "../client/timeline";
import { formOf, goingOn, runStatus, sharedComputer, splitPluginTool, stretches, shortenPaths, toolFragment, toolSentence } from "../client/tool-phrases";
import type { ConversationItem, ToolCall } from "../client/types";
import { at, bot, FORMAT, NOW, note, thinking, tool, user } from "../gallery/fixtures";

const call = (name: string, extra: Partial<ToolCall> = {}): ToolCall => ({ callId: `${name}-${Math.random()}`, name, status: "succeeded", ...extra });

describe("a tool named with a long path", () => {
  const name = "Read /private/var/folders/q2/p1t6rgxj5fj32g1dc7dmd49r0000gn/T/clv-ui/user/work/web-app/src/auth/session.ts";
  test("the summary line keeps the last two parts of the path; the full text stays available", () => {
    expect(toolSentence([call(name)])).toBe("Used Read …/auth/session.ts");
    expect(toolSentence([call(name)], true)).toBe(`Used ${name}`);
    expect(toolFragment(name, 1, "doing")).toBe("using Read …/auth/session.ts");
  });
  test("a path of two parts, a name with none and the known tools read as before", () => {
    expect(shortenPaths("Read /a/b")).toBe("Read /a/b");
    expect(shortenPaths("Run origin/main")).toBe("Run origin/main");
    expect(shortenPaths("Read C:\\Users\\me\\work\\app\\main.ts")).toBe("Read …/app/main.ts");
    expect(toolSentence([call("Read")])).toBe("Read a file");
  });
  test("only an absolute file path is shortened: a URL and a relative path stay as they are", () => {
    expect(shortenPaths("Fetch https://example.com/a/b/c/d.html")).toBe("Fetch https://example.com/a/b/c/d.html");
    expect(shortenPaths("Fetch https://example.com/a/b")).toBe("Fetch https://example.com/a/b");
    expect(shortenPaths("Read src/a/b/c.ts")).toBe("Read src/a/b/c.ts");
    expect(shortenPaths("Read ./a/b/c/d.ts")).toBe("Read ./a/b/c/d.ts");
    expect(shortenPaths("Read ../a/b/c/d.ts")).toBe("Read ../a/b/c/d.ts");
    expect(shortenPaths("Read ~/a/b/c/d.ts")).toBe("Read ~/a/b/c/d.ts");
    expect(shortenPaths("Read /one/two/three/four.ts")).toBe("Read …/three/four.ts");
    expect(shortenPaths("Diff /one/two/three/a.ts src/x/y/z.ts")).toBe("Diff …/three/a.ts src/x/y/z.ts");
  });
});

describe("format", () => {
  test("times and days read in the pinned zone", () => {
    expect(formatTime(at(0, 9, 5), FORMAT)).toBe("9:05 AM");
    expect(dayKey(at(0, 23, 59), FORMAT)).toBe("2026-11-05");
    expect(dayKey(at(1, 0, 0), FORMAT)).toBe("2026-11-06");
  });

  test("day labels say today, yesterday, then the date, with the year only when it differs", () => {
    expect(dayLabel(at(0, 8, 0), NOW, FORMAT)).toBe("Today");
    expect(dayLabel(at(-1, 8, 0), NOW, FORMAT)).toBe("Yesterday");
    expect(dayLabel(at(-2, 8, 0), NOW, FORMAT)).toBe("Tuesday, November 3");
    expect(dayLabel(Date.UTC(2025, 11, 31, 12), NOW, FORMAT)).toBe("Wednesday, December 31, 2025");
  });

  test("durations", () => {
    const m = 60_000;
    expect([0, 59_999, m, 59 * m, 60 * m, 23 * 60 * m, 24 * 60 * m, 72 * 60 * m].map(formatAgo)).toEqual(["Just now", "Just now", "1 min", "59 min", "1 h", "23 h", "1 day", "3 days"]);
    expect(formatDuration(200)).toBe("1s");
    expect(formatDuration(4_200)).toBe("4s");
    expect(formatDuration(12 * 60_000)).toBe("12 min");
    expect(formatDuration(60 * 60_000)).toBe("1 h");
    expect(formatDuration(65 * 60_000)).toBe("1 h 5 min");
  });

  test("minutes until a deadline round up and never go below zero", () => {
    expect(minutesUntil(NOW + 9 * 60_000 + 1, NOW)).toBe(10);
    expect(minutesUntil(NOW + 60_000, NOW)).toBe(1);
    expect(minutesUntil(NOW - 60_000, NOW)).toBe(0);
  });

  test("paths, hosts, clipping, first lines", () => {
    expect(basename("home/Studio/projects/a.ts")).toBe("a.ts");
    expect(basename("C:\\Users\\me\\b.txt")).toBe("b.txt");
    expect(basename("home/Studio/")).toBe("Studio");
    expect(hostOf("https://www.electronjs.org/docs")).toBe("www.electronjs.org");
    expect(hostOf("not a url")).toBe("not a url");
    expect(clip("abcdef", 4)).toBe("abcd");
    expect(clip("abc🌿def", 4)).toBe("abc");
    expect(clip("abc…", 4)).toBe("abc…");
    expect(clip("abc", 4)).toBe("abc");
    expect(firstLine("\n\n  error: boom \nmore")).toBe("error: boom");
  });
});

describe("tool phrases", () => {
  test("core tools, shipped tools, plugin tools and unknown names", () => {
    expect(toolFragment("mcp__SendMessage", 1)).toBe("messaged an agent");
    expect(["mcp__SendMessage", "mcp__moss_0123456789abcdef__SendMessage", "Tool: moss/SendMessage", "mcp__mcp-chat__SendMessage"].map((n) => toolFacts(n, "{}").tool)).toEqual(["SendMessage", "SendMessage", "SendMessage", undefined]);
    expect(["Suggest", "McpResources", "NotifyPerson", "ListSessions"].map((t) => toolFragment(`mcp__${t}`, 1))).toEqual(["looked for a connector", "looked through a connector", "sent you a notification", "checked running sessions"]);
    expect(toolFragment("Bash", 1)).toBe("ran a command");
    expect(toolFragment("Bash", 3)).toBe("ran 3 commands");
    expect(toolFragment("Read", 2)).toBe("read 2 files");
    expect(toolFragment("Glob", 1)).toBe("looked for files");
    expect(toolFragment("Grep", 4)).toBe("searched files 4 times");
    expect(toolFragment("mcp__moss__WebSearch", 2)).toBe("searched the web 2 times");
    expect(toolFragment("mcp__blender__Render", 1)).toBe("used Blender's Render");
    expect(toolFragment("mcp__mcp-figma__Export", 2)).toBe("used Figma's Export 2 times");
    expect(toolFragment("mcp__alpha__set_scene", 1)).toBe("used Alpha's set scene");
    expect(toolFragment("Mystery", 1)).toBe("used Mystery");
  });

  test("computer use reads as what it does: the agent's own words where it gives them, else what its script works with", () => {
    const js = (args: Record<string, unknown>, name = "mcp__opensky__js") => call(name, toolFacts(name, JSON.stringify(args)));
    expect(toolSentence([js({ code: "await cua.getApp('Notes')", title: "find the shopping list" })])).toBe("Find the shopping list");
    expect(toolSentence([js({ code: "const b = await cua.getBrowser('chrome')" })])).toBe("Used your browser");
    expect(toolSentence([js({ code: "await app.click(4)" }), js({ code: "await app.type('x')" }), js({}, "opensky__js_reset")])).toBe("Used the computer 2 times, cleared its computer use");
    // Another connector's title is what it works on, not what the step does.
    expect(toolSentence([call("mcp__linear__create_issue", toolFacts("mcp__linear__create_issue", '{"title":"Fix the login"}'))])).toBe("Used Linear's create issue");
  });

  test("a coding agent's own tools read as what they did, by the word the call gives", () => {
    const own = (tool: string, args: object, more = {}) => call(`mcp__${tool}`, { ...toolFacts(`mcp__${tool}`, JSON.stringify(args)), ...more });
    expect(toolSentence([own("Settings", { do: "search", query: "level" }), own("Settings", { do: "set", id: "x", value: true })])).toBe("Looked up a setting, changed a setting");
    expect(toolSentence([own("Sessions", { do: "archive" }), own("Sessions", { do: "archive" }), own("Sessions", { do: "unarchive" })])).toBe("Archived 2 sessions, brought back a session");
    expect(toolSentence([own("Workspace", { do: "awake" }), own("Workspace", { do: "remove_worktrees" }, { status: "running" })])).toBe("Kept this environment awake, cleaning up worktrees");
    expect(toolSentence([own("Panel", { do: "show", what: "changes", title: "x" })])).toBe("Put something beside the conversation");
    expect(toolSentence([own("Workspace", { do: "else" })])).toBe("Used Workspace");
  });

  test("a run reads as one sentence, each kind of call counted once", () => {
    const calls = [call("Read"), call("Read"), call("Glob"), call("Bash"), call("Bash"), call("Bash"), call("Read")];
    expect(stretches(calls).map((s) => [s.name, s.calls.length])).toEqual([
      ["Read", 3], ["Glob", 1], ["Bash", 3],
    ]);
    expect(toolSentence(calls)).toBe("Read 3 files, looked for files, ran 3 commands");
  });

  test("a call still going reads in the present, one whose card waits too; done ones stay past", () => {
    expect(formOf("running")).toBe("doing");
    expect(formOf("waiting")).toBe("doing");
    expect(formOf("failed")).toBe("done");
    expect(toolFragment("Bash", 1, "doing")).toBe("running a command");
    expect(toolFragment("Edit", 2, "doing")).toBe("making 2 edits");
    expect(toolFragment("mcp__moss__WebSearch", 1, "doing")).toBe("searching the web");
    expect(toolFragment("mcp__blender__Render", 1, "doing")).toBe("using Blender's Render");
    expect(toolSentence([call("Bash"), call("Bash"), call("Bash", { status: "running" })])).toBe("Ran 2 commands, running a command");
    expect(toolSentence([call("Bash", { status: "waiting" })])).toBe("Running a command");
    expect(toolSentence([call("Bash", { status: "waiting", about: "create an empty test file in your home folder" })])).toBe("Creating an empty test file in your home folder");
    expect(["Run the tests", "Commit it", "edit the page", "See what is there", "Get the log", "Rebuild it", "Nothing new"].map(goingOn)).toEqual(["running the tests", "committing it", "editing the page", "seeing what is there", "getting the log", "rebuilding it", "Nothing new"]);
    expect(toolSentence([call("Edit"), call("Bash", { status: "interrupted" })])).toBe("Made an edit, ran a command (1 stopped)");
    expect(toolSentence([call("Bash"), call("Bash", { status: "interrupted" }), call("Bash")])).toBe("Ran 3 commands (1 stopped)");
    expect(toolSentence([call("Agent", { status: "running" }), call("Agent", { status: "running" })])).toBe("Running 2 agents");
  });

  test("agents sent off together stay one row as they begin to work, and it says how many are back", () => {
    const one = call("Agent"), two = call("Agent", { children: [call("Read")] });
    const rows = (...calls: ToolCall[]) => buildTimeline(calls.map((c, i) => tool(at(0, 9, i), c)), NOW, FORMAT).flatMap((u) => (u.type === "tools" ? [u.calls.length] : []));
    expect([rows(one, one), rows(one, two), rows(two, two), rows(two, call("Read"))]).toEqual([[2], [2], [2], [2]]);
    // A script's own steps stand in its row's place: it has one alone.
    expect(rows(call("exec", { children: [call("Read")] }), call("Read"))).toEqual([1, 1]);
    const works = (...calls: ToolCall[]) => toolSentence([one, two], false, new Set(calls.map((c) => c.callId)));
    expect([works(one, two), works(two), works()]).toEqual(["Running 2 agents", "Running 2 agents (1 finished)", "Started 2 agents"]);
    expect(toolSentence([call("EnterPlanMode"), call("Read"), call("ExitPlanMode", { status: "running" })])).toBe("Started to plan, read a file, writing a plan");
  });

  test("a task of many agents is one row that says how many there are, are back and what they used; other calls stand beside it", () => {
    const many = call("Workflow"), at = (running: number, finished: number, tokens?: number) => ({ call: many.callId, running, finished, ...(tokens === undefined ? {} : { tokens }) });
    const says = (m?: ReturnType<typeof at>, ...more: ToolCall[]) => toolSentence([...more, many], false, new Set(m === undefined ? [] : [m.call]), m);
    expect([says(at(1, 0)), says(at(12, 0, 900)), says(at(8, 4, 412_000)), says()]).toEqual(["Running an agent", "Running 12 agents · 900 tokens", "Running 12 agents (4 finished) · 412k tokens", "Sent off many agents"]);
    expect(says(at(3, 0), call("Read"))).toBe("Read a file, running 3 agents");
  });

  test("a run's status: still going outranks failed outranks interrupted", () => {
    expect(runStatus([call("Bash"), call("Bash", { status: "failed" }), call("Bash", { status: "running" })])).toBe("running");
    expect(runStatus([call("Bash", { status: "running" }), call("Bash", { status: "waiting" })])).toBe("waiting");
    expect(runStatus([call("Bash", { status: "interrupted" }), call("Bash", { status: "failed" })])).toBe("failed");
    expect(runStatus([call("Bash", { status: "interrupted" }), call("Bash")])).toBe("interrupted");
    expect(runStatus([call("Bash")])).toBe("succeeded");
  });

  test("a shared environment only when every call names the same one", () => {
    expect(sharedComputer([call("Bash", { computer: "Studio" }), call("Read", { computer: "Studio" })])).toBe("Studio");
    expect(sharedComputer([call("Bash", { computer: "Studio" }), call("Read", { computer: "Laptop" })])).toBeUndefined();
    expect(sharedComputer([call("Bash"), call("Read")])).toBeUndefined();
    expect(splitPluginTool("Bash")).toBeNull();
  });
});

describe("timeline", () => {
  test("consecutive tool calls fold into one run; anything else breaks it", () => {
    const items: ConversationItem[] = [
      user(at(0, 9, 0), "go"),
      tool(at(0, 9, 0), { name: "Bash" }),
      tool(at(0, 9, 0), { name: "Read" }),
      thinking(at(0, 9, 1)),
      tool(at(0, 9, 1), { name: "Bash" }),
      bot(at(0, 9, 2), "done"),
    ];
    const units = buildTimeline(items, NOW, FORMAT);
    expect(units.map((u) => (u.type === "tools" ? `tools×${u.calls.length}` : u.type === "message" ? u.item.kind : u.type))).toEqual([
      "day", "user", "tools×2", "thinking", "tools×1", "bot",
    ]);
  });

  test("a day divider opens each new day", () => {
    const units = buildTimeline([user(at(-1, 22, 0), "late"), user(at(0, 7, 0), "early"), user(at(0, 8, 0), "again")], NOW, FORMAT);
    expect(units.filter((u) => u.type === "day").map((u) => (u.type === "day" ? u.label : ""))).toEqual(["Yesterday", "Today"]);
  });

  test("only the bot's last word in a stretch of work is final", () => {
    const items: ConversationItem[] = [
      user(at(0, 9, 0), "go"),
      bot(at(0, 9, 0), "first I'll look"),
      tool(at(0, 9, 0), { name: "Bash" }),
      bot(at(0, 9, 1), "a step"),
      bot(at(0, 9, 1), "the answer"),
      note(at(0, 9, 2), "Compacted", { variant: "divider" }),
      user(at(0, 9, 3), "again"),
      bot(at(0, 9, 3), "streaming…", { streaming: true }),
    ];
    const finals = buildTimeline(items, NOW, FORMAT)
      .filter((u) => u.type === "message" && u.item.kind === "bot")
      .map((u) => (u.type === "message" ? [u.item.kind === "bot" ? u.item.text : "", u.final === true] : []));
    expect(finals).toEqual([
      ["first I'll look", false],
      ["a step", false],
      ["the answer", true],
      ["streaming…", false],
    ]);
  });

  test("the streaming text is the last streaming bot message's", () => {
    expect(streamingText([bot(at(0, 1, 0), "a"), bot(at(0, 1, 1), "abc", { streaming: true })])).toBe("abc");
    expect(streamingText([bot(at(0, 1, 0), "a")])).toBeUndefined();
  });
});

describe("following the bottom", () => {
  test("near the bottom counts as at the bottom", () => {
    expect(distanceFromBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 })).toBe(600);
    expect(isAtBottom({ scrollTop: 600 - FOLLOW_THRESHOLD_PX, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    expect(isAtBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
  });

  test("a follower is scrolled down; a reader who scrolled up is offered the way back", () => {
    const up = { scrollTop: 0, scrollHeight: 1000, clientHeight: 400 };
    expect(afterContentChange(true, up)).toEqual({ scrollToBottom: true, showJump: false });
    expect(afterContentChange(false, up)).toEqual({ scrollToBottom: false, showJump: true });
    for (const [up, showJump] of [[60, false], [99, false], [100, true]] as const) expect(afterContentChange(false, { scrollTop: 600 - up, scrollHeight: 1000, clientHeight: 400 }).showJump).toBe(showJump);
    expect(afterContentChange(false, { scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toEqual({ scrollToBottom: false, showJump: false });
  });
});

describe("summary lines and days (review items 10 and the run summary)", () => {
  test("past three kinds, the rest count as calls: \"…, and N more\"", () => {
    const calls = [call("Bash"), call("Edit"), call("Edit"), call("Read"), call("Grep"), call("Bash")];
    expect(toolSentence(calls)).toBe("Ran 2 commands, made 2 edits, and 2 more");
    expect(toolSentence([call("Bash"), call("Edit"), call("Read")])).toBe("Ran a command, made an edit, read a file");
    expect(toolSentence([call("Bash"), call("Edit"), call("Read"), call("Bash")])).toBe("Ran 2 commands, made an edit, read a file");
    expect(toolSentence([call("Bash")])).toBe("Ran a command");
  });

  test("an interrupted call is told as stopped", () => {
    expect(formOf("interrupted")).toBe("stopped");
    expect(toolSentence([call("Bash", { status: "interrupted" })])).toBe("Ran a command (1 stopped)");
  });

  test("days only move forward: a late arrival from yesterday stays under today, and no day shows twice", () => {
    const items: ConversationItem[] = [
      user(at(-1, 23, 58), "Before midnight"),
      bot(at(0, 0, 1), "After midnight"),
      user(at(-1, 23, 59), "Late, from yesterday", { late: true }),
      bot(at(0, 0, 2), "Still today"),
    ];
    const units = buildTimeline(items, NOW, FORMAT);
    const days = units.filter((u) => u.type === "day");
    expect(days.map((d) => d.label)).toEqual(["Yesterday", "Today"]);
    const keys = units.map((u) => u.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});


describe("a streaming reply's settled part", () => {
  test("ends at its last blank line, never inside an open code fence", async () => {
    const { settledLength } = await import("../client/Markdown");
    expect(settledLength("one paragraph still coming")).toBe(0);
    const two = "First paragraph.\n\nSecond, still com";
    expect(two.slice(0, settledLength(two))).toBe("First paragraph.\n\n");
    // A blank line inside a fence that hasn't closed: the settled part stops before the fence.
    const fenced = "Intro.\n\n```ts\nconst a = 1;\n\nconst b";
    expect(fenced.slice(0, settledLength(fenced))).toBe("Intro.\n\n");
    // Closed, the fence is settled with the rest.
    const closed = "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter it";
    expect(closed.slice(0, settledLength(closed))).toBe("Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n");
  });
});

describe("a long transcript's keeping of unchanged units", () => {
  test("a unit with the same data keeps its object; a changed one is the new one", async () => {
    const { keepUnchanged, sameData } = await import("../client/timeline");
    const items = [user(at(0, 1, 0), "one"), bot(at(0, 1, 1), "two")];
    const kept = keepUnchanged(new Map(), buildTimeline(items, NOW, FORMAT));
    // Projected again: new objects, the first with the same data, the second with a word more.
    const next = [structuredClone(items[0]!), { ...structuredClone(items[1]!), text: "two!" }] as ConversationItem[];
    const again = keepUnchanged(kept.byKey, buildTimeline(next, NOW, FORMAT));
    expect(again.units[1]).toBe(kept.units[1]!);
    expect(again.units[2]).not.toBe(kept.units[2]!);
    expect(sameData({ a: [1, { b: "x" }] }, { a: [1, { b: "x" }] })).toBe(true);
    expect(sameData({ a: [1, { b: "x" }] }, { a: [1, { b: "y" }] })).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });
});

describe("the day of each message, read on every draw", () => {
  test("reuses its date formatter instead of making one per message (the timeline drew in 4 ms at 135 messages)", () => {
    const Original = Intl.DateTimeFormat;
    let made = 0;
    const Counting = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      made++;
      return new Original(...args);
    } as unknown as typeof Intl.DateTimeFormat;
    Counting.supportedLocalesOf = Original.supportedLocalesOf;
    (Intl as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = Counting;
    try {
      const fmt = { locale: "en-GB", timeZone: "Europe/Lisbon" };
      for (let i = 0; i < 200; i++) dayKey(1_793_840_400_000 + i * 60_000, fmt);
      expect(made).toBeLessThanOrEqual(1);
    } finally {
      (Intl as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = Original;
    }
  });
});

describe("link-cases.json, the one link table every surface keeps", () => {
  type Row = { href: string; words: string; opens: boolean; target: string | null; showsTarget: boolean; phonesStricter?: true };
  const rows: Row[] = JSON.parse(readFileSync(join(import.meta.dir, "../link-cases.json"), "utf8"));
  test("every row is what safeLink, targetOf and wordsShowTarget say (the phones read the same file; a phonesStricter row may be refused there)", () => {
    expect(rows.length).toBeGreaterThan(50);
    for (const row of rows) {
      const url = safeLink(row.href);
      expect([row.href, url !== undefined]).toEqual([row.href, row.opens]);
      expect([row.href, url === undefined ? null : (targetOf(url) ?? null)]).toEqual([row.href, row.target]);
      expect([row.href, row.words, url !== undefined && targetOf(url) !== undefined && wordsShowTarget(row.words, url)]).toEqual([row.href, row.words, row.showsTarget]);
      if (row.phonesStricter) expect([row.href, row.opens]).toEqual([row.href, true]);
    }
  });
});
