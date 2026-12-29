// Reply files (2026-12): a reply's Markdown pictures and the `send_file` tool become entries checked as that
// session; a phone fetches only files an entry lists. Ordinary rows, fake seams at the tree and the preview.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { logFlushForTests, SessionLogFile } from "../event-log";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantMessageEvent, type ReplyFile } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { SessionRecord } from "../../contracts/session-host";
import { DurableSessionHost } from "../durable-host";
import { capEvent, phoneViewOf } from "../history";
import { fetchReplyChunk, listedFile, openReplyFile, type ReplyFileDoorDeps } from "../reply-file-door";
import { replyFilesOf, type ReplyFilesDeps } from "../reply-files";
import { sendFileTool } from "../send-file-tool";
import { projectRecords } from "../wire";

const homes: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  homes.push(d);
  return d;
}
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

/** Fake seams: `/ok/…` exists (size 100), `/refused/…` is ruled out, anything else is missing. */
function fakeDeps(over: Partial<ReplyFilesDeps> = {}): ReplyFilesDeps & { previews: string[] } {
  const previews: string[] = [];
  return {
    previews,
    locateTree: () => undefined,
    treePathOf: (p) => `home/Studio${p}`,
    refusal: (p) => (p.includes("refused") ? "that file is one the person's read rules keep this session from reading" : undefined),
    statLocal: async (p) => (p.startsWith("/ok/") ? { size: 100 } : p.startsWith("/big/") ? { size: 70 * 1024 * 1024 } : "missing"),
    preview: async (p) => {
      previews.push(p);
      return "QUJD";
    },
    ...over,
  };
}

describe("the scan: a reply's Markdown pictures", () => {
  test("a picture path yields one entry with a preview within the caps", async () => {
    const deps = fakeDeps();
    const entries = await replyFilesOf("look ![cat](/ok/cat.png) here", deps);
    expect(entries).toHaveLength(1);
    expect(entries![0]).toMatchObject({ n: 1, name: "cat.png", kind: "picture", state: "ok", size: 100, preview: "QUJD" });
    expect(deps.previews).toEqual(["/ok/cat.png"]);
  });

  test("nine pictures yield eight previews", async () => {
    const deps = fakeDeps();
    const text = Array.from({ length: 9 }, (_, i) => `![p${i}](/ok/p${i}.png)`).join(" ");
    const entries = await replyFilesOf(text, deps);
    expect(entries).toHaveLength(9);
    expect(entries!.filter((e) => e.preview !== undefined)).toHaveLength(8);
    expect(deps.previews).toHaveLength(8);
  });

  test("a refused path yields no entry and no preview, and the text is unchanged", async () => {
    const deps = fakeDeps();
    const text = "![taxes](/refused/taxes.png) and ![ok](/ok/a.png)";
    const entries = await replyFilesOf(text, deps);
    expect(entries?.map((e) => e.name)).toEqual(["a.png"]);
    expect(deps.previews).toEqual(["/ok/a.png"]);
    expect(text).toContain("/refused/taxes.png");
  });

  test("a missing file yields no entry", async () => {
    const deps = fakeDeps();
    expect(await replyFilesOf("![gone](/nope.png)", deps)).toBeUndefined();
    expect(deps.previews).toEqual([]);
  });

  test("a path inside a code block is not an attachment", async () => {
    const deps = fakeDeps();
    expect(await replyFilesOf("```\n![x](/ok/x.png)\n```", deps)).toBeUndefined();
    expect(await replyFilesOf("like `![x](/ok/x.png)` this", deps)).toBeUndefined();
  });

  test("a plain Markdown link to a file is left as text (no entry)", async () => {
    const deps = fakeDeps();
    expect(await replyFilesOf("[report](/ok/report.pdf)", deps)).toBeUndefined();
    // An image of a non-picture still lists, as a card.
    const entries = await replyFilesOf("![doc](/ok/report.pdf)", deps);
    expect(entries).toHaveLength(1);
    expect(entries![0]!.kind).toBe("file");
    expect(entries![0]!.preview).toBeUndefined();
  });

  test("an older reader ignores the new fields", () => {
    const before = AssistantMessageEvent.parse({ seq: 1, sessionId: "s", ts: 1, threadId: "main", type: "assistant_message", text: "hi" });
    expect(before.files).toBeUndefined();
    const after = AssistantMessageEvent.parse({
      seq: 1, sessionId: "s", ts: 1, threadId: "main", type: "assistant_message", text: "hi",
      files: [{ n: 1, written: "/ok/a.png", name: "a.png", kind: "picture", state: "ok" } satisfies ReplyFile],
    });
    expect(after.files).toHaveLength(1);
  });

  test("a file over the send cap is listed too_large (a desktop still opens it)", async () => {
    const deps = fakeDeps();
    const entries = await replyFilesOf("![big](/big/b.png)", deps);
    expect(entries).toHaveLength(1);
    expect(entries![0]).toMatchObject({ state: "too_large", kind: "picture" });
    expect(entries![0]!.preview).toBeUndefined();
  });
});

