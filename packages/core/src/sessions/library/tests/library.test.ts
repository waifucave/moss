import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { sessionLogPath } from "../../ids";
import { outdirPath } from "../../outdir";
import { Library, namedBy, type LibraryDeps } from "../index";
import { libraryKind } from "../kinds";
import { freeName, makeBlank, makeOwnFolder, ownFiles, ownFolder } from "../own";
import { libraryMethods } from "../rpc";
import { blankFile } from "../blank";
import { entryData, listEntries } from "../../../browser/headless/unzip";

const homes: string[] = [];
const open: Library[] = [];
afterEach(() => { for (const l of open.splice(0)) l.close(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function set(sessions: string[]) {
  const home = mkdtempSync(join(tmpdir(), "moss-library-"));
  homes.push(home);
  const views = sessions.map((id, n) => ({ id, kind: "coding", computer: "Studio", title: `Session ${n}`, status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 }, ...(n % 2 === 1 ? { project: { id: "s0", name: "Garden" } } : {}) }) as unknown as SessionView);
  const deps: LibraryDeps = { home, self: () => "Studio", host: { list: () => views, movedOf: () => undefined, runsElsewhere: () => false }, up: () => false, ask: () => Promise.reject(new Error("nobody")), waits: { againMs: 0, saveMs: 5 } };
  const library = (more: Partial<LibraryDeps> = {}) => { const l = new Library({ ...deps, ...more }); open.push(l); return l; };
  const log = (id: string) => { const p = sessionLogPath(home, undefined, id); mkdirSync(dirname(p), { recursive: true }); return p; };
  let seq = 0;
  const shows = (path: string, ts: number, state = "ok") => `${JSON.stringify({ type: "driver", event: { type: "reply_files", threadId: "t", files: [{ n: 1, written: path, name: path.split("/").at(-1), kind: "file", state }] }, seq: seq++, sessionId: "x", ts })}\n`;
  return { home, views, library, log, shows };
}
const settled = async (l: Library, q = {}) => { /* one that runs may have looked before the change */ await l.refresh(); await l.refresh(); return (await l.list(q)).items; };

test("a paired phone can make a blank Library file but cannot choose bytes, replace a file or choose its location", async () => {
  const t = set([]);
  const own = { ...ownFolder({ mossHome: join(t.home, ".moss"), userHome: t.home }), self: () => "Studio", pathOf: (name: string) => "home/Studio/MOSS/Library/" + name };
  const library = t.library({ own });
  const methods = libraryMethods({ library, files: () => { throw new Error("not needed"); }, own });
  const create = methods["library.create"]!;
  const phone = { caller: { kind: "user", client: "ios", device: "phone00000000000000" } } as const;
  for (const [extension, part] of [["docx", "word/document.xml"], ["xlsx", "xl/worksheets/sheet1.xml"], ["pptx", "ppt/slides/slide1.xml"]] as const) {
    const name = "New." + extension;
    expect(await create({ name: "New", extension }, phone)).toEqual({ id: "p.Studio/" + name, name });
    const raw = readFileSync(join(own.dir, name)), parts = listEntries(raw);
    expect(parts.map((p) => p.name)).toContain(part);
    for (const p of parts) expect(new TextDecoder().decode(entryData(raw, p, (bytes) => Bun.hash.crc32(bytes)))).toStartWith("<?xml");
  }
  await create({ name: "Design", extension: "figcraft" }, phone);
  const design = readFileSync(join(own.dir, "Design.figcraft"));
  // The headless FigCraft job opens this same template. Check that the phone RPC writes it unchanged.
  expect([...design]).toEqual([...blankFile("figcraft")]);
  const [document] = listEntries(design);
  expect(document?.name).toBe("document.json");
  expect(JSON.parse(new TextDecoder().decode(entryData(design, document!, bytes => Bun.hash.crc32(bytes))))).toMatchObject({
    format: "figcraft", version: 1, pages: [1], current_page: 1, next_id: 2, nodes: { "1": { id: 1, type: "page" } },
  });
  const blank = { name: "Board", extension: "whiteboard" };
  await create(blank, phone);
  expect(JSON.parse(readFileSync(join(own.dir, "Board.whiteboard"), "utf8"))).toEqual({ version: 1, items: [], arrows: [] });
  writeFileSync(join(own.dir, "Board.whiteboard"), "kept");
  expect(await create(blank, phone)).toMatchObject({ name: "Board 2.whiteboard" });
  expect(readFileSync(join(own.dir, "Board.whiteboard"), "utf8")).toBe("kept");
  expect(await makeBlank(own, "../rows", "datapage")).toBe("rows.datapage");
  expect(await makeBlank(own, "Drawing", "svg")).toBe("Drawing.svg");
  await expect(create({ ...blank, data: "bytes" }, phone)).rejects.toThrow();
  await expect(create({ ...blank, path: "other" }, phone)).rejects.toThrow();
  await expect(create(blank, { caller: { kind: "session", sessionId: "s1", sessionKind: "coding" } })).rejects.toThrow("only the user");
  const listed = await settled(library, { from: "own" });
  expect(listed.map((r) => r.id)).toContain("p.Studio/New.docx");
});

test("a library folder that is a link cannot be used to create a blank file elsewhere", async () => {
  const t = set([]), dir = join(t.home, "there");
  mkdirSync(dir);
  symlinkSync(dir, join(t.home, "MOSS"), process.platform === "win32" ? "junction" : "dir");
  const own = ownFolder({ mossHome: join(t.home, ".moss"), userHome: t.home });
  await expect(makeBlank(own, "New", "xlsx")).rejects.toThrow("unavailable");
  expect(existsSync(join(dir, "Library"))).toBe(false);
});

test("the library still opens familiar rows and remembers a newer row and its extra fields after a refresh", async () => {
  const t = set(["s0"]), path = join(t.home, "library.json");
  const before = { v: 1, extra: true, sessions: {
    s0: { extra: 2, read: { to: 0, mark: "", extra: 3 }, shown: [] },
    later: { next: ["another kind"] },
  } };
  writeFileSync(path, JSON.stringify(before));
  writeFileSync(t.log("s0"), t.shows("home/Studio/one.txt", 5));
  const older = t.library();
  expect((await settled(older)).map((item) => item.name)).toContain("one.txt");
  const end = Date.now() + 2_000;
  while (Date.now() < end && (await Bun.file(path).json()).sessions.s0.read.to === 0) await Bun.sleep(10);
  const saved = await Bun.file(path).json();
  expect(saved.sessions.s0.read.to).toBeGreaterThan(0);
  expect(saved).toMatchObject({ extra: true, sessions: { later: before.sessions.later, s0: { extra: 2, read: { extra: 3 } } } });
});

test("what was found in a session's log stays while the session can't be read, and goes once it is gone", async () => {
  const t = set(["s0", "s1"]);
  writeFileSync(t.log("s0"), t.shows("/Users/me/plan.md", 1_000));
  writeFileSync(t.log("s1"), t.shows("/Users/me/tree.png", 2_000));
  let unread = true;
  const read: string[] = [], l = t.library({ host: { list: () => t.views, movedOf: () => undefined, runsElsewhere: () => false, unsure: (id: string) => unread && !t.views.some((v) => v.id === id) } });
  expect((await settled(l)).map((f) => f.name)).toEqual(["tree.png", "plan.md"]);
  const gone = t.views.splice(0, 1);
  await settled(l);
  const keeps = async () => { const end = Date.now() + 2_000; do { await Bun.sleep(20); read.splice(0, read.length, ...Object.keys((await Bun.file(join(t.home, "library.json")).json()).sessions)); } while (Date.now() < end && read.includes("s0") !== unread); return read.includes("s0"); };
  expect(await keeps()).toBe(true);
  t.views.unshift(...gone);
  expect((await settled(l)).map((f) => f.name)).toEqual(["tree.png", "plan.md"]);
  t.views.splice(0, 1);
  unread = false;
  await settled(l);
  expect(await keeps()).toBe(false);
});

test("a file's kind is its name's", () => {
  expect(["a.html", "a.MD", "a.whiteboard", "a.xlsx", "a.datapage", "a.pptx", "a.png", "a.mov", "a.mp3", "a.zip", "README", ".env"].map(libraryKind)).toEqual(["page", "document", "document", "sheet", "sheet", "slides", "picture", "video", "sound", "file", "file", "file"]);
});

test("what was shown and what was delivered, once each and newest first; shown again it moves up, a missing one is left out", async () => {
  const t = set(["s0", "s1"]);
  const out = outdirPath(t.home, "s0");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), "x");
  writeFileSync(t.log("s0"), t.shows("/Users/me/plan.md", 1_000) + t.shows(`${out}/report.md`, 2_000) + t.shows("/Users/me/gone.md", 2_500, "missing"));
  writeFileSync(t.log("s1"), t.shows("/Users/me/tree.png", 3_000));
  const l = t.library();
  expect((await settled(l)).map((f) => [f.name, f.session, f.project?.name])).toEqual([["report.md", "s0", undefined], ["tree.png", "s1", "Garden"], ["plan.md", "s0", undefined]]);
  appendFileSync(t.log("s0"), t.shows("/Users/me/plan.md", 9e12));
  expect((await settled(l)).map((f) => f.name)).toEqual(["plan.md", "report.md", "tree.png"]);
  expect((await settled(l, { project: "s0" })).map((f) => f.name)).toEqual(["tree.png"]);
  expect((await settled(l)).map((f) => namedBy(f.id))).toEqual([{ session: "s0", name: { seq: 4, n: 1 } }, { session: "s0", name: { output: "report.md" } }, { session: "s1", name: { seq: 3, n: 1 } }]);
});

