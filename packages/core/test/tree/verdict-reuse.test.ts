// A run of a peer's writes (and reads) to one file, as a live folder's copy sends them: the fence's verdict on the run's
// first call is reused by the next calls for at most a second (`#fenceOrKept` in holder.ts), and the fence is asked again
// whenever the key no longer holds: another file under the same path, a level changed, a bot folder made, the person's
// read rules changed, another session, a name changed through the holder, the second gone. A refusal is never kept, and a
// call that may raise a card is never served from a kept verdict. Counted with the engine's fence (its fenced set built
// once per check), on a throwaway home; every OS (the `tree` jobs run this folder).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller, Level } from "@waifucave/moss-protocol";
import type { FencedPath } from "../../src/contracts/fence";
import { MossFence } from "../../src/fence/fence";
import { personReadRules } from "../../src/fence/person-reads";
import { LocalHolder, type HolderCall, type HolderPhases } from "../../src/tree/holder";
import { hostOs } from "../../src/tree/names";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

class CountingFence extends MossFence {
  builds = 0;
  #last: readonly FencedPath[] | undefined;
  override fencedSet(): readonly FencedPath[] {
    const set = super.fencedSet();
    if (set !== this.#last) this.builds++;
    this.#last = set;
    return set;
  }
}

const A = "home/Studio/work/a.txt";
const text = (t: string) => ({ encoding: "utf8" as const, text: t });
const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });

function setup(o: { rules?: () => string[]; phases?: (p: HolderPhases) => void } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-verdict-reuse-")));
  temps.push(base);
  const home = join(base, "u");
  const mossHome = join(home, ".moss");
  mkdirSync(join(home, "work"), { recursive: true });
  mkdirSync(join(mossHome, "bots"), { recursive: true });
  writeFileSync(join(home, "work", "a.txt"), "aaaaaaaa");
  const fence = new CountingFence({ home, mossHome });
  let level: Level = "automatic";
  const make = () => new LocalHolder({
    clock: { now: () => Date.now() }, name: () => "Studio", home, os: hostOs(), mossHome, botsRoot: join(mossHome, "bots"), fence,
    level: () => level, fileIdKey: new Uint8Array(32).fill(7), ...(o.phases ? { phases: o.phases } : {}),
    ...(o.rules ? { personReads: () => personReadRules({ user: o.rules!(), userHome: home, sdkHome: join(mossHome, "sdk") }) } : {}),
  });
  const h = make();
  const g = h.mountGrants.add({ device: "dev_a", session: "s_a", real: realpathSync.native(join(home, "work")), folder: "home/Studio/work", level: "automatic" });
  const as: Caller = { kind: "peer", device: "dev_a", sessionId: "s_a" };
  const change: HolderCall = { as, level: "automatic", grant: g.id };
  const read: HolderCall = { as };
  /** The fence builds `fn` caused. */
  const builds = async (fn: () => Promise<unknown>): Promise<number> => { const b0 = fence.builds; await fn(); return fence.builds - b0; };
  return { h, make, home, mossHome, fence, change, read, builds, setLevel: (l: Level) => { level = l; } };
}

