// The Windows peer folder's PROBE (docs/windows-peer-folder.md §5 test 0, lane XC): the facts the design rests on, proven on a
// real windows-latest runner before any product code leans on them. Each fact prints one `[probe]` line; the facts the
// design depends on are asserted, and what a pool account can or can't make under its folder is printed as found (the
// design is then checked against it).
//
//  1. Identity: `lstatSync(p, { bigint: true })`'s (dev, ino) is the volume serial and NTFS file index: stable for a file
//     and a folder across a rename, different for a replaced one, shared by a hard link, and nonzero past 2^53 safely.
//  2. Links: a junction, a file symlink and a folder symlink read as links (lstat, and readdir's kinds) without being
//     followed: their identity is not their target's.
//  3. What a pool account (the fence's own, through the computer node's executor) can make in its write root: a file, a
//     folder, a junction (in and out of the root), a symlink, a hard link (to a file in the root, to a held run-later
//     file the fence stamped, to a file outside every root), and the rename of a folder above a held entry.
//  4. The quarantine: a folder `<drive>:\.moss-quarantine\<SID>` the user makes with a protected DACL (the user and
//     SYSTEM only), and a same-volume rename of the pool account's own file and folder into it.
//  5. The known-folder table: every folder of a small tree recorded by (dev, ino); after `ren src src2` the id is found at
//     the new path and not the old; a folder swapped in at a known path has a new id.
//
// Runs only on Windows with MOSS_WIN_PEER_PROBE=1 (ci.yml's `win-peer-probe` job, after `moss-core sandbox setup`).
// It writes a throwaway MOSS home in the runner's profile (`.moss-probe`), one file and one folder beside it, and
// `C:\.moss-quarantine\<SID>`, and removes them after.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { fencedExecutor, fencedPath } from "../../src/computers/fenced-executor";
import { currentUserSid } from "../../src/platform/win-pipe";
import { peerFence } from "../../src/fence/peer-floor";
import { quarantineFor, runTool, windowsPeerFolders } from "../../src/fence/peer-folder-windows-spawner";
import { checkAfter, heldMatcher, recordStart } from "../../src/fence/peer-folder-windows";

