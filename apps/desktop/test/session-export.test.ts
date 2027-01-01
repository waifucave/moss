// A session as a file (src/main/ui/session-export.ts): the text it holds, its name, and where it is written.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportName, exportText, writeWhole } from "../src/main/ui/session-export";
import { PickTokens, routeCall, type TreeRoute } from "../src/main/ui/tree-calls";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const T = Date.UTC(2026, 0, 2, 3, 4);
const SESSION = { id: "agent_1", kind: "coding", title: "Fix the *login*", root: "home/Studio/code/app", branch: "fix", computer: "Studio", backend: "moss-code", startedAt: T };
const EVENTS = [
  { seq: 0, type: "user_message", ts: T, sentAt: T, text: "The login fails.\nSee [Image #1] [File #1]", images: [{ n: 1, path: "/private/x/images/image_1.png" }], files: [{ n: 1, path: "home/Studio/.moss-received/agent_1/log.txt" }] },
  { seq: 1, type: "turn_started", ts: T },
  { seq: 2, type: "assistant_message", ts: T, text: "I'll look." },
  { seq: 3, type: "tool_call", ts: T, callId: "c1", name: "Bash", displayTitle: "Run the tests", argsJson: "{\"command\":\"ARGS-TEXT\"}" },
  { seq: 4, type: "tool_result", ts: T, callId: "c1", output: "OUTPUT-TEXT", isError: true },
  { seq: 5, type: "tool_call", ts: T, callId: "c2", name: "Read", parentCallId: "c1", argsJson: "{}" },
  { seq: 6, type: "assistant_message", ts: T, text: "Fixed: `a < b`." },
  { seq: 7, type: "user_message", ts: T, sentAt: T, text: "Thanks" },
  { seq: 8, type: "message_delivery", ts: T, messages: [7], state: "not_delivered" },
  { seq: 10, type: "user_message", ts: T, sentAt: T, text: "TAKEN-BACK" },
  { seq: 11, type: "message_delivery", ts: T, messages: [10], state: "not_delivered", takenBack: true },
  { seq: 9, type: "note", ts: T, label: "Background command", text: "NOTE-TEXT" },
];

test("the messages, the answers and each step by its title, in order; what steps were given and printed, notes and paths left out", () => {
  const said = exportText(SESSION, EVENTS, "MOSS");
  expect(said).toBe(`# Fix the \\*login\\*

- Folder: app
- Branch: fix
- Environment: Studio
- Agent: MOSS
- Started: 2026-01-02 03:04 UTC

## You (2026-01-02 03:04 UTC)

The login fails.
See [Image #1] [File #1]

Attached: 1 picture, log.txt

## MOSS (2026-01-02 03:04 UTC)

I'll look.

- Run the tests (failed)
  - Read

Fixed: \`a < b\`.

## You (2026-01-02 03:04 UTC)

Thanks

This message wasn't delivered.
`);
  for (const left of ["ARGS-TEXT", "OUTPUT-TEXT", "NOTE-TEXT", "/private/", "home/"]) expect(said).not.toContain(left);
});

test("a file name every system takes", () => {
  expect(["a/b: c?", "", "..", "con", "x".repeat(200)].map(exportName)).toEqual(["a b c.md", "Session.md", "Session.md", "Session.md", `${"x".repeat(80)}.md`]);
});

