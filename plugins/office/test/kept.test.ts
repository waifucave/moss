// The copies of unsaved work the editors share (host/kept-store.ts, client/kept.ts): where they lie, how many, for how long, and which of them is offered.
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Channel } from "@waifucave/moss-plugin-sdk";
import { KeptWork, type KeptCopy, type KeptSource } from "../client/kept";
import { KEPT_MS, KeptCopies, PRIVATE_MS, type FileNow } from "../host/kept-store";
import { KEPT_MAX, type KeptToHost } from "../shared/kept-wire";

const enc = (s: string) => new TextEncoder().encode(s), dec = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const home = () => { const h = mkdtempSync(join(tmpdir(), "moss-kept-")); homes.push(h); return h; };

function host(folder: string | undefined, o: { total?: number; most?: number } = {}) {
  const t = { now: 1_000_000, files: new Map<string, { held: string; at: number }>(), waits: [] as [() => void, number][] };
  const store = new KeptCopies(folder, { now: () => t.now, later: (fn, ms) => void t.waits.push([fn, ms]), ...o });
  const now: FileNow = async (f) => t.files.get(f);
  const panel = () => {
    const closed: (() => void)[] = [];
    const channel = { onClose: (fn: () => void) => { closed.push(fn); return () => {}; } } as unknown as Channel;
    let gone = false;
    return {
      channel,
      close: () => { gone = true; for (const fn of closed) fn(); },
      ask: (m: KeptToHost, bytes?: Uint8Array) => new Promise<{ msg: unknown; bytes?: Uint8Array }>((ok, no) => {
        if (gone) return no(new Error("closed"));
        const reply = Object.assign(async (msg: unknown, b?: Uint8Array) => ok({ msg, ...(b ? { bytes: b } : {}) }), { fail: async (why: string) => no(new Error(why)) });
        void store.serve(channel, m, bytes, reply, now);
      }),
    };
  };
  return { t, store, panel, now };
}
type Panel = ReturnType<ReturnType<typeof host>["panel"]>;
const id = (n: number) => `copy-of-${String(n).padStart(4, "0")}`;
const save = (p: Panel, n: number, text: string, of: Record<string, unknown> = {}, disk = true) => p.ask({ op: "kept-save", id: id(n), of: { app: "docs", name: `${n}.docx`, ...of }, disk }, enc(text));
const find = async (p: Panel, by: Record<string, unknown>) => ((await p.ask({ op: "kept-find", app: "docs", ...by } as KeptToHost)).msg as { kept: { id: string; at: number } | null }).kept;

test("a copy lies in the plugin's data folder, the newest only, and is there after the engine started again; a dropped one is gone", async () => {
  const dir = home(), a = host(dir), p = a.panel();
  await save(p, 1, "one", { tab: "s/t" });
  a.t.now += 1_000;
  await save(p, 1, "two", { tab: "s/t" });
  expect(readdirSync(join(dir, "kept", id(1))).sort()).toEqual(["copy-1001000", "meta.json"]);
  const b = host(dir), q = b.panel();
  b.t.now = a.t.now;
  expect(await find(q, { tab: "s/t" })).toMatchObject({ id: id(1), at: 1_001_000, tab: "s/t" });
  expect(dec((await q.ask({ op: "kept-read", id: id(1) })).bytes)).toBe("two");
  await q.ask({ op: "kept-drop", id: id(1) });
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
  expect(await find(q, { tab: "s/t" })).toBeNull();
});

test("a copy that was cut short is no copy, and goes", async () => {
  const dir = home();
  mkdirSync(join(dir, "kept", id(1)), { recursive: true });
  writeFileSync(join(dir, "kept", id(1), "copy-5.part"), "half");
  expect(await find(host(dir).panel(), { fresh: true })).toBeNull();
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
});