describe("send_file", () => {
  const depsFor = () => {
    const recorded: { entries: readonly ReplyFile[]; caption?: string }[] = [];
    const tool = sendFileTool({
      checks: fakeDeps(),
      record: (entries, caption) => {
        recorded.push({ entries, caption });
        return true;
      },
      resolve: async (given) => {
        if (given.includes("refused")) return { place: { path: given }, picture: given.endsWith(".png") };
        if (given.startsWith("/ok/")) return { place: { path: given }, picture: given.endsWith(".png") };
        return { place: { path: given }, picture: false };
      },
    });
    return { tool, recorded };
  };

  test("a picture and a text file yield two entries at the call, and the answer names both", async () => {
    const { tool, recorded } = depsFor();
    const r = await tool.run({ files: ["/ok/cat.png", "/ok/notes.txt"] });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("/ok/cat.png");
    expect(r.text).toContain("/ok/notes.txt");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.entries.map((e) => [e.n, e.name, e.kind])).toEqual([
      [1, "cat.png", "picture"],
      [2, "notes.txt", "file"],
    ]);
    expect(recorded[0]!.entries[0]!.preview).toBe("QUJD");
  });

  test("a refused path is answered as refused and yields no entry while the other file still goes", async () => {
    const { tool, recorded } = depsFor();
    const r = await tool.run({ files: ["/refused/secret.png", "/ok/notes.txt"] });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("/refused/secret.png");
    expect(r.text).toContain("Not shown");
    expect(recorded[0]!.entries.map((e) => e.name)).toEqual(["notes.txt"]);
  });

  test("an eleventh file is refused by the schema (and by the tool itself)", async () => {
    const { tool, recorded } = depsFor();
    const schema = tool.inputSchema as { properties: { files: { maxItems?: number } } };
    expect(schema.properties.files.maxItems).toBe(10);
    const r = await tool.run({ files: Array.from({ length: 11 }, (_, i) => `/ok/f${i}.txt`) });
    expect(r.isError).toBe(true);
    expect(recorded).toHaveLength(0);
  });

  test('display: "attach" on a picture yields a card and no inline picture', async () => {
    const { tool, recorded } = depsFor();
    const r = await tool.run({ files: ["/ok/cat.png"], display: "attach" });
    expect(r.isError).toBe(false);
    expect(recorded[0]!.entries).toHaveLength(1);
    expect(recorded[0]!.entries[0]).toMatchObject({ kind: "file" });
    expect(recorded[0]!.entries[0]!.preview).toBeUndefined();
  });
});

