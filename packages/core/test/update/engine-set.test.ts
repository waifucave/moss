// The engine copy places the SET the engine runs with (update/engine-copy.ts): the engine, every file beside it
// (`engineSidecars`: plugin Bun, link sidecar, on macOS the process holder) and the bundled tree, staged, checked and swapped
// so a half-placed set is never what runs. Temp homes and stand-in files only; no engine is started.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { engineSidecars, SCREEN_APP_FILE, SCREEN_IDENTIFIER, type SidecarSpec } from "../../src/bundled-identities";
import { screenBinaryName } from "../../src/screen/binary";
import { WINFSP_PIN } from "../../src/mount/winfsp-pin";
import { compareBuilds, engineBinaryPath, engineVersionEnv, engineSidecarPaths, installedSetProblem, isNewerCopy, isSameCopy, locateEngineIn, placeEngine, placeEngineAsync, readEngineMarker, sidecarCopyRequirement, verifyBundleEngine, verifyStagedEngine, verifyStagedSidecar, type CopyPolicy, type EngineFs } from "../../src/update/engine-copy";
import { FileHeld, HELD_BUDGET_MS } from "../../src/platform/rename-retry";
import { EngineReleaseHome } from "../../src/update/release-home";
import { SCREEN, SCREEN_NAME, SCREEN_OPTIONAL, writeFolderEntry } from "./fixtures/folder-entry";
import { writeSidecars } from "./fixtures/sidecars";

const root = mkdtempSync(join(tmpdir(), "moss-ei-set-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

/** An app bundle of `platform`'s layout whose engine says it is `release` and whose every file's content names `tag`. */
function bundle(release: string, tag: string, platform: NodeJS.Platform = "linux", without: string[] = []): string {
  const dir = join(root, `app${n++}`);
  const src = locateEngineIn(dir, platform)!;
  mkdirSync(dirname(src.binary), { recursive: true });
  mkdirSync(join(src.tree, "x"), { recursive: true });
  writeFileSync(src.binary, `#!/bin/sh\necho "moss ${release}"\n# ${tag}\n`);
  chmodSync(src.binary, 0o755);
  writeSidecars(dirname(src.binary), tag);
  for (const f of without) rmSync(join(dirname(src.binary), f), { force: true });
  writeFileSync(join(src.tree, "x", "a.txt"), tag);
  return dir;
}

const homeOf = (): string => join(root, `home${n++}`);
const place = (home: string, dir: string, copy: { release: string; build?: string }, platform: NodeJS.Platform = "linux", verify?: { engine?: (s: string) => void; sidecar?: (s: string, f: string) => void }): void => {
  const src = locateEngineIn(dir, platform)!;
  placeEngine(home, { ...src, root: dir }, { ...copy, from: dir }, platform, verify?.engine, verify?.sidecar);
};
const read = (p: string): string => readFileSync(p, "utf8");
/** The list's FILE entries (a folder entry has no content to read as one: the folder rows below read it). */
const fileSpecs = (platform: NodeJS.Platform): SidecarSpec[] => engineSidecars(platform).filter((s) => s.folder !== true);
/** Linux's placed set: the engine, each sidecar and the tree's one file (the explicit file-name list in the first row, "the set a copy places", is what pins the count). */
const LINUX_SET_SIZE = fileSpecs("linux").length + 2;
/** Every file of the placed set, by name, as `[name, content]`: the engine, each sidecar and the tree's one file. */
const setOf = (home: string, platform: NodeJS.Platform = "linux"): [string, string][] => [
  ["moss-core", read(engineBinaryPath(home, platform))],
  ...fileSpecs(platform).map((s): [string, string] => [s.file, read(join(dirname(engineBinaryPath(home, platform)), s.file))]),
  ["plugins/x/a.txt", read(join(home, "bin", "plugins", "x", "a.txt"))],
];
const tagsOf = (home: string, platform: NodeJS.Platform = "linux"): string[] => setOf(home, platform).map(([, c]) => c.trim().split(/\s+/).at(-1)!);
const ls = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
const leftovers = (home: string): string[] => [...ls(join(home, "bin", "daemon")), ...ls(join(home, "bin"))].filter((f) => f.endsWith(".new") || f.startsWith(".verify-"));

describe("the set a copy places", () => {
  test("the engine, every sidecar of the OS and the tree land under bin/, runnable, with the marker written", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const home = homeOf();
      place(home, bundle("1.0.0", "a", platform), { release: "1.0.0", build: "20261120100000" }, platform);
      expect(engineSidecars(platform).map((s) => s.file)).toEqual(platform === "darwin" ? ["moss-plugin-bun", "moss-link", "moss-process-holder", "moss-mount", "MOSS Screen.app"] : platform === "win32" ? ["moss-plugin-bun.exe", "moss-link.exe", "moss-conpty.exe", "moss-screen.exe", "srt-win.exe", "moss-mount.exe", WINFSP_PIN.file] : ["moss-plugin-bun", "moss-link", "moss-screen"]);
      expect(tagsOf(home, platform)).toEqual(Array(fileSpecs(platform).length + 2).fill("a"));
      for (const p of [engineBinaryPath(home, platform), ...engineSidecarPaths(home, platform).filter((p) => !p.endsWith(".app"))]) expect(lstatSync(p).mode & 0o111).not.toBe(0);
      expect(readEngineMarker(home)).toMatchObject({ release: "1.0.0", build: "20261120100000" });
      expect(leftovers(home)).toEqual([]);
    }
  });

  test("Windows, one disk: the home's files are second names of the app's, no room is asked, and replacing an app file leaves the home's", () => {
    const home = homeOf(), dir = bundle("1.0.0", "one", "win32");
    const src = locateEngineIn(dir, "win32")!;
    placeEngine(home, { ...src, root: dir }, { release: "1.0.0", from: dir }, "win32", undefined, undefined, { rename: renameSync, remove: (p: string) => rmSync(p, { recursive: true, force: true }), free: () => 0 });
    const app = join(src.tree, "x", "a.txt"), kept = join(home, "bin", "plugins", "x", "a.txt");
    expect([statSync(kept).ino === statSync(app).ino, statSync(engineBinaryPath(home, "win32")).ino === statSync(src.binary).ino]).toEqual([true, true]);
    // As the installers do: the name goes, then a new file is made under it.
    rmSync(app);
    writeFileSync(app, "two");
    expect(read(kept)).toBe("one");
  });

  test("a disk with too little room refuses the copy before a byte is written, saying how much is missing; a disk that clones isn't asked", () => {
    const home = homeOf(), dir = bundle("1.0.0", "one");
    const src = { ...locateEngineIn(dir, "linux")!, root: dir }, copy = { release: "1.0.0", from: dir };
    const fs = (free: number, clones: boolean) => ({ rename: renameSync, remove: (p: string) => rmSync(p, { recursive: true, force: true }), free: () => free, clones: () => clones });
    expect(() => placeEngine(home, src, copy, "linux", undefined, undefined, fs(1024, false))).toThrow(/^there isn't room for MOSS's engine on the disk holding .*: free \d+\.\d MB more$/);
    expect([existsSync(engineBinaryPath(home, "linux")), leftovers(home)]).toEqual([false, []]);
    placeEngine(home, src, copy, "linux", undefined, undefined, fs(1024, true));
    expect(tagsOf(home)).toEqual(setOf(home).map(() => "one"));
  });

  test("only the files engineSidecars names are placed: a stranger in the bundle's folder is not", () => {
    const home = homeOf();
    const dir = bundle("1.0.0", "a");
    writeFileSync(join(dirname(locateEngineIn(dir, "linux")!.binary), "evil"), "x");
    place(home, dir, { release: "1.0.0" });
    expect(existsSync(join(home, "bin", "daemon", "evil"))).toBe(false);
    // Linux has no process holder: it isn't placed there either, even when the bundle holds one.
    expect(existsSync(join(home, "bin", "daemon", "moss-process-holder"))).toBe(false);
  });

  test("a second copy swaps the whole set and keeps each old file aside as .old", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0", build: "1" });
    place(home, bundle("1.0.1", "b"), { release: "1.0.1", build: "1" });
    expect(tagsOf(home)).toEqual(Array(LINUX_SET_SIZE).fill("b"));
    for (const f of ["moss-core", "moss-plugin-bun", "moss-link"]) expect(read(join(home, "bin", "daemon", `${f}.old`))).toContain(f === "moss-core" ? "# a" : " a");
    expect(read(join(home, "bin", "plugins.old", "x", "a.txt"))).toBe("a");
    expect(readEngineMarker(home)).toMatchObject({ release: "1.0.1" });
    expect(leftovers(home)).toEqual([]);
  });
});