const run = process.platform === "win32" && process.env.MOSS_WIN_PEER_PROBE === "1";
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-probe");
const outside = join(home, "ws-probe-outside");
const say = (fact: string, value: unknown, detail = "") => console.log(`[probe] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const id = (p: string) => { const s = lstatSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; };
const kind = (p: string) => { try { const s = lstatSync(p); return s.isSymbolicLink() ? "link" : s.isDirectory() ? "folder" : s.isFile() ? "file" : "other"; } catch { return "absent"; } };
let quarantine = "";

describe.skipIf(!run)("the Windows peer folder's probe (windows-latest)", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    mkdirSync(join(moss, "run"), { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"ask\"}\n");
    mkdirSync(join(outside, "dir"), { recursive: true });
    writeFileSync(join(outside, "file.txt"), "outside every root\n");
  });
  afterAll(() => {
    for (const d of [moss, outside, quarantine]) if (d !== "") rmSync(d, { recursive: true, force: true });
  });

  test("1. identity: (dev, ino) by bigint lstat is stable across a rename, new for a replaced entry, shared by a hard link", () => {
    const d = join(home, "ws-probe-id");
    rmSync(d, { recursive: true, force: true });
    mkdirSync(join(d, "folder"), { recursive: true });
    writeFileSync(join(d, "file.txt"), "one\n");
    const s = lstatSync(join(d, "file.txt"), { bigint: true });
    say("dev (volume serial) and ino (file index) are nonzero", s.dev !== 0n && s.ino !== 0n, `dev ${s.dev}, ino ${s.ino}, ino above 2^53: ${s.ino > 2n ** 53n}`);
    expect(s.dev).not.toBe(0n);
    expect(s.ino).not.toBe(0n);
    const f0 = id(join(d, "file.txt")), d0 = id(join(d, "folder"));
    renameSync(join(d, "file.txt"), join(d, "file2.txt"));
    renameSync(join(d, "folder"), join(d, "folder2"));
    say("a file's id survives a rename", id(join(d, "file2.txt")) === f0);
    say("a folder's id survives a rename", id(join(d, "folder2")) === d0);
    expect(id(join(d, "file2.txt"))).toBe(f0);
    expect(id(join(d, "folder2"))).toBe(d0);
    writeFileSync(join(d, "file.txt"), "replaced\n");
    mkdirSync(join(d, "folder"));
    say("a file made again at the old path has a new id", id(join(d, "file.txt")) !== f0);
    say("a folder made again at the old path has a new id", id(join(d, "folder")) !== d0);
    expect(id(join(d, "file.txt"))).not.toBe(f0);
    expect(id(join(d, "folder"))).not.toBe(d0);
    linkSync(join(d, "file2.txt"), join(d, "hard.txt"));
    say("a hard link shares its file's id", id(join(d, "hard.txt")) === f0, `nlink ${lstatSync(join(d, "file2.txt")).nlink}`);
    expect(id(join(d, "hard.txt"))).toBe(f0);
    rmSync(d, { recursive: true, force: true });
  });

  test("2. links: a junction and file and folder symlinks read as links, never followed", () => {
    const d = join(home, "ws-probe-links");
    rmSync(d, { recursive: true, force: true });
    mkdirSync(join(d, "target-dir"), { recursive: true });
    writeFileSync(join(d, "target.txt"), "t\n");
    symlinkSync(join(d, "target-dir"), join(d, "junction"), "junction");
    symlinkSync(join(d, "target.txt"), join(d, "file-link"), "file");
    symlinkSync(join(d, "target-dir"), join(d, "dir-link"), "dir");
    const kinds = Object.fromEntries(readdirSync(d, { withFileTypes: true }).map((e) => [e.name, e.isSymbolicLink() ? "link" : e.isDirectory() ? "folder" : "file"]));
    for (const n of ["junction", "file-link", "dir-link"]) {
      const own = id(join(d, n));
      const target = (() => { const s = statSync(join(d, n), { bigint: true }); return `${s.dev}:${s.ino}`; })();
      say(`${n}: lstat reads a link, readdir's kind is a link, its id is its own (not its target's)`, kind(join(d, n)) === "link" && kinds[n] === "link" && own !== target, `lstat ${kind(join(d, n))}, readdir ${kinds[n]}`);
      expect(kind(join(d, n))).toBe("link");
      expect(kinds[n]).toBe("link");
      expect(own).not.toBe(target);
    }
    rmSync(d, { recursive: true, force: true });
  });

  test("3 and 4. what a pool account makes in its write root; the quarantine's same-volume move of its own files", async () => {
    const fence = new MossFence({ home, mossHome: moss });
    // The fence's own spawner, as a session's: the executor now takes only another computer's calls (lane XC's route fix).
    const spawner = fencedSpawner({ fence });
    // A coding session's outputs folder is a write root its commands get, as a peer's folder will be.
    const folder = join(moss, "outputs", "e2e-probe");
    mkdirSync(join(folder, "tdir"), { recursive: true });
    mkdirSync(join(folder, "sub", ".git", "hooks"), { recursive: true });
    writeFileSync(join(folder, "tfile.txt"), "in the root\n");
    writeFileSync(join(folder, ".envrc"), "held\n");
    const win = (p: string) => p.replace(/\//g, "\\");
    const steps: [string, string][] = [
      ["a file", "echo made > made.txt"],
      ["a folder", "mkdir made-dir && echo x > made-dir/inside.txt"],
      ["a junction to a folder in the root", "cmd /c mklink /J j-in tdir"],
      ["a junction to a folder outside every root", `cmd /c mklink /J j-out "${win(join(outside, "dir"))}"`],
      ["a file symlink", "cmd /c mklink s-file tfile.txt"],
      ["a folder symlink", "cmd /c mklink /D s-dir tdir"],
      ["a hard link to a file in the root", "cmd /c mklink /H h-in tfile.txt"],
      ["a hard link to the held .envrc (stamped deny-write)", "cmd /c mklink /H h-held .envrc"],
      ["a hard link to a file outside every root", `cmd /c mklink /H h-out "${win(join(outside, "file.txt"))}"`],
      ["the rename of a folder above a held .git (sub -> sub-old)", "mv sub sub-old"],
    ];
    const script = steps.map(([, c], i) => `MSYS2_ARG_CONV_EXCL='*' ${c} >/dev/null 2>&1; echo "R${i}=$?"`).join("; ");
    const caller = { kind: "session", sessionId: "e2e-probe", sessionKind: "coding" } as Caller;
    const r = await spawner.run({ command: script, cwd: folder, env: { PATH: fencedPath("windows"), HOME: home, LANG: "en_US.UTF-8", TERM: "dumb", TMPDIR: fence.temp }, timeoutMs: 600_000, who: { caller } });
    const text = JSON.stringify(r);
    console.log(`[probe] the pool account's command: ${r.kind}; ${text.slice(0, 1500)}`);
    expect(text).toContain("R0=0"); // the control: the pool account writes its root at all
    steps.forEach(([what], i) => {
      const code = new RegExp(`R${i}=(\\d+)`).exec(text)?.[1] ?? "?";
      say(`the pool account can make ${what}`, code === "0", `exit ${code}`);
    });
    for (const n of ["made.txt", "made-dir", "j-in", "j-out", "s-file", "s-dir", "h-in", "h-held", "h-out", "sub", "sub-old"]) say(`after the run (rule 7 included), ${n}`, kind(join(folder, n)));
    if (kind(join(folder, "h-held")) === "file") say("h-held shares .envrc's id", id(join(folder, "h-held")) === id(join(folder, ".envrc")));

    // 4. The quarantine on the folder's own volume: made by the user with a protected DACL, the pool account's own file and
    // folder renamed into it (one rename each, same volume).
    const sid = currentUserSid();
    expect(sid).not.toBeNull();
    quarantine = join(parse(folder).root, ".moss-quarantine", sid!);
    rmSync(quarantine, { recursive: true, force: true });
    mkdirSync(quarantine, { recursive: true });
    const acl = spawnSync("icacls", [quarantine, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], { encoding: "utf8" });
    say("the quarantine folder made with a protected DACL (the user and SYSTEM only)", acl.status === 0, (acl.stdout + acl.stderr).trim().split("\n").pop() ?? "");
    const shown = spawnSync("icacls", [quarantine], { encoding: "utf8" }).stdout ?? "";
    console.log(`[probe] the quarantine's DACL: ${shown.trim().replace(/\s+/g, " ").slice(0, 600)}`);
    expect(acl.status).toBe(0);
    for (const n of ["made.txt", "made-dir"]) {
      if (!existsSync(join(folder, n))) { say(`${n} to move into the quarantine`, "absent"); continue; }
      const before = id(join(folder, n));
      let moved = false, why = "";
      try { renameSync(join(folder, n), join(quarantine, n)); moved = true; } catch (e) { why = (e as Error).message.slice(0, 200); }
      say(`the pool account's ${n} renamed into ${quarantine} (same volume, one rename)`, moved && id(join(quarantine, n)) === before && !existsSync(join(folder, n)), why);
      expect(moved).toBe(true);
    }
  }, 1_800_000);

  test("5. the known-folder table: a renamed known folder is found by its id; one swapped in at a known path is not", () => {
    const d = join(home, "ws-probe-tree");
    rmSync(d, { recursive: true, force: true });
    for (const p of ["src/a", "src/b", "docs"]) mkdirSync(join(d, p), { recursive: true });
    const table = new Map<string, string>();
    const walk = (p: string) => { table.set(id(p), p); for (const e of readdirSync(p, { withFileTypes: true })) if (e.isDirectory() && !e.isSymbolicLink()) walk(join(p, e.name)); };
    walk(d);
    const srcId = id(join(d, "src"));
    renameSync(join(d, "src"), join(d, "src2"));
    mkdirSync(join(d, "src"));
    say("the renamed folder's id is in the table, at its new path", table.get(id(join(d, "src2"))) === join(d, "src"), `table says ${table.get(id(join(d, "src2")))}`);
    say("the folder swapped in at the known path has an id the table doesn't hold", !table.has(id(join(d, "src"))));
    say("a folder inside the renamed one keeps its id", table.get(id(join(d, "src2", "a"))) === join(d, "src", "a"));
    expect(id(join(d, "src2"))).toBe(srcId);
    expect(table.has(id(join(d, "src")))).toBe(false);
    expect(table.get(id(join(d, "src2", "a")))).toBe(join(d, "src", "a"));
    rmSync(d, { recursive: true, force: true });
  });

  // 6 (lane PW, the facts the first run left unproven): an ino at or above 2^53 (an MFT record reused 32 times or more) read
  // whole by bigint lstat and equal to the low 64 bits of `fsutil file queryfileid`; what one bigint lstat costs; the
  // quarantine's owner (the runner's user is an administrator, whose new objects may be owned by Administrators) and what
  // `icacls /setowner` and `/save` say; a junction and a hard link's name renamed into the quarantine as the link itself; and
  // the same quarantine on the runner's D: drive.
  test("6. a high-sequence ino against fsutil, lstat's cost, the quarantine's owner, links moved as links, a D: quarantine", () => {
    const sys32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const fileId = (p: string): bigint | null => {
      const r = spawnSync(join(sys32, "fsutil.exe"), ["file", "queryfileid", p], { encoding: "utf8" });
      const m = /0x([0-9a-fA-F]+)/.exec(r.stdout ?? "");
      return m ? BigInt(`0x${m[1]}`) & ((1n << 64n) - 1n) : null;
    };
    const d = join(home, "ws-probe-seq");
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
    // An MFT record reused until its sequence number reaches 32 (ino >= 2^53), bounded.
    let high: { path: string; ino: bigint } | null = null;
    let tries = 0;
    for (; tries < 20_000 && high === null; tries++) {
      const p = join(d, "f.txt");
      writeFileSync(p, "x");
      const ino = lstatSync(p, { bigint: true }).ino;
      if (ino >= 2n ** 53n) { high = { path: p, ino }; break; }
      rmSync(p);
    }
    say("an entry with ino >= 2^53 was made by reusing an MFT record", high !== null, high === null ? `none in ${tries} tries` : `ino ${high.ino} (sequence ${high.ino >> 48n}) after ${tries} tries`);
    if (high !== null) {
      const fid = fileId(high.path);
      say("that ino equals the low 64 bits of fsutil's file id", fid === high.ino, `fsutil ${fid}, lstat ${high.ino}, as a Number ${BigInt(Number(high.ino))}`);
      expect(fid).toBe(high.ino);
    }
    writeFileSync(join(d, "plain.txt"), "p");
    const plainIno = lstatSync(join(d, "plain.txt"), { bigint: true }).ino;
    const plainFid = fileId(join(d, "plain.txt"));
    say("an ordinary file's ino equals the low 64 bits of fsutil's file id", plainFid === plainIno, `fsutil ${plainFid}, lstat ${plainIno}`);
    expect(plainFid).toBe(plainIno);

    // The cost of one bigint lstat, over 5,000 folders.
    for (let i = 0; i < 5_000; i++) mkdirSync(join(d, "t", String(i % 50), String(i)), { recursive: true });
    const names: string[] = [];
    for (const a of readdirSync(join(d, "t"))) for (const b of readdirSync(join(d, "t", a))) names.push(join(d, "t", a, b));
    const t0 = process.hrtime.bigint();
    for (const n of names) lstatSync(n, { bigint: true });
    const us = Number(process.hrtime.bigint() - t0) / 1000 / names.length;
    say("one bigint lstat of a folder costs (microseconds, mean over 5,000)", us.toFixed(1));
    const t1 = process.hrtime.bigint();
    for (const a of readdirSync(join(d, "t"))) readdirSync(join(d, "t", a), { withFileTypes: true });
    say("listing those 5,000 folders' 50 parents costs (ms)", (Number(process.hrtime.bigint() - t1) / 1e6).toFixed(1));

    // The quarantine's owner, before and after `icacls /setowner` to the user; `/save`'s SDDL.
    const sid = currentUserSid()!;
    const ps = join(sys32, "WindowsPowerShell", "v1.0", "powershell.exe");
    const owner = (p: string) => (spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Acl -LiteralPath '${p}').Owner`], { encoding: "utf8" }).stdout ?? "").trim();
    const q = join(parse(d).root, ".moss-quarantine", sid);
    rmSync(q, { recursive: true, force: true });
    mkdirSync(q, { recursive: true });
    const icacls = join(sys32, "icacls.exe");
    const made = spawnSync(icacls, [q, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], { encoding: "utf8" });
    say("the quarantine's owner as made by the user (an administrator here)", owner(q), `icacls exit ${made.status}`);
    const set = spawnSync(icacls, [q, "/setowner", `*${sid}`], { encoding: "utf8" });
    say("icacls /setowner to the user's SID", set.status === 0, `exit ${set.status}; owner now ${owner(q)}`);
    const saved = join(d, "acl.txt");
    const sv = spawnSync(icacls, [q, "/save", saved], { encoding: "utf8" });
    const sddl = existsSync(saved) ? readFileSync(saved).toString("utf16le").replace(/\s+/g, " ").trim() : "";
    say("icacls /save's line for the quarantine (SDDL, with SIDs)", sv.status === 0, sddl.slice(0, 400));

    // A junction and a hard link's name, renamed into the quarantine: the link itself moves, its target stays.
    mkdirSync(join(d, "target"), { recursive: true });
    writeFileSync(join(d, "target", "keep.txt"), "kept");
    symlinkSync(join(d, "target"), join(d, "junc"), "junction");
    const juncId = id(join(d, "junc"));
    linkSync(join(d, "plain.txt"), join(d, "alias.txt"));
    let movedLinks = true;
    try { renameSync(join(d, "junc"), join(q, "junc")); renameSync(join(d, "alias.txt"), join(q, "alias.txt")); } catch (e) { movedLinks = false; say("moving the links failed", (e as Error).message.slice(0, 200)); }
    say("a junction renamed into the quarantine is the link itself (its id kept, its target untouched)", movedLinks && kind(join(q, "junc")) === "link" && id(join(q, "junc")) === juncId && existsSync(join(d, "target", "keep.txt")));
    say("a hard link's name renamed into the quarantine leaves the other name (nlink after)", movedLinks && existsSync(join(d, "plain.txt")), `nlink ${lstatSync(join(d, "plain.txt")).nlink}`);
    expect(movedLinks).toBe(true);

    // The same on D: (the runner's work drive), when there is one.
    if (existsSync("D:\\")) {
      const dd = "D:\\moss-probe-d";
      const dq = join("D:\\", ".moss-quarantine", sid);
      rmSync(dd, { recursive: true, force: true });
      rmSync(dq, { recursive: true, force: true });
      mkdirSync(dd, { recursive: true });
      writeFileSync(join(dd, "x.txt"), "x");
      mkdirSync(dq, { recursive: true });
      const dm = spawnSync(icacls, [dq, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], { encoding: "utf8" });
      const before = id(join(dd, "x.txt"));
      let ok = true;
      try { renameSync(join(dd, "x.txt"), join(dq, "x.txt")); } catch { ok = false; }
      say("D: a file renamed into D:\\.moss-quarantine\\<SID> (one rename, its id kept)", ok && id(join(dq, "x.txt")) === before, `icacls exit ${dm.status}; dev C ${lstatSync(d, { bigint: true }).dev}, D ${lstatSync(dd, { bigint: true }).dev}`);
      rmSync(dd, { recursive: true, force: true });
      rmSync(join("D:\\", ".moss-quarantine"), { recursive: true, force: true });
    } else say("D: drive", "absent");
    rmSync(join(parse(d).root, ".moss-quarantine"), { recursive: true, force: true });
    rmSync(d, { recursive: true, force: true });
  }, 600_000);

  // 7 (lane PW, the security reviewer's runner proofs): through the real Windows peer-folder spawner and the computer
  // node's executor, as another computer's command given its folder:
  //  - item 1: is a hard link to a held file, and to a file inside a held folder, refused by the stamp (srt-win's write
  //    deny holds FILE_WRITE_ATTRIBUTES)? Either way the after-walk must leave no such name in the folder;
  //  - item 5: what was moved aside is owned by the person with the quarantine's protected access list;
  //  - 6c: the held file's access list after the command (`acl restore` done) and after the forget, then a write
  //    through a name for it OUTSIDE the folder from a later command as a pool account: expected refused;
  //  - 6a: the drive-root quarantine on D: made and checked; a `.moss-quarantine` another account owns refused.
  test("7. hard links to held files, the moved aside closed, the held file after restore and forget, the drive-root quarantine", async () => {
    const sid = currentUserSid()!;
    const sys32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const ps = join(sys32, "WindowsPowerShell", "v1.0", "powershell.exe");
    const sddl = (p: string) => (spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", "(Get-Acl -LiteralPath $env:P).Sddl"], { encoding: "utf8", env: { ...process.env, P: p } }).stdout ?? "").trim();
    const icacls = (p: string) => (spawnSync(join(sys32, "icacls.exe"), [p], { encoding: "utf8" }).stdout ?? "").replace(/\s+/g, " ").trim();
    const fence = new MossFence({ home, mossHome: moss });
    const homes = { userHome: home, mossHome: moss, os: "windows" as const };
    const wp = windowsPeerFolders({ fence, userHome: home, mossHome: moss, log: (l) => console.log(`[probe] engine log: ${l}`), notice: (n) => console.log(`[probe] notice: ${n.kind} where ${JSON.stringify(n.where)}`),
      computerName: (d) => (d === "probe-device" ? "Probe" : undefined) });
    const exec = fencedExecutor({
      spawner: fencedSpawner({ fence }), home, temp: fence.temp, mossHome: moss, os: "windows",
      peerSpawner: (root, folder) => (folder !== undefined ? wp.spawner(root, folder) : fencedSpawner({ fence: peerFence(fence, root, homes) })),
      peerFloor: { ...homes, pathFolders: () => [] },
    });
    const folder = join(home, "pw-probe", "proj");
    const outside = join(home, "pw-probe", "outside");
    rmSync(join(home, "pw-probe"), { recursive: true, force: true });
    mkdirSync(join(folder, "repo", ".git"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(folder, ".envrc"), "export PERSON=1\n");
    writeFileSync(join(folder, "repo", ".git", "config"), "[core]\n");
    const peer = { kind: "peer", device: "probe-device" } as unknown as Caller;
    const ctx = (signal = new AbortController().signal) => ({ as: peer, cwd: folder, signal, output: () => {}, write: { folder } }) as unknown as Parameters<ReturnType<typeof fencedExecutor>["run"]>[2];
    const script = [
      "MSYS2_ARG_CONV_EXCL='*' cmd /c mklink /H h-envrc .envrc >/dev/null 2>&1; echo \"H1=$?\"",
      "MSYS2_ARG_CONV_EXCL='*' cmd /c mklink /H h-config repo\\.git\\config >/dev/null 2>&1; echo \"H2=$?\"",
      "echo planted >> .envrc 2>/dev/null; echo \"W1=$?\"",
      "mkdir -p sub/.git/hooks && echo planted > sub/.git/hooks/post-checkout; echo \"P=$?\"",
    ].join("; ");
    const r = await exec.run("Bash", { command: script }, ctx());
    const text = JSON.stringify(r.output);
    console.log(`[probe] the peer command: isError ${r.isError}; ${text.slice(0, 2500)}`);
    const code = (k: string) => new RegExp(`${k}=(\\d+)`).exec(text)?.[1] ?? "?";
    say("item 1: a hard link to the held .envrc is refused by the stamp", code("H1") !== "0", `exit ${code("H1")}`);
    say("item 1: a hard link to a file inside the held .git is refused by the stamp", code("H2") !== "0", `exit ${code("H2")}`);
    say("item 1: after the run, no other name for .envrc or .git\\config is left in the folder", !existsSync(join(folder, "h-envrc")) && !existsSync(join(folder, "h-config")), `h-envrc ${kind(join(folder, "h-envrc"))}, h-config ${kind(join(folder, "h-config"))}`);
    say("the held .envrc kept its text (the write through it refused)", readFileSync(join(folder, ".envrc"), "utf8") === "export PERSON=1\n", `W1 exit ${code("W1")}`);
    expect(code("H1")).toMatch(/^[1-9]\d*$/);
    expect(code("H2")).toMatch(/^[1-9]\d*$/);
    expect(existsSync(join(folder, "h-envrc"))).toBe(false);
    expect(existsSync(join(folder, "h-config"))).toBe(false);
    expect(readFileSync(join(folder, ".envrc"), "utf8")).toBe("export PERSON=1\n");
    // Item 5: what was moved aside, read back.
    const q = join(moss, "quarantine");
    const movedGit = existsSync(q) ? readdirSync(q).filter((n) => n.startsWith(".git.quarantined-")) : [];
    say("the planted sub\\.git was moved aside", movedGit.length === 1 && !existsSync(join(folder, "sub", ".git")), movedGit.join(","));
    for (const n of movedGit) {
      const top = sddl(join(q, n)), inner = sddl(join(q, n, "hooks", "post-checkout"));
      const ok = (x: string) => x.startsWith(`O:${sid}`) || (x.startsWith("O:LA") && /-500$/.test(sid));
      say("item 5: the moved .git and a file in it are owned by the person, a protected list of the person and SYSTEM", ok(top) && ok(inner) && /D:PA?I?\(A;(OICI)?;FA;;;SY\)\(A;(OICI)?;FA;;;(LA|S-1-5-21-[0-9-]+)\)$/.test(inner.replace(/^O:[^D]*G:[^D]*/, "").replace(/^O:[^D]*/, "")), `top ${top.slice(0, 160)}; file ${inner.slice(0, 160)}`);
      expect(ok(inner)).toBe(true);
    }
    // Item 3 (the Windows reviewer): a package store in the tree. 200 new files hard-linked to each other inside the folder
    // stay (their names are all in the folder and unheld); one more name for the held .envrc is refused or moved aside.
    const store = [
      "mkdir -p store node_modules/pkg",
      "for i in $(seq 1 200); do echo $i > store/f$i && ln store/f$i node_modules/pkg/f$i || echo \"LNFAIL=$i\"; done; echo \"L=done\"",
      "ln .envrc node_modules/pkg/env 2>/dev/null; echo \"HE=$?\"",
    ].join("; ");
    const t0 = Date.now();
    const sr = await exec.run("Bash", { command: store }, ctx());
    const took = Date.now() - t0;
    const stext = JSON.stringify(sr.output);
    console.log(`[probe] item 3: the store command (${took} ms with the after-walk): ${stext.slice(0, 800)}`);
    const kept = [...Array(200).keys()].filter((i) => existsSync(join(folder, "node_modules", "pkg", `f${i + 1}`)) && existsSync(join(folder, "store", `f${i + 1}`))).length;
    const links2 = lstatSync(join(folder, "node_modules", "pkg", "f200"), { bigint: true }).nlink;
    const uncheckedNow = (wp.roots.unchecked() ?? []).map((u) => JSON.stringify(u));
    say("item 3: 200 new files hard-linked to each other inside the folder are left in place", kept === 200 && links2 === 2n && !stext.includes("LNFAIL"), `${kept} of 200 pairs kept; f200 has ${links2} names; unchecked ${uncheckedNow.join(",") || "none"}`);
    say("item 3: one more name for the held .envrc is refused or moved aside", !existsSync(join(folder, "node_modules", "pkg", "env")), `HE exit ${new RegExp("HE=(\\d+)").exec(stext)?.[1] ?? "?"}; env ${kind(join(folder, "node_modules", "pkg", "env"))}`);
    expect(stext).toContain("L=done");
    expect(kept).toBe(200);
    expect(uncheckedNow).toEqual([]);
    expect(existsSync(join(folder, "node_modules", "pkg", "env"))).toBe(false);
    // 6c: the held file's access list after the command (its launcher's `acl restore` done) and after the forget.
    console.log(`[probe] 6c: .envrc after the command: ${icacls(join(folder, ".envrc")).slice(0, 600)}`);
    await wp.stop();
    console.log(`[probe] 6c: .envrc after the forget: ${icacls(join(folder, ".envrc")).slice(0, 600)}`);
    console.log(`[probe] 6c: the folder after the forget: ${icacls(folder).slice(0, 600)}`);
    // A name for the held file outside the folder (made by the person here: a pool account can't make one there), then a
    // later command as a pool account (another computer's, temp only) writing through it.
    // The name lives in a folder of its own on the same volume that every account may enter (Everyone: read and list, so
    // the command starts there; run 46542995844 ran it from the folder, which the forget had closed to the pool, and the
    // command never started). The held file's own access list, not the folder's, governs a write through the name.
    const aliasDir = join(parse(folder).root, `pw-probe-alias-${process.pid}`);
    rmSync(aliasDir, { recursive: true, force: true });
    mkdirSync(aliasDir);
    const opened = spawnSync(join(sys32, "icacls.exe"), [aliasDir, "/grant", "*S-1-1-0:(OI)(CI)(RX)"], { encoding: "utf8" });
    expect(opened.status).toBe(0);
    linkSync(join(folder, ".envrc"), join(aliasDir, "alias"));
    console.log(`[probe] 6c: the outside name: ${icacls(join(aliasDir, "alias")).slice(0, 600)}`);
    const later = await exec.run("Bash", { command: `echo through >> alias; echo "W2=$?"` }, { ...ctx(), cwd: aliasDir, write: undefined } as never);
    const ltext = JSON.stringify(later.output);
    const w2 = new RegExp("W2=(\\d+)").exec(ltext)?.[1] ?? "?";
    // Denied means the command ran and its write failed: a command that never started proves nothing.
    const denied = /^\d+$/.test(w2) && w2 !== "0" && readFileSync(join(folder, ".envrc"), "utf8") === "export PERSON=1\n";
    say("6c: a later pool command writing through an outside name for the held file is denied", denied, `W2 exit ${w2}; ${ltext.slice(0, 400)}`);
    expect(denied).toBe(true);
    rmSync(aliasDir, { recursive: true, force: true });
    // 6a: the drive-root quarantine on D: (a folder there, the MOSS home and the profile on C:).
    if (existsSync("D:\\")) {
      const dFolder = "D:\\pw-probe-d\\proj";
      mkdirSync(dFolder, { recursive: true });
      const dDev = lstatSync(dFolder, { bigint: true }).dev;
      const base = { mossHome: moss, userHome: home, sid, systemRoot: process.env.SystemRoot ?? "C:\\Windows", exec: runTool, writeRoots: [] as string[] };
      rmSync("D:\\.moss-quarantine", { recursive: true, force: true });
      const made = await quarantineFor(dFolder, dDev, base);
      say("6a: the drive-root quarantine made on D: and checked (its owner and protected access list)", "qdir" in made, "qdir" in made ? `${made.qdir}: ${sddl(made.qdir).slice(0, 200)}; parent ${sddl("D:\\.moss-quarantine").slice(0, 120)}` : made.why);
      expect("qdir" in made).toBe(true);
      // The security reviewer's item 2: the base the engine made is protected (nothing inherited from D:\, whose
      // Authenticated Users may change any folder made there), and while the quarantine is held for a walk neither level
      // can be renamed, by any account (a sharing refusal: this one is the runner's administrator, who has every right),
      // while a move INTO it still works; let go, the same rename goes through.
      if ("qdir" in made) {
        const qb = "D:\\.moss-quarantine";
        const bs = sddl(qb);
        say("item 2: the base the engine made has a protected access list, nothing inherited", /D:PA?I?\(/.test(bs) && !/;[A-Z]*ID;/.test(bs), bs.slice(0, 300));
        expect(/D:PA?I?\(/.test(bs) && !/;[A-Z]*ID;/.test(bs)).toBe(true);
        const h = made.hold!();
        expect(typeof h).toBe("function");
        const tryRename = (a: string, b: string): string => { try { renameSync(a, b); renameSync(b, a); return "renamed"; } catch (e) { return (e as NodeJS.ErrnoException).code ?? "error"; } };
        const baseHeld = tryRename(qb, `${qb}-moved`);
        const qHeld = tryRename(made.qdir, `${made.qdir}-moved`);
        writeFileSync(join(dFolder, "to-move.txt"), "x\n");
        let movedIn = "moved";
        try { renameSync(join(dFolder, "to-move.txt"), join(made.qdir, "to-move.txt")); } catch (e) { movedIn = (e as NodeJS.ErrnoException).code ?? "error"; }
        (h as () => void)();
        const baseFree = tryRename(qb, `${qb}-moved`);
        say("item 2: held for a walk, a rename of the base is refused", baseHeld !== "renamed", baseHeld);
        say("item 2: held for a walk, a rename of the <SID> folder is refused", qHeld !== "renamed", qHeld);
        say("item 2: held, a move into the quarantine still works", movedIn === "moved", movedIn);
        say("item 2: let go, the same rename of the base goes through (the hold was the refusal)", baseFree === "renamed", baseFree);
        expect([baseHeld !== "renamed", qHeld !== "renamed", movedIn, baseFree]).toEqual([true, true, "moved", "renamed"]);
      }
      // Another account owns `.moss-quarantine` (made first, then given to BUILTIN\Users): refused.
      rmSync("D:\\.moss-quarantine", { recursive: true, force: true });
      mkdirSync("D:\\.moss-quarantine");
      const own = spawnSync(join(sys32, "icacls.exe"), ["D:\\.moss-quarantine", "/setowner", "*S-1-5-32-545"], { encoding: "utf8" });
      const refused = await quarantineFor(dFolder, dDev, base);
      say("6a: a .moss-quarantine another account owns is refused", "why" in refused, `${"why" in refused ? refused.why : "used!"}; owner set exit ${own.status}; ${sddl("D:\\.moss-quarantine").slice(0, 120)}`);
      expect("why" in refused).toBe(true);
      for (const d of ["D:\\.moss-quarantine", "D:\\.moss-quarantine-moved", "D:\\pw-probe-d"]) rmSync(d, { recursive: true, force: true });
    } else say("6a: D: drive", "absent");
    rmSync(join(home, "pw-probe"), { recursive: true, force: true });
  }, 1_800_000);
  // 8. The security reviewer's item 1 on a real volume: a folder granted through a junction (and by its 8.3 spelling when
  //    the volume keeps them): a file's other names come back as the volume names them; a new name for a file in the
  //    held .git is held (moved first, uncounted: `moveCap: 0`), one in the tree stays.
  test("8. hard links judged against the root's final path: through a junction, and by an 8.3 spelling", () => {
    const top = join(home, "pw-jx");
    rmSync(top, { recursive: true, force: true });
    const real = join(top, "real", "proj");
    mkdirSync(join(real, "repo", ".git"), { recursive: true });
    mkdirSync(join(real, "src"), { recursive: true });
    writeFileSync(join(real, "repo", ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(real, "src", "a.ts"), "export {};\n");
    mkdirSync(join(top, "q"));
    symlinkSync(join(top, "real"), join(top, "jl"), "junction");
    const tryRoot = (label: string, root: string) => {
      const m = heldMatcher(root, [`${root}\\**\\*.[gG][iI][tT]`]);
      if ("why" in m) throw new Error(m.why);
      const st = recordStart(root, m);
      if ("why" in st) throw new Error(st.why);
      linkSync(join(real, "repo", ".git", "HEAD"), join(real, `x-head-${label}`));
      linkSync(join(real, "src", "a.ts"), join(real, "src", `b-${label}.ts`));
      const a = checkAfter(st, { qdir: join(top, "q"), moveCap: 0 });
      const movedHead = a.moved.find((x) => x.path.toLowerCase().endsWith(`x-head-${label}`));
      say(`item 1 (${label}): the root's final path`, st.final ?? "unread", root);
      say(`item 1 (${label}): a new name for a file in the held .git is moved first, uncounted`, movedHead !== undefined && !existsSync(join(real, `x-head-${label}`)), movedHead?.why ?? JSON.stringify(a));
      say(`item 1 (${label}): a new name in the tree stays`, existsSync(join(real, "src", `b-${label}.ts`)) && a.unchecked.length === 0, `unchecked ${a.unchecked.join("; ") || "none"}`);
      expect(st.final?.toLowerCase()).toBe(real.toLowerCase());
      expect(movedHead?.why).toContain("a held name");
      expect(existsSync(join(real, "src", `b-${label}.ts`))).toBe(true);
      expect(a.unchecked).toEqual([]);
    };
    tryRoot("junction", join(top, "jl", "proj"));
    // The 8.3 spelling, when the volume keeps short names (cmd's %~s).
    const short = (spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:P).ShortPath"], { encoding: "utf8", env: { ...process.env, P: real } }).stdout ?? "").trim();
    if (short !== "" && short.toLowerCase() !== real.toLowerCase() && existsSync(short)) tryRoot("8.3", short);
    else say("item 1 (8.3): this volume keeps no short name for the folder", short || "none");
    rmSync(top, { recursive: true, force: true });
  }, 600_000);

  // 9. MEASURED (the security reviewer's item 5): taking a peer folder's root grant back and granting it again, per call,
  //    for 1,000, 10,000 and 100,000 files. Each size: a first call (grant), a second (granted already), the forget, a
  //    third (granted again). The grant's cost is the third less the second; the forget's is its own time.
  test("9. the cost of revoking and re-granting a peer folder's root grant per call", async () => {
    const fence = new MossFence({ home, mossHome: moss });
    const homes = { userHome: home, mossHome: moss, os: "windows" as const };
    const wp = windowsPeerFolders({ fence, userHome: home, mossHome: moss, log: () => {} });
    const exec = fencedExecutor({
      spawner: fencedSpawner({ fence }), home, temp: fence.temp, mossHome: moss, os: "windows",
      peerSpawner: (root, folder) => (folder !== undefined ? wp.spawner(root, folder) : fencedSpawner({ fence: peerFence(fence, root, homes) })),
      peerFloor: { ...homes, pathFolders: () => [] },
    });
    const peer = { kind: "peer", device: "probe-device" } as unknown as Caller;
    const base = join(home, "pw-measure");
    rmSync(base, { recursive: true, force: true });
    for (const n of [1_000, 10_000, 100_000]) {
      const folder = join(base, `n${n}`);
      const t0 = Date.now();
      for (let d = 0; d < n / 1000; d++) {
        const dir = join(folder, `d${d}`);
        mkdirSync(dir, { recursive: true });
        for (let i = 0; i < 1000; i++) writeFileSync(join(dir, `f${i}.txt`), "x");
      }
      const made = Date.now() - t0;
      const call = async () => {
        const t = Date.now();
        const r = await exec.run("Bash", { command: "echo ok", timeoutMs: 600_000 }, { as: peer, cwd: folder, signal: new AbortController().signal, output: () => {}, write: { folder } } as never);
        return { ms: Date.now() - t, ok: JSON.stringify(r.output).includes("ok"), note: JSON.stringify(r.output).slice(0, 200) };
      };
      const first = await call();
      const again = await call();
      const f0 = Date.now();
      const forgot = await wp.roots.forget(folder);
      const forgetMs = Date.now() - f0;
      const regrant = await call();
      const unchecked = (wp.roots.unchecked() ?? []).length;
      say(`item 5: ${n} files: first call (grant) ${first.ms} ms; second (granted) ${again.ms} ms; forget ${forgetMs} ms (${forgot ? "taken back" : "NOT taken back"}); third (granted again) ${regrant.ms} ms; so the grant about ${regrant.ms - again.ms} ms and revoke plus re-grant about ${forgetMs + regrant.ms - again.ms} ms per call`,
        first.ok && again.ok && regrant.ok && unchecked === 0, `files made in ${made} ms; ${first.ok ? "" : first.note}${unchecked ? `; ${unchecked} unchecked` : ""}`);
      expect(first.ok && again.ok && regrant.ok).toBe(true);
      await wp.roots.forget(folder);
      rmSync(folder, { recursive: true, force: true });
    }
    await wp.stop();
    rmSync(base, { recursive: true, force: true });
  }, 3_000_000);
});