test("the person's own files lie in their home; another MOSS home has a folder of its own, and nothing there is written over", async () => {
  const at = (mossHome: string) => { const f = ownFolder({ mossHome, userHome: "/Users/me" }); return [f.dir, f.said]; };
  expect([at("/Users/me/.moss"), at("/Users/me/.moss-dev"), at("/tmp/x/home")]).toEqual([[join("/Users/me", "MOSS", "Library"), "MOSS/Library"], [join("/Users/me", ".moss-dev-library"), ".moss-dev-library"], [join("/tmp/x", "home-library"), "home-library"]]);
  const home = mkdtempSync(join(tmpdir(), "moss-own-"));
  homes.push(home);
  const own = ownFolder({ mossHome: join(home, "moss"), userHome: home });
  await makeOwnFolder(own);
  for (const n of ["Plan.docx", "Plan 2.docx", ".hidden"]) writeFileSync(join(own.dir, n), "x");
  mkdirSync(join(own.dir, "Deck.pptx"));
  expect(await Promise.all([["plan", "docx"], ["Deck", "pptx"], ["", "xlsx"], ["../../a/b: c?", "svg"], ["..", "docx"], ["con", "docx"], ["Notes.docx", "docx"]].map(([n, x]) => freeName(own.dir, n!, x!))))
    .toEqual(["plan 3.docx", "Deck 2.pptx", "Untitled.xlsx", "a b c.svg", "Untitled.docx", "Untitled con.docx", "Notes.docx"]);
  expect((await ownFiles(own.dir)).map((f) => f.name).sort()).toEqual(["Plan 2.docx", "Plan.docx"]);
  writeFileSync(join(home, "taken-library"), "a file");
  await expect(makeOwnFolder(ownFolder({ mossHome: join(home, "taken"), userHome: home }))).rejects.toThrow("couldn't be made in your home");
});