describe("an optional sidecar (Windows' moss-conpty.exe)", () => {
  test("a Windows bundle without the helper is still placed whole, and the installed set is intact", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a", "win32", ["moss-conpty.exe"]), { release: "1.0.0" }, "win32");
    expect(existsSync(join(home, "bin", "daemon", "moss-conpty.exe"))).toBe(false);
    expect(read(join(home, "bin", "daemon", "moss-link.exe"))).toContain(" a");
    expect(installedSetProblem(home, { platform: "win32", profile: "dist", developerId: true, records: () => [] })).toBeUndefined();
    expect(readEngineMarker(home)).toMatchObject({ release: "1.0.0" });
    expect(leftovers(home)).toEqual([]);
  });

  test("an upgrade from a bundle without it to one with it ends with the helper beside the engine", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old", "win32", ["moss-conpty.exe"]), { release: "1.0.0" }, "win32");
    place(home, bundle("1.1.0", "new", "win32"), { release: "1.1.0" }, "win32");
    expect(tagsOf(home, "win32")).toEqual(Array(fileSpecs("win32").length + 2).fill("new"));
    expect(read(join(home, "bin", "daemon", "moss-conpty.exe"))).toContain(" new");
    expect(readEngineMarker(home)).toMatchObject({ release: "1.1.0" });
    expect(leftovers(home)).toEqual([]);
  });

  test("an installed helper the new bundle doesn't carry is removed: that exact file only, in the engine's own folder", () => {
    const home = homeOf();
    const daemon = join(home, "bin", "daemon");
    place(home, bundle("1.0.0", "old", "win32"), { release: "1.0.0" }, "win32");
    expect(existsSync(join(daemon, "moss-conpty.exe"))).toBe(true);
    writeFileSync(join(daemon, "moss-conpty.exe.keep"), "mine");
    writeFileSync(join(daemon, "moss-other.exe"), "mine");
    place(home, bundle("1.1.0", "new", "win32", ["moss-conpty.exe"]), { release: "1.1.0" }, "win32");
    expect(existsSync(join(daemon, "moss-conpty.exe"))).toBe(false);
    expect(read(join(daemon, "moss-conpty.exe.keep"))).toBe("mine");
    expect(read(join(daemon, "moss-other.exe"))).toBe("mine");
    expect(read(join(daemon, "moss-link.exe"))).toContain(" new");
    expect(installedSetProblem(home, { platform: "win32", profile: "dist", developerId: true, records: () => [] })).toBeUndefined();
    expect(leftovers(home)).toEqual([]);
  });

  test("a helper that is a link, not a regular file, is left alone", () => {
    if (process.platform === "win32") return;
    const home = homeOf();
    const daemon = join(home, "bin", "daemon");
    place(home, bundle("1.0.0", "old", "win32", ["moss-conpty.exe"]), { release: "1.0.0" }, "win32");
    const outside = join(root, `outside${n++}`);
    writeFileSync(outside, "not the engine's");
    symlinkSync(outside, join(daemon, "moss-conpty.exe"));
    place(home, bundle("1.1.0", "new", "win32", ["moss-conpty.exe"]), { release: "1.1.0" }, "win32");
    expect(lstatSync(join(daemon, "moss-conpty.exe")).isSymbolicLink()).toBe(true);
    expect(read(outside)).toBe("not the engine's");
  });

  test("the stale step does nothing when the engine's own folder is a link, not a plain folder", () => {
    if (process.platform === "win32") return;
    const home = homeOf();
    const outside = join(root, `outside${n++}`);
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "moss-conpty.exe"), "not the engine's");
    mkdirSync(join(home, "bin"), { recursive: true });
    symlinkSync(outside, join(home, "bin", "daemon"));
    try { place(home, bundle("1.1.0", "new", "win32", ["moss-conpty.exe"]), { release: "1.1.0" }, "win32"); } catch { /* whatever the placement does through the link, the stale step must not */ }
    expect(read(join(outside, "moss-conpty.exe"))).toBe("not the engine's");
  });

  test("a removal that is followed by a failed swap is put back", () => {
    const home = homeOf();
    const daemon = join(home, "bin", "daemon");
    place(home, bundle("1.0.0", "old", "win32"), { release: "1.0.0" }, "win32");
    const next = bundle("1.1.0", "new", "win32", ["moss-conpty.exe"]);
    const marker = join(home, "bin", "engine.json");
    // The marker is the last write: a directory in its place fails it after the sidecars are swapped.
    rmSync(marker, { force: true });
    mkdirSync(marker, { recursive: true });
    mkdirSync(join(marker, "x"));
    expect(() => place(home, next, { release: "1.1.0" }, "win32")).toThrow();
    expect(read(join(daemon, "moss-conpty.exe"))).toContain(" old");
  });

  test("a sidecar that is optional only on Windows is a refusal on another OS when missing (the platform is the copy's own)", () => {
    const home = homeOf();
    const dir = bundle("1.0.0", "a", "linux");
    const src = locateEngineIn(dir, "linux")!;
    const missing = join(dirname(src.binary), "moss-conpty.exe");
    rmSync(missing, { force: true });
    expect(() => placeEngine(home, { ...src, sidecars: [...src.sidecars, missing], root: dir }, { release: "1.0.0", from: dir }, "linux")).toThrow("moss-conpty.exe is missing from the bundle");
    placeEngine(home, { ...src, sidecars: [...src.sidecars, missing], root: dir }, { release: "1.0.0", from: dir }, "win32");
  });

  test("the required sidecars stay required on Windows", () => {
    const home = homeOf();
    expect(() => place(home, bundle("1.0.0", "a", "win32", ["moss-link.exe"]), { release: "1.0.0" }, "win32")).toThrow("moss-link.exe is missing from the bundle");
    place(home, bundle("1.0.0", "a", "win32", ["moss-conpty.exe"]), { release: "1.0.0" }, "win32");
    rmSync(join(home, "bin", "daemon", "moss-link.exe"));
    expect(installedSetProblem(home, { platform: "win32", profile: "dist", developerId: true, records: () => [] })).toContain("moss-link.exe is missing");
  });
});

describe("a copy that can't be placed whole leaves the old set running", () => {
  const before = (home: string, platform: NodeJS.Platform = "linux") => ({ set: setOf(home, platform), marker: readEngineMarker(home) });

  test("a sidecar missing from the bundle is a refusal that names it; the installed set, tree and marker are as they were", () => {
    for (const [platform, missing] of [["linux", "moss-plugin-bun"], ["linux", "moss-link"], ["darwin", "moss-process-holder"]] as const) {
      const home = homeOf();
      place(home, bundle("1.0.0", "old", platform), { release: "1.0.0" }, platform);
      const was = before(home, platform);
      expect(() => place(home, bundle("1.1.0", "new", platform, [missing]), { release: "1.1.0" }, platform)).toThrow(`${missing} is missing from the bundle`);
      expect(before(home, platform)).toEqual(was);
      expect(leftovers(home)).toEqual([]);
    }
  });

  test("a sidecar whose staged bytes fail their check is refused before any rename; the engine's own failing check is too", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old"), { release: "1.0.0" });
    const was = before(home);
    expect(() => place(home, bundle("1.1.0", "new"), { release: "1.1.0" }, "linux", { sidecar: (_s, f) => { if (f === "moss-link") throw new Error("moss-link's code signature isn't MOSS's"); } })).toThrow("moss-link's code signature");
    expect(before(home)).toEqual(was);
    expect(() => place(home, bundle("1.1.0", "new"), { release: "1.1.0" }, "linux", { engine: () => { throw new Error("the engine copy's code signature isn't MOSS's"); } })).toThrow("the engine copy's code signature");
    expect(before(home)).toEqual(was);
    expect(leftovers(home)).toEqual([]);
  });

  test("a sidecar that is a link out of the bundle, or to another file of it, names nothing", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old"), { release: "1.0.0" });
    const was = before(home);
    const elsewhere = join(root, `outside${n++}`);
    writeFileSync(elsewhere, "planted");
    const out = bundle("1.1.0", "new");
    const folder = dirname(locateEngineIn(out, "linux")!.binary);
    rmSync(join(folder, "moss-link"));
    symlinkSync(elsewhere, join(folder, "moss-link"));
    expect(() => place(home, out, { release: "1.1.0" })).toThrow(/leads outside|isn't a file beside the engine/);
    // Inside the bundle, but another file of it: the core's own bytes under the link sidecar's name.
    const inside = bundle("1.1.0", "new");
    const folder2 = dirname(locateEngineIn(inside, "linux")!.binary);
    rmSync(join(folder2, "moss-link"));
    symlinkSync(join(folder2, "moss-core"), join(folder2, "moss-link"));
    expect(() => place(home, inside, { release: "1.1.0" })).toThrow("isn't a file beside the engine");
    // The same two with no root (the app's own `engine install`, which has none): still refused.
    const src = locateEngineIn(inside, "linux")!;
    expect(() => placeEngine(home, src, { release: "1.1.0", from: inside }, "linux")).toThrow("isn't a file beside the engine");
    expect(before(home)).toEqual(was);
  });

  test("a rename that fails part-way is undone: every file, the tree and the marker are the old ones", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old"), { release: "1.0.0", build: "1" });
    const was = before(home);
    // The marker is written after every rename: a folder where its temp file goes makes that write fail with the set swapped.
    mkdirSync(join(home, "bin", `engine.json.${process.pid}.tmp`));
    expect(() => place(home, bundle("1.1.0", "new"), { release: "1.1.0", build: "2" })).toThrow();
    expect(before(home)).toEqual(was);
    expect(tagsOf(home)).toEqual(Array(LINUX_SET_SIZE).fill("old"));
    expect(leftovers(home)).toEqual([]);
    rmSync(join(home, "bin", `engine.json.${process.pid}.tmp`), { recursive: true });
    // And the next install, with the obstacle gone, places the set.
    place(home, bundle("1.1.0", "new"), { release: "1.1.0", build: "2" });
    expect(tagsOf(home)).toEqual(Array(LINUX_SET_SIZE).fill("new"));
  });

  test("a first install that fails leaves nothing under bin/daemon", () => {
    const home = homeOf();
    expect(() => place(home, bundle("1.0.0", "a", "linux", ["moss-link"]), { release: "1.0.0" })).toThrow();
    expect(existsSync(engineBinaryPath(home))).toBe(false);
    expect(readEngineMarker(home)).toBeUndefined();
    expect(ls(join(home, "bin", "daemon"))).toEqual([]);
  });
});

