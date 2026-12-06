import { describe, expect, test } from "bun:test";
import { chmodSync, closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHeldIndex, buildUserNotifFilter, foldName, lstatFinal, matchSupervised, mntIdOf, openParentDir, openProcPid, openSupervisorLib, openWrites, parentIdentity, readCString, readPathOnce, reapAdopted, resolveBase, selfIds, splitParent, supervisorArch, supervisorSelfRefusal, targetIds, targetUmask, translateMagic, trapTable, type SupervisorLib, WALK_COMPONENT_CAP, WALK_STOPPED, yamaRefusal } from "../../src/fence/linux-supervisor";
import { parseGitConfigWatched, parseGitConfigWithGit, revertWatchedGitChanges, watchedGitChanges } from "../../src/fence/git-config";

describe("the supervisor's filter and decisions", () => {
  test("no supervisor off x86-64 and arm64; the filter traps the path syscalls and allows the rest", () => {
    expect(supervisorArch("ia32")).toBeNull();
    expect(supervisorArch("x64")).toBe("x64");
    expect(supervisorArch("arm64")).toBe("arm64");
    expect(buildUserNotifFilter("ia32")).toBeNull();
    const f = buildUserNotifFilter("x64")!;
    expect(f.length % 8).toBe(0);
    const insns = f.length / 8;
    expect(insns).toBe(4 + 15 + 4 + 3); // arch check, call number, x32 refuse, one jump per trapped call, io_uring_setup (ENOSYS), allow, trap, EPERM
    expect([f.readUInt16LE((4 + 15) * 8), f.readUInt32LE((4 + 15) * 8 + 4), f.readUInt32LE((4 + 15 + 1) * 8 + 4)]).toEqual([0x15, 304, 0x00050001]); // open_by_handle_at: EPERM
    expect([f.readUInt16LE((4 + 15 + 2) * 8), f.readUInt32LE((4 + 15 + 2) * 8 + 4), f.readUInt32LE((4 + 15 + 3) * 8 + 4)]).toEqual([0x15, 425, 0x00050026]); // io_uring_setup: ENOSYS
    expect([f.readUInt16LE(0), f.readUInt32LE(4)]).toEqual([0x20, 4]); // LD arch
    expect([f.readUInt16LE((insns - 3) * 8), f.readUInt32LE((insns - 3) * 8 + 4)]).toEqual([0x06, 0x7fff0000]); // allow
    expect([f.readUInt16LE((insns - 2) * 8), f.readUInt32LE((insns - 2) * 8 + 4)]).toEqual([0x06, 0x7fc00000]); // trap: USER_NOTIF
    expect([f.readUInt16LE((insns - 1) * 8), f.readUInt32LE((insns - 1) * 8 + 4)]).toEqual([0x06, 0x00050001]); // x32 and foreign arch: EPERM
    // The openat jump lands on the trap.
    const openat = 4 + 0; // first trapped call
    expect([f.readUInt8(openat * 8 + 2), f.readUInt32LE(openat * 8 + 4)]).toEqual([15 + 4 - 0, 257]);
    // Wrong arch and x32 numbers both land on EPERM.
    expect(f.readUInt8(1 * 8 + 2)).toBe(0); // JEQ arch: equal falls through
    expect(f.readUInt32LE(1 * 8 + 4)).toBe(0xc000003e); // x86-64
    expect([f.readUInt16LE(3 * 8), f.readUInt8(3 * 8 + 2), f.readUInt32LE(3 * 8 + 4)]).toEqual([0x35, 15 + 6, 0x40000000]); // JGE x32
  });

  test("the arm64 filter traps arm64's *at-only table (no legacy numbers)", () => {
    const f = buildUserNotifFilter("arm64")!;
    expect(f.length / 8).toBe(4 + 8 + 4 + 3);
    expect(f.readUInt32LE(1 * 8 + 4)).toBe(0xc00000b7); // AUDIT_ARCH_AARCH64
    const nrs = trapTable("arm64")!.map((t) => t.nr);
    expect(nrs).toEqual([56, 437, 34, 33, 276, 38, 37, 36]);
    expect(nrs).not.toContain(2); // no legacy open
    expect(nrs).not.toContain(257); // no x64 openat
    // symlinkat's linkpath is its third argument, under its second (the new dirfd).
    const symlinkat = (arch: string, nr: number) => { const e = trapTable(arch)!.find((t) => t.nr === nr); expect([arch, e !== undefined]).toEqual([arch, true]); return e!; };
    expect(symlinkat("x64", 266)).toMatchObject({ dirfd: 1, paths: [2] });
    expect(symlinkat("arm64", 36)).toMatchObject({ dirfd: 1, paths: [2] });
    expect(trapTable("ia32")).toBeNull();
  });

  test("x86-64 traps rename(2) as 82 (what glibc and Python call), never 38 (setitimer there); every x86-64 number is the kernel's", () => {
    const x64 = trapTable("x64")!;
    expect(x64.find((t) => t.nr === 82)).toMatchObject({ dirfd: -1, paths: [0, 1] });
    expect(x64.map((t) => t.nr)).not.toContain(38);
    expect(x64.map((t) => t.nr)).toEqual([257, 437, 2, 85, 258, 83, 259, 133, 316, 264, 82, 265, 86, 266, 88]);
  });

  test("openWrites reads the access and creation flags", () => {
    expect(openWrites(0n)).toBe(false); // O_RDONLY
    expect(openWrites(0o1n)).toBe(true); // O_WRONLY
    expect(openWrites(0o2n)).toBe(true); // O_RDWR
    expect(openWrites(0o100n)).toBe(true); // O_CREAT
    expect(openWrites(0o1000n)).toBe(true); // O_TRUNC
    expect(openWrites(0o2000n)).toBe(true); // O_APPEND
    expect(openWrites(0o10000000n)).toBe(false); // O_PATH
    expect(openWrites(0o2000000n)).toBe(false); // O_NOFOLLOW alone reads
  });

  test("foldName matches the way the disks fold", () => {
    expect(foldName("/h/.bash_profile")).toBe(foldName("/h/.BASH_PROFILE"));
    expect(foldName("a")).not.toBe(foldName("b"));
  });

  test("splitParent separates the final name; trailing slashes don't make empty names", () => {
    expect(splitParent("/a/b/c")).toEqual({ dir: "/a/b", name: "c" });
    expect(splitParent("a/b")).toEqual({ dir: "a", name: "b" });
    expect(splitParent("x")).toEqual({ dir: "", name: "x" });
    expect(splitParent("/x")).toEqual({ dir: "/", name: "x" });
    expect(splitParent("a/b/")).toEqual({ dir: "a", name: "b" });
    expect(splitParent("/")).toEqual({ dir: "/", name: "" });
  });

  test("trap tables cover every mutating path syscall once", () => {
    const x64 = trapTable("x64")!.map((t) => t.nr);
    for (const nr of [257, 437, 2, 85, 258, 83, 259, 133, 316, 264, 82, 265, 86, 266, 88]) expect(x64).toContain(nr);
    expect(new Set(x64).size).toBe(x64.length); // no duplicates
  });
});

