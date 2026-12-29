// Reading the message history, over a store made here with made-up messages: never the person's own.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mac = process.platform === "darwin";
const dir = mkdtempSync(join(tmpdir(), "moss-history-")), program = join(dir, "history"), db = join(dir, "chat.db");
const ask = (call: string, args: Record<string, unknown> = {}, file = db) => JSON.parse(spawnSync(program, [file, call, JSON.stringify(args)], { encoding: "utf8" }).stdout) as Record<string, any>;
/** A message's formatted copy as macOS keeps it, around its words. */
const formatted = (t: string): Buffer => {
  const w = Buffer.from(t, "utf8"), n = w.length < 0x81 ? Buffer.from([w.length]) : Buffer.from([0x81, w.length & 255, w.length >> 8]);
  return Buffer.concat([Buffer.from("\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01+", "latin1"), n, w, Buffer.from([0x86, 0x84])]);
};
const at = (iso: string) => BigInt(Math.round((Date.parse(iso) - Date.parse("2001-01-01T00:00:00Z")) / 1000)) * 1_000_000_000n;

beforeAll(() => {
  if (!mac) return;
  const sources = readdirSync(join(import.meta.dir, "../mac")).filter((f) => f.endsWith(".swift") && f !== "main.swift").map((f) => join(import.meta.dir, "../mac", f));
  const r = spawnSync("xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macosx26.0", "-o", program, ...sources, join(import.meta.dir, "history/main.swift")], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const d = new Database(db);
  d.run("CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT)");
  d.run("CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, display_name TEXT, service_name TEXT)");
  d.run("CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, handle_id INTEGER, date INTEGER, is_read INTEGER, associated_message_type INTEGER, cache_has_attachments INTEGER)");
  d.run("CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER)");
  d.run("CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER)");
  d.run("INSERT INTO handle VALUES (1, '+15550100001'), (2, 'sam@example.com')");
  d.run("INSERT INTO chat VALUES (1, 'any;-;+15550100001', '', 'iMessage'), (2, 'any;+;chat77', 'Boat trip', 'iMessage')");
  d.run("INSERT INTO chat_handle_join VALUES (1, 1), (2, 1), (2, 2)");
  const m = d.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  m.run(1, "Are we still on for Friday?", null, 0, 1, at("2026-12-20T10:00:00Z"), 1, 0, 0);
  m.run(2, null, formatted("Yes, at the harbour. Größe egal"), 1, 0, at("2026-12-20T10:05:00Z"), 1, 0, 0);
  m.run(3, "Loved “Yes, at the harbour”", null, 0, 1, at("2026-12-20T10:06:00Z"), 1, 2000, 0);
  m.run(4, "Bring the big rope", null, 0, 2, at("2026-12-21T09:00:00Z"), 0, 0, 1);
  m.run(5, null, formatted("x".repeat(300)), 0, 2, at("2026-12-21T09:01:00Z"), 0, 0, 0);
  for (const [c, i] of [[1, 1], [1, 2], [1, 3], [2, 4], [2, 5]]) d.run("INSERT INTO chat_message_join VALUES (?, ?)", [c!, i!]);
  d.close();
}, 300_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.if(mac)("the message history", () => {
  test("lists the chats, the latest first, with who is in them and what is unread", () => {
    const { chats } = ask("chats");
    expect(chats.map((c: any) => [c.chat, c.name, c.unread])).toEqual([["any;+;chat77", "Boat trip", 2], ["any;-;+15550100001", "", 0]]);
    expect(chats[0].people).toContain("sam@example.com");
    expect(ask("chats", { words: "boat" }).chats).toHaveLength(1);
  });
  test("reads one person's messages, oldest first, also those only in their formatted copy, and no reactions", () => {
    const { messages } = ask("messages", { chat: "any;-;+15550100001" });
    expect(messages.map((m: any) => [m.from, m.text])).toEqual([["+15550100001", "Are we still on for Friday?"], ["me", "Yes, at the harbour. Größe egal"]]);
    expect(ask("messages", { with: "555 010 0001" }).messages).toHaveLength(4);
  });
  test("finds words, a span of time and what is unread", () => {
    expect(ask("messages", { words: "harbour" }).messages.map((m: any) => m.from)).toEqual(["me"]);
    expect(ask("messages", { since: "2026-12-21T00:00:00Z" }).messages).toHaveLength(2);
    expect(ask("messages", { unread: true }).messages.map((m: any) => [m.hasFile === true, m.text.length])).toEqual([[true, 18], [false, 300]]);
  });
  test("a message whose formatted copy is empty is read past, not the end of the reading", () => {
    const one = join(dir, "empty-copy.db");
    copyFileSync(db, one);
    const d = new Database(one);
    d.run("INSERT INTO message VALUES (6, NULL, x'', 0, 2, ?, 1, 0, 0)", [at("2026-12-22T08:00:00Z")]);
    d.run("INSERT INTO chat_message_join VALUES (2, 6)");
    d.close();
    expect(ask("messages", { chat: "any;+;chat77" }, one).messages.map((m: any) => m.text.length)).toEqual([18, 300, 0]);
  });
  test("a Mac with no messages says so", () => {
    expect(ask("chats", {}, join(dir, "nothing.db")).error).toContain("hasn't used Messages");
  });
});