describe("a copy that was stopped part-way goes on where it stopped", () => {
  const TREE = 12;
  /** A bundle with more files in its tree: `x/0.txt` … beside the one every bundle has. */
  function bigger(release: string, tag: string): string {
    const dir = bundle(release, tag);
    for (let i = 0; i < TREE; i++) writeFileSync(join(locateEngineIn(dir, "linux")!.tree, "x", `${i}.txt`), `${i} ${tag}`);
    return dir;
  }
  const all = LINUX_SET_SIZE + TREE;
  const cut = (home: string, dir: string, release: string, at: number): void => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "fixtures", "cut-copy.ts"), home, dir, release, String(at)], { stdout: "ignore", stderr: "pipe" });
    if (r.exitCode === 0) throw new Error("the copy wasn't stopped");
    expect(r.stderr.toString()).toBe("");
  };
  /** Places it here, and says which files were copied and which were read for their hash. */
  function goOn(home: string, dir: string, release: string): { copied: string[]; hashed: string[] } {
    const copied: string[] = [], hashed: string[] = [];
    placeEngine(home, { ...locateEngineIn(dir, "linux")!, root: dir }, { release, from: dir }, "linux", undefined, undefined, {
      rename: renameSync, remove: (p) => rmSync(p, { recursive: true, force: true }),
      copy(from, to) { copied.push(from); copyFileSync(from, to); },
      hash(p) { hashed.push(p); return readFileSync(p, "hex"); },
    });
    return { copied, hashed };
  }
  const whole = (home: string, tag: string): void => {
    expect(new Set(tagsOf(home))).toEqual(new Set([tag]));
    for (let i = 0; i < TREE; i++) expect(read(join(home, "bin", "plugins", "x", `${i}.txt`))).toBe(`${i} ${tag}`);
    expect(ls(join(home, "bin", "plugins", "x"))).toHaveLength(TREE + 1);
    expect(leftovers(home)).toEqual([]);
    expect(existsSync(join(home, "bin", ".staging.jsonl"))).toBe(false);
  };

  test("a cut in the middle: the installed set stays, the finished files are kept and the rest is copied", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old"), { release: "1.0.0" });
    const dir = bigger("1.1.0", "new");
    cut(home, dir, "1.1.0", 9);
    expect(new Set(tagsOf(home))).toEqual(new Set(["old"]));
    expect(readEngineMarker(home)?.release).toBe("1.0.0");
    const { copied, hashed } = goOn(home, dir, "1.1.0");
    expect(copied).toHaveLength(all - 8);
    expect(hashed).toHaveLength(2 * 8);
    whole(home, "new");
    expect(readEngineMarker(home)?.release).toBe("1.1.0");
  });

  test("cut after cut it comes to its end, and a file is read for its hash once", () => {
    const home = homeOf(), dir = bigger("1.1.0", "new");
    // Each try gets three files further.
    for (let i = 0; i < 4; i++) cut(home, dir, "1.1.0", 4);
    const { copied, hashed } = goOn(home, dir, "1.1.0");
    expect(copied).toHaveLength(all - 12);
    // Only the last try's three are still to be compared.
    expect(hashed).toHaveLength(2 * 3);
    whole(home, "new");
  });

  test("a staged file that isn't the bundle's, and one the bundle hasn't, are not kept", () => {
    const home = homeOf(), dir = bigger("1.1.0", "new");
    cut(home, dir, "1.1.0", 5);
    const staged = join(home, "bin", "daemon", "moss-core.new"), at = lstatSync(staged);
    writeFileSync(staged, read(staged).replace("new", "bad"));
    utimesSync(staged, at.atimeMs / 1000, at.mtimeMs / 1000);
    mkdirSync(join(home, "bin", "plugins.new", "x"), { recursive: true });
    writeFileSync(join(home, "bin", "plugins.new", "x", "stranger.txt"), "s");
    expect(goOn(home, dir, "1.1.0").copied).toHaveLength(all - 3);
    whole(home, "new");
  });

  test("another copy starts afresh, and so does one that was refused", () => {
    const home = homeOf();
    cut(home, bigger("1.1.0", "older"), "1.1.0", 9);
    const dir = bigger("1.2.0", "new");
    expect(() => place(home, dir, { release: "1.2.0" }, "linux", { engine: () => { throw new Error("refused"); } })).toThrow("refused");
    const { copied, hashed } = goOn(home, dir, "1.2.0");
    expect(copied).toHaveLength(all);
    expect(hashed).toEqual([]);
    whole(home, "new");
  });
});

describe("a file another program holds (Windows: a virus scanner reading a new file, or the image of a program that just ran)", () => {
  const held = (code: string, path: string) => Object.assign(new Error(`${code}: resource busy or locked, '${path}'`), { code });
  /** The real steps, but `refuse` says which are refused and how often; the waits are counted, not slept. */
  function busyFs(refuse: (step: "rename" | "remove", path: string) => string | undefined): EngineFs & { waited: number } {
    const fs = {
      waited: 0,
      rename(from: string, to: string) { const c = refuse("rename", from); if (c !== undefined) throw held(c, from); renameSync(from, to); },
      remove(p: string) { const c = refuse("remove", p); if (c !== undefined) throw held(c, p); rmSync(p, { recursive: true, force: true }); },
      sleep(ms: number) { fs.waited += ms; },
    };
    return fs;
  }
  const placeWith = (home: string, dir: string, copy: { release: string; build?: string }, platform: NodeJS.Platform, fs: EngineFs, verify?: (s: string) => void) => {
    const src = locateEngineIn(dir, platform)!;
    placeEngine(home, { ...src, root: dir }, { ...copy, from: dir }, platform, verify, undefined, fs);
  };

  test("the new engine held for a moment is waited for, and the set is placed whole", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old", "win32"), { release: "1.0.0" }, "win32");
    let refused = 0;
    const fs = busyFs((step, p) => (step === "rename" && p.endsWith("moss-core.exe.new") && refused < 4 ? (refused++, refused % 2 === 0 ? "EPERM" : "EBUSY") : undefined));
    placeWith(home, bundle("1.1.0", "new", "win32"), { release: "1.1.0" }, "win32", fs);
    expect(refused).toBe(4);
    expect(new Set(tagsOf(home, "win32"))).toEqual(new Set(["new"]));
    expect(readEngineMarker(home)?.release).toBe("1.1.0");
    expect(leftovers(home)).toEqual([]);
  });

  test("an engine that stays held is given up after the one bounded wait, in a plain sentence; the old set is whole again", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old", "win32"), { release: "1.0.0" }, "win32");
    const fs = busyFs((_step, p) => (p.endsWith("moss-core.exe.new") && existsSync(p) ? "EBUSY" : undefined));
    let err: unknown;
    try { placeWith(home, bundle("1.1.0", "new", "win32"), { release: "1.1.0" }, "win32", fs); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(FileHeld);
    expect((err as Error).message).toBe("moss-core.exe can't be changed: another program still holds it after 6 s (often a virus scanner checking a new file), or MOSS may not write there. Try again in a minute (EBUSY)");
    expect(new Set(tagsOf(home, "win32"))).toEqual(new Set(["old"]));
    expect(readEngineMarker(home)?.release).toBe("1.0.0");
    // The swap's wait, and the clearing's own: each at most the budget.
    expect(fs.waited).toBe(2 * HELD_BUDGET_MS);
    // What stayed goes at the next install, which places the set.
    place(home, bundle("1.1.0", "new", "win32"), { release: "1.1.0" }, "win32");
    expect(new Set(tagsOf(home, "win32"))).toEqual(new Set(["new"]));
    expect(leftovers(home)).toEqual([]);
  });

  test("the engine placing its own next copy waits with its main thread free: other work runs between the tries, nothing blocks, and the end is the same", async () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old", "win32"), { release: "1.0.0" }, "win32");
    const dir = bundle("1.1.0", "new", "win32");
    const src = { ...locateEngineIn(dir, "win32")!, root: dir };
    let refused = 0, other = 0, paused = 0;
    const free = (fs: EngineFs): EngineFs => ({ ...fs, sleep: () => { throw new Error("the main thread was held"); }, pause: async (ms) => { paused += ms; await Bun.sleep(1); } });
    const timer = setInterval(() => { other++; }, 1);
    try {
      const moment = busyFs((step, p) => (step === "rename" && p.endsWith("moss-core.exe.new") && refused < 6 ? (refused++, "EBUSY") : undefined));
      let verified = 0;
      await placeEngineAsync(home, src, { release: "1.1.0", from: dir }, "win32", () => { if (verified++ === 0) throw held("EBUSY", "moss-core.exe.new"); }, undefined, undefined, free(moment));
      expect([refused, verified]).toEqual([6, 2]);
      expect(other).toBeGreaterThan(0);
      expect(new Set(tagsOf(home, "win32"))).toEqual(new Set(["new"]));
      // held to the end: the sentence, and the set in use is whole
      paused = 0;
      const stays = busyFs((step, p) => (step === "rename" && p.endsWith("moss-core.exe.new") ? "EBUSY" : undefined));
      await expect(placeEngineAsync(home, src, { release: "1.2.0", from: dir }, "win32", undefined, undefined, undefined, free(stays))).rejects.toThrow("another program still holds it after 6 s");
      expect(paused).toBe(HELD_BUDGET_MS);
      expect(readEngineMarker(home)?.release).toBe("1.1.0");
      expect(existsSync(engineBinaryPath(home, "win32"))).toBe(true);
    } finally {
      clearInterval(timer);
    }
  });

  test("a copy that is refused says why, also when its staged file can't be cleared", () => {
    const home = homeOf();
    const fs = busyFs((_step, p) => (p.endsWith("moss-core.exe.new") && existsSync(p) ? "EBUSY" : undefined));
    expect(() => placeWith(home, bundle("1.0.0", "a", "win32"), { release: "1.0.0" }, "win32", fs, () => { throw new Error("the engine copy says nothing, not release 1.0.0"); })).toThrow("the engine copy says nothing, not release 1.0.0");
    expect(existsSync(engineBinaryPath(home, "win32"))).toBe(false);
  });

  test("an error that is not a held file stands at once, and elsewhere than on Windows a refusal does too", () => {
    for (const [platform, code] of [["win32", "ENOSPC"], ["linux", "EPERM"], ["darwin", "EACCES"]] as const) {
      const home = homeOf();
      const fs = busyFs((step, p) => (step === "rename" && /moss-core(\.exe)?\.new$/.test(p) ? code : undefined));
      expect(() => placeWith(home, bundle("1.0.0", "a", platform), { release: "1.0.0" }, platform, fs)).toThrow(code);
      expect(fs.waited).toBe(0);
      expect(leftovers(home)).toEqual([]);
    }
  });
});

/** A policy whose `check` is told what each requirement is asked of which path (macOS). */
function policy(over: Partial<CopyPolicy> = {}): CopyPolicy {
  return { platform: "darwin", profile: "dist", developerId: true, records: () => [], check: () => true, ...over };
}