describe("a peer's run of writes and reads reuses the fence's verdict, and only while its key holds", () => {
  test("five writes in a row to one file ask the fence once, and three reads once; every byte lands", async () => {
    const { h, home, change, read, builds } = setup();
    const w = await builds(async () => { for (let i = 0; i < 5; i++) await h.writeAt(A, i, text(String(i)), change); });
    const r = await builds(async () => { for (let i = 0; i < 3; i++) await h.read(A, { ...read, encoding: "base64" }); });
    console.log(`verdict reuse: 5 writes built the fenced set ${w} time(s), 3 reads ${r}`);
    // Once each, or twice where a slow runner let the second pass between calls: never once a call.
    expect(w).toBeLessThanOrEqual(2);
    expect(r).toBeLessThanOrEqual(2);
    expect(readFileSync(join(home, "work", "a.txt"), "utf8")).toBe("01234aaa");
  });

  test("a file replaced under the same path is fenced again, and the write goes into the new file", async () => {
    const { h, home, change, builds } = setup();
    await h.writeAt(A, 0, text("1"), change);
    writeFileSync(join(home, "work", "a.new"), "bbbbbbbb");
    renameSync(join(home, "work", "a.new"), join(home, "work", "a.txt"));
    const n = await builds(() => h.writeAt(A, 1, text("2"), change));
    console.log(`verdict reuse: after the file was replaced under its path, the next write built the fenced set ${n} time(s)`);
    expect(n).toBe(1);
    expect(readFileSync(join(home, "work", "a.txt"), "utf8")).toBe("b2bbbbbb");
  });

  test("a level lowered inside the window is fenced again (and judged at the new level)", async () => {
    const { h, change, builds, setLevel } = setup();
    await h.writeAt(A, 0, text("1"), change);
    setLevel("accept-edits");
    let e: { code?: string } | undefined;
    const n = await builds(async () => { e = await refusal(h.writeAt(A, 1, text("2"), change)); });
    console.log(`verdict reuse: after the level was lowered, the next write built the fenced set ${n} time(s); ${e === undefined ? "it went through" : `refused (${e.code})`}`);
    expect(n).toBe(1);
  });

  test("a bot folder made inside the window: the next write is fenced again, with the verdict a fresh holder gives", async () => {
    const { h, make, home, mossHome, change, builds } = setup();
    await h.writeAt(A, 0, text("1"), change);
    mkdirSync(join(mossHome, "bots", "newbot", "memory"), { recursive: true });
    let e: { code?: string } | undefined;
    const n = await builds(async () => { e = await refusal(h.writeAt(A, 1, text("2"), change)); });
    // A holder made now, with its own write grant (grants are each holder's): what the fence says of the call today.
    const f = make();
    const fg = f.mountGrants.add({ device: "dev_a", session: "s_a", real: realpathSync.native(join(home, "work")), folder: "home/Studio/work", level: "automatic" });
    const fresh = await refusal(f.writeAt(A, 2, text("3"), { ...change, grant: fg.id }));
    console.log(`verdict reuse: after a bot folder was made, the next write built the fenced set ${n} time(s); ${e === undefined ? "it went through" : `refused (${e.code})`}; a fresh holder: ${fresh === undefined ? "through" : fresh.code}`);
    expect(n).toBe(1);
    expect(e?.code).toBe(fresh?.code);
  });

  test("a change the fence tells of (a development folder turned on over the file's folder) inside the window: the next write is fenced again", async () => {
    const { h, home, fence, change, builds } = setup();
    await h.writeAt(A, 0, text("1"), change);
    fence.addDevFolder(join(home, "work"));
    let e: { code?: string } | undefined;
    const n = await builds(async () => { e = await refusal(h.writeAt(A, 1, text("2"), change)); });
    console.log(`verdict reuse: after a development folder was turned on, the next write built the fenced set ${n} time(s); ${e === undefined ? "it went through" : `refused (${e.code})`}`);
    expect(n).toBe(1);
  });

  test("the person's read rules changed inside the window: the next read is fenced again and refused", async () => {
    let rules: string[] = [];
    const { h, read } = setup({ rules: () => rules });
    await h.read(A, { ...read, encoding: "base64" });
    rules = ["Read(~/work/**)"];
    const e = await refusal(h.read(A, { ...read, encoding: "base64" }));
    console.log(`verdict reuse: after a read rule was added, the next read: ${e?.code}: ${e?.message?.slice(0, 100)}`);
    expect(e?.code).toBe("fenced");
  });

  test("another session of the same environment, a name changed through the holder, and a second gone each ask the fence again", async () => {
    const { h, home, change, builds } = setup();
    await h.writeAt(A, 0, text("1"), change);
    const other = await builds(() => h.writeAt(A, 1, text("2"), { ...change, as: { kind: "peer", device: "dev_a", sessionId: "s_b" } }).catch(() => undefined));
    writeFileSync(join(home, "work", "c.txt"), "c");
    await h.writeAt(A, 0, text("1"), change);
    await h.remove("home/Studio/work/c.txt", change).catch(() => undefined);
    const renamed = await builds(() => h.writeAt(A, 1, text("2"), change));
    await new Promise((r) => setTimeout(r, 1100));
    const later = await builds(() => h.writeAt(A, 2, text("3"), change));
    console.log(`verdict reuse: another session ${other}, after a removal ${renamed}, after 1.1 s ${later} build(s)`);
    expect([other, renamed, later]).toEqual([1, 1, 1]);
  });

  test("a create's verdict is kept for that path's first write and nothing else", async () => {
    const seen: HolderPhases[] = [];
    const { h, home, change, builds } = setup({ phases: (p) => seen.push(p) });
    const kept = async (): Promise<number> => { await new Promise((r) => setTimeout(r, 30)); return seen.filter((p) => p.op === "writeAt").at(-1)!.phases.find(([n]) => n === "kept")![1]; };
    const make = (p: string) => h.create(p, { ...change, exclusive: false });
    const NEW = "home/Studio/work/new.txt";
    await make(NEW);
    await h.writeAt(NEW, 0, text("hello"), change);
    const afterCreate = await kept();
    // Another path with no create of its own: judged by the fence as always.
    await h.writeAt(A, 0, text("1"), change);
    const noCreate = await kept();
    // A removal (any change of a name) drops it.
    await make(NEW);
    await h.remove("home/Studio/work/other.txt", change).catch(() => undefined);
    await h.writeAt(NEW, 0, text("again"), change);
    const afterRemove = await kept();
    // A file replaced under the path between the create and the write: the kept verdict meets another file at the open and the
    // fence is asked again before a byte goes through (`#confirmVerdict`); the bytes land in the new file.
    await make("home/Studio/work/swap.txt");
    writeFileSync(join(home, "work", "swap.new"), "zzzz");
    renameSync(join(home, "work", "swap.new"), join(home, "work", "swap.txt"));
    const swapped = await builds(() => h.writeAt("home/Studio/work/swap.txt", 0, text("S"), change));
    console.log(`verdict reuse: kept (1) or asked (0): the write after a create ${afterCreate}; a path with no create ${noCreate}; after a removal ${afterRemove}; a replaced file built the fenced set ${swapped} time(s)`);
    expect([afterCreate, noCreate, afterRemove]).toEqual([1, 0, 0]);
    expect(swapped).toBe(1);
    expect(readFileSync(join(home, "work", "new.txt"), "utf8")).toBe("again");
    expect(readFileSync(join(home, "work", "swap.txt"), "utf8")).toBe("Szzz");
  });

  test("a refusal is never kept, and a judged change that may raise a card is never served from a kept verdict", async () => {
    const { h, home, change, read, builds } = setup();
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, ".ssh", "id"), "k");
    const first = await refusal(h.read("home/Studio/.ssh/id", read));
    const second = await refusal(h.read("home/Studio/.ssh/id", read));
    await h.writeAt(A, 0, text("1"), change);
    const judged = await builds(() => h.writeAt(A, 1, text("2"), { as: change.as, level: "automatic" }).catch(() => undefined));
    console.log(`verdict reuse: a refused read, again: ${first?.code}, ${second?.code}; a judged write after a kept verdict built ${judged}`);
    expect(first?.code).toBe("fenced");
    expect(second?.code).toBe("fenced");
    expect(judged).toBe(2);
  });
});