test("oldest first and by name come in pages too, and only the person's own can be asked for", async () => {
  const t = set(["s0"]);
  writeFileSync(t.log("s0"), t.shows("/Beans.txt", 3) + t.shows("/apples.txt", 1) + t.shows("/Corn.txt", 2));
  const l = t.library();
  await settled(l);
  const all = async (q: { sort?: "oldest" | "name" }) => {
    const names: string[] = [];
    for (let cursor: string | undefined, more = true; more;) { const p = await l.list({ ...q, limit: 1, ...(cursor === undefined ? {} : { cursor }) }); names.push(...p.items.map((f) => f.name)); cursor = p.cursor; more = p.more; }
    return names;
  };
  expect([await all({}), await all({ sort: "oldest" }), await all({ sort: "name" })]).toEqual([["Beans.txt", "Corn.txt", "apples.txt"], ["apples.txt", "Corn.txt", "Beans.txt"], ["apples.txt", "Beans.txt", "Corn.txt"]]);
  expect([(await l.list({ from: "own" })).items, (await l.list({ from: "sessions" })).items.length]).toEqual([[], 3]);
});

test("a file shown before a message that was written anew is listed once, for the version it was first shown in", async () => {
  const t = set(["c0", "c1"]);
  Object.assign(t.views[0]!, { chat: {}, project: undefined });
  Object.assign(t.views[1]!, { chat: { version: { root: "c0", from: "c0", at: 1_000_000 } }, project: undefined });
  for (const id of ["c0", "c1"]) writeFileSync(t.log(id), t.shows("/Users/me/.moss-chats/c0/menu.md", 2));
  expect((await settled(t.library())).map((f) => [f.name, f.session])).toEqual([["menu.md", "c0"]]);
});

