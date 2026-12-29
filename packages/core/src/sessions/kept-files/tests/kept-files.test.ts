// The library's kept files over several environments, each with a home of its own on this disk; the link between them is a call.
import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LibraryLinkCall } from "@waifucave/moss-protocol";
import { ContractError } from "../../../contracts/common";
import { KEPT_FILE_MAX, KEPT_LEAVES_FREE, KeptFiles, type Where } from "../index";
import { keptDisk } from "../store";
import { fsWriteIo } from "../../../file-writes";

const roots: string[] = [];
const open: KeptFiles[] = [];
afterEach(async () => { for (const k of open.splice(0)) await k.close(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function group(names: string[]) {
  const root = mkdtempSync(join(tmpdir(), "moss-kept-"));
  roots.push(root);
  const g = {
    root, main: names[0]! as string | undefined, off: new Set<string>(), older: new Set<string>(), free: new Map<string, number>(), asked: [] as string[], said: [] as string[],
    /** Stops a read after so many pieces. */ cut: undefined as number | undefined,
    /** How long an offer is on its way. */ slowOffer: 0,
    engines: new Map<string, KeptFiles>(),
    home: (name: string) => join(root, name, "moss"),
    start(name: string): KeptFiles {
      mkdirSync(g.home(name), { recursive: true });
      const k: KeptFiles = new KeptFiles({
        home: g.home(name), self: () => name, now: () => Date.now(), main: () => g.main, others: () => names.filter((n) => n !== name), up: (c) => !g.off.has(c) && !g.off.has(name), out: undefined,
        free: async () => g.free.get(name) ?? 100 * KEPT_LEAVES_FREE, waits: { soonMs: 40, laterMs: 40, lookMs: 500 }, log: (line) => void g.said.push(line),
        ask: async (computer: string, call: LibraryLinkCall, params) => {
          if (g.off.has(computer) || g.off.has(name)) throw new ContractError("offline", "no link");
          if (g.older.has(computer)) throw new ContractError("not_found", "the peer serves no `link.library`");
          g.asked.push(`${name}>${computer} ${call}`);
          if (call === "offer" && g.slowOffer > 0) await Bun.sleep(g.slowOffer);
          if (call === "read" && g.cut !== undefined && g.cut-- <= 0) { g.cut = undefined; throw new ContractError("offline", "the link dropped"); }
          return g.engines.get(computer)!.answer(name, call, structuredClone(params));
        },
      });
      g.engines.set(name, k);
      open.push(k);
      return k;
    },
    async stop(name: string) { await g.engines.get(name)!.close(); },
    file(name: string, text: string | Uint8Array) { const p = join(root, name); writeFileSync(p, text); return p; },
    contents: (name: string) => { const at = join(g.home(name), "library", "files"); return existsSync(at) ? readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length : 0; },
  };
  for (const n of names) g.start(n);
  return g;
}
const until = async (what: () => boolean | Promise<boolean>) => { for (const end = Date.now() + 5_000; !(await what()); await Bun.sleep(10)) if (Date.now() > end) throw new Error("it never came"); };
const id = (r: { id: string } | { why: string }): string => { if ("why" in r) throw new Error(r.why); return r.id; };
const text = async (k: KeptFiles, at: string) => { const w = await k.where(at); if (!("file" in w)) return w; const out: Uint8Array[] = []; for (let n = 0; n < w.file.size; ) { const p = await k.piece(w, n, 1 << 20); out.push(p); n += p.length; } return Buffer.concat(out).toString(); };
const kind = (w: Where) => Object.keys(w)[0];

test("it opens with its source off: what is sent on Laptop lies on Studio, and Desktop reads it there", async () => {
  const g = group(["Studio", "Laptop", "Desktop"]);
  const sent = id(await g.engines.get("Laptop")!.take({ from: { path: g.file("plan.txt", "the plan") }, name: "plan.txt", by: "session", session: "s1" }));
  await until(() => g.contents("Studio") === 1 && g.contents("Laptop") === 0);
  g.off.add("Laptop");
  expect(await text(g.engines.get("Desktop")!, sent)).toBe("the plan");
  expect((await g.engines.get("Studio")!.list()).files.map((f) => [f.id, f.name, f.from, f.session])).toEqual([[sent, "plan.txt", "Laptop", "s1"]]);
});

test("a sent file is what it was when it was sent", async () => {
  const g = group(["Studio"]);
  const path = g.file("notes.txt", "first"), k = g.engines.get("Studio")!;
  const one = id(await k.take({ from: { path }, name: "notes.txt", by: "session" }));
  writeFileSync(path, "changed since");
  rmSync(path);
  expect(await text(k, one)).toBe("first");
});

test("the first file handed on after a torn journal line still opens after another restart", async () => {
  const g = group(["Studio", "Laptop"]);
  await g.stop("Studio");
  const journal = join(g.home("Studio"), "library", "kept.jsonl");
  writeFileSync(journal, '{"copying":{"id":"fi');
  const studio = g.start("Studio");
  const sent = id(await g.engines.get("Laptop")!.take({ from: { path: g.file("draft.txt", "a draft") }, name: "draft.txt", by: "person" }));
  await until(() => g.contents("Studio") === 1 && g.contents("Laptop") === 0);
  expect(await text(studio, sent)).toBe("a draft");
  g.off.add("Laptop");
  await g.stop("Studio");
  expect(await text(g.start("Studio"), sent)).toBe("a draft");
});

test("the second copy takes no space, and goes only with the last that has it", async () => {
  const g = group(["Studio", "Laptop"]);
  const studio = g.engines.get("Studio")!, laptop = g.engines.get("Laptop")!, path = g.file("a.bin", Buffer.alloc(200_000, 7));
  const first = id(await studio.take({ from: { path }, name: "a.bin", by: "session" }));
  const second = id(await laptop.take({ from: { path }, name: "again.bin", by: "person" }));
  await until(async () => (await studio.list()).files.length === 2);
  expect([g.contents("Studio"), (await studio.list()).bytes]).toEqual([1, 200_000]);
  expect(g.asked.filter((a) => a.endsWith(" read"))).toEqual([]);
  await studio.remove([first]);
  expect([await text(studio, first), (await text(studio, second) as string).length, g.contents("Studio")]).toEqual([{ gone: true }, 200_000, 1]);
  await studio.remove([second]);
  expect([g.contents("Studio"), (await studio.list()).bytes]).toEqual([0, 0]);
});

test("a damaged copy on the main environment is repaired before the sender lets go", async () => {
  const g = group(["Studio", "Laptop"]), studio = g.engines.get("Studio")!, laptop = g.engines.get("Laptop")!;
  const path = g.file("plan.txt", "the plan");
  const first = id(await studio.take({ from: { path }, name: "plan.txt", by: "session" }));
  writeFileSync(lies(g, "Studio", "the plan"), "the PLAN"); // same size
  const second = id(await laptop.take({ from: { path }, name: "again.txt", by: "person" }));
  await until(() => g.contents("Laptop") === 0);
  g.off.add("Laptop");
  expect([await text(studio, first), await text(studio, second)]).toEqual(["the plan", "the plan"]);
  expect(g.asked.filter((a) => a === "Studio>Laptop read")).toHaveLength(1);
});

test("a content the disk can't look at when the engine starts isn't damaged: it opens once the disk can", async () => {
  const g = group(["Studio"]);
  const sent = id(await g.engines.get("Studio")!.take({ from: { path: g.file("plan.txt", "the plan") }, name: "plan.txt", by: "session" }));
  await g.stop("Studio");
  // A link that leads to itself in the folder's place: looking behind it is an error, not an absence.
  const folder = join(lies(g, "Studio", "the plan"), "..");
  renameSync(folder, `${folder}-aside`);
  symlinkSync(folder, folder);
  await g.start("Studio").list();
  await g.stop("Studio");
  rmSync(folder);
  renameSync(`${folder}-aside`, folder);
  const studio = g.start("Studio");
  expect(await text(studio, sent)).toBe("the plan");
  expect(await studio.waiting()).toEqual([]);
});

for (const call of ["stat", "sha"] as const) test(`an error of the disk (EIO) as a content is ${call === "stat" ? "looked at" : "read"} isn't damage: it is handed on once the disk answers`, async () => {
  const g = group(["Studio", "Laptop"]);
  g.off.add("Studio");
  const sent = id(await g.engines.get("Laptop")!.take({ from: { path: g.file("plan.txt", "the plan") }, name: "plan.txt", by: "session" }));
  await g.stop("Laptop");
  const at = lies(g, "Laptop", "the plan"), real = keptDisk[call] as (path: string) => Promise<never>;
  const disk = spyOn(keptDisk, call).mockImplementation(async (path: string) => { if (path === at) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" }); return real(path); });
  const laptop = g.start("Laptop");
  // Its piece can't be read there either while the disk fails.
  renameSync(at, `${at}-aside`);
  mkdirSync(at);
  try {
    if (call === "sha") { rmSync(at, { recursive: true }); writeFileSync(at, "the PLAN"); }
    await laptop.list();
    g.off.delete("Studio");
    laptop.handOn();
    await until(() => g.asked.filter((a) => a === "Laptop>Studio offer").length >= 3);
    expect(g.said.filter((l) => l.includes("damaged on this disk"))).toEqual([]);
  } finally { disk.mockRestore(); }
  rmSync(at, { recursive: true });
  renameSync(`${at}-aside`, at);
  await until(() => g.contents("Studio") === 1 && g.contents("Laptop") === 0);
  expect(await text(g.engines.get("Studio")!, sent)).toBe("the plan");
});

test("a record made shorter at a start is on the drive before it takes the old one's place, and the old one stays where it can't be", async () => {
  const g = group(["Studio"]), sent = id(await g.engines.get("Studio")!.take({ from: { path: g.file("plan.txt", "the plan") }, name: "plan.txt", by: "session" }));
  await g.stop("Studio");
  const library = join(g.home("Studio"), "library"), record = join(library, "kept.jsonl"), flush = fsWriteIo.flush!;
  const long = readFileSync(record, "utf8") + `{"drop":"file_${"0".repeat(32)}"}\n`.repeat(300);
  writeFileSync(record, long);
  const flushed: [string, string, boolean][] = [];
  try {
    fsWriteIo.flush = async () => { throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" }); };
    expect(await text(g.start("Studio"), sent)).toBe("the plan");
    expect(readFileSync(record, "utf8")).toBe(long);
    expect(readdirSync(library).filter((n) => n.endsWith(".new"))).toEqual([]);
    await g.stop("Studio");
    fsWriteIo.flush = async (path, kind) => { flushed.push([path, kind, readFileSync(record, "utf8") === long]); await flush(path, kind); };
    expect(await text(g.start("Studio"), sent)).toBe("the plan");
  } finally { fsWriteIo.flush = flush; }
  expect(flushed).toEqual([[`${record}.new`, "file", true], [library, "folder", false]]);
  expect(readFileSync(record, "utf8").split("\n").filter((l) => l !== "")).toHaveLength(1);
});

test("keeping the same content here again repairs a damaged copy of the same size", async () => {
  const g = group(["Studio"]), studio = g.engines.get("Studio")!;
  const path = g.file("notes.txt", "draft");
  const first = id(await studio.take({ from: { path }, name: "notes.txt", by: "session" }));
  writeFileSync(lies(g, "Studio", "draft"), "DRAFT");
  const second = id(await studio.take({ from: { path }, name: "copy.txt", by: "person" }));
  expect([await text(studio, first), await text(studio, second)]).toEqual(["draft", "draft"]);
  expect(g.contents("Studio")).toBe(1);
});

test("the main environment is off when it is sent: it opens from where it lies, and goes to the library when that one is back, also after a restart", async () => {
  const g = group(["Studio", "Laptop", "Desktop"]);
  g.off.add("Studio");
  const sent = id(await g.engines.get("Laptop")!.take({ from: { path: g.file("b.txt", "waits") }, name: "b.txt", by: "session" }));
  expect([await text(g.engines.get("Laptop")!, sent), await text(g.engines.get("Desktop")!, sent)]).toEqual(["waits", "waits"]);
  expect(await g.engines.get("Laptop")!.waiting()).toEqual([{ computer: "Laptop", files: 1, bytes: 5 }]);
  await g.stop("Laptop");
  const again = g.start("Laptop");
  g.off.delete("Studio");
  again.handOn(); // (the link that comes up says so)
  await until(() => g.contents("Studio") === 1 && g.contents("Laptop") === 0);
  g.off.add("Laptop");
  expect(await text(g.engines.get("Desktop")!, sent)).toBe("waits");
});

test("while neither can be reached it is said where it is, at once", async () => {
  const g = group(["Studio", "Laptop", "Desktop"]);
  g.off.add("Studio");
  const sent = id(await g.engines.get("Laptop")!.take({ from: { path: g.file("c.txt", "c") }, name: "c.txt", by: "session" }));
  g.off.add("Laptop");
  expect(await g.engines.get("Desktop")!.where(sent, "Laptop")).toEqual({ away: "Studio" });
  g.off.delete("Studio");
  expect(await g.engines.get("Desktop")!.where(sent, "Laptop")).toEqual({ away: "Laptop" });
  g.off.delete("Laptop");
  expect(kind(await g.engines.get("Desktop")!.where("file_" + "0".repeat(32)))).toBe("none");
});

test("another environment becomes the main one: the files stay reachable and in the end lie there, deletions too", async () => {
  const g = group(["Studio", "Laptop", "Desktop"]);
  const studio = g.engines.get("Studio")!, desktop = g.engines.get("Desktop")!;
  const ids: string[] = [];
  for (const n of [1, 2, 3]) ids.push(id(await studio.take({ from: { path: g.file(`${n}.txt`, `file ${n}`) }, name: `${n}.txt`, by: "session" })));
  await studio.remove([ids[2]!]);
  g.main = "Laptop";
  expect(await text(desktop, ids[0]!)).toBe("file 1");
  expect((await desktop.waiting()).map((w) => [w.computer, w.files])).toEqual([["Studio", 2]]);
  studio.handOn(); // (the change of the main one says so)
  await until(() => g.contents("Laptop") === 2 && g.contents("Studio") === 0);
  g.off.add("Studio");
  expect([await text(desktop, ids[0]!), await text(desktop, ids[1]!), await text(desktop, ids[2]!)]).toEqual(["file 1", "file 2", { gone: true }]);
  expect((await desktop.list()).on).toBe("Laptop");
});

test("two that both take themselves for the main one keep what they have", async () => {
  const g = group(["Studio", "Laptop"]);
  const laptop = g.engines.get("Laptop")!;
  g.main = undefined;
  const sent = id(await laptop.take({ from: { path: g.file("d.txt", "d") }, name: "d.txt", by: "session" }));
  expect(await laptop.answer("Studio", "offer", { files: [], gone: [] })).toEqual({ main: false });
  expect([kind(await laptop.where(sent)), g.contents("Laptop")]).toEqual(["here", 1]);
});

test("a break in the middle: the rest is fetched, not the whole again", async () => {
  const g = group(["Studio", "Laptop"]);
  const big = Buffer.alloc(8 * 1024 * 1024, "moss");
  g.cut = 2;
  const sent = id(await g.engines.get("Laptop")!.take({ from: { path: g.file("big.bin", big) }, name: "big.bin", by: "session" }));
  await until(() => g.contents("Studio") === 1 && g.contents("Laptop") === 0);
  expect(g.asked.filter((a) => a === "Laptop>Studio offer").length).toBeGreaterThan(1);
  expect(g.asked.filter((a) => a === "Studio>Laptop read")).toHaveLength(4); // three pieces, and the one that broke
  expect((await text(g.engines.get("Studio")!, sent) as string) === big.toString()).toBe(true);
});

/** Where a content of an environment's lies: the one with this text. */
function lies(g: ReturnType<typeof group>, name: string, holds: string): string {
  const at = join(g.home(name), "library", "files");
  return (readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))).find((f) => readFileSync(f, "utf8") === holds)!;
}
/** The asks made from now on until nothing more is asked for a while. */
const quiet = async (g: ReturnType<typeof group>) => { for (let n = -1; n !== g.asked.length; ) { n = g.asked.length; await Bun.sleep(400); } return g.asked.length; };

test("a content that is damaged or gone where it lies is asked for once, holds up no other, and is said as damaged, also after a restart; sent again, all of it is whole", async () => {
  for (const spoil of [(f: string) => writeFileSync(f, "the PLAN"), (f: string) => rmSync(f)]) {
    const g = group(["Studio", "Laptop"]), laptop = g.engines.get("Laptop")!, studio = g.engines.get("Studio")!;
    g.off.add("Studio");
    const take = async (k: KeptFiles, words: string) => id(await k.take({ from: { path: g.file("sent.txt", words) }, name: "sent.txt", by: "session" }));
    const first = await take(laptop, "one"), bad = await take(laptop, "the plan"), last = await take(laptop, "two");
    spoil(lies(g, "Laptop", "the plan"));
    g.off.delete("Studio");
    laptop.handOn();
    // (The damaged one can be counted while the last one is still on its way over.)
    await until(async () => { const w = (await studio.waiting())[0]; return w?.damaged === 1 && w.files === 0; });
    expect([await text(studio, first), await text(studio, last), await studio.where(bad)]).toEqual(["one", "two", { none: true }]);
    expect(await studio.waiting()).toMatchObject([{ computer: "Laptop", files: 0, damaged: 1 }]);
    const asked = await quiet(g), reads = () => g.asked.filter((a) => a === "Studio>Laptop read").length;
    expect(reads()).toBe(3); // one piece of each
    expect(g.asked.filter((a) => a === "Laptop>Studio offer").length).toBeLessThan(8);
    await Bun.sleep(500);
    expect(g.asked.length).toBe(asked);
    expect(g.said.filter((l) => l.includes(`${bad}: damaged on this disk`))).toHaveLength(1);
    await g.stop("Laptop");
    const again = g.start("Laptop");
    again.handOn();
    await quiet(g);
    expect([reads(), (await studio.waiting())[0]?.damaged]).toEqual([3, 1]);
    const anew = await take(again, "the plan");
    await until(async () => (await studio.waiting()).length === 0);
    expect([await text(studio, bad), await text(studio, anew)]).toEqual(["the plan", "the plan"]);
  }
});

test("over a slow link too a damaged content is asked for once: that it didn't come is said before it is asked for again", async () => {
  const g = group(["Studio", "Laptop"]), laptop = g.engines.get("Laptop")!, studio = g.engines.get("Studio")!;
  g.off.add("Studio");
  const bad = id(await laptop.take({ from: { path: g.file("x.txt", "the plan") }, name: "x.txt", by: "session" }));
  writeFileSync(lies(g, "Laptop", "the plan"), "the PLAN");
  // Longer on its way than the wait after a file that didn't come.
  g.slowOffer = 150;
  g.off.delete("Studio");
  laptop.handOn();
  await until(async () => (await studio.waiting())[0]?.damaged === 1);
  await quiet(g);
  expect(g.asked.filter((a) => a === "Studio>Laptop read")).toHaveLength(1);
  expect(await studio.where(bad)).toEqual({ none: true });
});

test("one that is damaged and deleted by the person is counted no more", async () => {
  const g = group(["Studio", "Laptop"]), laptop = g.engines.get("Laptop")!, studio = g.engines.get("Studio")!;
  g.off.add("Studio");
  const bad = id(await laptop.take({ from: { path: g.file("x.txt", "the plan") }, name: "x.txt", by: "session" }));
  writeFileSync(lies(g, "Laptop", "the plan"), "the PLAN");
  g.off.delete("Studio");
  laptop.handOn();
  await until(async () => (await studio.waiting())[0]?.damaged === 1);
  await studio.remove([bad]);
  // (The count goes with the record, the content a moment after it.)
  await until(async () => (await studio.waiting()).length === 0 && g.contents("Laptop") === 0);
});

test("a content that was let go of and is still there is gone at the next start; one the record doesn't know stays", async () => {
  const g = group(["Studio"]), studio = g.engines.get("Studio")!;
  const gone = id(await studio.take({ from: { path: g.file("a.txt", "deleted") }, name: "a.txt", by: "person" }));
  const twice = id(await studio.take({ from: { path: g.file("b.txt", "sent twice") }, name: "b.txt", by: "person" }));
  const again = id(await studio.take({ from: { path: g.file("b.txt", "sent twice") }, name: "again.txt", by: "person" }));
  await studio.remove([gone, twice]);
  await g.stop("Studio");
  // The engine ended before the first one's content went, and one is there that no line of the record names.
  const place = (words: string) => { const sha = createHash("sha256").update(words).digest("hex"); return join(g.home("Studio"), "library", "files", sha.slice(0, 2), sha); };
  expect(["deleted", "sent twice"].map((words) => existsSync(place(words)))).toEqual([false, true]);
  for (const words of ["deleted", "of nobody's"]) { mkdirSync(join(place(words), ".."), { recursive: true }); writeFileSync(place(words), words); }
  const next = g.start("Studio");
  expect((await next.list()).files.map((f) => f.id)).toEqual([again]);
  expect(["deleted", "sent twice", "of nobody's"].map((words) => existsSync(place(words)))).toEqual([false, true, true]);
  expect(await text(next, again)).toBe("sent twice");
});

test("a disk that refuses the write on the main environment: each try waits longer than the one before, and the files go over once it takes them", async () => {
  const g = group(["Studio", "Laptop"]), laptop = g.engines.get("Laptop")!, studio = g.engines.get("Studio")!;
  mkdirSync(join(g.home("Studio"), "library"), { recursive: true });
  const inTheWay = join(g.home("Studio"), "library", "incoming");
  writeFileSync(inTheWay, "not a folder");
  const sent = id(await laptop.take({ from: { path: g.file("y.txt", "comes later") }, name: "y.txt", by: "session" }));
  await Bun.sleep(1_200); // tries at about 0, 40, 200 and 840 ms
  const tries = g.said.filter((l) => l.includes(`${sent} didn't come from Laptop`)).length;
  expect(tries).toBeGreaterThan(1);
  expect(tries).toBeLessThan(6);
  expect(await studio.waiting()).toEqual([{ computer: "Laptop", files: 1, bytes: 11 }]);
  rmSync(inTheWay);
  await until(() => g.contents("Studio") === 1 && g.contents("Laptop") === 0);
  expect(await text(studio, sent)).toBe("comes later");
});

test("too large, or a disk that would be left too full: it isn't taken, and why is said", async () => {
  const g = group(["Studio", "Laptop"]);
  const studio = g.engines.get("Studio")!, path = g.file("e.txt", "e");
  g.free.set("Studio", KEPT_LEAVES_FREE);
  expect(await studio.take({ from: { path }, name: "e.txt", by: "session" })).toEqual({ why: "full" });
  g.free.set("Studio", KEPT_LEAVES_FREE + 1);
  expect("id" in await studio.take({ from: { path }, name: "e.txt", by: "session" })).toBe(true);
  const sparse = g.file("large.bin", "");
  (await import("node:fs")).truncateSync(sparse, KEPT_FILE_MAX + 1);
  expect(await studio.take({ from: { path: sparse }, name: "large.bin", by: "session" })).toEqual({ why: "large" });
  expect(await studio.take({ from: { path: g.root }, name: "a folder", by: "session" })).toEqual({ why: "missing" });
  // The main one's disk is full: the copy stays where it is, and opens there.
  g.free.set("Studio", 0);
  const laptop = g.engines.get("Laptop")!, sent = id(await laptop.take({ from: { path: g.file("f.txt", "stays") }, name: "f.txt", by: "session" }));
  await until(() => laptop.noRoom === 1);
  expect(await studio.waiting()).toMatchObject([{ computer: "Laptop", files: 1, noRoom: true }]);
  expect([g.contents("Laptop"), await text(studio, sent)]).toEqual([1, "stays"]);
});

test("a file that still waits on another environment: the main one finds it, counts it as waiting, and once deleted there it doesn't come", async () => {
  const g = group(["Studio", "Laptop"]), laptop = g.engines.get("Laptop")!, studio = g.engines.get("Studio")!;
  g.free.set("Studio", 0); // no room there yet
  const sent = id(await laptop.take({ from: { path: g.file("w.txt", "waits") }, name: "w.txt", by: "session" }));
  await until(() => laptop.noRoom === 1);
  expect([await studio.where(sent), (await studio.waiting()).map((w) => [w.computer, w.files])]).toEqual([expect.objectContaining({ on: "Laptop" }), [["Laptop", 1]]]);
  await studio.remove([sent]);
  g.free.delete("Studio");
  await until(() => g.contents("Laptop") === 0);
  expect([await studio.where(sent), await laptop.where(sent), (await studio.list()).files, await studio.waiting()]).toEqual([{ gone: true }, { gone: true }, [], []]);
});

test("a deletion that can't be recorded leaves the copy in place and tells the caller", async () => {
  const g = group(["Studio"]), studio = g.engines.get("Studio")!;
  const sent = id(await studio.take({ from: { path: g.file("note.txt", "keep") }, name: "note.txt", by: "person" }));
  const journal = join(g.home("Studio"), "library", "kept.jsonl");
  renameSync(journal, journal + ".saved");
  mkdirSync(journal);
  await expect(studio.remove([sent])).rejects.toThrow("couldn't");
  expect(await text(studio, sent)).toBe("keep");
  rmSync(journal, { recursive: true });
  renameSync(journal + ".saved", journal);
  await studio.remove([sent]);
  expect(await studio.where(sent)).toEqual({ gone: true });
});

test("a deletion while a copy is arriving survives that copy failing and a restart", async () => {
  const g = group(["Studio"]), studio = g.engines.get("Studio")!;
  const sent = "file_" + "b".repeat(32);
  let release!: () => void, copying!: () => void;
  const started = new Promise<void>((r) => { copying = r; });
  const resume = new Promise<void>((r) => { release = r; });
  const incoming = studio.take({ from: { size: 3, fill: async () => { copying(); await resume; throw new Error("link went away"); } }, name: "note.txt", by: "person" }, 8_000, sent);
  await started;
  await studio.remove([sent]);
  release();
  expect(await incoming).toEqual({ why: "missing" });
  await g.stop("Studio");
  expect(await g.start("Studio").where(sent)).toEqual({ gone: true });
});

test("the same file sent again and again while it goes over: every sending opens, and it lies there once", async () => {
  const g = group(["Studio", "Laptop"]), laptop = g.engines.get("Laptop")!, studio = g.engines.get("Studio")!, path = g.file("again.txt", "the same");
  const sent: string[] = [];
  for (let n = 0; n < 25; n++) { sent.push(id(await laptop.take({ from: { path }, name: "again.txt", by: "session" }))); await Bun.sleep(n % 5); }
  await until(async () => (await studio.list()).files.length === 25 && g.contents("Laptop") === 0);
  for (const one of sent) expect(await text(studio, one)).toBe("the same");
  expect(g.contents("Studio")).toBe(1);
});

test("a file the session may not read isn't kept", async () => {
  const g = group(["Studio"]), studio = g.engines.get("Studio")!;
  expect(await studio.take({ from: { path: g.file("private.txt", "p"), refused: async () => "one it may not read" }, name: "private.txt", by: "person" })).toEqual({ why: "missing" });
  expect((await studio.list()).files).toEqual([]);
});

test("beside an older MOSS everything stays as it was: nothing is lost, nothing fails", async () => {
  const g = group(["Studio", "Laptop"]);
  g.older.add("Studio");
  const laptop = g.engines.get("Laptop")!, sent = id(await laptop.take({ from: { path: g.file("g.txt", "g") }, name: "g.txt", by: "session" }));
  await Bun.sleep(60);
  expect([await text(laptop, sent), g.contents("Laptop")]).toEqual(["g", 1]);
  expect(await laptop.where("file_" + "1".repeat(32))).toEqual({ none: true });
  expect(await laptop.list()).toMatchObject({ on: "Studio", away: true });
});

test("a copy the engine's end cut off is made again, while the original is what it was", async () => {
  const g = group(["Studio"]);
  await g.stop("Studio");
  const path = g.file("h.txt", "whole"), st = statSync(path), changed = g.file("i.txt", "now other");
  const line = (n: string, of: string, mtimeMs: number) => JSON.stringify({ copying: { id: `file_${n.repeat(32)}`, name: "h.txt", size: 5, at: 1, by: "session", from: "Studio", of: { path: of, mtimeMs } } });
  mkdirSync(join(g.home("Studio"), "library"), { recursive: true });
  writeFileSync(join(g.home("Studio"), "library", "kept.jsonl"), `${line("a", path, st.mtimeMs)}\n${line("b", changed, 1)}\n{"copying":{"id":"fi`);
  const k = g.start("Studio");
  expect([await text(k, `file_${"a".repeat(32)}`), await k.where(`file_${"b".repeat(32)}`)]).toEqual(["whole", { none: true }]);
});

test("a copy the engine's end cut off, its original on a disk that isn't there at the next start: made once the disk is back", async () => {
  const g = group(["Studio"]);
  await g.stop("Studio");
  const path = g.file("j.txt", "whole"), st = statSync(path), one = `file_${"c".repeat(32)}`, old = `file_${"d".repeat(32)}`;
  const line = (id: string, of: string, at: number) => `${JSON.stringify({ copying: { id, name: "j.txt", size: 5, at, by: "session", from: "Studio", of: { path: of, mtimeMs: st.mtimeMs } } })}\n`;
  mkdirSync(join(g.home("Studio"), "library"), { recursive: true });
  writeFileSync(join(g.home("Studio"), "library", "kept.jsonl"), line(one, path, Date.now()) + line(old, path, 1));
  renameSync(path, `${path}.away`);
  expect(await g.start("Studio").where(one)).toEqual({ none: true });
  await g.stop("Studio");
  renameSync(`${path}.away`, path);
  const k = g.start("Studio");
  // (One sent more than a month before was given up.)
  expect([await text(k, one), await k.where(old)]).toEqual(["whole", { none: true }]);
});