describe("the host records a reply's pictures before what follows it", () => {
  for (const fail of ["append", "flush", "behind a picture"] as const) {
    test(`a file the drive refused isn't reported as shown (${fail})`, async () => {
      const picture = Promise.withResolvers<string>();
      const host = new DurableSessionHost({ home: tempDir("moss-reply-write-"), clock: new FakeClock(), replyFiles: () => fakeDeps({ preview: () => picture.promise }) });
      const driver = new FakeSessionDriver();
      const id = "c_files";
      host.open({ id, kind: "coding", computer: "Studio" }, driver);
      await host.sendUser(id, { text: "show me", device: "desk", sentAt: 1, clientMessageId: "m1" });
      await flush();
      if (fail === "behind a picture") driver.emit({ type: "agent_text", text: "![cat](/ok/cat.png)" });
      const append = SessionLogFile.prototype.append;
      const full = spyOn(SessionLogFile.prototype, "append").mockImplementation(function (this: SessionLogFile, record, opts) {
        if (fail !== "flush" && record.type === "driver" && record.event.type === "reply_files") throw new Error("ENOSPC");
        append.call(this, record, opts);
      });
      if (fail === "flush") logFlushForTests(async () => { throw new Error("ENOSPC"); });
      try {
        const shown = host.recordReplyFiles(id, [{ n: 1, written: "/ok/a.txt", name: "a.txt", kind: "file", state: "ok" }]);
        picture.resolve("QUJD");
        expect(await shown).toBe(false);
        expect(host.history(id).some((r) => r.type === "driver" && r.event.type === "reply_files")).toBe(false);
      } finally {
        logFlushForTests();
        full.mockRestore();
        await host.close();
      }
    });
  }

  for (const how of ["stop", "release", "shutdown"] as const) test(`${how} while a picture is checked keeps the answer and what followed it before the turn end`, async () => {
    const picture = Promise.withResolvers<string>();
    const host = new DurableSessionHost({ home: tempDir("moss-reply-stop-"), clock: new FakeClock(), replyFiles: () => fakeDeps({ preview: () => picture.promise }) });
    const driver = new FakeSessionDriver(), id = "c_files";
    host.open({ id, kind: "coding", computer: "Studio" }, driver);
    await host.sendUser(id, { text: "show me", device: "desk", sentAt: 1, clientMessageId: "m1" });
    const text = "Here it is ![cat](/ok/cat.png)";
    driver.emit({ type: "agent_text", text });
    driver.emit({ type: "agent_text", text: "Done." });
    const stop = how === "shutdown" ? host.endTurnsForStop() : how === "release" ? host.release(id) : host.stop(id);
    await flush();
    expect(host.history(id).filter((r) => r.type === "driver")).toMatchObject([{ event: { text } }, { event: { text: "Done." } }]);
    picture.resolve("QUJD");
    await stop;
    await flush();
    expect(host.history(id).flatMap((r) => r.type === "driver" ? [r.event.text] : r.type === "turn_ended" ? ["end"] : [])).toEqual([text, "Done.", "end"]);
    await host.close();
  });

  test("files ride the assistant_message in the log and on the wire, in order", async () => {
    const home = tempDir("moss-reply-host-");
    const clock = new FakeClock();
    const host = new DurableSessionHost({ home, clock, replyFiles: () => fakeDeps() });
    const driver = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, driver);
    await host.sendUser("b_alpha", { text: "show me", device: "phone0000000000000", sentAt: 1, clientMessageId: "m1" });
    await flush();
    driver.emit({ type: "assistant_message", threadId: "main", text: "![cat](/ok/cat.png)" });
    driver.emit({ type: "tool_call", callId: "c1", name: "Read", argsJson: "{}" });
    driver.end();
    await flush();
    const records = host.history("b_alpha");
    const said = records.find((r) => r.type === "driver" && r.event.type === "assistant_message") as Extract<SessionRecord, { type: "driver" }>;
    expect(said.event["files"]).toEqual([expect.objectContaining({ name: "cat.png", kind: "picture", preview: "QUJD" })]);
    const order = records.map((r) => (r.type === "driver" ? r.event.type : r.type));
    expect(order.indexOf("assistant_message")).toBeLessThan(order.indexOf("tool_call"));
    const wire = projectRecords(records, { kind: "bot" });
    const msg = wire.find((e) => e.type === "assistant_message");
    expect((msg as { files?: unknown }).files).toEqual([expect.objectContaining({ name: "cat.png" })]);
  });

  test("what the person attaches is given to the library: its id stands in the record; an id the client says is not taken", async () => {
    const given: string[] = [], ours = `file_${"a".repeat(32)}`, theirs = `file_${"b".repeat(32)}`;
    const host = new DurableSessionHost({ home: tempDir("moss-reply-host3-"), clock: new FakeClock(), replyFiles: () => fakeDeps({ attach: (path) => { given.push(path); return path.startsWith("/ok/") ? ours : undefined; } }) });
    host.open({ id: "s_1", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await host.sendUser("s_1", { text: "[File #1] [File #2]", files: [{ n: 1, path: "/ok/a.txt", file: theirs }, { n: 2, path: "/no/b.txt", file: theirs }], device: "d1", sentAt: 1, clientMessageId: "m1" });
    const said = host.history("s_1").find((r) => r.type === "input") as Extract<SessionRecord, { type: "input" }>;
    expect([given, (said.input as { files?: unknown }).files]).toEqual([["/ok/a.txt", "/no/b.txt"], [{ n: 1, path: "/ok/a.txt", file: ours }, { n: 2, path: "/no/b.txt" }]]);
  });

  test("recordReplyFiles lands at the call's place", async () => {
    const home = tempDir("moss-reply-host2-");
    const clock = new FakeClock();
    const host = new DurableSessionHost({ home, clock });
    const driver = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, driver);
    await host.sendUser("b_alpha", { text: "hi", device: "d1", sentAt: 1, clientMessageId: "m1" });
    await flush();
    driver.emit({ type: "tool_call", callId: "c1", name: "send_file", argsJson: "{}" });
    expect(await host.recordReplyFiles("b_alpha", [{ n: 1, written: "/ok/a.txt", name: "a.txt", kind: "file", state: "ok" }], "a note")).toBe(true);
    driver.emit({ type: "tool_result", callId: "c1", output: "Shown", isError: false });
    driver.end();
    await flush();
    const wire = projectRecords(host.history("b_alpha"), { kind: "bot" });
    const at = wire.findIndex((e) => e.type === "reply_files");
    expect(at).toBeGreaterThan(-1);
    expect(wire[at]).toMatchObject({ type: "reply_files", caption: "a note" });
    expect((wire[at] as { files?: unknown }).files).toEqual([expect.objectContaining({ name: "a.txt" })]);
    expect(wire[at - 1]!.type).toBe("tool_call");
    expect(wire[at + 1]!.type).toBe("tool_result");
  });
});