test("a chat's file is listed under the chat's name, and as a chat's", async () => {
  const t = set(["s0", "c0"]);
  Object.assign(t.views[1]!, { chat: {}, title: "Plan a birthday", project: undefined });
  writeFileSync(t.log("s0"), t.shows("/work/plan.md", 1));
  writeFileSync(t.log("c0"), t.shows("/Users/me/.moss-chats/c0/menu.md", 2));
  expect((await settled(t.library())).map((f) => [f.name, f.title, f.chat])).toEqual([["menu.md", "Plan a birthday", true], ["plan.md", "Session 0", undefined]]);
});

test("only the new end of a record is read, a half-written record waits, and a record written anew is read from its start", async () => {
  const t = set(["s0"]);
  const a = t.shows("/a.txt", 1), b = t.shows("/b.txt", 2);
  writeFileSync(t.log("s0"), a + b.slice(0, 40));
  const l = t.library();
  expect((await settled(l)).map((f) => f.name)).toEqual(["a.txt"]);
  appendFileSync(t.log("s0"), b.slice(40));
  expect((await settled(l)).map((f) => f.name)).toEqual(["b.txt", "a.txt"]);
  writeFileSync(t.log("s0"), t.shows("/other.txt", 3) + t.shows("/more.txt", 4) + t.shows("/last.txt", 5));
  expect((await settled(l)).map((f) => f.name)).toEqual(["last.txt", "more.txt", "other.txt"]);
});

test("the list is there at once at the next start, and a deleted session's files are not in it", async () => {
  const t = set(["s0", "s1"]);
  writeFileSync(t.log("s0"), t.shows("/a.txt", 1));
  writeFileSync(t.log("s1"), t.shows("/b.txt", 2));
  const l = t.library();
  await settled(l);
  await Bun.sleep(60);
  expect(existsSync(join(t.home, "library.json"))).toBe(true);
  l.close();
  const next = t.library();
  expect((await next.list()).items.map((f) => f.name)).toEqual(["b.txt", "a.txt"]);
  t.views.pop();
  expect((await next.list()).items.map((f) => f.name)).toEqual(["a.txt"]);
});

test("a local file appears while the main environment is still looking, then both are listed", async () => {
  const t = set(["s0"]);
  const out = outdirPath(t.home, "s0");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), "x");
  const remote = Promise.withResolvers<void>();
  const l = t.library({
    waits: { againMs: 60_000 },
    kept: { list: async () => {
      await remote.promise;
      return { on: "Away", files: [{ id: "file_1", name: "notes.txt", sha: "one", by: "agent", at: 1, size: 1, bot: "b1" }] as never };
    } },
  });
  const refresh = l.refresh();
  try {
    const until = Date.now() + 2_000;
    let page = await l.list();
    while (!page.items.length && Date.now() < until) { await Bun.sleep(5); page = await l.list(); }
    expect(page.items.map(f => f.name)).toEqual(["report.md"]);
    expect(page.asking).toBe(true);
  } finally { remote.resolve(); await refresh; }
  const page = await l.list();
  expect(page.asking).toBe(false);
  expect(page.items.map(f => f.name)).toEqual(["report.md", "notes.txt"]);
});