describe("the checks cover the set", () => {
  test("each staged sidecar is asked its own identifier's requirement; the engine its own", () => {
    const asked: string[] = [];
    const p = policy({ check: (path, req) => { asked.push(`${path.split("/").at(-1)}|${/identifier "([^"]+)"/.exec(req)![1]}`); return true; } });
    verifyStagedSidecar("/x/moss-plugin-bun.new", "moss-plugin-bun", p);
    verifyStagedSidecar("/x/moss-link.new", "moss-link", p);
    verifyStagedSidecar("/x/moss-process-holder.new", "moss-process-holder", p);
    expect(asked).toEqual(["moss-plugin-bun.new|com.waifucave.moss.core.plugin-bun", "moss-link.new|com.waifucave.moss.core.link", "moss-process-holder.new|com.waifucave.moss.core.process-holder"]);
    asked.length = 0;
    verifyStagedSidecar("/x/moss-link.new", "moss-link", policy({ profile: "dev", developerId: false, check: (path, req) => { asked.push(req); return true; } }));
    expect(asked[0]).toContain('identifier "com.waifucave.moss.core.link.dev"');
    expect(asked[0]).not.toContain("1.2.840.113635.100.6.1.13");
    expect(() => verifyStagedSidecar("/x/stranger", "stranger", policy())).toThrow("isn't one of the files");
    // A requirement that fails refuses, naming the file.
    expect(() => verifyStagedSidecar("/x/moss-link.new", "moss-link", policy({ check: () => false }))).toThrow("moss-link's code signature isn't MOSS's");
    // Not macOS: no signature to ask, so no check is made.
    verifyStagedSidecar("/x/moss-link.new", "moss-link", policy({ platform: "linux", check: () => { throw new Error("asked"); } }));
  });

  test("verifyBundleEngine stages and checks every file of the set before release.bring waits; a missing or failing one refuses it, and the scratch is gone", () => {
    const home = homeOf();
    mkdirSync(join(home, "bin"), { recursive: true });
    const seen: string[] = [];
    const ok = policy({ versionOf: () => "moss 1.1.0", check: (path) => { seen.push(path.split("/").at(-1)!); return true; } });
    verifyBundleEngine(home, bundle("1.1.0", "n", "darwin"), "1.1.0", ok);
    expect(seen.sort()).toEqual(["moss-core", "moss-link", "moss-mount", "moss-plugin-bun", "moss-process-holder"]);
    expect(() => verifyBundleEngine(home, bundle("1.1.0", "n", "darwin", ["moss-process-holder"]), "1.1.0", ok)).toThrow("moss-process-holder is missing from the bundle");
    expect(() => verifyBundleEngine(home, bundle("1.1.0", "n", "darwin"), "1.1.0", policy({ versionOf: () => "moss 1.1.0", check: (path) => !path.endsWith("moss-link") }))).toThrow("moss-link's code signature isn't MOSS's");
    expect(() => verifyBundleEngine(home, bundle("1.1.0", "n", "darwin"), "1.1.0", policy({ versionOf: () => "moss 1.1.0", check: (path) => !path.endsWith("moss-core") }))).toThrow("the engine copy's code signature");
    expect(leftovers(home)).toEqual([]);
  });

  test("installedSetProblem: whole, a file missing, a link, a file failing its requirement", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a", "darwin"), { release: "1.0.0" }, "darwin");
    expect(installedSetProblem(home, policy())).toBeUndefined();
    expect(installedSetProblem(home, policy({ check: (path) => !path.endsWith("moss-plugin-bun") }))).toBe("moss-plugin-bun's code signature isn't MOSS's");
    const link = join(home, "bin", "daemon", "moss-link");
    rmSync(link);
    expect(installedSetProblem(home, policy())).toContain("moss-link is missing");
    symlinkSync(join(home, "bin", "daemon", "moss-core"), link);
    expect(installedSetProblem(home, policy())).toContain("moss-link is missing");
    expect(installedSetProblem(homeOf(), policy())).toContain("moss-core is missing");
  });
});

describe("the environment a staged engine's --version runs in", () => {
  const source = { PATH: "/usr/bin", HOME: "/tmp/h", MOSS_TEST_KEYCHAIN: "/tmp/k", MOSS_HOME: "/tmp/m", ANTHROPIC_API_KEY: "dummy123", SystemRoot: "C:\\Windows" };
  test("a release's is PATH alone; a test-marked build's adds its keychain file and HOME, nothing else", () => {
    expect(engineVersionEnv(source, false, "darwin")).toEqual({ PATH: "/usr/bin" });
    expect(engineVersionEnv(source, true, "darwin")).toEqual({ PATH: "/usr/bin", HOME: "/tmp/h", MOSS_TEST_KEYCHAIN: "/tmp/k" });
    expect(engineVersionEnv({ PATH: "/usr/bin", MOSS_TEST_KEYCHAIN: "" }, true, "linux")).toEqual({ PATH: "/usr/bin" });
    expect(engineVersionEnv(source, false, "win32")).toEqual({ PATH: "/usr/bin", SystemRoot: "C:\\Windows" });
    // A checkout, a unit test and every real build here are not test-marked: the default carries nothing.
    expect(engineVersionEnv(source, undefined, "darwin")).toEqual({ PATH: "/usr/bin" });
    expect(Object.keys(engineVersionEnv(source, false, "linux"))).not.toContain("ANTHROPIC_API_KEY");
  });
});