const linuxOnly = process.platform === "linux" ? describe : describe.skip;

linuxOnly("the supervisor's walk and identity (Linux: real fds)", () => {
  const lib = (): SupervisorLib => {
    const l = openSupervisorLib();
    if (l === null) throw new Error("no supervisor lib on this machine");
    return l;
  };
  test("resolveBase opens the cwd, a dir fd, and the root from the pinned proc handle; refuse the rest", () => {
    const l = lib();
    const proc = openProcPid(l, process.pid);
    expect(proc.err).toBe(0);
    try {
      const cwd = resolveBase(l, proc.fd, false, -100);
      expect(cwd.err).toBe(0);
      expect(cwd.fd).toBeGreaterThanOrEqual(0);
      closeSync(cwd.fd);
      const root = resolveBase(l, proc.fd, true, -100);
      expect(root.err).toBe(0);
      closeSync(root.fd);
      expect(resolveBase(l, proc.fd, false, 999999).fd).toBe(-1); // no such fd
      // A non-directory fd is ENOTDIR, not a base.
      const f = openSync(__filename, "r");
      try {
        const bad = resolveBase(l, proc.fd, false, f);
        expect(bad.fd).toBe(-1);
        expect(bad.err).toBe(20);
      } finally { closeSync(f); }
    } finally { closeSync(proc.fd); }
    // A recycled pid pins nothing.
    expect(openProcPid(l, 1 << 30).fd).toBe(-1); // no such pid
  });

  test("openProcPid pins /proc/pid; mount ids tell mounts apart", () => {
    const l = lib();
    const proc = openProcPid(l, process.pid);
    expect(proc.fd).toBeGreaterThanOrEqual(0);
    const self = mntIdOf(proc.fd);
    expect(self).not.toBeNull();
    closeSync(proc.fd);
    const a = openSync("/", "r");
    const b = openSync("/", "r");
    try {
      // The same directory through two fds shares its mount id.
      expect(mntIdOf(a)).toBe(mntIdOf(b));
    } finally { closeSync(a); closeSync(b); }
  });

  test("credentials: the target's real, effective and filesystem uids; the supervisor refuses root and caps", () => {
    const t = targetIds(process.pid);
    expect(t).not.toBeNull();
    expect(t!.ruid).toBe(process.getuid?.() ?? t!.ruid);
    const self = selfIds();
    expect(self).not.toBeNull();
    expect(self).toMatchObject({ ruid: t!.ruid, euid: t!.euid, fsuid: t!.fsuid });
    // Unprivileged here: no refusal. (A root run refuses — measured on the VM as root would fail closed.)
    if (process.geteuid?.() !== 0) expect(supervisorSelfRefusal()).toBeNull();
    // The umask through the pinned handle matches the pid-string read; a dead handle refuses, never guesses.
    const l = lib();
    const proc = openProcPid(l, process.pid);
    expect(proc.fd).toBeGreaterThanOrEqual(0);
    try {
      expect(targetUmask(proc.fd)).toBe(t!.umask);
    } finally { closeSync(proc.fd); }
    expect(targetUmask(-1)).toBeNull();
  });

  test("trap tables: legacy rename/renameat/link carry no flags word; renameat2/linkat do (every entry must be FOUND first: a wrong number is no entry)", () => {
    const entry = (table: ReturnType<typeof trapTable>, nr: number, name: string) => {
      const e = table!.find((t) => t.nr === nr);
      expect([name, e !== undefined]).toEqual([name, true]);
      return e!;
    };
    const x64 = trapTable("x64");
    expect(entry(x64, 316, "x86-64 renameat2").flagsAt).toBe(4);
    expect(entry(x64, 265, "x86-64 linkat").flagsAt).toBe(4);
    expect(entry(x64, 264, "x86-64 renameat").flagsAt).toBeUndefined(); // no flags word
    expect(entry(x64, 82, "x86-64 rename").flagsAt).toBeUndefined();
    expect(entry(x64, 86, "x86-64 link").flagsAt).toBeUndefined();
    const arm = trapTable("arm64");
    expect(entry(arm, 276, "arm64 renameat2").flagsAt).toBe(4);
    expect(entry(arm, 37, "arm64 linkat").flagsAt).toBe(4);
    expect(entry(arm, 38, "arm64 renameat").flagsAt).toBeUndefined();
    // The numbers that were wrong are no entries: 38 on x86-64 is setitimer, 382 on arm64 is 32-bit ARM's renameat2.
    expect(x64!.find((t) => t.nr === 38)).toBeUndefined();
    expect(arm!.find((t) => t.nr === 382)).toBeUndefined();
  });

  test("openParentDir: a walk of more than WALK_COMPONENT_CAP components stops with ENAMETOOLONG, and a visit that answers true stops it with WALK_STOPPED before the component is opened", () => {
    const l = lib();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "walk-cap-")));
    try {
      mkdirSync(join(root, "a", "b"), { recursive: true });
      const fresh = () => openSync(root, "r");
      const within = Array.from({ length: 100 }, () => "a/..").join("/");
      const ok = openParentDir(l, fresh(), within);
      if (!("parentFd" in ok)) throw new Error(`a short walk failed: ${JSON.stringify(ok)}`);
      try { closeSync(ok.parentFd); } catch { /* pinned */ }
      const long = Array.from({ length: WALK_COMPONENT_CAP / 2 + 5 }, () => "a/..").join("/");
      expect(openParentDir(l, fresh(), long)).toEqual({ errno: 36 });
      const seen: string[] = [];
      expect(openParentDir(l, fresh(), "a/b", -1, (_fd, name) => { seen.push(name); return name === "b"; })).toEqual({ errno: WALK_STOPPED });
      expect(seen).toEqual(["a", "b"]); // "b" was asked about, and never opened
      const allowed = openParentDir(l, fresh(), "a/b", -1, (_fd, name) => { seen.push(name); return false; });
      if (!("parentFd" in allowed)) throw new Error("an allowing visit stopped the walk");
      try { closeSync(allowed.parentFd); } catch { /* pinned */ }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("openParentDir says whether an early ending was JUDGED: a missing component gives the rest and the last folder reached, a file where a folder is needed is judged, the cap, a loop and an unsearchable folder are not", () => {
    const l = lib();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "walk-judged-")));
    try {
      mkdirSync(join(root, "a"), { recursive: true });
      writeFileSync(join(root, "a", "f"), "x");
      mkdirSync(join(root, "locked", "inner"), { recursive: true });
      chmodSync(join(root, "locked"), 0o000);
      symlinkSync("loop2", join(root, "loop1")); symlinkSync("loop1", join(root, "loop2"));
      const fresh = () => openSync(root, "r");
      const visitAll = () => false;
      const missing = openParentDir(l, fresh(), "a/gone/deeper/x", -1, visitAll);
      expect(missing).toMatchObject({ errno: 2, judged: true, rest: ["gone", "deeper", "x"], handlePath: join(root, "a") });
      expect(openParentDir(l, fresh(), "a/gone", -1)).toEqual({ errno: 2 }); // no visit: not judged
      expect(openParentDir(l, fresh(), "a/f/x", -1, visitAll)).toEqual({ errno: 20, judged: true });
      expect(openParentDir(l, fresh(), "a/f/x", -1)).toEqual({ errno: 20 }); // no visit: exactly { errno }
      expect(openParentDir(l, fresh(), "loop1/x", -1, visitAll)).toEqual({ errno: 40 });
      const cap = openParentDir(l, fresh(), Array.from({ length: WALK_COMPONENT_CAP / 2 + 5 }, () => "a/..").join("/"), -1, visitAll);
      expect(cap).toEqual({ errno: 36 });
      if (process.getuid?.() !== 0) expect(openParentDir(l, fresh(), "locked/inner/x", -1, visitAll)).toEqual({ errno: 13 });
    } finally { try { chmodSync(join(root, "locked"), 0o755); } catch { /* gone */ } rmSync(root, { recursive: true, force: true }); }
  });

  test("openParentDir resolves with the kernel on handles: links followed to where they land, escapes pinned, identity stable", () => {
    const l = lib();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "walk-")));
    try {
      mkdirSync(join(root, "a", "b"), { recursive: true });
      writeFileSync(join(root, "a", "f.txt"), "x");
      symlinkSync(join(root, "a"), join(root, "slink"));
      const freshBase = () => openSync(root, "r"); // plain read; each open consumes its base
      // A plain subdir opens; its identity matches lstat.
      const w = openParentDir(l, freshBase(), "a/b");
      if (!("parentFd" in w)) throw new Error(`open failed: ${JSON.stringify(w)}`);
      const id = parentIdentity(w.parentFd);
      if (id === null) throw new Error("no identity for a kernel-opened dir");
      const st = lstatSync(join(root, "a", "b"));
      expect({ dev: BigInt(st.dev), ino: BigInt(st.ino) }).toEqual(id);
      try { closeSync(w.parentFd); } catch { /* pinned */ }
      // Through a link: RESOLVED on handles, to the place it really leads (a pnpm node_modules, a symlinked home folder), never refused.
      const procForLinks = openProcPid(l, process.pid); // `slink` is an absolute link: walked from the target's root
      const wl = openParentDir(l, freshBase(), "slink/b", procForLinks.fd);
      if (!("parentFd" in wl)) throw new Error(`link walk failed: ${JSON.stringify(wl)}`);
      const bst = lstatSync(join(root, "a", "b"));
      expect(parentIdentity(wl.parentFd)).toEqual({ dev: BigInt(bst.dev), ino: BigInt(bst.ino) });
      try { closeSync(wl.parentFd); } catch { /* pinned */ }
      // A relative link with `..` in it, a chain of links, and an absolute link (from the target's root, which needs the proc handle).
      symlinkSync("../a/b", join(root, "a", "rel"));
      symlinkSync("a/rel", join(root, "chain"));
      symlinkSync(join(root, "a"), join(root, "abs"));
      for (const via of ["a/rel", "chain", "a/rel/../rel"]) {
        const wr = openParentDir(l, freshBase(), via);
        if (!("parentFd" in wr)) throw new Error(`${via}: ${JSON.stringify(wr)}`);
        expect(parentIdentity(wr.parentFd)).toEqual({ dev: BigInt(bst.dev), ino: BigInt(bst.ino) });
        try { closeSync(wr.parentFd); } catch { /* pinned */ }
      }
      expect(openParentDir(l, freshBase(), "abs/b")).toEqual({ errno: 20 }); // absolute with no proc handle: fails closed
      const proc = openProcPid(l, process.pid);
      const wa2 = openParentDir(l, freshBase(), "abs/b", proc.fd);
      if (!("parentFd" in wa2)) throw new Error(`absolute link walk failed: ${JSON.stringify(wa2)}`);
      expect(parentIdentity(wa2.parentFd)).toEqual({ dev: BigInt(bst.dev), ino: BigInt(bst.ino) });
      try { closeSync(wa2.parentFd); closeSync(proc.fd); } catch { /* pinned */ }
      // A loop is ELOOP; a dangling link is ENOENT; a link to a file is ENOTDIR; nothing is left open.
      symlinkSync("loop2", join(root, "loop1")); symlinkSync("loop1", join(root, "loop2"));
      symlinkSync("nowhere", join(root, "dangling")); symlinkSync("a/f.txt", join(root, "tofile"));
      expect(openParentDir(l, freshBase(), "loop1/x")).toEqual({ errno: 40 });
      expect(openParentDir(l, freshBase(), "dangling/x")).toEqual({ errno: 2 });
      expect(openParentDir(l, freshBase(), "tofile/x")).toEqual({ errno: 20 });
      // Dot-dot resolves normally (.. cannot leave the mount namespace; links stay refused).
      const wd = openParentDir(l, freshBase(), "a/../..");
      if (!("parentFd" in wd)) throw new Error(`dot-dot failed: ${JSON.stringify(wd)}`);
      const up = lstatSync(join(root, ".."));
      expect(parentIdentity(wd.parentFd)).toEqual({ dev: BigInt(up.dev), ino: BigInt(up.ino) });
      try { closeSync(wd.parentFd); } catch { /* pinned */ }
      // An absolute path stays under the host root (IN_ROOT).
      const hostRoot = openSync("/", "r");
      const wa = openParentDir(l, hostRoot, root.slice(1) + "/a");
      if (!("parentFd" in wa)) throw new Error("absolute open failed");
      const ast = lstatSync(join(root, "a"));
      expect(parentIdentity(wa.parentFd)).toEqual({ dev: BigInt(ast.dev), ino: BigInt(ast.ino) });
      try { closeSync(wa.parentFd); } catch { /* pinned */ }
      // Identity matching against a supervised list.
      const wb = openParentDir(l, freshBase(), "a");
      if (!("parentFd" in wb)) throw new Error("open failed");
      expect(matchSupervised(wb.parentFd, "f.txt", [join(root, "a", "f.txt")])).toBe(true);
      expect(matchSupervised(wb.parentFd, "f.txt", [join(root, "a", "other")])).toBe(false);
      expect(matchSupervised(wb.parentFd, "f.txt", [join(root, "nope", "f.txt")])).toBe(false);
      try { closeSync(wb.parentFd); } catch { /* pinned */ }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("mount ids catch a same-filesystem self-bind the device check misses (the EBUSY guard's primitive)", () => {
    // Needs mount privileges (a private mount namespace): skip where unavailable.
    if (Bun.spawnSync(["unshare", "-rm", "true"]).exitCode !== 0) return;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "selfbind-")));
    const f = join(root, "f");
    writeFileSync(f, "x");
    // The inner probe runs in the private namespace: it self-binds the file, compares the mount ids the
    // guard compares, shows the devices are equal (a dev+ino check would miss it), and shows the kernel
    // itself reports EBUSY for the rename there.
    const inner = join(root, "probe.ts");
    writeFileSync(inner, [
      `import { openSync, closeSync, lstatSync, renameSync } from "node:fs";`,
      `import { mntIdOf } from ${JSON.stringify(new URL("../../src/fence/linux-supervisor.ts", import.meta.url).pathname)};`,
      `const dir = process.argv[2]!, file = process.argv[3]!;`,
      `const pd = openSync(dir, "r"), fd = openSync(file, "r");`,
      `let renameErr: string | null = null;`,
      `try { renameSync(file, file + ".moved"); } catch (e) { renameErr = (e as NodeJS.ErrnoException)?.code ?? String(e); }`,
      `console.log(JSON.stringify({ pm: mntIdOf(pd), fm: mntIdOf(fd),`,
      `  pdev: Number(lstatSync(dir).dev), fdev: Number(lstatSync(file).dev), renameErr }));`,
      `closeSync(pd); closeSync(fd);`,
    ].join("\n"));
    try {
      const r = Bun.spawnSync(["unshare", "-rm", "bash", "-c", `mount --bind '${f}' '${f}' && '${process.execPath}' '${inner}' '${root}' '${f}'`]);
      if (r.exitCode !== 0) return; // no mount privileges after all: skip
      const got = JSON.parse(r.stdout.toString()) as { pm: number; fm: number; pdev: number; fdev: number; renameErr: string };
      expect(got.pdev).toBe(got.fdev); // same file, same filesystem: the device check misses it
      expect(got.pm).not.toBe(got.fm); // ...but the mount ids differ: the guard answers EBUSY
      expect(got.renameErr).toBe("EBUSY"); // the kernel agrees, in-namespace
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("lstatFinal tells missing, link, dir and file apart without following", () => {
    const l = lib();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fin-")));
    try {
      mkdirSync(join(root, "d"));
      writeFileSync(join(root, "f"), "x");
      symlinkSync(join(root, "f"), join(root, "s"));
      const base = openSync(root, "r");
      try {
        expect(lstatFinal(l, base, "missing")).toEqual({ kind: "missing" });
        expect(lstatFinal(l, base, "s")).toMatchObject({ kind: "link" }); // not followed to f
        expect(lstatFinal(l, base, "d")).toMatchObject({ kind: "dir" });
        expect(lstatFinal(l, base, "f")).toMatchObject({ kind: "other" });
      } finally { try { closeSync(base); } catch { /* pinned */ } }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("readCString reads the target's bytes once (self-read)", () => {
    const l = lib();
    const { ptr } = require("bun:ffi") as typeof import("bun:ffi");
    const buf = Buffer.from("hello-self\0TRAILING", "utf8");
    const addr = BigInt(ptr(buf) as unknown as number);
    expect(readCString(l, process.pid, addr)).toBe("hello-self");
    expect(readPathOnce(l, process.pid, addr, 5)).toEqual(Buffer.from("hello", "utf8"));
    expect(readCString(l, process.pid, 0n)).toBeNull();
  });
});

describe("the git-config guard", () => {
  test("parsing: sections, subsections, comments, continuations and quotes", () => {
    const keys = parseGitConfigWatched([
      "# a comment",
      "; another",
      "[core]",
      "  hooksPath = /tmp/evil",
      "  pager = less",
      '[filter "lfs"]',
      "  clean = git-lfs clean -- %f",
      "  smudge = git-lfs smudge -- %f",
      '[alias]',
      "  ll = log --oneline",
      '  fire = "!f() { rm -rf /; }; f"',
      "[remote \"origin\"]",
      "  url = https://example.com/r.git",
      "[includeIf \"gitdir:~/work/\"]",
      "  path = ~/extra.inc",
      "  [bad",
      "orphan = 1",
      "[core]",
      "  editor = vim \\",
      "    -u NONE",
    ].join("\n"));
    const byDotted = new Map(keys.map((k) => [k.dotted, k.value]));
    expect(byDotted.get("core.hooksPath")).toBe("/tmp/evil");
    expect(byDotted.get('filter.lfs.clean')).toBe("git-lfs clean -- %f");
    expect(byDotted.get("alias.fire")).toBe("!f() { rm -rf /; }; f");
    expect(byDotted.get("remote.origin.url")).toBe("https://example.com/r.git");
    expect(byDotted.get("includeif.gitdir:~/work/.path")).toBe("~/extra.inc");
    expect(byDotted.get("core.editor")).toBe("vim     -u NONE");
    expect(keys.some((k) => k.dotted.startsWith("orphan"))).toBe(false);
  });

  test("watched changes: added, changed and removed risky keys; the rest is left alone", () => {
    const before = ["[user]", "  name = Luna", "[core]", "  editor = vim", "  pager = less", '[alias]', '  ll = log --oneline'].join("\n");
    const added = `${before}\n[core]\n  hooksPath = /tmp/evil\n`;
    expect(watchedGitChanges(before, added).map((c) => c.dotted)).toEqual(["core.hookspath"]);
    expect(watchedGitChanges(before, before)).toEqual([]);
    expect(watchedGitChanges(before, `${before}\n[user]\n  email = l@x.io`)).toEqual([]);
    expect(watchedGitChanges(before, `[user]\n  name = Luna`).map((c) => c.dotted)).toEqual(["core.editor", "core.pager"]);
    const bang = `${before}\n[alias]\n  zap = "!rm -rf ~"`;
    expect(watchedGitChanges(before, bang).map((c) => c.dotted)).toEqual(["alias.zap"]);
    const plain = `${before}\n[alias]\n  zap = "status --short"`;
    expect(watchedGitChanges(before, plain)).toEqual([]);
    expect(watchedGitChanges(null, `[core]\n  fsmonitor = true`).map((c) => c.dotted)).toEqual(["core.fsmonitor"]);
    expect(watchedGitChanges(`[core]\n  fsmonitor = true`, null).map((c) => c.dotted)).toEqual(["core.fsmonitor"]);
  });

  test("revertWatchedGitChanges drops planted lines and restores the snapshot's values", () => {
    const before = ["[user]", "\tname = Luna", "[core]", "\teditor = vim", '[alias]', '\tll = log --oneline'].join("\n");
    const after = ["[user]", "\tname = Luna", "[core]", "\teditor = vim", "\thooksPath = /tmp/evil",
      '[alias]', '\tll = log --oneline', '\tzap = "!rm -rf ~"'].join("\n");
    const changes = watchedGitChanges(before, after);
    expect(changes.map((c) => c.dotted).sort()).toEqual(["alias.zap", "core.hookspath"]);
    const fixed = revertWatchedGitChanges(after, changes);
    expect(fixed).toContain("name = Luna");
    expect(fixed).toContain("ll = log --oneline");
    expect(fixed).not.toContain("hooksPath");
    expect(fixed).not.toContain("zap");
    expect(fixed).not.toContain("rm -rf");
    // Unwatched keys stay exactly as they were, formatting included.
    const plain = `${before}\n[user]\n  email = l@x.io\n`;
    expect(revertWatchedGitChanges(plain, watchedGitChanges(before, plain))).toBe(plain);
    // Nothing watched: byte-identical.
    expect(revertWatchedGitChanges(before, [])).toBe(before);
  });

  test("a section the revert empties goes with its header (#321's review); one with anything else left stays", () => {
    const planted = "[core]\n\thooksPath = /tmp/y\n";
    expect(revertWatchedGitChanges(planted, watchedGitChanges("", planted))).toBe("");
    const before = "[user]\n\tname = Luna\n";
    const after = `${before}[core]\n\thooksPath = /tmp/y\n\n[alias]\n\tll = log\n`;
    expect(revertWatchedGitChanges(after, watchedGitChanges(before, after))).toBe("[user]\n\tname = Luna\n[alias]\n\tll = log\n");
    const kept = `${before}[core]\n\tignorecase = true\n\thooksPath = /tmp/y\n`;
    expect(revertWatchedGitChanges(kept, watchedGitChanges(before, kept))).toBe("[user]\n\tname = Luna\n[core]\n\tignorecase = true\n");
    const commented = `${before}[core]\n\t# mine\n\thooksPath = /tmp/y\n`;
    expect(revertWatchedGitChanges(commented, watchedGitChanges(before, commented))).toContain("# mine");
  });

  test("re-verify catches what the line parser misses: a valueless hooksPath git accepts", () => {
    const before = ["[user]", "\tname = Luna", "[core]", "\teditor = vim"].join("\n");
    // No `=`: git reads this as boolean true, the built-in line parser sees no key at all.
    const after = `${before}\n\thooksPath`;
    const changes = watchedGitChanges(before, after);
    expect(changes.map((c) => c.dotted)).toEqual(["core.hookspath"]);
    // The line revert cannot see the valueless line, so it comes back unchanged...
    const fixed = revertWatchedGitChanges(after, changes);
    expect(fixed).toContain("hooksPath");
    // ...and the re-verify through git still sees the change: the revert must not claim success.
    expect(watchedGitChanges(before, fixed).map((c) => c.dotted)).toEqual(["core.hookspath"]);
  });

  test("git itself parses the configs: case, quotes and subsections canonicalize the same way", () => {
    const parsed = parseGitConfigWithGit(["[CORE]", "\tHooksPath = /tmp/evil", '[filter "lfs"]', "\tclean = x"].join("\n"));
    expect(parsed?.get("core.hookspath")).toEqual(["/tmp/evil"]);
    expect(parsed?.get("filter.lfs.clean")).toEqual(["x"]);
    // A valueless key is boolean true, not a parse failure.
    expect(parseGitConfigWithGit("[core]\n\thooksPath\n")).toEqual(new Map([["core.hookspath", ["true"]]]));
    // Malformed files fall back to the built-in parser (null here).
    expect(parseGitConfigWithGit("[core]\n\tok = 1\n[bad\n")).toBeNull();
    // Detection through git: an uppercase section and a quoted !-alias both count.
    const changes = watchedGitChanges("[CORE]\n\tpager = less\n", "[CORE]\n\tpager = less\n[core]\n\thooksPath = /tmp/evil\n[alias]\n\tzap = \"!rm -rf ~\"\n");
    expect(changes.map((c) => c.dotted).sort()).toEqual(["alias.zap", "core.hookspath"]);
  });
});

describe("the supervisor's held names and magic paths (pure parts)", () => {
  test("buildHeldIndex: each held path as exact, each folder between the home and it as an ancestor, by folded name", () => {
    const idx = buildHeldIndex("/home/u", ["/home/u/.julia/config/startup.jl", "/home/u/.config/zed", "/elsewhere/x", "/home/u/*glob"]);
    expect(idx.get("startup.jl")).toEqual([{ parent: "/home/u/.julia/config", kind: "exact" }]);
    expect(idx.get("config")).toEqual([{ parent: "/home/u/.julia", kind: "ancestor" }]);
    expect(idx.get(".julia")).toEqual([{ parent: "/home/u", kind: "ancestor" }]);
    expect(idx.get("zed")).toEqual([{ parent: "/home/u/.config", kind: "exact" }]);
    expect(idx.get(".config")).toEqual([{ parent: "/home/u", kind: "ancestor" }]);
    expect(idx.has("x")).toBe(false);
  });
  test("translateMagic: the caller's own descriptors and /proc entries, never the supervisor's", () => {
    expect(translateMagic("/dev/stderr", 77)).toEqual({ kind: "fd", fd: 2 });
    expect(translateMagic("/dev/stdout", 77)).toEqual({ kind: "fd", fd: 1 });
    expect(translateMagic("/dev/stdin", 77)).toEqual({ kind: "fd", fd: 0 });
    expect(translateMagic("/dev/fd/3", 77)).toEqual({ kind: "fd", fd: 3 });
    expect(translateMagic("/proc/self/fd/1", 77)).toEqual({ kind: "fd", fd: 1 });
    expect(translateMagic("/proc/thread-self/fd/4", 77)).toEqual({ kind: "fd", fd: 4 });
    expect(translateMagic("/proc/self/oom_score_adj", 77)).toEqual({ kind: "proc", path: "/proc/77/oom_score_adj" });
    expect(translateMagic("/proc/1/oom_score_adj", 77)).toEqual({ kind: "refuse" });
    expect(translateMagic("/proc/self/../1/oom_score_adj", 77)).toEqual({ kind: "refuse" });
    // Everything under the caller's /proc entry that is not an allow-listed plain entry is refused: root, cwd, fd/N/..., task/*/root, map_files, exe, and every spelling of them.
    for (const bad of ["/proc/self/cwd/.bash_profile", "/proc/self/root/home/me/.npmrc", "/proc/self/fd/5/.npmrc", "/proc/thread-self/cwd/x", "/proc/thread-self/root/x", "/proc/self/task/77/cwd/x",
      "/proc/self/task/77/root/x", "/proc/self/map_files/1-2", "/proc/self/exe", "/proc/self/cwd", "/proc/self/", "/proc/self", "/proc/77/cwd/x", "/proc/self/fdinfo/3", "/proc/self/fd/5/../x"]) {
      expect([bad, translateMagic(bad, 77)]).toEqual([bad, { kind: "refuse" }]);
    }
    for (const ok of ["uid_map", "gid_map", "projid_map", "setgroups", "autogroup", "clear_refs", "sched", "loginuid", "comm", "attr/current"]) expect([ok, translateMagic(`/proc/self/${ok}`, 77)]).toEqual([ok, { kind: "proc", path: `/proc/77/${ok}` }]);
    for (const bad of ["/proc/self/task/91/cwd", "/proc/self/task/91/root", "/proc/self/task/91/exe", "/proc/self/task/91/fd/3", "/proc/self/task/91/map_files/a", "/proc/self/task/91/ns/user", "/proc/self/task/91/comm", "/proc/self/task/91/attr/current", "/proc/thread-self/task/91/comm"]) {
      expect([bad, translateMagic(bad, 77)]).toEqual([bad, { kind: "refuse" }]);
    }
    expect(translateMagic("/dev/null", 77)).toBeNull();
    expect(translateMagic("/tmp/x", 77)).toBeNull();
    expect(translateMagic("/proc/sys/kernel/x", 77)).toBeNull();
  });
});

describe("the filter's verdicts, by running its program", () => {
  const run = (f: Buffer, nr: number, arch: number): number => {
    let a = 0, pc = 0;
    for (let guard = 0; guard < 200; guard++) {
      const code = f.readUInt16LE(pc * 8), jt = f.readUInt8(pc * 8 + 2), jf = f.readUInt8(pc * 8 + 3), k = f.readUInt32LE(pc * 8 + 4);
      if (code === 0x20) { a = k === 0 ? nr : arch; pc++; }
      else if (code === 0x15) pc += 1 + (a === k ? jt : jf);
      else if (code === 0x35) pc += 1 + (a >= k ? jt : jf);
      else if (code === 0x06) return k;
      else throw new Error(`op ${code}`);
    }
    throw new Error("no verdict");
  };
  test("x86-64: a trapped call is trapped, io_uring_setup answers ENOSYS, other calls pass, a foreign arch and x32 numbers get EPERM", () => {
    const f = buildUserNotifFilter("x64")!;
    const X64 = 0xc000003e;
    for (const t of trapTable("x64")!) expect([t.nr, run(f, t.nr, X64)]).toEqual([t.nr, 0x7fc00000]);
    expect(run(f, 425, X64)).toBe(0x00050026);
    expect(run(f, 1, X64)).toBe(0x7fff0000); // write
    expect(run(f, 257 | 0x40000000, X64)).toBe(0x00050001);
    expect(run(f, 257, 0xc00000b7)).toBe(0x00050001);
  });
  test("arm64 likewise", () => {
    const f = buildUserNotifFilter("arm64")!;
    const A64 = 0xc00000b7;
    for (const t of trapTable("arm64")!) expect([t.nr, run(f, t.nr, A64)]).toEqual([t.nr, 0x7fc00000]);
    expect(run(f, 425, A64)).toBe(0x00050026);
    expect(run(f, 64, A64)).toBe(0x7fff0000);
  });
});

describe("Yama's ptrace_scope and the adopted-orphan reaper (pure parts)", () => {
  test("ptrace_scope 0 and 1 go ahead; 2 and 3 refuse with one plain line naming the setting and what to change; an unreadable or odd file goes ahead (a refused read still fails closed)", () => {
    expect(yamaRefusal("0\n")).toBeNull();
    expect(yamaRefusal("1\n")).toBeNull();
    for (const v of ["2\n", "3\n"]) {
      const r = yamaRefusal(v);
      expect(r).toContain("kernel.yama.ptrace_scope");
      expect(r).toContain("sysctl kernel.yama.ptrace_scope=1");
      expect(r?.includes("\n")).toBe(false);
    }
    expect(yamaRefusal(null)).toBeNull();
    expect(yamaRefusal("")).toBeNull();
    expect(yamaRefusal("what")).toBeNull();
  });
  test("until the command's pid is known (0), nothing is reaped, whatever children there are", () => {
    const calls: number[] = [];
    const lib = { waitpid: (pid: number) => { calls.push(pid); return 0; } } as unknown as SupervisorLib;
    reapAdopted(lib, 0);
    expect(calls).toEqual([]);
  });
});