test("one whose file changed since stays, and that is said; the file it was made of says nothing", async () => {
  const dir = home(), a = host(dir), p = a.panel(), q = a.panel(), file = "home/Mac/Plan.docx";
  await save(p, 1, "mine", { file, was: "v1" });
  p.close();
  a.t.files.set(file, { held: "v1", at: 9_000_000 });
  expect(await find(q, { file })).toEqual({ app: "docs", name: "1.docx", file, was: "v1", id: id(1), at: 1_000_000 } as never);
  // One name in two spellings on a Mac and on Windows, two files on Linux.
  expect((await find(q, { file: "HOME/Mac/plan.docx" }))?.id).toBe(process.platform === "linux" ? undefined as never : id(1));
  for (const at of [999_000, 1_000_001]) {
    a.t.files.set(file, { held: "v2", at });
    expect(await find(q, { file })).toMatchObject({ id: id(1), was: "v1", changed: true });
  }
  expect(readdirSync(join(dir, "kept"))).toEqual([id(1)]);
  // The same in the tab it was made in.
  await save(q, 2, "mine", { file, was: "v1", tab: "s/t" });
  q.close();
  expect(await find(a.panel(), { tab: "s/t" })).toMatchObject({ id: id(2), changed: true });
});

test("a copy whose page stopped as it came back says so until a page that has it stands", async () => {
  const a = host(home()), p = a.panel();
  await save(p, 1, "x", { tab: "s/t" });
  p.close();
  const q = a.panel();
  await q.ask({ op: "kept-read", id: id(1) });
  q.close();
  const r = a.panel();
  expect(await find(r, { tab: "s/t" })).toMatchObject({ id: id(1), stopped: true });
  await r.ask({ op: "kept-read", id: id(1) });
  expect((await r.ask({ op: "kept-hold", id: id(1) })).msg).toEqual({ there: true });
  expect(await find(r, { tab: "s/t" })).not.toHaveProperty("stopped");
  expect((await r.ask({ op: "kept-hold", id: id(9) })).msg).toEqual({ there: false });
});

test("copies go when their time is up though no editor is opened, and one taken away with its chat is offered no more", async () => {
  const dir = home(), a = host(dir), p = a.panel();
  await save(p, 1, "x", { file: "f" });
  await save(p, 2, "y", { file: "g" });
  p.close();
  rmSync(join(dir, "kept", id(1)), { recursive: true });
  expect(await find(a.panel(), { file: "f" })).toBeNull();
  const later = host(dir);
  later.t.now += KEPT_MS + 1;
  later.store.tend();
  for (let i = 0; i < 100 && readdirSync(join(dir, "kept")).length > 0; i++) await Bun.sleep(5);
  later.store.end();
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
});

test("a copy that can't be read just now stays, and is there once it can", async () => {
  const dir = home(), a = host(dir), p = a.panel(), meta = join(dir, "kept", id(1), "meta.json");
  await save(p, 1, "x", { file: "f" });
  p.close();
  // (A folder in its place can't be read as a file, on every system.)
  const was = readFileSync(meta);
  rmSync(meta);
  mkdirSync(meta);
  const b = host(dir), q = b.panel();
  expect(await find(q, { file: "f" })).toBeNull();
  rmSync(meta, { recursive: true });
  writeFileSync(meta, was);
  expect(await find(q, { file: "f" })).toMatchObject({ id: id(1) });
});

test("a copy another panel is working on isn't offered; the same tab gets its own", async () => {
  const a = host(home()), p = as(a.panel(), "p1", "s/t"), q = a.panel();
  await save(p, 1, "x", { file: "f", tab: "s/t" });
  expect(await find(q, { file: "f" })).toBeNull();
  expect(await find(as(q, "p2", "s/t"), { tab: "s/t" })).toMatchObject({ id: id(1) });
  expect(await find(q, { fresh: true })).toBeNull();
  p.close();
  expect(await find(q, { file: "f" })).toMatchObject({ id: id(1) });
});

const as = (p: Panel, panel: string, tab?: string) => ({ ...p, ask: (m: KeptToHost, b?: Uint8Array) => p.ask({ ...m, by: { panel, ...(tab !== undefined ? { tab } : {}) } }, b) }) as Panel;

test("one panel has a copy at a time: another tab's or a file's of its own is told it isn't there; the next page of the same tab, or the same panel after its connection was gone, has it", async () => {
  const a = host(home()), file = as(a.panel(), "p-file"), chat = as(a.panel(), "p-chat", "s/t");
  a.t.files.set("f", { held: "v1", at: 0 });
  const first = a.panel();
  await save(first, 1, "mine", { file: "f", tab: "s/t", was: "v1" });
  first.close();
  expect(dec((await file.ask({ op: "kept-read", id: id(1) })).bytes)).toBe("mine");
  expect([await find(chat, { tab: "s/t" }), await find(chat, { file: "f" }), await find(chat, { id: id(1) })]).toEqual([null, null, null]);
  expect((await chat.ask({ op: "kept-hold", id: id(1) })).msg).toEqual({ there: false });
  await expect(chat.ask({ op: "kept-read", id: id(1) })).rejects.toThrow("another panel");
  expect((await save(chat, 1, "theirs")).msg).toEqual({ taken: true });
  await chat.ask({ op: "kept-drop", id: id(1) });
  expect((await as(a.panel(), "p-file").ask({ op: "kept-hold", id: id(1) })).msg).toEqual({ there: true });
  await save(chat, 2, "chat's", { tab: "s/t" });
  expect(await find(as(a.panel(), "p-next", "s/t"), { tab: "s/t" })).toMatchObject({ id: id(2) });
});

