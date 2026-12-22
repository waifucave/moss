// Lane XC's pictures: the engine's copies of other computers' pictures and PDFs live in
// `<MOSS home>/remote-reads/<session>/` (the coordinator's ruling A on f0ff170e0's block: outside `run/`, which stays
// read-denied whole). Proven on the settings each OS profile draws, at every level:
// - no bot command or file tool of any session writes, creates, renames or deletes anything under remote-reads/;
// - remote-reads/ stays one whole read deny and only that one session's folder is allowed inside it (agent runtime
//   0.0.94's allowRead): another session's folder, made at any time, even while a command runs, stays unreadable; `run/` is one plain deny, whole (Linux's runtime then mounts an empty folder over it for a command's
//   whole life, so what `run/` gains later is never seen: tree-pictures.e2e.test.ts proves it live on macOS and Linux);
// - the folder's name is the engine's own session id (or its hash), one per id on a disk that folds letter case.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { LEVELS, type Os } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings, REMOTE_READS, remoteReadsFolder, remoteReadsName, rootCovered, sweepRemoteReads, withOwnRemoteReads } from "../../src/fence/sandbox-settings";
import { deniedWithAllows } from "../helpers/sandbox-glob";

const PROFILES: { os: Os; home: string; moss: string }[] = [
  { os: "macos", home: "/Users/me", moss: "/Users/me/.moss" },
  { os: "linux", home: "/home/me", moss: "/home/me/.moss" },
  { os: "windows", home: "C:\\Users\\me", moss: "C:\\Users\\me\\.moss" },
];
// The macOS and Linux profiles' temp folder: one of this file's own, so drawing a profile never walks the machine's /tmp.
const RR_TEMP = realpathSync(mkdtempSync(join(tmpdir(), "moss-rr-temp-")));
afterAll(() => rmSync(RR_TEMP, { recursive: true, force: true }));
const BOT = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" } as const;

/** A path as the deny lists' `/`-joined form compares it (Windows' `\` as `/`). */
const slash = (p: string) => p.replace(/\\/g, "/");
/** Whether `path` reads as denied under the deny and allow lists, as the runtime matches them (names fold on macOS and
 *  Windows; agent runtime 0.0.94: the deepest rule wins). */
const readDeniedWith = (r: { denyRead: readonly string[]; allowRead: readonly string[] }, path: string, os: Os) =>
  deniedWithAllows(r.denyRead.map(slash), r.allowRead.map(slash), slash(path), os === "linux" ? "linux" : "darwin");

describe("remote-reads: never written by a bot, read only by its own session; run/ denied whole", () => {
  for (const { os, home, moss } of PROFILES) {
    const p = os === "windows" ? win32 : posix;
    const fence = new MossFence({ os, home, mossHome: moss, temp: os === "windows" ? "C:\\Temp" : RR_TEMP, canonical: (x) => x });
    const reads = p.join(moss, REMOTE_READS);
    const run = p.join(moss, "run");
    const own = remoteReadsFolder(moss, "b_luna", os);
    for (const level of LEVELS) {
      test(`${os}, ${level}`, () => {
        expect(own).toBe(p.join(moss, "remote-reads", "b_luna"));
        const s = botSandboxSettings(fence.forCaller(BOT).policy(), {
          mossHome: moss, userHome: home, level, os, ...(os === "windows" ? { windows: true } : {}),
          ownFolders: [p.join(moss, "scratch", "luna"), p.join(moss, "bots", "luna")], pathFolders: [], list: () => [],
        });
        const allowWrite = s.filesystem?.allowWrite ?? [];
        const denyWrite = s.filesystem?.denyWrite ?? [];
        // Writable only inside an allowed root and under no deny (a deny always wins).
        const writable = (x: string) => allowWrite.some((a) => rootCovered(x, [a], os)) && !rootCovered(x, denyWrite, os);
        for (const x of [reads, own, p.join(own, "a.png"), p.join(reads, "b_nova", "a.png"), p.join(reads, "made-later"), p.join(run, "x")]) {
          expect([x, writable(x)]).toEqual([x, false]);
        }
        // Write-denied by name, whole: no root ever opens it.
        for (const x of [reads, p.join(reads, "anything", "x")]) expect([x, rootCovered(x, denyWrite, os)]).toEqual([x, true]);

        const before = s.filesystem?.denyRead ?? [];
        const after = withOwnRemoteReads(before, moss, own, os);
        // The deny list is unchanged: run/ and remote-reads/ each one plain deny, whole (never patterns: a late entry
        // stays out of a running command's sight). The one addition is the allow of this session's own folder.
        for (const list of [before, after.denyRead]) {
          expect(list.filter((d) => slash(d) === slash(run))).toHaveLength(1);
          expect(list.filter((d) => slash(d).startsWith(`${slash(run)}/`))).toEqual([]);
        }
        if (os === "windows") {
          // Windows keeps the pattern form (its fence takes no allowRead): remote-reads/ written out as every name but
          // this session's, no allow.
          expect(after.allowRead).toEqual([]);
          expect(after.denyRead.filter((d) => slash(d) === slash(reads))).toEqual([]);
        } else {
          expect(after.denyRead).toEqual([...before]);
          expect(after.denyRead.filter((d) => slash(d) === slash(reads))).toHaveLength(1);
          expect(after.denyRead.filter((d) => slash(d).startsWith(`${slash(reads)}/`))).toEqual([]);
          expect(after.allowRead).toEqual([own]);
        }
        for (const n of ["core.sock", "plugin-secrets/p/s/x", "agents", "erase-1", "headless.pid", "later.txt", "remote-reads/b_luna/a.png"]) {
          const x = p.join(run, n);
          expect([x, readDeniedWith(after, x, os)]).toEqual([x, true]);
        }
        // The session's own folder and what's in it: readable.
        for (const x of [own, p.join(own, "0f3c.png")]) expect([x, readDeniedWith(after, x, os)]).toEqual([x, false]);
        // Another session's folder (made now or later, by any spelling the disk keeps apart), and remote-reads/ itself:
        // denied, whatever the name.
        const others = ["b_nova", "b_lun", "b_luna2", "b_luna.x", "b_luna-1", "c_0123456789ab", "h-00", "_x", ".hidden", "-x", "x", "0", ...(os === "windows" ? [] : ["☃snow"]), remoteReadsName("b_Luna")];
        if (os === "linux") others.push("B_LUNA", "b_Luna");
        if (os !== "windows") expect([reads, readDeniedWith(after, reads, os)]).toEqual([reads, true]);
        for (const n of others) {
          for (const x of [p.join(reads, n), p.join(reads, n, "a.png")]) expect([x, readDeniedWith(after, x, os)]).toEqual([x, true]);
        }
      }, 20_000); // drawing the Linux profile takes seconds even over an empty temp folder (the draw's run-later denies and link chains steps)
    }
  }
});