describe("which copy replaces which", () => {
  const copy = (release: string, build?: string) => ({ release, from: "/x", ...(build === undefined ? {} : { build }) });
  const A = "20261120100000", B = "20261120100001", C = "20261121000000";

  test("same release: a later build replaces; an earlier or equal one doesn't; a stamped build beats an unstamped copy; an unstamped one beats nothing", () => {
    expect(isNewerCopy(copy("0.124.0", B), copy("0.124.0", A))).toBe(true);
    expect(isNewerCopy(copy("0.124.0", C), copy("0.124.0", B))).toBe(true);
    expect(isNewerCopy(copy("0.124.0", A), copy("0.124.0", B))).toBe(false);
    expect(isNewerCopy(copy("0.124.0", A), copy("0.124.0", A))).toBe(false);
    // The owner's marker has no build; a stamped copy of the same release is newer.
    expect(isNewerCopy(copy("0.124.0", A), copy("0.124.0"))).toBe(true);
    expect(isNewerCopy(copy("0.124.0"), copy("0.124.0", A))).toBe(false);
    expect(isNewerCopy(copy("0.124.0"), copy("0.124.0"))).toBe(false);
    // A newer release wins whatever the builds; an older one never does.
    expect(isNewerCopy(copy("0.125.0", A), copy("0.124.0", C))).toBe(true);
    expect(isNewerCopy(copy("0.124.0", C), copy("0.125.0", A))).toBe(false);
    expect(isNewerCopy(copy("0.124.0"), undefined)).toBe(true);
    expect(isSameCopy(copy("0.124.0", A), copy("0.124.0", A))).toBe(true);
    expect(isSameCopy(copy("0.124.0"), copy("0.124.0"))).toBe(true);
    expect(isSameCopy(copy("0.124.0", A), copy("0.124.0"))).toBe(false);
    expect(isSameCopy(copy("0.124.0", A), copy("0.124.1", A))).toBe(false);
  });

  test("builds order as numbers: by length first, not as text", () => {
    expect(compareBuilds("9", "10")).toBeLessThan(0);
    expect(compareBuilds("007", "7")).toBe(0);
    expect(compareBuilds("20261120100000", "20261120095959")).toBeGreaterThan(0);
    expect(compareBuilds("a2", "a10")).toBeLessThan(0);
  });

  /** A home whose installs place the real set from stand-in bundles, one per copy. */
  function installing(platform: NodeJS.Platform = "linux", checked = true) {
    const home = homeOf();
    const bundles = new Map<string, string>();
    const p = policy({ platform, versionOf: (staged) => /echo "(moss [^"]+)"/.exec(readFileSync(staged, "utf8"))?.[1] });
    const h = new EngineReleaseHome({
      home, engine: "0.124.0", clock: new FakeClock(),
      place: (c) => {
        const src = locateEngineIn(c.from, platform)!;
        placeEngine(home, { ...src, root: c.from }, c, platform, (s) => verifyStagedEngine(s, c.release, p), (s, f) => verifyStagedSidecar(s, f, p));
      },
      ...(checked ? { intact: () => installedSetProblem(home, p) === undefined } : {}),
    });
    const install = (release: string, build: string | undefined, tag: string, without: string[] = []) => {
      const key = `${release}/${build}/${tag}/${without.join(",")}`;
      if (!bundles.has(key)) bundles.set(key, bundle(release, tag, platform, without));
      return h.install({ release, from: bundles.get(key)!, ...(build === undefined ? {} : { build }) });
    };
    return { home, h, install, p };
  }

  test("a later build of the same release replaces the installed set, an older or equal one only connects", async () => {
    const t = installing();
    expect((await t.install("0.124.0", "20261120100000", "first")).installed).toBe(true);
    expect((await t.install("0.124.0", "20261120100000", "equal")).installed).toBe(false);
    expect(tagsOf(t.home)).toEqual(Array(LINUX_SET_SIZE).fill("first"));
    expect((await t.install("0.124.0", "20261120110000", "second")).installed).toBe(true);
    expect(tagsOf(t.home)).toEqual(Array(LINUX_SET_SIZE).fill("second"));
    expect((await t.install("0.124.0", "20261120090000", "older")).installed).toBe(false);
    expect(tagsOf(t.home)).toEqual(Array(LINUX_SET_SIZE).fill("second"));
    expect(readEngineMarker(t.home)).toMatchObject({ release: "0.124.0", build: "20261120110000" });
  });

  test("the owner's case: a marker with no build is replaced by a stamped build of its release", async () => {
    const t = installing();
    expect((await t.install("0.124.0", undefined, "unstamped")).installed).toBe(true);
    expect(readEngineMarker(t.home)?.build).toBeUndefined();
    expect((await t.install("0.124.0", undefined, "unstamped-again")).installed).toBe(false);
    expect((await t.install("0.124.0", "20261120100000", "stamped")).installed).toBe(true);
    expect(tagsOf(t.home)).toEqual(Array(LINUX_SET_SIZE).fill("stamped"));
  });

  test("repair: the same release and build with a sidecar gone, or failing its check, is placed again; whole, it isn't", async () => {
    const t = installing();
    await t.install("0.124.0", "20261120100000", "x");
    expect((await t.install("0.124.0", "20261120100000", "x")).installed).toBe(false);
    for (const gone of ["moss-plugin-bun", "moss-link"]) {
      rmSync(join(t.home, "bin", "daemon", gone));
      const r = await t.install("0.124.0", "20261120100000", "x");
      expect(r.installed).toBe(true);
      expect(tagsOf(t.home)).toEqual(Array(LINUX_SET_SIZE).fill("x"));
    }
    // The engine itself gone, with the marker standing.
    rmSync(engineBinaryPath(t.home));
    expect((await t.install("0.124.0", "20261120100000", "x")).installed).toBe(true);
    expect(existsSync(engineBinaryPath(t.home))).toBe(true);
    // A link in a sidecar's place isn't a file placed by an install.
    rmSync(join(t.home, "bin", "daemon", "moss-link"));
    symlinkSync(engineBinaryPath(t.home), join(t.home, "bin", "daemon", "moss-link"));
    expect((await t.install("0.124.0", "20261120100000", "x")).installed).toBe(true);
    expect(lstatSync(join(t.home, "bin", "daemon", "moss-link")).isSymbolicLink()).toBe(false);
  });

  test("repair on macOS: a sidecar that fails its code requirement as it sits is placed again; the repair is itself checked", async () => {
    let tampered = false;
    const t = installing("darwin");
    const bad = policy({ check: (path) => !(tampered && path.endsWith("/bin/daemon/moss-link")) });
    const h = new EngineReleaseHome({
      home: t.home, engine: "0.124.0", clock: new FakeClock(),
      place: (c) => { const src = locateEngineIn(c.from, "darwin")!; placeEngine(t.home, { ...src, root: c.from }, c, "darwin", (s) => verifyStagedEngine(s, c.release, { ...bad, versionOf: t.p.versionOf }), (s, f) => verifyStagedSidecar(s, f, bad)); },
      intact: () => installedSetProblem(t.home, bad) === undefined,
    });
    const dir = bundle("0.124.0", "x", "darwin");
    expect((await h.install({ release: "0.124.0", build: "1", from: dir })).installed).toBe(true);
    expect((await h.install({ release: "0.124.0", build: "1", from: dir })).installed).toBe(false);
    tampered = true;
    // The installed link sidecar now fails its requirement: the repair places the bundle's, whose staged copy (`.new`) passes.
    const r = await h.install({ release: "0.124.0", build: "1", from: dir });
    expect(r.installed).toBe(true);
    expect(tagsOf(t.home, "darwin")).toEqual(["x", "x", "x", "x", "x", "x"]);
  });

  test("an installed copy that is NEWER is never replaced to repair it by an older one", async () => {
    const t = installing();
    await t.install("0.124.0", "20261120110000", "new");
    rmSync(join(t.home, "bin", "daemon", "moss-link"));
    expect((await t.install("0.124.0", "20261120100000", "old")).installed).toBe(false);
    expect((await t.install("0.123.0", "20261120120000", "older-release")).installed).toBe(false);
    expect(existsSync(join(t.home, "bin", "daemon", "moss-link"))).toBe(false);
  });

  test("generated installs: whatever order copies arrive in, the set that ends up is the newest one's, whole", async () => {
    // A seeded generator (no flake): 25 sequences of 6 copies drawn from releases and builds, some unstamped.
    let seed = 20261120;
    const rand = (k: number): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % k; };
    const releases = ["0.123.0", "0.124.0", "0.125.0"];
    const builds: (string | undefined)[] = [undefined, "20261120090000", "20261120100000", "20261120110000"];
    for (let run = 0; run < 25; run++) {
      const t = installing();
      let best: { release: string; build: string | undefined; tag: string } | undefined;
      for (let i = 0; i < 6; i++) {
        const c = { release: releases[rand(releases.length)]!, build: builds[rand(builds.length)], tag: `r${run}c${i}` };
        const r = await t.install(c.release, c.build, c.tag);
        const newer = best === undefined || isNewerCopy({ release: c.release, ...(c.build ? { build: c.build } : {}), from: "" }, { release: best.release, ...(best.build ? { build: best.build } : {}), from: "" });
        expect(r.installed).toBe(newer);
        if (newer) best = c;
        // Whole after every step: all files of the one copy, none of another's.
        expect(tagsOf(t.home)).toEqual(Array(LINUX_SET_SIZE).fill(best!.tag));
        expect(readEngineMarker(t.home)).toMatchObject({ release: best!.release, ...(best!.build ? { build: best!.build } : {}) });
      }
    }
  });
});

// ---- a folder entry: a signed app bundle beside the engine (macOS's only; no entry of engineSidecars is one yet, so the spec list is given) ----

const specsFor = (platform: NodeJS.Platform, ...extra: SidecarSpec[]): SidecarSpec[] => [...engineSidecars(platform), ...extra];
const daemonOf = (home: string): string => join(home, "bin", "daemon");
const screenIn = (home: string): string => join(daemonOf(home), SCREEN_NAME);
const screenTag = (folder: string): string => read(join(folder, "Contents", "Info.plist")).trim();
/** A bundle of `platform`'s layout that also carries the folder entry (unless `withFolder` is false). */
function folderBundle(release: string, tag: string, platform: NodeJS.Platform = "darwin", withFolder = true): string {
  const dir = bundle(release, tag, platform);
  if (withFolder) writeFolderEntry(dirname(locateEngineIn(dir, platform)!.binary), tag);
  return dir;
}
const folderOf = (dir: string, platform: NodeJS.Platform = "darwin"): string => join(dirname(locateEngineIn(dir, platform)!.binary), SCREEN_NAME);
/** `place`, with the spec list handed in: the source names every spec's file beside the engine, the way the app's own caller would. */
function placeWith(home: string, dir: string, copy: { release: string; build?: string }, specs: readonly SidecarSpec[], platform: NodeJS.Platform = "darwin", verify?: { engine?: (s: string) => void; sidecar?: (s: string, f: string) => void }): void {
  const src = locateEngineIn(dir, platform)!;
  const sidecars = specs.map((s) => join(dirname(src.binary), s.file));
  placeEngine(home, { ...src, sidecars, specs, root: dir }, { ...copy, from: dir }, platform, verify?.engine, verify?.sidecar);
}
const posix = process.platform !== "win32";