test("a cold page uses one view of its sessions and keeps files from every folder", async () => {
  const t = set(Array.from({ length: 8 }, (_, i) => "s" + i));
  let lists = 0;
  for (const v of t.views) {
    const dir = outdirPath(t.home, v.id);
    mkdirSync(dir, { recursive: true });
    for (let n = 0; n < 20; n++) writeFileSync(join(dir, v.id + "-" + n + ".txt"), "one");
  }
  const l = t.library({
    host: { list: () => { lists++; return t.views; }, movedOf: () => undefined, runsElsewhere: () => false },
    waits: { againMs: 60_000 }, kept: { list: async () => ({ files: [], on: "Studio" }) },
  });
  await l.refresh();
  lists = 0;
  const first = await l.list({ limit: 100 });
  expect(lists).toBe(1);
  const second = await l.list({ cursor: first.cursor, limit: 100 });
  const all = [...first.items, ...second.items];
  expect(new Set(all.map(f => f.id)).size).toBe(160);
  expect(new Set(all.map(f => f.session)).size).toBe(8);
});

test("thousands of files come in pages, each once, while the engine does other things", async () => {
  const t = set(Array.from({ length: 50 }, (_, n) => `s${n}`));
  for (let s = 0; s < 50; s++) writeFileSync(t.log(`s${s}`), Array.from({ length: 200 }, (_, n) => t.shows(`/work/s${s}/file-${s}-${n}.md`, 1_000 + (n % 7))).join(""));
  const l = t.library();
  let longest = 0, last = performance.now(), on = true;
  const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (on) setTimeout(tick, 0); };
  setTimeout(tick, 0);
  await l.refresh();
  const seen = new Set<string>();
  let cursor: string | undefined, pages = 0;
  do { const p = await l.list({ limit: 100, ...(cursor === undefined ? {} : { cursor }) }); for (const f of p.items) seen.add(f.id); cursor = p.cursor; pages++; } while (cursor !== undefined);
  on = false;
  expect([seen.size, pages]).toEqual([10_000, 100]);
  expect((await l.list({ query: "file-49-199" })).items.map((f) => f.name)).toEqual(["file-49-199.md"]);
  expect(longest).toBeLessThan(1_000);
}, 30_000);

test("a word finds the files of a bot by its name too, together with words of the file's own", async () => {
  const { library } = set([]);
  const kept = (id: string, name: string, bot: string, at: number) => ({ id, name, sha: id, by: "agent", at, size: 1, bot });
  const l = library({ kept: { list: async () => ({ on: "Studio", files: [kept("file_1", "Trip plan.pdf", "b1", 3), kept("file_2", "Budget.xlsx", "b1", 2), kept("file_3", "Juniper berries.jpg", "b2", 1)] as never }) }, botName: (id) => ({ b1: "Juniper", b2: "Wren" })[id] });
  await settled(l);
  const names = async (query: string) => (await l.list({ query })).items.map((i) => i.name);
  expect([await names("juniper"), await names("Juniper plan"), await names("wren")]).toEqual([["Trip plan.pdf", "Budget.xlsx", "Juniper berries.jpg"], ["Trip plan.pdf"], ["Juniper berries.jpg"]]);
});