describe("the start-up sweep (should-fix 2)", () => {
  test("files and links unlinked by exact path, each session's folder rmdir'ed; a link's target untouched; anything else left and logged", () => {
    const moss = realpathSync(mkdtempSync(join(tmpdir(), "moss-rr-sweep-")));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "moss-rr-outside-")));
    try {
      writeFileSync(join(outside, "keep.txt"), "kept");
      const root = join(moss, "remote-reads");
      mkdirSync(join(root, "b_luna"), { recursive: true });
      writeFileSync(join(root, "b_luna", "a.png"), "x");
      symlinkSync(join(outside, "keep.txt"), join(root, "b_luna", "l.png"));
      mkdirSync(join(root, "b_nova", "sub"), { recursive: true });
      writeFileSync(join(root, "b_nova", "b.png"), "x");
      symlinkSync(outside, join(root, "c_link"));
      const lines: string[] = [];
      sweepRemoteReads(moss, process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux", (l) => lines.push(l));
      expect(readdirSync(root).sort()).toEqual(["b_nova"]);
      expect(readdirSync(join(root, "b_nova"))).toEqual(["sub"]);
      expect(lines.some((l) => l.includes("sub"))).toBe(true);
      expect(readdirSync(outside)).toEqual(["keep.txt"]);
      expect(existsSync(root)).toBe(true);
      // The root a link: left as it is.
      rmSync(root, { recursive: true });
      symlinkSync(outside, root);
      sweepRemoteReads(moss, "linux", (l) => lines.push(l));
      expect(readdirSync(outside)).toEqual(["keep.txt"]);
      // Not there at the engine's start: made, 0700, so the whole-folder deny has a folder to hide from the start.
      rmSync(root);
      sweepRemoteReads(moss, "linux", (l) => lines.push(l));
      expect(lstatSync(root).isDirectory()).toBe(true);
      if (process.platform !== "win32") expect(lstatSync(root).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(moss, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("the folder's name", () => {
  test("the engine's id when plain lower case; any other id by its hash, so no two ids share a folder on a folding disk", () => {
    expect(remoteReadsName("b_luna")).toBe("b_luna");
    expect(remoteReadsName("c_0123456789ab")).toBe("c_0123456789ab");
    expect(remoteReadsName("b_pack--luna")).toBe("b_pack--luna");
    const upper = remoteReadsName("b_Luna");
    expect(upper).toMatch(/^h-[0-9a-f]{40}$/);
    expect(upper).not.toBe(remoteReadsName("b_luna"));
    expect(remoteReadsName("h-0")).toMatch(/^h-[0-9a-f]{40}$/);
    // Every name the engine makes is in the deny patterns' alphabet (letters, digits, `_`, `-`).
    for (const id of ["b_luna", "B_x", "☃", "a.b", "c_0123456789ab"]) expect(remoteReadsName(id)).toMatch(/^[a-z0-9_-]+$/);
    for (const odd of ["../x", "a/b", "a\\b", "", "x".repeat(97), "a.b", "con"]) expect(remoteReadsName(odd)).toMatch(/^h-[0-9a-f]{40}$/);
  });

  test("an own folder outside remote-reads changes nothing", () => {
    const before = ["/h/.moss/remote-reads", "/h/.moss/run", "/h/.moss/credentials"];
    expect(withOwnRemoteReads(before, "/h/.moss", "/h/.moss/scratch/luna", "linux")).toEqual({ denyRead: before, allowRead: [] });
    expect(withOwnRemoteReads(before, "/h/.moss", undefined, "linux")).toEqual({ denyRead: before, allowRead: [] });
    // remote-reads/ not denied: no allow is added (an allow only ever re-opens inside a deny).
    expect(withOwnRemoteReads(["/h/.moss/run"], "/h/.moss", "/h/.moss/remote-reads/b_luna", "linux")).toEqual({ denyRead: ["/h/.moss/run"], allowRead: [] });
  });
});