describe("a folder entry beside the engine", () => {
  const snapshot = (home: string) => ({ set: setOf(home, "darwin"), folder: existsSync(screenIn(home)) ? screenTag(screenIn(home)) : undefined, marker: readEngineMarker(home) });

  test("the seam: the list defaults to engineSidecars and can be given; the requirement is asked through the list too", () => {
    const a = homeOf(), b = homeOf(), c = homeOf();
    place(a, bundle("1.0.0", "a", "darwin"), { release: "1.0.0" }, "darwin");
    placeWith(b, bundle("1.0.0", "a", "darwin"), { release: "1.0.0" }, specsFor("darwin"));
    expect(tagsOf(b, "darwin")).toEqual(tagsOf(a, "darwin"));
    expect(ls(daemonOf(b)).sort()).toEqual(ls(daemonOf(a)).sort());
    // With no list the folder in a bundle is not a thing the copy knows: it is not placed.
    place(c, folderBundle("1.0.0", "a"), { release: "1.0.0" }, "darwin");
    expect(existsSync(screenIn(c))).toBe(false);
    // Through the list the folder entry has its own identifier's requirement; without it the name is a stranger.
    expect(sidecarCopyRequirement("dist", true, SCREEN_NAME, "darwin", specsFor("darwin", SCREEN))).toContain('identifier "com.waifucave.moss.core.screen"');
    expect(sidecarCopyRequirement("dev", false, SCREEN_NAME, "darwin", specsFor("darwin", SCREEN))).toContain('identifier "com.waifucave.moss.core.screen.dev"');
    expect(() => sidecarCopyRequirement("dist", true, SCREEN_NAME, "darwin")).toThrow("isn't one of the files");
    // The policy carries the list to the staged check and to the installed-set check.
    const asked: string[] = [];
    const p = policy({ specs: specsFor("darwin", SCREEN), check: (path, req) => { asked.push(`${path.split("/").at(-1)}|${/identifier "([^"]+)"/.exec(req)![1]}`); return true; } });
    verifyStagedSidecar("/x/Stand-In.app.new", SCREEN_NAME, p);
    expect(asked).toEqual(["Stand-In.app.new|com.waifucave.moss.core.screen"]);
    expect(() => verifyStagedSidecar("/x/Stand-In.app.new", SCREEN_NAME, policy())).toThrow("isn't one of the files");
  });

  test("folder entries are macOS's only: another OS's copy refuses a list that holds one, before anything is staged", () => {
    for (const platform of ["win32", "linux"] as const) {
      for (const spec of [SCREEN, SCREEN_OPTIONAL]) {
        const home = homeOf();
        expect(() => placeWith(home, folderBundle("1.0.0", "a", platform), { release: "1.0.0" }, specsFor(platform, spec), platform)).toThrow("folder entries are macOS's only");
        expect(existsSync(join(home, "bin"))).toBe(false);
        // Even a bundle that doesn't carry it.
        expect(() => placeWith(home, folderBundle("1.0.0", "a", platform, false), { release: "1.0.0" }, specsFor(platform, spec), platform)).toThrow("folder entries are macOS's only");
        expect(existsSync(join(home, "bin"))).toBe(false);
      }
    }
  });

  test("source rules: a folder, not a file or a link, beside the engine under its own name; a required one missing is refused, an optional one skipped", () => {
    const home = homeOf();
    const specs = specsFor("darwin", SCREEN);
    placeWith(home, folderBundle("1.0.0", "old"), { release: "1.0.0" }, specs);
    const was = snapshot(home);
    // A file where a folder is listed.
    const file = bundle("1.1.0", "new", "darwin");
    writeFileSync(folderOf(file), "not a folder");
    expect(() => placeWith(home, file, { release: "1.1.0" }, specs)).toThrow("Stand-In.app is not a folder");
    // A folder where a file is listed.
    expect(() => placeWith(home, folderBundle("1.1.0", "new"), { release: "1.1.0" }, specsFor("darwin", { file: SCREEN_NAME, identifier: SCREEN.identifier }))).toThrow("Stand-In.app is not a file");
    // A link at the entry: to another folder of the bundle, and to one outside it.
    if (posix) {
      const inside = bundle("1.1.0", "new", "darwin");
      writeFolderEntry(dirname(locateEngineIn(inside, "darwin")!.binary), "other", "Other.app");
      symlinkSync(join(dirname(locateEngineIn(inside, "darwin")!.binary), "Other.app"), folderOf(inside));
      expect(() => placeWith(home, inside, { release: "1.1.0" }, specs)).toThrow("Stand-In.app");
      const outside = join(root, `outside${n++}`);
      writeFolderEntry(outside, "planted", SCREEN_NAME);
      const out = bundle("1.1.0", "new", "darwin");
      symlinkSync(join(outside, SCREEN_NAME), folderOf(out));
      expect(() => placeWith(home, out, { release: "1.1.0" }, specs)).toThrow("Stand-In.app");
    }
    // A required one missing.
    expect(() => placeWith(home, bundle("1.1.0", "new", "darwin"), { release: "1.1.0" }, specs)).toThrow("Stand-In.app is missing from the bundle");
    expect(snapshot(home)).toEqual(was);
    expect(leftovers(home)).toEqual([]);
    // An optional one missing is skipped: the rest of the set is placed.
    placeWith(home, bundle("1.2.0", "newer", "darwin"), { release: "1.2.0" }, specsFor("darwin", SCREEN_OPTIONAL));
    expect(tagsOf(home, "darwin")).toEqual(Array(6).fill("newer"));
    expect(readEngineMarker(home)).toMatchObject({ release: "1.2.0" });
  });

  test("a link inside the folder that leads outside it refuses the copy, naming it, before anything is copied; one that stays inside is copied as it is", () => {
    if (!posix) return;
    const specs = specsFor("darwin", SCREEN);
    const outsideFile = join(root, `outside${n++}`);
    writeFileSync(outsideFile, "planted");
    for (const [name, target] of [["abs-out", outsideFile], ["rel-out", join("..", "..", "moss-core")]] as const) {
      const home = homeOf();
      const dir = folderBundle("1.0.0", "a");
      symlinkSync(target, join(folderOf(dir), "Contents", name));
      expect(() => placeWith(home, dir, { release: "1.0.0" }, specs)).toThrow(name);
      expect(existsSync(join(home, "bin"))).toBe(false);
    }
    // A link to a folder that leads out through another link of the folder.
    const outsideDir = join(root, `outside${n++}`);
    mkdirSync(outsideDir);
    const chained = folderBundle("1.0.0", "a");
    symlinkSync(outsideDir, join(folderOf(chained), "Contents", "hop"));
    symlinkSync(join("hop", "x"), join(folderOf(chained), "Contents", "via-hop"));
    expect(() => placeWith(homeOf(), chained, { release: "1.0.0" }, specs)).toThrow(/hop/);
    // Inside links are allowed and kept verbatim.
    const home = homeOf();
    const ok = folderBundle("1.0.0", "a");
    symlinkSync("x", join(folderOf(ok), "Contents", "MacOS", "y"));
    symlinkSync(join("MacOS"), join(folderOf(ok), "Contents", "Alias"));
    placeWith(home, ok, { release: "1.0.0" }, specs);
    expect(lstatSync(join(screenIn(home), "Contents", "MacOS", "y")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(screenIn(home), "Contents", "MacOS", "y"))).toBe("x");
    expect(readlinkSync(join(screenIn(home), "Contents", "Alias"))).toBe("MacOS");
    expect(leftovers(home)).toEqual([]);
  });

  test("staging: the folder is copied whole with its file modes, and its check is asked of the STAGED folder; a refusal leaves the installed set", () => {
    const specs = specsFor("darwin", SCREEN);
    const home = homeOf();
    const seen: string[] = [];
    const sidecar = (s: string, f: string): void => {
      if (f !== SCREEN_NAME) return;
      const exec = posix ? (lstatSync(join(s, "Contents", "MacOS", "x")).mode & 0o111) !== 0 : true;
      seen.push(`${s}|${screenTag(s)}|${exec}`);
    };
    placeWith(home, folderBundle("1.0.0", "a"), { release: "1.0.0" }, specs, "darwin", { sidecar });
    expect(seen).toEqual([`${screenIn(home)}.new|a|true`]);
    expect(screenTag(screenIn(home))).toBe("a");
    expect(read(join(screenIn(home), "Contents", "MacOS", "x"))).toContain("# a");
    if (posix) expect(lstatSync(join(screenIn(home), "Contents", "MacOS", "x")).mode & 0o111).not.toBe(0);
    expect(tagsOf(home, "darwin")).toEqual(Array(6).fill("a"));
    expect(leftovers(home)).toEqual([]);
    // A refusal on the folder: every .new is cleared and the installed set, folder included, stays.
    const was = snapshot(home);
    expect(() => placeWith(home, folderBundle("1.1.0", "b"), { release: "1.1.0" }, specs, "darwin", { sidecar: (_s, f) => { if (f === SCREEN_NAME) throw new Error("Stand-In.app's code signature isn't MOSS's"); } })).toThrow("Stand-In.app's code signature");
    expect(snapshot(home)).toEqual(was);
    expect(leftovers(home)).toEqual([]);
    expect(existsSync(`${screenIn(home)}.old`)).toBe(false);
  });

  test("on macOS the staged folder is asked its own identifier's requirement, in the copy's pre-check as well", () => {
    const specs = specsFor("darwin", SCREEN);
    const home = homeOf();
    mkdirSync(join(home, "bin"), { recursive: true });
    const asked: string[] = [];
    const p = policy({ specs, versionOf: () => "moss 1.1.0", check: (path, req) => { asked.push(`${path.split("/").at(-1)}|${/identifier "([^"]+)"/.exec(req)![1]}`); return true; } });
    verifyBundleEngine(home, folderBundle("1.1.0", "n"), "1.1.0", p);
    expect(asked).toContain("Stand-In.app|com.waifucave.moss.core.screen");
    expect(asked).toContain("moss-core|com.waifucave.moss.core");
    expect(() => verifyBundleEngine(home, folderBundle("1.1.0", "n"), "1.1.0", { ...p, check: (path) => !path.endsWith(SCREEN_NAME) })).toThrow("Stand-In.app's code signature isn't MOSS's");
    expect(() => verifyBundleEngine(home, bundle("1.1.0", "n", "darwin"), "1.1.0", p)).toThrow("Stand-In.app is missing from the bundle");
    expect(leftovers(home)).toEqual([]);
    // Through placeEngine the same policy's check is what the staged folder meets.
    const wired = policy({ specs, check: (path, req) => { asked.push(`placed:${path.split("/").at(-1)}|${/identifier "([^"]+)"/.exec(req)![1]}`); return true; } });
    placeWith(homeOf(), folderBundle("1.0.0", "a"), { release: "1.0.0" }, specs, "darwin", { sidecar: (s, f) => verifyStagedSidecar(s, f, wired) });
    expect(asked).toContain("placed:Stand-In.app.new|com.waifucave.moss.core.screen");
  });

  test("the folder swaps with the set and its old copy is kept as .old; a swap that fails later puts the old folder back", () => {
    const specs = specsFor("darwin", SCREEN);
    const home = homeOf();
    placeWith(home, folderBundle("1.0.0", "old"), { release: "1.0.0", build: "1" }, specs);
    placeWith(home, folderBundle("1.1.0", "new"), { release: "1.1.0", build: "1" }, specs);
    expect(screenTag(screenIn(home))).toBe("new");
    expect(tagsOf(home, "darwin")).toEqual(Array(6).fill("new"));
    expect(screenTag(`${screenIn(home)}.old`)).toBe("old");
    expect(read(join(`${screenIn(home)}.old`, "Contents", "MacOS", "x"))).toContain("# old");
    expect(readEngineMarker(home)).toMatchObject({ release: "1.1.0" });
    // The marker is the last write: an obstacle at its temp file fails it with the folder already swapped.
    placeWith(home, folderBundle("1.2.0", "third"), { release: "1.2.0", build: "1" }, specs);
    expect(screenTag(`${screenIn(home)}.old`)).toBe("new");
    const was = snapshot(home);
    mkdirSync(join(home, "bin", `engine.json.${process.pid}.tmp`));
    expect(() => placeWith(home, folderBundle("1.3.0", "fourth"), { release: "1.3.0", build: "1" }, specs)).toThrow();
    expect(snapshot(home)).toEqual(was);
    expect(screenTag(screenIn(home))).toBe("third");
    expect(existsSync(`${screenIn(home)}.old`)).toBe(false);
    expect(leftovers(home)).toEqual([]);
    rmSync(join(home, "bin", `engine.json.${process.pid}.tmp`), { recursive: true });
    placeWith(home, folderBundle("1.3.0", "fourth"), { release: "1.3.0", build: "1" }, specs);
    expect(screenTag(screenIn(home))).toBe("fourth");
  });

  test("a first install that fails after the folder was swapped in leaves no folder behind", () => {
    const home = homeOf();
    mkdirSync(join(home, "bin", `engine.json.${process.pid}.tmp`), { recursive: true });
    expect(() => placeWith(home, folderBundle("1.0.0", "a"), { release: "1.0.0" }, specsFor("darwin", SCREEN))).toThrow();
    expect(existsSync(screenIn(home))).toBe(false);
    expect(existsSync(`${screenIn(home)}.old`)).toBe(false);
    expect(leftovers(home)).toEqual([]);
  });

  test("leftovers of the folder are removed whole before staging: a stale non-empty .new or .old never reaches the placed folder", () => {
    const specs = specsFor("darwin", SCREEN);
    const home = homeOf();
    const stale = (): void => {
      for (const suffix of [".new", ".old"]) {
        mkdirSync(join(`${screenIn(home)}${suffix}`, "deep", "er"), { recursive: true });
        writeFileSync(join(`${screenIn(home)}${suffix}`, "deep", "er", "junk"), "stale");
        writeFileSync(join(`${screenIn(home)}${suffix}`, "Contents-junk"), "stale");
      }
    };
    mkdirSync(daemonOf(home), { recursive: true });
    stale();
    placeWith(home, folderBundle("1.0.0", "a"), { release: "1.0.0" }, specs);
    expect(existsSync(`${screenIn(home)}.new`)).toBe(false);
    expect(existsSync(`${screenIn(home)}.old`)).toBe(false);
    expect(existsSync(join(screenIn(home), "deep"))).toBe(false);
    expect(leftovers(home)).toEqual([]);
    stale();
    placeWith(home, folderBundle("1.1.0", "b"), { release: "1.1.0" }, specs);
    expect(existsSync(join(screenIn(home), "deep"))).toBe(false);
    expect(existsSync(join(`${screenIn(home)}.old`, "deep"))).toBe(false);
    expect(screenTag(`${screenIn(home)}.old`)).toBe("a");
    expect(leftovers(home)).toEqual([]);
  });

  test("an optional folder an earlier copy installed and this bundle no longer carries is set aside, when it is a real folder only", () => {
    const specs = specsFor("darwin", SCREEN_OPTIONAL);
    const home = homeOf();
    placeWith(home, folderBundle("1.0.0", "old"), { release: "1.0.0" }, specs);
    expect(screenTag(screenIn(home))).toBe("old");
    placeWith(home, folderBundle("1.1.0", "new", "darwin", false), { release: "1.1.0" }, specs);
    expect(existsSync(screenIn(home))).toBe(false);
    expect(screenTag(`${screenIn(home)}.old`)).toBe("old");
    expect(tagsOf(home, "darwin")).toEqual(Array(6).fill("new"));
    expect(readEngineMarker(home)).toMatchObject({ release: "1.1.0" });
    // A required entry is never set aside: it is part of what is placed.
    // A file there is left.
    const other = homeOf();
    placeWith(other, folderBundle("1.0.0", "old", "darwin", false), { release: "1.0.0" }, specs);
    writeFileSync(screenIn(other), "mine");
    placeWith(other, folderBundle("1.1.0", "new", "darwin", false), { release: "1.1.0" }, specs);
    expect(read(screenIn(other))).toBe("mine");
    expect(existsSync(`${screenIn(other)}.old`)).toBe(false);
    if (!posix) return;
    // A link there is left, and what it points to is untouched.
    const linked = homeOf();
    placeWith(linked, folderBundle("1.0.0", "old", "darwin", false), { release: "1.0.0" }, specs);
    const outside = join(root, `outside${n++}`);
    writeFolderEntry(outside, "not the engine's");
    symlinkSync(join(outside, SCREEN_NAME), screenIn(linked));
    placeWith(linked, folderBundle("1.1.0", "new", "darwin", false), { release: "1.1.0" }, specs);
    expect(lstatSync(screenIn(linked)).isSymbolicLink()).toBe(true);
    expect(existsSync(`${screenIn(linked)}.old`)).toBe(false);
    expect(screenTag(join(outside, SCREEN_NAME))).toBe("not the engine's");
    // The engine's own folder being a link: nothing is set aside through it.
    const viaLink = homeOf();
    const real = join(root, `outside${n++}`);
    writeFolderEntry(real, "not the engine's");
    mkdirSync(join(viaLink, "bin"), { recursive: true });
    symlinkSync(real, join(viaLink, "bin", "daemon"));
    try { placeWith(viaLink, folderBundle("1.1.0", "new", "darwin", false), { release: "1.1.0" }, specs); } catch { /* whatever the placement does through the link, the stale step must not */ }
    expect(screenTag(join(real, SCREEN_NAME))).toBe("not the engine's");
    expect(existsSync(join(real, `${SCREEN_NAME}.old`))).toBe(false);
  });

  test("installedSetProblem: a folder entry must be a folder, not a file or a link; optional and absent is fine; on macOS it is checked as it sits", () => {
    const specs = specsFor("darwin", SCREEN);
    const home = homeOf();
    placeWith(home, folderBundle("1.0.0", "a"), { release: "1.0.0" }, specs);
    expect(installedSetProblem(home, policy({ specs }))).toBeUndefined();
    // The check is asked of the folder, under its own identifier's requirement.
    const asked: string[] = [];
    expect(installedSetProblem(home, policy({ specs, check: (path, req) => { asked.push(`${path}|${/identifier "([^"]+)"/.exec(req)![1]}`); return true; } }))).toBeUndefined();
    expect(asked).toContain(`${screenIn(home)}|com.waifucave.moss.core.screen`);
    expect(installedSetProblem(home, policy({ specs, check: (path) => !path.endsWith(SCREEN_NAME) }))).toBe("Stand-In.app's code signature isn't MOSS's");
    // Another OS asks no signature of it.
    expect(installedSetProblem(home, policy({ specs, platform: "linux", check: () => { throw new Error("asked"); } }))).toBeUndefined();
    // Absent: required is a problem, optional is fine.
    const moved = join(root, `moved${n++}`);
    renameSync(screenIn(home), moved);
    expect(installedSetProblem(home, policy({ specs }))).toBe(`Stand-In.app is missing from ${daemonOf(home)}`);
    expect(installedSetProblem(home, policy({ specs: specsFor("darwin", SCREEN_OPTIONAL) }))).toBeUndefined();
    // A file there, and (optional or not) a link there, is "missing".
    writeFileSync(screenIn(home), "a file");
    expect(installedSetProblem(home, policy({ specs }))).toContain("Stand-In.app is missing");
    expect(installedSetProblem(home, policy({ specs: specsFor("darwin", SCREEN_OPTIONAL) }))).toContain("Stand-In.app is missing");
    rmSync(screenIn(home));
    if (posix) {
      symlinkSync(moved, screenIn(home));
      expect(installedSetProblem(home, policy({ specs }))).toContain("Stand-In.app is missing");
      expect(installedSetProblem(home, policy({ specs: specsFor("darwin", SCREEN_OPTIONAL) }))).toContain("Stand-In.app is missing");
      rmSync(screenIn(home));
    }
    // With no list given the folder is not part of what is asked.
    renameSync(moved, screenIn(home));
    expect(installedSetProblem(home, policy())).toBeUndefined();
  });
});