test("a bot's conversation, a routine's run and an agent it started are in it as every session is, and each can be asked for by whose it is", async () => {
  const t = set(["s0"]);
  const view = (id: string, kind: string, bot: string) => ({ id, kind, bot, computer: "Studio", title: `${kind} title`, status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 } }) as unknown as SessionView;
  t.views.push(view("b_luna", "bot", "luna"), view("t_run", "side-thread", "luna"), view("agent_1", "agent", "luna"));
  const log = (id: string, text: string) => { const p = sessionLogPath(t.home, "luna", id); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
  writeFileSync(t.log("s0"), t.shows("/work/code.md", 1));
  log("b_luna", t.shows("/me/old plan.pdf", 2));
  log("t_run", t.shows("/me/digest.md", 3));
  log("agent_1", t.shows("/work/fix.png", 4));
  const kept = (id: string, name: string, by: string, at: number, session?: string) => ({ id, name, sha: id, by, at, size: 1, bot: "luna", ...(session === undefined ? {} : { session }) });
  const l = t.library({ kept: { list: async () => ({ on: "Studio", files: [kept("file_1", "Trip.pdf", "session", 6, "b_luna"), kept("file_2", "Ticket.pdf", "person", 5, "b_luna")] as never }) }, botName: (id) => (id === "luna" ? "Luna" : undefined) });
  const all = await settled(l);
  // One of a session leads there; one of a bot's names the bot.
  expect(all.map((f) => [f.name, f.session, f.bot?.id, f.title])).toEqual([
    ["Trip.pdf", undefined, "luna", "Luna"], ["Ticket.pdf", undefined, "luna", "Luna"], ["fix.png", "agent_1", "luna", "agent title"], ["digest.md", undefined, "luna", "Luna"], ["old plan.pdf", undefined, "luna", "Luna"], ["code.md", "s0", undefined, "Session 0"],
  ]);
  const names = async (q: object) => (await l.list(q)).items.map((f) => f.name);
  expect(await names({ by: "bots" })).toEqual(["Trip.pdf", "digest.md", "old plan.pdf"]);
  expect(await names({ by: "sessions" })).toEqual(["fix.png", "code.md"]);
  expect(await names({ by: "person" })).toEqual(["Ticket.pdf"]);
  expect(await names({ bot: "luna", kinds: ["picture"] })).toEqual(["fix.png"]);
  expect((await names({ bot: "luna" })).includes("code.md")).toBe(false);
  // A run that is over isn't read again; one that goes on is.
  log("t_run", t.shows("/me/digest.md", 3) + t.shows("/me/second.md", 9));
  expect((await settled(l, { by: "bots" })).map((f) => f.name)).not.toContain("second.md");
  (t.views.find((v) => v.id === "t_run") as { updatedAt: number }).updatedAt = 2;
  expect((await settled(l, { by: "bots" })).map((f) => f.name)).toContain("second.md");
});

test("a file is found whichever way its name is spelled: a Mac's own, wide letters, an accent left out, a phrase in quotes", async () => {
  const t = set(["s0"]);
  writeFileSync(t.log("s0"), t.shows("/w/がくふ.pdf".normalize("NFD"), 1) + t.shows("/w/会議２０２６.txt", 2) + t.shows("/w/Café menu.md", 3) + t.shows("/w/menu of the café.md", 4));
  const l = t.library(), names = async (query: string) => (await settled(l, { query })).map((i) => i.name.normalize("NFC"));
  expect(await names("がくふ")).toEqual(["がくふ.pdf"]);
  expect(await names("かくふ")).toEqual([]);
  expect(await names("2026")).toEqual(["会議２０２６.txt"]);
  expect(await names("cafe menu")).toEqual(["menu of the café.md", "Café menu.md"]);
  expect(await names('"cafe menu"')).toEqual(["Café menu.md"]);
});

test("by name, the next page goes on where the last one ended also when that file was deleted in between", async () => {
  const t = set(["s0"]), out = outdirPath(t.home, "s0");
  mkdirSync(out, { recursive: true });
  for (const n of ["a", "b", "c", "d", "e"]) writeFileSync(join(out, `${n}.txt`), n);
  const l = t.library();
  await settled(l);
  const first = await l.list({ sort: "name", limit: 2 });
  expect(first.items.map((i) => i.name)).toEqual(["a.txt", "b.txt"]);
  rmSync(join(out, "b.txt"));
  await settled(l);
  expect((await l.list({ sort: "name", limit: 2, cursor: first.cursor! })).items.map((i) => i.name)).toEqual(["c.txt", "d.txt"]);
});