test("the file's own panel keeps the work after a restart, and the chat it was made in is opened: each has a copy of its own, and saving one leaves the other's", async () => {
  const dir = home(), h = host(dir), made = panelOf(h, { tab: "s/t" });
  h.t.files.set("f", { held: "v1", at: 0 });
  made.doc.file = "f"; made.type("mine");
  await made.after(3_000);
  made.stop();
  const file = panelOf(h);
  file.doc.file = "f";
  await file.w.opened("f");
  expect(await file.w.keep()).toBeUndefined();
  const chat = panelOf(h, { tab: "s/t" });
  expect(await chat.w.connected()).toBeUndefined();
  expect([chat.doc.text, chat.w.offer]).toEqual(["", undefined]);
  chat.type("new");
  await chat.after(3_000);
  expect([file.w.kept, chat.w.kept, readdirSync(join(dir, "kept")).length]).toEqual([true, true, 2]);
  chat.doc.saved = chat.doc.text;
  chat.w.look();
  await chat.settled();
  expect(readdirSync(join(dir, "kept"))).toHaveLength(1);
  file.stop();
  expect(await find(h.panel(), { file: "f" })).toMatchObject({ name: "Plan.docx" });
  chat.stop();
});

test("while the connection was gone another panel took the copy: this one's work has one of its own again", async () => {
  const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" });
  h.t.files.set("f", { held: "v1", at: 0 });
  a.doc.file = "f"; a.type("mine");
  await a.after(3_000);
  a.drop();
  const b = panelOf(h);
  await b.w.opened("f");
  await b.w.keep();
  a.src.ask = h.panel().ask;
  await a.w.connected();
  expect(a.w.kept).toBe(false);
  a.type("+");
  await a.after(20_000);
  expect([a.w.kept, b.w.kept, readdirSync(join(dir, "kept")).length]).toEqual([true, true, 2]);
  a.stop(); b.stop();
});

test("a first copy that was stored though its answer never came goes with the save", async () => {
  const dir = home(), a = panelOf(host(dir), { tab: "s/t" }), ask = a.src.ask;
  a.src.ask = async (m, b) => { await ask(m, b); throw new Error("no answer"); };
  a.type("H");
  await a.after(3_000);
  expect([a.w.kept, readdirSync(join(dir, "kept")).length]).toEqual([false, 1]);
  a.src.ask = ask;
  a.doc.saved = a.doc.text;
  a.w.look();
  await a.settled();
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
  a.stop();
});

test("copies are bounded in size, number and age; one that is being worked on stays", async () => {
  const dir = home(), a = host(dir, { total: 10, most: 3 }), p = a.panel(), q = a.panel();
  await save(p, 1, "1111");
  for (const n of [2, 3]) { a.t.now += 10; await save(q, n, "2222"); }
  q.close();
  a.t.now += 10;
  await save(p, 4, "44");
  expect(readdirSync(join(dir, "kept")).sort()).toEqual([id(1), id(3), id(4)]);
  p.close();
  a.t.now += KEPT_MS + 1;
  expect(await find(a.panel(), { fresh: true })).toBeNull();
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
});

test("a private chat's copy never lies on the disk, and goes a minute after its panel; one that came back in time stays", async () => {
  const dir = home(), a = host(dir), p = a.panel();
  await save(p, 1, "secret", { tab: "s/t" }, false);
  expect(existsSync(join(dir, "kept"))).toBe(false);
  p.close();
  expect(a.t.waits.map(([, ms]) => ms)).toEqual([PRIVATE_MS]);
  const q = a.panel();
  expect(dec((await q.ask({ op: "kept-read", id: id(1) })).bytes)).toBe("secret");
  a.t.waits.shift()![0]();
  expect(await find(q, { tab: "s/t" })).toMatchObject({ id: id(1) });
  q.close();
  a.t.waits.shift()![0]();
  expect(await find(a.panel(), { tab: "s/t" })).toBeNull();
  // Known as private only later: what lay on the disk goes at the next copy.
  const r = a.panel();
  await save(r, 2, "x", {}, true);
  await save(r, 2, "y", {}, false);
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
});