// ---- the real folder entry: the screen helper's app, in the default list of macOS's copy ----

describe("MOSS Screen.app in the engine's own list", () => {
  const realIn = (home: string): string => join(daemonOf(home), SCREEN_APP_FILE);
  const withApp = (release: string, tag: string): string => {
    const dir = bundle(release, tag, "darwin");
    writeFolderEntry(dirname(locateEngineIn(dir, "darwin")!.binary), tag, SCREEN_APP_FILE);
    return dir;
  };

  test("it is macOS's alone: an optional folder entry with its own identifiers, whose requirement is the engine's under the screen app's identifier", () => {
    const entry = engineSidecars("darwin").find((s) => s.file === SCREEN_APP_FILE)!;
    expect(entry).toEqual({ file: "MOSS Screen.app", identifier: SCREEN_IDENTIFIER, optional: true, folder: true });
    for (const platform of ["linux", "win32"] as const) expect(engineSidecars(platform).some((s) => s.file === SCREEN_APP_FILE)).toBe(false);
    expect(sidecarCopyRequirement("dist", true, SCREEN_APP_FILE)).toContain('identifier "com.waifucave.moss.screen" and anchor apple generic');
    expect(sidecarCopyRequirement("dist", true, SCREEN_APP_FILE)).toContain("certificate leaf[field.1.2.840.113635.100.6.1.13]");
    expect(sidecarCopyRequirement("dev", false, SCREEN_APP_FILE)).toContain('identifier "com.waifucave.moss.screen.dev"');
  });

  test("a bundle that carries the app has it placed beside the engine as a folder; the copy's own list needs no help", () => {
    if (!posix) return;
    const home = homeOf();
    const asked: string[] = [];
    place(home, withApp("1.0.0", "a"), { release: "1.0.0" }, "darwin", { sidecar: (_staged, file) => { asked.push(file); } });
    expect(lstatSync(realIn(home)).isDirectory()).toBe(true);
    expect(screenTag(realIn(home))).toBe("a");
    expect(asked).toContain(SCREEN_APP_FILE);
    expect(leftovers(home)).toEqual([]);
    // A newer bundle replaces it whole.
    place(home, withApp("1.1.0", "b"), { release: "1.1.0" }, "darwin");
    expect(screenTag(realIn(home))).toBe("b");
    expect(leftovers(home).filter((f) => f.endsWith(".new"))).toEqual([]);
  });

  test("a bundle without it (a dev build, a quick install) is a whole engine; an app an earlier copy placed does not stay under it", () => {
    if (!posix) return;
    const home = homeOf();
    place(home, withApp("1.0.0", "a"), { release: "1.0.0" }, "darwin");
    expect(existsSync(realIn(home))).toBe(true);
    place(home, bundle("1.1.0", "b", "darwin"), { release: "1.1.0" }, "darwin");
    expect(existsSync(realIn(home))).toBe(false);
    expect(tagsOf(home, "darwin")).toEqual(Array(6).fill("b"));
    const bare = homeOf();
    place(bare, bundle("1.0.0", "a", "darwin"), { release: "1.0.0" }, "darwin");
    expect(existsSync(realIn(bare))).toBe(false);
    expect(installedSetProblem(bare, policy({ platform: "darwin" }))).toBeUndefined();
  });
});