describe("the phone's view and caps", () => {
  const ev = (files: ReplyFile[]) => AssistantMessageEvent.parse({ seq: 3, sessionId: "s", ts: 1, threadId: "main", type: "assistant_message", text: "hi", files });

  test("the phone's view carries no written path and no tree path", () => {
    const view = phoneViewOf(ev([{ n: 1, written: "/Users/me/secret/cat.png", treePath: "home/Studio/Users/me/secret/cat.png", name: "cat.png", kind: "picture", state: "ok", size: 9, preview: "QUJD", title: "Mochi", caption: "On the warm step" }]));
    expect(JSON.stringify(view)).not.toContain("/Users/me");
    expect((view as { files: ReplyFile[] }).files[0]).toMatchObject({ n: 1, name: "cat.png", preview: "QUJD", title: "Mochi", caption: "On the warm step" });
    expect((view as { files: ReplyFile[] }).files[0]!.written).toBeUndefined();
  });

  test("the words said with a file reach a phone whole, in a page and as it happens", () => {
    const e = ev([{ n: 1, written: "/ok/a.png", name: "a.png", kind: "picture", state: "ok", preview: "A".repeat(80_000), title: "t".repeat(200), caption: "c".repeat(500) }]);
    expect((capEvent(phoneViewOf(e)) as { files: ReplyFile[] }).files[0]).toMatchObject({ title: "t".repeat(200), caption: "c".repeat(500), preview: "A".repeat(80_000) });
  });

  test("a preview is kept whole or left out, never cut in half", () => {
    const big = "A".repeat(87_000);
    const one = capEvent(ev([{ n: 1, written: "/ok/a.png", name: "a.png", kind: "picture", state: "ok", preview: big }]));
    expect((one as { files: ReplyFile[] }).files[0]!.preview).toBe(big);
    const two = capEvent(ev([
      { n: 1, written: "/ok/a.png", name: "a.png", kind: "picture", state: "ok", preview: big },
      { n: 2, written: "/ok/b.png", name: "b.png", kind: "picture", state: "ok", preview: big },
    ]));
    const previews = (two as { files: ReplyFile[] }).files.map((f) => f.preview);
    expect(previews[0]).toBe(big);
    expect(previews[1]).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(two), "utf8")).toBeLessThanOrEqual(160 * 1024);
  });
});

describe("the reply-file door", () => {
  function door() {
    const dir = tempDir("moss-reply-door-");
    const cat = join(dir, "cat.png");
    writeFileSync(cat, Buffer.from("0123456789"));
    const entry: ReplyFile = { n: 1, written: cat, name: "cat.png", size: 10, kind: "picture", state: "ok" };
    const deps: ReplyFileDoorDeps = {
      history: () => [{ seq: 5, type: "driver", event: { type: "assistant_message", text: "x", files: [entry] } }] as never,
      mossHome: join(dir, "moss"), userHome: dir, computer: "Studio",
    };
    return { deps, cat, dir };
  }

  test("a phone may fetch a listed file, in chunks", async () => {
    const { deps } = door();
    expect(listedFile(deps, "s", 5, 1)?.name).toBe("cat.png");
    const first = await fetchReplyChunk(deps, "s", 5, 1, 0);
    expect(first).toMatchObject({ name: "cat.png", size: 10, done: true });
    expect(Buffer.from(first.dataBase64, "base64").toString()).toBe("0123456789");
  });

  test("a phone is refused a file no entry lists", async () => {
    const { deps } = door();
    await expect(fetchReplyChunk(deps, "s", 5, 2, 0)).rejects.toMatchObject({ code: "not_found" });
    await expect(fetchReplyChunk(deps, "s", 9, 1, 0)).rejects.toMatchObject({ code: "not_found" });
    await expect(openReplyFile(deps, "s", 5, 7, "open")).rejects.toMatchObject({ code: "not_found" });
  });

  test("stat answers for a gone file, and open refuses it in plain words", async () => {
    const { deps, cat } = door();
    rmSync(cat);
    expect(await openReplyFile(deps, "s", 5, 1, "stat")).toEqual({ name: "cat.png", exists: false });
    await expect(openReplyFile(deps, "s", 5, 1, "open")).rejects.toMatchObject({ code: "not_found" });
  });
});