// ---- the panel's side ----

function panelOf(h: ReturnType<typeof host>, o: { tab?: string; disk?: boolean; took?: number } = {}) {
  const p = h.panel(), clock = { now: 5_000_000 };
  const doc = { text: "", saved: "", file: undefined as string | undefined, takes: 0, down: false };
  const on = new Map<string, () => void>();
  const src: KeptSource = {
    app: "docs", now: () => clock.now,
    doc: { hidden: false, addEventListener: (t: string, fn: () => void) => void on.set(t, fn), removeEventListener: () => {}, defaultView: { addEventListener: (t: string, fn: () => void) => void on.set(t, fn), removeEventListener: () => {} } } as never,
    unsaved: () => doc.text !== doc.saved, empty: () => doc.text === "" && doc.file === undefined, ready: () => true,
    take: async () => { doc.takes++; return { name: "Plan.docx", ...(doc.file ? { file: doc.file, was: "v1" } : {}), bytes: enc(doc.text), tookMs: o.took ?? 5 }; },
    restore: async (c: KeptCopy) => { doc.text = dec(c.bytes); doc.file = c.file; doc.saved = "?"; return undefined; },
    ask: p.ask, changed: () => {},
  };
  const w = new KeptWork(src);
  w.place(o.tab, o.disk !== false);
  const type = (s: string) => { doc.text += s; on.get("keydown")!(); w.look(); };
  const after = async (ms: number) => { clock.now += ms; await w.tick(); };
  const settled = async () => { for (let i = 0; i < 5; i++) await Bun.sleep(1); };
  return { w, doc, type, after, on, src, settled, channel: p.channel, drop: () => p.close(), stop: () => { w.dispose(); p.close(); } };
}

test("a copy is made once the hands are off it, not again while nothing was done, and at most every fifteen seconds", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" });
  a.type("H");
  await a.after(1_000);
  expect([a.doc.takes, a.w.kept]).toEqual([0, false]);
  await a.after(3_000);
  expect([a.doc.takes, a.w.kept, a.w.current]).toEqual([1, true, true]);
  await a.after(60_000);
  expect(a.doc.takes).toBe(1);
  a.type("i");
  expect([a.w.state, a.w.kept]).toEqual(["behind", true]);
  await a.after(1_000);
  expect(a.doc.takes).toBe(2);
  a.type("!");
  await a.after(4_000);
  expect(a.doc.takes).toBe(2);
  await a.after(12_000);
  expect(a.doc.takes).toBe(3);
  a.on.get("pointerdown")!();
  await a.after(60_000);
  expect(a.doc.takes).toBe(3);
  a.stop();
});

test("a document the editor takes long over is copied while the person is away from it", async () => {
  const a = panelOf(host(home()), { tab: "s/t", took: 2_000 });
  a.type("H");
  await a.after(3_000);
  a.type("i");
  await a.after(20_000);
  expect(a.doc.takes).toBe(1);
  await a.after(70_000);
  expect(a.doc.takes).toBe(2);
  a.type("!");
  a.on.get("blur")!();
  await a.after(81_000);
  expect(a.doc.takes).toBe(3);
  a.stop();
});

test("a document over the largest copy says that there is none, once, and is copied again when it is smaller after a save", async () => {
  const a = panelOf(host(home()), { tab: "s/t" }), take = a.src.take;
  let told = 0;
  a.src.large = () => void told++;
  a.src.take = async () => ({ ...(await take())!, bytes: new Uint8Array(KEPT_MAX + 1) });
  a.type("H");
  await a.after(3_000);
  a.type("i");
  await a.after(60_000);
  expect([told, a.w.kept, a.doc.takes]).toEqual([1, false, 1]);
  a.src.take = take;
  a.doc.saved = a.doc.text;
  a.w.look();
  a.type("!");
  await a.after(20_000);
  expect([told, a.w.kept]).toEqual([1, true]);
  a.stop();
});