describe("the Linux screen helper, moss-screen, beside the engine", () => {
  test("on Linux the engine's sidecars include the optional screen helper, moss-screen", () => {
    expect(engineSidecars("linux")).toContainEqual({ file: "moss-screen", identifier: SCREEN_IDENTIFIER, optional: true });
    // Windows has its own file name (below); macOS keeps its app folder and no plain file of that name.
    expect(engineSidecars("win32").some((s) => s.file === "moss-screen")).toBe(false);
    expect(engineSidecars("darwin").some((s) => s.file === "moss-screen")).toBe(false);
    expect(engineSidecars("darwin").find((s) => s.file === SCREEN_APP_FILE)?.folder).toBe(true);
  });

  test("an engine copy on Linux carries moss-screen when the bundle has it, and is good without it", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a", "linux"), { release: "1.0.0" });
    expect(read(join(dirname(engineBinaryPath(home, "linux")), "moss-screen"))).toContain(" a");
    const bare = homeOf();
    place(bare, bundle("1.0.0", "b", "linux", ["moss-screen"]), { release: "1.0.0" });
    expect(existsSync(join(dirname(engineBinaryPath(bare, "linux")), "moss-screen"))).toBe(false);
    expect(existsSync(engineBinaryPath(bare, "linux"))).toBe(true);
  });

  test("a newer bundle without it drops the one an earlier copy placed", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "old", "linux"), { release: "1.0.0" });
    place(home, bundle("1.1.0", "new", "linux", ["moss-screen"]), { release: "1.1.0" });
    expect(existsSync(join(dirname(engineBinaryPath(home, "linux")), "moss-screen"))).toBe(false);
  });
});

describe("the Windows screen helper, moss-screen.exe, beside the engine", () => {
  test("on Windows the engine's sidecars include the optional moss-screen.exe, the name the engine looks for", () => {
    expect(engineSidecars("win32")).toContainEqual({ file: "moss-screen.exe", identifier: SCREEN_IDENTIFIER, optional: true });
    expect(screenBinaryName("win32")).toBe("moss-screen.exe");
  });

  test("an engine copy on Windows carries it when the bundle has it, and is good without it", () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a", "win32"), { release: "1.0.0" }, "win32");
    expect(read(join(dirname(engineBinaryPath(home, "win32")), "moss-screen.exe"))).toContain(" a");
    const bare = homeOf();
    place(bare, bundle("1.0.0", "b", "win32", ["moss-screen.exe"]), { release: "1.0.0" }, "win32");
    expect(existsSync(join(dirname(engineBinaryPath(bare, "win32")), "moss-screen.exe"))).toBe(false);
    expect(existsSync(engineBinaryPath(bare, "win32"))).toBe(true);
  });
});

describe("a step before the renames (placeEngineAsync)", () => {
  test("runs once the new set is staged and checked, before the first rename; the set then lands as placeEngine's", async () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0" });
    const dir = bundle("2.0.0", "b");
    const src = locateEngineIn(dir, "linux")!;
    let seen: { staged: boolean; old: string } | undefined;
    await placeEngineAsync(home, { ...src, root: dir }, { release: "2.0.0", from: dir }, "linux", undefined, undefined, async () => {
      seen = { staged: existsSync(join(home, "bin", "plugins.new", "x", "a.txt")), old: read(join(home, "bin", "plugins", "x", "a.txt")) };
    });
    expect(seen).toEqual({ staged: true, old: "a" });
    expect(new Set(tagsOf(home))).toEqual(new Set(["b"]));
    expect(leftovers(home)).toEqual([]);
  });

  test("a copy refused at its check stops nothing: the step doesn't run", async () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0" });
    const dir = bundle("2.0.0", "b");
    const src = locateEngineIn(dir, "linux")!;
    let ran = false;
    await expect(placeEngineAsync(home, { ...src, root: dir }, { release: "2.0.0", from: dir }, "linux", () => { throw new Error("refused"); }, undefined, async () => { ran = true; })).rejects.toThrow("refused");
    expect(ran).toBe(false);
    expect(new Set(tagsOf(home))).toEqual(new Set(["a"]));
    expect(leftovers(home)).toEqual([]);
  });

  test("a rename that fails after the step leaves the old set in use, and the step's undo runs (what it stopped starts again)", async () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0" });
    const dir = bundle("2.0.0", "b");
    const src = locateEngineIn(dir, "linux")!;
    let undone = 0;
    // The step leaves something at the engine's `.old` place that a rename can't replace (a folder with a file in it), as a held tree would on Windows.
    await expect(placeEngineAsync(home, { ...src, root: dir }, { release: "2.0.0", from: dir }, "linux", undefined, undefined, async () => {
      mkdirSync(join(home, "bin", "daemon", "moss-core.old", "held"), { recursive: true });
      writeFileSync(join(home, "bin", "daemon", "moss-core.old", "held", "f"), "x");
      return () => { undone++; };
    })).rejects.toThrow();
    expect(new Set(tagsOf(home))).toEqual(new Set(["a"]));
    expect(readEngineMarker(home)?.release).toBe("1.0.0");
    expect(undone).toBe(1);
  });

  test("a swap that lands doesn't run the step's undo", async () => {
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0" });
    const dir = bundle("2.0.0", "b");
    const src = locateEngineIn(dir, "linux")!;
    let undone = 0;
    await placeEngineAsync(home, { ...src, root: dir }, { release: "2.0.0", from: dir }, "linux", undefined, undefined, async () => () => { undone++; });
    expect(readEngineMarker(home)?.release).toBe("2.0.0");
    expect(undone).toBe(0);
  });
});

describe("an update while a program runs from the installed tree (a placed folder's server)", () => {
  test("on Windows the renames alone fail and leave the old set in use; with the step that stops the program first, the new set lands", async () => {
    const { spawn } = await import("node:child_process");
    const { copyFileSync } = await import("node:fs");
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0" });
    const win = process.platform === "win32";
    const folder = join(home, "bin", "plugins", "x", "server");
    mkdirSync(folder, { recursive: true });
    // A small program of the system's own, copied into the tree and run from there, as an editor's server runs from its placed folder.
    const prog = join(folder, win ? "ping.exe" : "sleep");
    copyFileSync(win ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "PING.EXE") : "/bin/sleep", prog);
    chmodSync(prog, 0o755);
    // Started in its own folder, as a staged server is (its cwd): on Windows that working folder is what holds the tree's rename.
    const child = spawn(prog, win ? ["-n", "120", "127.0.0.1"] : ["120"], { cwd: folder, stdio: "ignore", windowsHide: true });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    await new Promise<void>((resolve, reject) => { child.once("spawn", () => resolve()); child.once("error", reject); });
    try {
      if (win) {
        expect(() => place(home, bundle("2.0.0", "w"), { release: "2.0.0" })).toThrow();
        expect(new Set(tagsOf(home))).toEqual(new Set(["a"]));
        expect(readEngineMarker(home)?.release).toBe("1.0.0");
      }
      const dir = bundle("2.0.0", "b");
      const src = locateEngineIn(dir, "linux")!;
      await placeEngineAsync(home, { ...src, root: dir }, { release: "2.0.0", from: dir }, "linux", undefined, undefined, async () => {
        child.kill();
        await exited;
      });
      expect(new Set(tagsOf(home))).toEqual(new Set(["b"]));
      expect(readEngineMarker(home)?.release).toBe("2.0.0");
    } finally {
      child.kill();
    }
  }, 30_000);

  test("a program that ignores its stop: the bound expires and the swap is tried anyway; on Windows the rename fails, the old set stays and the undo starts it again", async () => {
    const { spawn } = await import("node:child_process");
    const { copyFileSync } = await import("node:fs");
    const home = homeOf();
    place(home, bundle("1.0.0", "a"), { release: "1.0.0" });
    const win = process.platform === "win32";
    const folder = join(home, "bin", "plugins", "x", "server");
    mkdirSync(folder, { recursive: true });
    // A program that doesn't stop when asked: on Windows the system's ping, copied into the tree; elsewhere a script of the tree's that ignores TERM.
    const prog = join(folder, win ? "ping.exe" : "server.sh");
    if (win) copyFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "PING.EXE"), prog);
    else writeFileSync(prog, "#!/bin/sh\ntrap '' TERM\nwhile :; do sleep 1; done\n");
    chmodSync(prog, 0o755);
    const run = () => spawn(prog, win ? ["-n", "120", "127.0.0.1"] : [], { cwd: folder, stdio: "ignore", windowsHide: true });
    const children = [run()];
    await new Promise<void>((resolve, reject) => { children[0]!.once("spawn", () => resolve()); children[0]!.once("error", reject); });
    const BOUND_MS = 300;
    let waited = 0;
    try {
      const dir = bundle("2.0.0", "b");
      const src = locateEngineIn(dir, "linux")!;
      // The step asks it to stop and it doesn't exit (it is never killed here): the step gives up after its bound, as stopPlaced does.
      const placing = placeEngineAsync(home, { ...src, root: dir }, { release: "2.0.0", from: dir }, "linux", undefined, undefined, async () => {
        const from = Date.now();
        const exited = await Promise.race([new Promise<boolean>((r) => children[0]!.once("exit", () => r(true))), Bun.sleep(BOUND_MS).then(() => false)]);
        waited = Date.now() - from;
        expect(exited).toBe(false);
        // The undo: the server starts again from the tree that is still in place.
        return () => { children.push(run()); };
      });
      if (win) {
        await expect(placing).rejects.toThrow();
        expect(new Set(tagsOf(home))).toEqual(new Set(["a"]));
        expect(readEngineMarker(home)?.release).toBe("1.0.0");
        expect(children.length).toBe(2);
        // Started again (its spawn event may have come and gone while the swap's error was answered): it has a pid and runs.
        expect(children[1]!.pid).toBeGreaterThan(0);
        expect(children[1]!.exitCode).toBeNull();
      } else {
        // A POSIX rename moves a folder a program runs from: the swap lands, and nothing is started again.
        await placing;
        expect(readEngineMarker(home)?.release).toBe("2.0.0");
        expect(children.length).toBe(1);
      }
      expect(waited).toBeGreaterThanOrEqual(BOUND_MS - 20);
    } finally {
      for (const c of children) c.kill("SIGKILL");
    }
  }, 30_000);
});
