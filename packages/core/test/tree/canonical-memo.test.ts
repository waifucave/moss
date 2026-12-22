// One fenced-set build's shared disk calls (`memoIo`, fence/canonical.ts): a path resolved through the memo is the path
// resolved straight from the disk, link by link, whatever else the same memo resolved before it; the fence's whole set
// built with it is the set built without it; and it asks the disk fewer times. Here, beside the holder's tests, so the
// `tree` jobs run it on Linux and Windows (and the macOS job, through the darwin-only helper).
import { afterAll, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalPath, diskIo, linksOnTheWay, memoIo, type CanonicalIo } from "../../src/fence/canonical";
import { MossFence } from "../../src/fence/fence";
import { onDarwin } from "../helpers/darwin-only";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const isWin = process.platform === "win32";
const dirLink = isWin ? "junction" : "dir";

/** A home with folder links, a file link chain, a link to nothing, a loop, `..` after a link and missing tails. */
function world() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "fc1-memo-")));
  temps.push(base);
  const u = join(base, "u");
  const moss = join(u, ".moss");
  const made: string[] = [];
  const link = (target: string, at: string, dir: boolean) => { try { symlinkSync(target, at, dir ? dirLink : "file"); made.push(at); } catch { /* this system refused it */ } };
  for (const d of [join(moss, "bots", "luna", "memory"), join(moss, "run"), join(u, "dotfiles", "git"), join(u, "work", "deep"), join(base, "elsewhere")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(u, "dotfiles", "gitconfig"), "[user]\n");
  writeFileSync(join(u, "dotfiles", "git", "config"), "[user]\n");
  writeFileSync(join(moss, "settings.json"), "{}");
  link(join(u, "dotfiles", "gitconfig"), join(u, "dotfiles", "gitconfig-2"), false);
  link(join(u, "dotfiles", "gitconfig-2"), join(u, ".gitconfig"), false);
  mkdirSync(join(u, ".config"), { recursive: true });
  link(join(u, "dotfiles", "git"), join(u, ".config", "git"), true);
  link(join(base, "elsewhere"), join(u, "work", "out"), true);
  link(join(u, "nothing-here"), join(u, "work", "dangling"), false);
  link(join(u, "work", "loop-b"), join(u, "work", "loop-a"), false);
  link(join(u, "work", "loop-a"), join(u, "work", "loop-b"), false);
  const paths = [
    u, moss, join(moss, "settings.json"), join(moss, "run", "x"), join(moss, "bots", "luna", "memory"),
    join(u, ".gitconfig"), join(u, ".config", "git", "config"), join(u, ".config", "git", "missing", "deeper"),
    join(u, "work", "out", "x.txt"), join(u, "work", "out", "..", "u", "work"), join(u, "work", "deep", "..", "deep", "n"),
    join(u, "work", "dangling"), join(u, "work", "dangling", "below"), join(u, "work", "loop-a"), join(u, "work", "loop-a", "x"),
    join(u, "WORK", "deep"), join(u, "missing", "a", "b"), join(base, "elsewhere"),
  ];
  return { base, u, moss, paths, made };
}

/** What a call gives: its value, or the name and message it threw (a loop's `TooManyLinks` with its hops). */
function outcome(fn: () => unknown): string {
  try { return JSON.stringify({ ok: fn() }); } catch (e) { return JSON.stringify({ err: (e as Error).name, message: (e as Error).message, hops: (e as { hops?: unknown }).hops }); }
}

function counting(io: CanonicalIo = diskIo): { io: CanonicalIo; calls: () => number } {
  let n = 0;
  return {
    io: { lstat: (p) => { n++; return io.lstat(p); }, readlink: (p) => { n++; return io.readlink(p); }, realpath: (p) => { n++; return io.realpath(p); } },
    calls: () => n,
  };
}

test("a path resolved through one build's memo is the path resolved from the disk, each path and in any order", () => {
  const w = world();
  const shared = memoIo();
  const backwards = memoIo();
  for (const p of w.paths) {
    const disk = outcome(() => canonicalPath(p));
    expect([p, outcome(() => canonicalPath(p, undefined, memoIo()))]).toEqual([p, disk]);
    expect([p, outcome(() => canonicalPath(p, undefined, shared))]).toEqual([p, disk]);
    const links = outcome(() => linksOnTheWay(p));
    expect([p, outcome(() => linksOnTheWay(p, undefined, shared))]).toEqual([p, links]);
  }
  for (const p of [...w.paths].reverse()) expect([p, outcome(() => canonicalPath(p, undefined, backwards))]).toEqual([p, outcome(() => canonicalPath(p))]);
  console.log(`FC1-MEMO ${onDarwin ? "macos" : process.platform} paths=${w.paths.length} links made=${w.made.length}`);
});

test("the memo keeps a refusal as it was: a missing path's lstat throws the same each time", () => {
  const w = world();
  const io = memoIo();
  const missing = join(w.u, "missing");
  const first = outcome(() => io.lstat(missing));
  expect(first).toContain("ENOENT");
  expect(outcome(() => io.lstat(missing))).toEqual(first);
  expect(io.lstat(w.u)).toBe(io.lstat(w.u));
  if (w.made.includes(join(w.u, ".gitconfig"))) expect(io.readlink(join(w.u, ".gitconfig"))).toBe(readlinkSync(join(w.u, ".gitconfig")));
  expect(io.realpath(w.moss)).toBe(realpathSync.native(w.moss));
  expect(io.lstat(w.moss).ino).toBe(lstatSync(w.moss).ino);
});

test("the fence's whole set built with the memo is the set built from the disk call by call", () => {
  const w = world();
  const memo = new MossFence({ home: w.u, mossHome: w.moss, bots: ["luna"], temp: join(w.base, "t"), instructionsOf: () => [] });
  const plain = new MossFence({
    home: w.u, mossHome: w.moss, bots: ["luna"], temp: join(w.base, "t"), instructionsOf: () => [],
    canonical: (p) => canonicalPath(p), linksOf: (p) => linksOnTheWay(p),
  });
  const a = memo.fencedSet(), b = plain.fencedSet();
  expect(a.length).toBeGreaterThan(50);
  expect(a).toEqual(b);
  // Links held under their own names come through the same.
  expect(a.filter((i) => (i.links ?? []).length > 0).length).toBe(b.filter((i) => (i.links ?? []).length > 0).length);
});

test("one build asks the disk fewer times with the memo, and a second pass through the same memo asks it nothing", () => {
  const w = world();
  const plain = counting();
  for (const p of w.paths) { outcome(() => canonicalPath(p, undefined, plain.io)); outcome(() => linksOnTheWay(p, undefined, plain.io)); }
  const disk = counting();
  const memo = memoIo(disk.io);
  for (const p of w.paths) { outcome(() => canonicalPath(p, undefined, memo)); outcome(() => linksOnTheWay(p, undefined, memo)); }
  const once = disk.calls();
  for (const p of w.paths) { outcome(() => canonicalPath(p, undefined, memo)); outcome(() => linksOnTheWay(p, undefined, memo)); }
  console.log(`FC1-MEMO ${onDarwin ? "macos" : process.platform} disk calls: plain=${plain.calls()} memo=${once} again=${disk.calls() - once}`);
  expect(once).toBeLessThan(plain.calls());
  expect(disk.calls()).toBe(once);
});