test("the page stops: the same tab has the work back by itself, unsaved, and saving it lets the copy go", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" });
  a.type("Hello");
  await a.after(3_000);
  a.stop();
  const b = panelOf(h, { tab: "s/t" });
  expect(await b.w.connected()).toBeNumber();
  expect([b.doc.text, b.w.kept, b.w.offer]).toEqual(["Hello", true, undefined]);
  b.doc.saved = b.doc.text;
  b.w.look();
  await Bun.sleep(5);
  b.stop();
  const c = panelOf(h, { tab: "s/t" });
  expect(await c.w.connected()).toBeUndefined();
  expect(c.doc.text).toBe("");
  c.stop();
});

test("saved while its copy is on its way, and closed before that is done: the copy goes, and nobody is asked about it", async () => {
  const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" }), ask = a.src.ask;
  let answer!: () => void;
  const answered = new Promise<void>((ok) => { answer = ok; });
  a.src.ask = async (m, b) => { const r = await ask(m, b); if (m.op === "kept-save") await answered; return r; };
  a.type("Hello");
  const copying = a.after(3_000);
  for (let i = 0; i < 400 && readdirSync(dir).length === 0; i++) await Bun.sleep(5);
  a.doc.saved = a.doc.text;
  a.w.look();
  a.stop();
  answer();
  await copying;
  for (let i = 0; i < 400 && readdirSync(join(dir, "kept")).length > 0; i++) await Bun.sleep(5);
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
});

test("changed again after a save that met a copy on its way: that copy goes, and the new changes have one of their own", async () => {
  const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" }), ask = a.src.ask;
  let answer!: () => void;
  const answered = new Promise<void>((ok) => { answer = ok; });
  a.src.ask = async (m, b) => { const r = await ask(m, b); if (m.op === "kept-save") await answered; return r; };
  a.type("Hello");
  const copying = a.after(3_000);
  for (let i = 0; i < 400 && readdirSync(dir).length === 0; i++) await Bun.sleep(5);
  a.doc.saved = a.doc.text;
  a.w.look();
  a.type(" again");
  answer();
  await copying;
  expect(a.w.state).toBeUndefined();
  await a.after(3_000);
  expect([a.w.state, readdirSync(join(dir, "kept")).length]).toEqual(["current", 1]);
  a.stop();
  const b = panelOf(h, { tab: "s/t" });
  expect([await b.w.connected() !== undefined, b.doc.text]).toEqual([true, "Hello again"]);
  b.stop();
});

test("a save names the copy it makes needless: written, that copy goes though the panel is closed before it can say so; what was changed meanwhile has one again", async () => {
  const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" }), other = h.panel(), there = () => readdirSync(join(dir, "kept"));
  expect(a.w.copy).toBeUndefined();
  a.type("Hello");
  await a.after(3_000);
  const name = a.w.copy!;
  expect(there()).toEqual([name]);
  // Not another panel's save, nor one that names nothing.
  await h.store.saved(other.channel, name);
  await h.store.saved(a.channel, undefined);
  expect(there()).toEqual([name]);
  await h.store.saved(a.channel, name);
  expect(there()).toEqual([]);
  a.type(" again");
  a.w.written(name);
  expect([a.w.copy, a.w.kept]).toEqual([undefined, false]);
  await a.after(3_000);
  expect([a.w.state, there().length]).toEqual(["current", 1]);
  a.stop();
  const b = panelOf(h, { tab: "s/t" });
  expect([await b.w.connected() !== undefined, b.doc.text]).toEqual([true, "Hello again"]);
  b.stop();
});

test("put away while its first copy is being made, before that is handed over: no copy is left, and its tab is empty the next time", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" }), digest = crypto.subtle.digest.bind(crypto.subtle);
  let on!: () => void, reached!: () => void;
  const going = new Promise<void>((ok) => { on = ok; }), made = new Promise<void>((ok) => { reached = ok; });
  const sums = spyOn(crypto.subtle, "digest").mockImplementation((async (...x: Parameters<typeof digest>) => { reached(); await going; return digest(...x); }) as never);
  try {
    a.type("Hello");
    const copying = a.after(3_000);
    await made;
    const away = a.w.forget();
    on();
    await Promise.all([copying, away]);
    await a.settled();
  } finally {
    sums.mockRestore();
  }
  a.stop();
  const b = panelOf(h, { tab: "s/t" });
  expect([await b.w.connected(), b.doc.text, b.w.offer]).toEqual([undefined, "", undefined]);
  b.stop();
});

