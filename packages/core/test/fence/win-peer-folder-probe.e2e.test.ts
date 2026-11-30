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
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { fencedExecutor } from "../../src/computers/fenced-executor";
import { currentUserSid } from "../../src/platform/win-pipe";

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
    const exec = fencedExecutor({ spawner: fencedSpawner({ fence }), home, temp: fence.temp, mossHome: moss, os: "windows" });
    // A coding session's outputs folder is a write root its commands get, as a peer's folder will be.
    const folder = join(moss, "outputs", "e2e-probe");
    mkdirSync(join(folder, "tdir"), { recursive: true });
    mkdirSync(join(folder, "sub", ".git", "hooks"), { recursive: true });
    writeFileSync(join(folder, "tfile.txt"), "in the root\n");
    writeFileSync(join(folder, ".envrc"), "held\n");
    const ctx = { as: { kind: "session", sessionId: "e2e-probe", sessionKind: "coding" } as Caller, cwd: folder, signal: new AbortController().signal, output: () => {} } as unknown as Parameters<ReturnType<typeof fencedExecutor>["run"]>[2];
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
    const r = await exec.run("Bash", { command: script }, ctx);
    const text = JSON.stringify(r.output);
    console.log(`[probe] the pool account's command: isError ${r.isError}; ${text.slice(0, 1500)}`);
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
});