test("on Windows a file that another program has open is waited for, and one that stays open keeps what it held", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-export-held-")), path = join(dir, "Notes.md"), waits = [1, 1, 1];
  const held = (times: number, code: string) => { let n = 0; return { tries: () => n, rename: async (from: string, to: string) => { if (n++ < times) throw Object.assign(new Error(code), { code }); await rename(from, to); } }; };
  try {
    writeFileSync(path, "before");
    const moment = held(2, "EPERM");
    await writeWhole(path, "after", { platform: "win32", waits, rename: moment.rename });
    expect([readFileSync(path, "utf8"), moment.tries()]).toEqual(["after", 3]);
    const long = held(99, "EBUSY");
    await expect(writeWhole(path, "later", { platform: "win32", waits, rename: long.rename })).rejects.toThrow("EBUSY");
    const elsewhere = held(99, "EPERM");
    await expect(writeWhole(path, "later", { platform: "linux", waits, rename: elsewhere.rename })).rejects.toThrow("EPERM");
    // A folder of that name is no file somebody has open.
    const folder = held(99, "EPERM");
    await expect(writeWhole(dir, "later", { platform: "win32", waits, rename: folder.rename })).rejects.toThrow("EPERM");
    expect(folder.tries()).toBe(1);
    expect([readFileSync(path, "utf8"), readdirSync(dir), long.tries(), elsewhere.tries()]).toEqual(["after", ["Notes.md"], 4, 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

describe("session.export", () => {
  const folder = () => { const d = mkdtempSync(join(tmpdir(), "moss-export-")); temps.push(d); return d; };
  function page(o: { path?: string; kind?: string; gesture?: boolean; count?: number; title?: string; fallback?: string }) {
    const events = Array.from({ length: o.count ?? 0 }, (_, seq) => ({ seq, type: "user_message", ts: T, text: `message ${seq}.` }));
    const asked: string[] = [];
    const named: string[] = [];
    const r = {
      caller: { windowId: 1, pluginId: "moss/sidebar", capabilities: new Set(["sessions.read"]) }, method: "session.export", params: { id: "agent_1" }, tokens: new PickTokens(),
      takeGesture: () => o.gesture !== false, layer: async () => "layer", log: () => {}, refuse: (why: string) => new Error(why),
      exportFallback: () => o.fallback ?? "Session",
      saveAs: async (_w: number, name: string) => { named.push(name); return o.path; },
      request: async (m: string, p: any) => {
        asked.push(m);
        if (m === "session.get") return { session: { ...SESSION, title: o.title ?? SESSION.title, kind: o.kind ?? "coding" } };
        if (m === "agent.backends") return { backends: [{ id: "moss-code", name: "MOSS" }] };
        const end = p.before ?? events.length;
        return { events: events.slice(Math.max(0, end - p.limit), end), hasMore: end - p.limit > 0 };
      },
    } as unknown as TreeRoute;
    return { go: () => routeCall(r), asked, named };
  }

  test("Save suggests a translated filename only for a session without a usable title", async () => {
    for (const [title, expected] of [["", "セッション.md"], ["con", "セッション.md"], ["Session", "Session.md"]] as const) {
      const p = page({ title, fallback: "セッション" });
      await p.go();
      expect(p.named).toEqual([expected]);
    }
  });

  test("writes the whole session where the person chose, in the place of what was there, and answers the name alone", async () => {
    const d = folder();
    writeFileSync(join(d, "mine.md"), "old");
    const p = page({ path: join(d, "mine.md"), count: 250 });
    expect(await p.go()).toEqual({ saved: "mine.md" });
    expect(p.named).toEqual(["Fix the login.md"]);
    const said = readFileSync(join(d, "mine.md"), "utf8");
    expect([...said.matchAll(/^message (\d+)\.$/gm)].map((m) => Number(m[1]))).toEqual(Array.from({ length: 250 }, (_, i) => i));
    expect(readdirSync(d)).toEqual(["mine.md"]);
  });

  test("cancelled, it reads and writes nothing; a place that isn't there says so; a bot's conversation and a call with no press are refused", async () => {
    const no = page({});
    expect(await no.go()).toEqual({ cancelled: true });
    expect(no.asked).not.toContain("session.history");
    await expect(page({ path: join(folder(), "gone", "x.md") }).go()).rejects.toThrow("The file couldn't be saved.");
    await expect(page({ path: "x", kind: "bot" }).go()).rejects.toThrow("only a coding session");
    await expect(page({ path: "x", gesture: false }).go()).rejects.toThrow("only right after the user's own");
  });
});