test("saved while a later copy is on its way, and closed as soon as the file is written: that copy goes too", async () => {
  const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" }), ask = a.src.ask, there = () => readdirSync(join(dir, "kept"));
  a.type("Hello");
  await a.after(3_000);
  const name = a.w.copy!;
  let answer!: () => void;
  const answered = new Promise<void>((ok) => { answer = ok; });
  a.src.ask = async (m, b) => { const r = await ask(m, b); if (m.op === "kept-save") await answered; return r; };
  a.type(" again");
  // The engine has written the file and let the copy go; the later one gets there after that.
  await h.store.saved(a.channel, name);
  expect(there()).toEqual([]);
  const copying = a.after(20_000);
  for (let i = 0; i < 400 && there().length === 0; i++) await Bun.sleep(5);
  a.w.written(name);
  a.doc.saved = a.doc.text;
  a.w.look();
  a.stop();
  answer();
  await copying;
  for (let i = 0; i < 100 && there().length > 0; i++) await Bun.sleep(5);
  expect(there()).toEqual([]);
});

test("put away while its work is coming back: once it is back, its copy goes with it; work that couldn't come back keeps its copy", async () => {
  for (const comes of [true, false]) {
    const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" });
    a.type("Hello");
    await a.after(3_000);
    a.stop();
    const b = panelOf(h, { tab: "s/t" }), restore = b.src.restore;
    let on!: () => void, reached!: () => void;
    const going = new Promise<void>((ok) => { on = ok; }), at = new Promise<void>((ok) => { reached = ok; });
    b.src.restore = async (c) => { reached(); await going; return comes ? restore(c) : "the editor didn't answer"; };
    const back = b.w.connected();
    await at;
    const away = b.w.forget();
    on();
    await Promise.all([back, away]);
    b.stop();
    expect(readdirSync(join(dir, "kept")).length).toBe(comes ? 0 : 1);
  }
});

test("a panel closed as its work comes back starts no clock, and the work is still there", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" });
  a.type("Hello");
  await a.after(3_000);
  a.stop();
  const b = panelOf(h, { tab: "s/t" }), restore = b.src.restore, clocks = spyOn(globalThis, "setInterval");
  try {
    b.src.restore = async (c) => { const why = await restore(c); b.stop(); return why; };
    await b.w.connected();
    expect(clocks).not.toHaveBeenCalled();
  } finally {
    clocks.mockRestore();
  }
  expect(await find(h.panel(), { tab: "s/t" })).toMatchObject({ tab: "s/t" });
});

test("the same file opened elsewhere asks: Keep has the work back, Discard lets it go, and a tab put away with its changes leaves none", async () => {
  const h = host(home()), of = async () => { const a = panelOf(h, { tab: "s/t" }); a.doc.file = "f"; a.type("mine"); await a.after(3_000); return a; };
  h.t.files.set("f", { held: "v1", at: 0 });
  (await of()).stop();
  const b = panelOf(h, { tab: "s/u" });
  b.doc.file = "f"; b.doc.text = b.doc.saved = "old";
  await b.w.opened("f");
  expect(b.w.offer).toMatchObject({ name: "Plan.docx" });
  expect(b.doc.text).toBe("old");
  expect(await b.w.keep()).toBeUndefined();
  expect([b.doc.text, b.w.offer, b.w.kept]).toEqual(["mine", undefined, true]);
  await b.w.forget();
  b.stop();
  (await of()).stop();
  const c = panelOf(h, { tab: "s/v" });
  await c.w.opened("f");
  c.w.discard();
  await Bun.sleep(5);
  await c.w.opened("f");
  expect(c.w.offer).toBeUndefined();
  c.stop();
  const d = await of();
  await d.w.forget();
  d.stop();
  const e = panelOf(h, { tab: "s/t" });
  expect(await e.w.connected()).toBeUndefined();
  e.stop();
});

test("with no answer from the plugin's half nothing counts as kept, and it is tried again", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" });
  a.type("H");
  await a.after(3_000);
  expect(a.w.kept).toBe(true);
  a.stop();
  const w = panelOf(h, { tab: "s/w" });
  w.stop();
  w.type("x");
  await w.after(3_000);
  expect(w.w.kept).toBe(false);
});

