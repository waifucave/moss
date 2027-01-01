// A file that is sent, from the tool to the card: its id on the entry, opening it whatever became of the original, a phone's fetch, `get_file`
// in another session, and the Library page. Two environments with a home each; the conversations are records as the engine writes them.
import { afterEach, expect, spyOn, test } from "bun:test";
import { open } from "node:fs/promises";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ReplyFile, SessionView } from "@waifucave/moss-protocol";
import { holdFile, placeHeld } from "../../../computers/held-files";
import { filesInWords, messageWithFiles } from "../../../bots/file-forms";
import { ContractError } from "../../../contracts/common";
import { FILE_IDS, filesNamedLine, getFileTool, givenTo } from "../../get-file-tool";
import { fileById } from "../../file-by-id";
import { phoneViewOf } from "../../history";
import { sessionLogPath } from "../../ids";
import { Library } from "../../library";
import { findAttached, findFile, openNamed, pieceOf, type NamedFilesDeps } from "../../named-files";
import type { ReplyFilesDeps } from "../../reply-files";
import { sendFileTool } from "../../send-file-tool";
import { KeptFiles } from "../index";

const roots: string[] = [], close: (() => unknown)[] = [];
afterEach(async () => { for (const c of close.splice(0)) await c(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

type Rec = { seq: number; ts: number; type: string; event?: { type: string; [k: string]: unknown }; input?: { from: string; text: string; files?: { n: number; path: string; file?: string }[] } };

function world() {
  const root = mkdtempSync(join(tmpdir(), "moss-sending-"));
  roots.push(root);
  const off = new Set<string>(), /** No longer the person's. */ left = new Set<string>(), out = (c: string) => left.has(c), engines = new Map<string, KeptFiles>(), logs = new Map<string, Rec[]>(), opened: string[] = [];
  const env = (self: string) => {
    const userHome = join(root, self), mossHome = join(userHome, ".moss");
    mkdirSync(mossHome, { recursive: true });
    const kept = new KeptFiles({
      home: mossHome, self: () => self, now: () => Date.now(), main: () => "Studio", others: () => ["Studio", "Laptop"].filter((c) => c !== self), up: (c) => !off.has(c) && !off.has(self), out, free: async () => 1e13, waits: { soonMs: 30, laterMs: 30 },
      ask: async (c, call, params) => { if (off.has(c) || off.has(self)) throw new ContractError("offline", "no link"); return engines.get(c)!.answer(self, call, structuredClone(params)); },
    });
    engines.set(self, kept);
    close.push(() => kept.close());
    const records = (id: string) => { let l = logs.get(id); if (l === undefined) logs.set(id, (l = [])); return l; };
    const say = (id: string, r: Omit<Rec, "seq" | "ts">) => { const l = records(id), rec = { ...r, seq: l.length + 1, ts: Date.now() }; l.push(rec); return rec; };
    const checks = (session: string): ReplyFilesDeps => ({
      locateTree: () => undefined, treePathOf: (p) => `home/${self}${p.slice(userHome.length)}`, refusal: (p) => (p.includes("secret") ? "that file is one of the engine's own guarded places" : undefined), preview: async () => undefined,
      keep: (at, f) => kept.take({ name: f.name, by: "session", session, from: { path: (at as { real: string }).real } }),
      byId: (id) => fileById({ kept, session, records: () => records(session), real: (e) => e.written, out }, id),
    });
    const tool = (session: string) => sendFileTool({ checks: checks(session), resolve: async (given) => ({ place: { path: given }, picture: false }), record: (files, caption) => { say(session, { type: "driver", event: { type: "reply_files", threadId: session, files: [...files], ...(caption === undefined ? {} : { caption }) } }); return true; } });
    const files = (computer = "Laptop"): NamedFilesDeps => ({
      history: (id) => records(id) as never, mossHome, userHome, computer: self, kept: () => kept, out, open: async (p) => { opened.push(p); },
      session: () => ({ computer }), ask: (c) => Promise.reject(new ContractError("computer_offline", `${c} can't be reached now.`)),
    });
    const file = (name: string, text: string) => { const p = join(userHome, name); writeFileSync(p, text); const t = new Date(Date.now() - 5_000); utimesSync(p, t, t); return p; };
    return { self, userHome, mossHome, kept, records, say, checks, tool, files, file };
  };
  return { root, off, left, opened, studio: env("Studio"), laptop: env("Laptop") };
}
const until = async (what: () => boolean | Promise<boolean>) => { for (const end = Date.now() + 5_000; !(await what()); await Bun.sleep(10)) if (Date.now() > end) throw new Error("it never came"); };
const entry = (r: Rec | undefined, n = 0) => (r!.event!["files"] as ReplyFile[])[n]!;
const read = async (d: NamedFilesDeps, id: string, seq: number) => { const name = { seq, n: 1 }, f = (await findFile(d, id, name))!; return (await pieceOf(d, id, name, f, 0, 1 << 20)).toString(); };

test("the message carries the file's id; it opens from the original while that is what was sent, and from the library after", async () => {
  const w = world(), { laptop } = w, path = laptop.file("plan.txt", "as sent");
  const said = await laptop.tool("s1").run({ files: [path] });
  const e = entry(laptop.records("s1")[0]);
  expect(e.file).toMatch(FILE_IDS);
  expect(said).toEqual({ text: `Shown to the person: ${path} (${e.file}).`, isError: false });
  expect(await openNamed(laptop.files(), "s1", { seq: 1, n: 1 }, "open")).toMatchObject({ name: "plan.txt", exists: true });
  expect(w.opened.at(-1)!.endsWith("/Laptop/plan.txt")).toBe(true);
  writeFileSync(path, "written over since, and longer");
  expect(await read(laptop.files(), "s1", 1)).toBe("as sent");
  expect(await openNamed(laptop.files(), "s1", { seq: 1, n: 1 }, "open")).toMatchObject({ name: "plan.txt", exists: true });
  expect([w.opened.at(-1) !== path, readFileSync(w.opened.at(-1)!, "utf8")]).toEqual([true, "as sent"]);
});

test("the environment it came from is off: the person opens it on the other one, and a phone reads it there", async () => {
  const w = world(), { laptop, studio } = w;
  await laptop.tool("s1").run({ files: [laptop.file("report.txt", "the report")] });
  await until(async () => (await laptop.kept.waiting()).length === 0);
  w.off.add("Laptop");
  expect(await read(studio.files(), "s1", 1)).toBe("the report");
  expect(await openNamed(studio.files(), "s1", { seq: 1, n: 1 }, "stat")).toEqual({ name: "report.txt", exists: true, size: 10 });
  // On the other one again, the original changed since: the card there names the environment a press gets it from.
  w.off.clear();
  writeFileSync(join(laptop.userHome, "report.txt"), "written over");
  expect(await openNamed(laptop.files(), "s1", { seq: 1, n: 1 }, "stat")).toEqual({ name: "report.txt", exists: true, size: 10, on: "Studio" });
});

test("while neither can be reached it is said in words; deleted from the library is said too, and an old message is opened from its path as ever", async () => {
  const w = world(), { laptop, studio } = w;
  w.off.add("Laptop");
  await laptop.tool("s1").run({ files: [laptop.file("a.txt", "a")] });
  expect(await openNamed(studio.files(), "s1", { seq: 1, n: 1 }, "open")).toEqual({ name: "file", why: "Laptop can't be reached now, and a.txt is there. Try again when it is back.", on: "Laptop", state: "away" });
  w.left.add("Laptop");
  expect((await openNamed(studio.files(), "s1", { seq: 1, n: 1 }, "open")).why).toBe("Laptop isn't one of your environments any more, and a.txt is there.");
  w.left.delete("Laptop");
  w.off.delete("Laptop");
  const id = entry(laptop.records("s1")[0]).file!;
  await studio.kept.remove([id]);
  expect(await openNamed(studio.files(), "s1", { seq: 1, n: 1 }, "open")).toEqual({ name: "file", why: "a.txt was deleted from the library.", state: "deleted" });
  const old = studio.file("old.txt", "old");
  studio.say("s2", { type: "driver", event: { type: "reply_files", files: [{ n: 1, written: old, name: "old.txt", kind: "file", state: "ok", size: 3 }] } });
  writeFileSync(old, "changed");
  expect(await read(studio.files("Studio"), "s2", 1)).toBe("changed");
});

test("a coding session shows a file again by its id, beside one by its path; one of another session's is refused", async () => {
  const { laptop } = world(), plan = laptop.file("plan.txt", "plan"), more = laptop.file("more.txt", "more"), tool = laptop.tool("s1");
  await tool.run({ files: [plan] });
  await laptop.tool("s2").run({ files: [more] });
  const id = entry(laptop.records("s1")[0]).file!, theirs = entry(laptop.records("s2")[0]).file!;
  const said = await tool.run({ files: [more, id, theirs], caption: "Both" });
  const [a, b] = laptop.records("s1")[1]!.event!["files"] as ReplyFile[];
  expect([[a!.n, a!.name], [b!.n, b!.name, b!.file]]).toEqual([[1, "more.txt"], [2, "plan.txt", id]]);
  expect(said).toEqual({ text: `Shown to the person: ${more} (${a!.file}), plan.txt (${id}).\nNot shown: ${theirs}: it isn't a file of this conversation.`, isError: false });
  expect((await laptop.kept.list()).files).toHaveLength(3);
});

test("a file the session may not read is refused before anything is copied; one the library can't take is shown from its path, with one line that names transfer_files", async () => {
  const { laptop } = world(), secret = laptop.file("secret.txt", "x"), fine = laptop.file("fine.txt", "y");
  expect((await laptop.tool("s1").run({ files: [secret] })).isError).toBe(true);
  expect((await laptop.kept.list()).files).toEqual([]);
  const full = { ...laptop.checks("s1"), keep: async () => ({ why: "large" as const }) };
  const said = await sendFileTool({ checks: full, resolve: async (given) => ({ place: { path: given }, picture: false }), record: () => true }).run({ files: [fine] });
  expect(said.text).toBe(`Shown to the person: ${fine}.\n${fine} is shown from where it lies, too large for the library (1 GB at most): use transfer_files to bring it to another environment.`);
});

test("a bot's file still opens by id after a rename, until the person removes the library copy", async () => {
  const { studio } = world(), path = studio.file("予定.txt", "green tea");
  await studio.tool("b_nova").run({ files: [path] });
  const id = entry(studio.records("b_nova")[0]).file!;
  renameSync(path, join(studio.userHome, "tea.txt"));
  const tool = getFileTool({ kept: () => studio.kept, out: undefined, session: "b_nova", folder: studio.userHome, given: (x) => givenTo(studio.records("b_nova"), x), said: (p) => p });
  const copy = await tool.run({ id });
  expect(readFileSync(copy.text.split(" (")[0]!, "utf8")).toBe("green tea");
  await studio.kept.remove([id]);
  const gone = await tool.run({ id });
  expect(gone.isError).toBe(true);
  expect(gone.text).toContain("deleted");
  const missing = await tool.run({ id: `file_${"0".repeat(32)}` });
  expect(missing.isError).toBe(true);
});

test("a partial disk write still brings the entire library file into the bot's folder", async () => {
  const { studio } = world(), text = "旅の予定 🍵\n".repeat(4);
  const path = studio.file("plan.txt", text);
  await studio.tool("b_nova").run({ files: [path] });
  const id = entry(studio.records("b_nova")[0]).file!;
  const tool = getFileTool({ kept: () => studio.kept, out: undefined, session: "b_nova", folder: studio.userHome, given: () => true, said: (p) => p });
  const handle = await open(path, "r");
  const proto = Object.getPrototypeOf(handle) as { write(data: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesWritten: number }> };
  await handle.close();
  const write = proto.write;
  const spy = spyOn(proto, "write").mockImplementation(function (this: typeof proto, data, offset, length, position) {
    return write.call(this, data, offset, Math.min(5, length), position);
  });
  try {
    const got = await tool.run({ id });
    expect(got.isError).toBe(false);
    expect(readFileSync(got.text.split(" (")[0]!, "utf8")).toBe(text);
    expect(spy.mock.calls.length).toBeGreaterThan(1);
  } finally { spy.mockRestore(); }
});

test("another session is told the id in a message and fetches the file itself; one that wasn't given it can't", async () => {
  const w = world(), { laptop, studio } = w;
  await laptop.tool("s1").run({ files: [laptop.file("data.csv", "1,2")] });
  const id = entry(laptop.records("s1")[0]).file!;
  await until(async () => (await laptop.kept.waiting()).length === 0);
  w.off.add("Laptop");
  const tool = (session: string) => getFileTool({ kept: () => studio.kept, out: (c) => w.left.has(c), session, folder: join(studio.userHome, "got", session), given: (x) => givenTo(studio.records(session), x), said: (p) => p });
  expect(await tool("s2").run({ id })).toEqual({ text: `${id} isn't a file of this conversation.`, isError: true });
  studio.say("s2", { type: "input", input: { from: "session", text: `Look at ${id} please` } });
  const got = await tool("s2").run({ id });
  expect([got.isError, readFileSync(got.text.split(" (")[0]!, "utf8"), statSync(got.text.split(" (")[0]!).mode & 0o111]).toEqual([false, "1,2", 0]);
  expect((await tool("s1").run({ id })).isError).toBe(false); // it showed it itself
  // One that still waits on Laptop, while that is off, and once it is no environment of the person's.
  await laptop.tool("s1").run({ files: [laptop.file("more.csv", "3,4")] });
  const waits = entry(laptop.records("s1")[1]).file!;
  expect((await tool("s1").run({ id: waits })).text).toBe("Laptop can't be reached now, and that file is there. Try again when it is back.");
  w.left.add("Laptop");
  expect((await tool("s1").run({ id: waits })).text).toBe("Laptop isn't one of your environments any more, and that file is there.");
  expect([filesNamedLine(`Look at ${id}`), filesNamedLine("Look at the plan")]).toEqual(["\n(get_file brings a file_… of this message here.)", ""]);
});

test("a bot goes on writing its files form: to another bot it reads as the path with the id", async () => {
  const { laptop } = world(), path = laptop.file("deck.pdf", "pdf");
  const block = `Here it is.\n\`\`\`moss-bot\n${JSON.stringify({ type: "files", items: [path] })}\n\`\`\`\n`;
  const sent = await messageWithFiles(block, laptop.checks("b1"));
  expect(sent.replace(FILE_IDS, "ID")).toBe(`Here it is.\n\nFiles: ${path} (ID)`);
  expect((await laptop.kept.list()).files.map((f) => f.name)).toEqual(["deck.pdf"]);
  expect([filesInWords(block), await messageWithFiles("no files", laptop.checks("b1"))]).toEqual([`Here it is.\n\nFiles: ${path}`, "no files"]);
});

test("what the person attached opens by its path in the message, from the library once the original is gone", async () => {
  const { laptop } = world(), path = laptop.file("photo.txt", "mine");
  const id = laptop.kept.takeBehind({ from: { path }, name: "photo.txt", by: "person", session: "s1" });
  laptop.say("s1", { type: "input", input: { from: "user", text: "[File #1]", files: [{ n: 1, path, file: id }] } });
  await laptop.kept.where(id);
  rmSync(path);
  const f = (await findFile(laptop.files(), "s1", { path }))!;
  expect((await pieceOf(laptop.files(), "s1", { path }, f, 0, 100)).toString()).toBe("mine");
});

test("a phone fetches what the person attached by the id its message carries: the library's copy, else the file at its path; no other message's", async () => {
  const { laptop } = world(), path = laptop.file("notes.txt", "as attached"), d = laptop.files();
  const got = await laptop.kept.take({ name: "notes.txt", by: "session", session: "s1", from: { path } }) as { id: string };
  const m = laptop.say("s1", { type: "input", input: { from: "user", text: "Read [File #1]", files: [{ n: 1, path, file: got.id }] } });
  const later = laptop.say("s1", { type: "input", input: { from: "user", text: "Thanks" } });
  const text = async (seq: number, id: string) => { const f = await findAttached(d, "s1", seq, id); return f === undefined ? undefined : (await pieceOf(d, "s1", f.name, f.file, 0, 1 << 20)).toString(); };
  writeFileSync(path, "written over since");
  expect([await text(m.seq, got.id), await text(later.seq, got.id), await text(m.seq, `file_${"0".repeat(32)}`)]).toEqual(["as attached", undefined, undefined]);
  // The library couldn't take this one.
  const id = `file_${"1".repeat(32)}`, one = laptop.say("s1", { type: "input", input: { from: "user", text: "And [File #1]", files: [{ n: 1, path, file: id }] } });
  expect(await text(one.seq, id)).toBe("written over since");
  await laptop.kept.remove([got.id]);
  await expect(text(m.seq, got.id)).rejects.toThrow("deleted from the library");
});

test("a phone sees the id on the entry, and never where the file lies", () => {
  const id = `file_${"c".repeat(32)}`;
  const seen = phoneViewOf({ seq: 1, sessionId: "s1", ts: 1, threadId: "main", type: "assistant_message", text: "x", files: [{ n: 1, written: "/a/b.png", treePath: "home/Laptop/b.png", name: "b.png", kind: "picture", state: "ok", file: id }] } as never) as { files?: unknown[] };
  expect(seen.files).toEqual([{ n: 1, name: "b.png", kind: "picture", state: "ok", file: id }]);
});

test("the Library page: a kept file opens with its source off, stays when its conversation is deleted, and goes when the person deletes it", async () => {
  const w = world(), { laptop, studio } = w;
  await laptop.tool("s1").run({ files: [laptop.file("kept.md", "# kept")] });
  await laptop.tool("s1").run({ files: [join(laptop.userHome, "kept.md")] });
  laptop.kept.takeBehind({ from: { path: laptop.file("mine.md", "mine") }, name: "mine.md", by: "person", session: "s1" });
  await until(async () => (await studio.kept.list()).files.length === 3);
  const views = [{ id: "s1", kind: "coding", computer: "Laptop", title: "Trip", status: "idle", startedAt: 1, updatedAt: 1 }] as unknown as SessionView[];
  const log = sessionLogPath(studio.mossHome, undefined, "s1");
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, laptop.records("s1").map((r) => `${JSON.stringify(r)}\n`).join(""));
  w.off.add("Laptop");
  const library = new Library({ home: studio.mossHome, self: () => "Studio", host: { list: () => views, movedOf: () => undefined, runsElsewhere: () => true }, up: (c) => !w.off.has(c), ask: () => Promise.reject(new Error("off")), waits: { againMs: 0, askMs: 0, saveMs: 60_000 }, kept: { list: () => studio.kept.list() } });
  close.push(() => library.close());
  const items = async (q = {}) => { await library.refresh(); await library.refresh(); return (await library.list(q)).items; };
  const all = await items();
  expect(all.map((i) => [i.name, i.title, i.computer, i.off, i.kept?.files.length, i.kept?.attached]).sort()).toEqual([["kept.md", "Trip", "Studio", undefined, 2, undefined], ["mine.md", "Trip", "Studio", undefined, 1, true]]);
  expect((await items({ session: "s1" })).map((i) => i.name)).toEqual(["kept.md"]);
  views.length = 0;
  const gone = await items();
  expect(gone.map((i) => [i.name, i.session, i.computer]).sort()).toEqual([["kept.md", undefined, "Studio"], ["mine.md", undefined, "Studio"]]);
  const one = gone.find((i) => i.name === "kept.md")!;
  const d = studio.files(), name = { kept: one.id.slice(2) };
  expect((await pieceOf(d, "kept", name, (await findFile(d, "kept", name))!, 0, 100)).toString()).toBe("# kept");
  await studio.kept.remove(one.kept!.files);
  library.keptChanged();
  expect((await items()).map((i) => i.name)).toEqual(["mine.md"]);
  expect(existsSync(join(laptop.userHome, "kept.md"))).toBe(true); // the original isn't touched
});

test("a picture shown while it waited for room opens in the conversation after it was moved", async () => {
  const { laptop } = world(), at = join(laptop.mossHome, "run", "plugin-tmp", "moss");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "x.png"), "the picture");
  const held = await holdFile(join(at, "x.png"), "s1", "c-0-boat.png");
  // The library had no room for it either: the entry has a path alone.
  const seq = laptop.say("s1", { type: "driver", event: { type: "reply_files", files: [{ n: 1, written: held, name: "c-0-boat.png", kind: "picture", state: "ok", size: 11 }] } }).seq;
  expect(await read(laptop.files(), "s1", seq)).toBe("the picture");
  expect([await placeHeld(laptop.mossHome), existsSync(held)]).toEqual([1, false]);
  expect(await read(laptop.files(), "s1", seq)).toBe("the picture");
});