test("a copy the work went on without for a minute is an older one: it is no word that nothing is lost", async () => {
  const a = panelOf(host(home()), { tab: "s/t", took: 2_000 });
  a.type("H");
  await a.after(3_000);
  a.type("i");
  await a.after(20_000);
  expect([a.w.state, a.w.kept]).toEqual(["behind", true]);
  for (let i = 0; i < 9; i++) { a.on.get("keydown")!(); await a.after(5_000); }
  expect([a.doc.takes, a.w.state, a.w.kept]).toEqual([1, "older", "older"]);
  // Somebody who never leaves it has one at a longer pause, some minutes after the last.
  for (let i = 0; i < 60; i++) { a.on.get("keydown")!(); await a.after(5_000); }
  expect(a.doc.takes).toBe(1);
  await a.after(9_000);
  expect([a.doc.takes, a.w.state]).toEqual([2, "current"]);
  a.stop();
});

test("a later copy that fails leaves the older one: that is said, and put away it goes too", async () => {
  const dir = home(), h = host(dir), a = panelOf(h, { tab: "s/t" });
  a.type("H");
  await a.after(3_000);
  const take = a.src.take;
  a.src.take = async () => { throw new Error("no answer"); };
  a.type("i");
  await a.after(20_000);
  expect([a.w.state, a.w.kept]).toEqual(["older", "older"]);
  a.src.take = take;
  await a.w.forget();
  expect(readdirSync(join(dir, "kept"))).toEqual([]);
  a.stop();
});

test("the file changed since: its tab asks instead of bringing the work back by itself, and Keep has it", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" });
  h.t.files.set("f", { held: "v1", at: 0 });
  a.doc.file = "f"; a.type("mine");
  await a.after(3_000);
  a.stop();
  h.t.files.set("f", { held: "v2", at: 9_000_000 });
  const b = panelOf(h, { tab: "s/t" });
  expect(await b.w.connected()).toBeUndefined();
  expect([b.doc.text, b.w.offer]).toMatchObject(["", { changed: true }]);
  expect(await b.w.keep()).toBeUndefined();
  expect(b.doc.text).toBe("mine");
  b.stop();
});

test("somebody began to type: nothing is asked over it, and one that is asked goes as they type; it is asked again once that is saved", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t" });
  h.t.files.set("f", { held: "v1", at: 0 });
  a.doc.file = "f"; a.type("mine");
  await a.after(3_000);
  a.stop();
  const b = panelOf(h, { tab: "s/u" });
  b.doc.file = "f"; b.doc.text = b.doc.saved = "old";
  b.type(" and new");
  await b.w.opened("f");
  await b.settled();
  expect(b.w.offer).toBeUndefined();
  b.doc.saved = b.doc.text; h.t.files.set("f", { held: "v2", at: 0 }); b.w.look();
  await b.settled();
  expect(b.w.offer).toMatchObject({ changed: true });
  b.type("!");
  expect([b.w.offer, await b.w.keep(), b.doc.text]).toEqual([undefined, undefined, "old and new!"]);
  b.doc.saved = b.doc.text; b.w.look();
  await b.settled();
  // Typed in the very moment of the press.
  b.doc.text += "?";
  expect(await b.w.keep()).toBeString();
  expect([b.doc.text, b.w.offer]).toEqual(["old and new!?", undefined]);
  b.doc.saved = b.doc.text; b.w.look();
  await b.settled();
  expect(await b.w.keep()).toBeUndefined();
  expect(b.doc.text).toBe("mine");
  b.stop();
});

test("the connection was gone: the copy is the panel's again, and one that isn't there any more is made anew", async () => {
  const h = host(home()), a = panelOf(h, { tab: "s/t", disk: false });
  a.type("Hello");
  await a.after(3_000);
  let p = h.panel();
  a.src.ask = p.ask;
  await a.w.connected();
  expect([a.w.kept, a.doc.takes]).toEqual([true, 1]);
  // The other one's going lets it be; the plugin's half starting again has nothing in memory.
  const again = host(undefined);
  p = again.panel();
  a.src.ask = p.ask;
  await a.w.connected();
  expect(a.w.kept).toBe(false);
  await a.after(16_000);
  expect([a.w.state, a.doc.takes]).toEqual(["current", 2]);
  expect(await find(as(again.panel(), "p2", "s/t"), { tab: "s/t" })).toMatchObject({ name: "Plan.docx" });
  a.stop();
});
