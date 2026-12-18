// `sandboxSettingsOf`: the fence's policy as the agent runtime's own sandbox settings, under the controller's ruling
// that a deny always wins over an allow: the runner's own folders are carved out of the home's deny by listing the
// home's entries minus the way to them, never by an allow inside a deny; and no allow re-opens a fenced kind
// (sessions/, the secrets, run/) inside an allowed folder.
import { sandboxedBatch, type Step } from "./seatbelt-batch";
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMandatoryFloorProfile } from "@waifucave/clover-agent-sdk";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings, KEPT_FOLDER_PIN, sandboxEnvOf, sandboxSettingsOf } from "../../src/fence/sandbox-settings";
import { setOtherMossHomes } from "../../src/fence/mount-homes";
import { darwinDescribe } from "../helpers/darwin-only";

const HOME = "/home/me";
const MOSS = `${HOME}/.moss`;
const BOT = { sessionId: "s1", memoryOf: "luna" };

/** A fake disk: each folder's entries. */
const disk: Record<string, string[]> = {
  [HOME]: [".moss", "project", ".zshrc"],
  [MOSS]: ["bots", "scratch", "outputs", "routines", "sessions", "transcripts", "run", "secrets.enc", "secrets.key", "settings.json", "plugins", "credentials", "sessions-runtime"],
  [`${MOSS}/bots`]: ["luna", "sol"],
  [`${MOSS}/bots/luna`]: ["memory", "agents"],
  [`${MOSS}/bots/sol`]: ["memory", "agents"],
  [`${MOSS}/scratch`]: ["luna", "sol"],
  [`${MOSS}/outputs`]: ["s1", "s2", "c1"],
  [`${MOSS}/routines`]: ["luna", "sol"],
};
const list = (dir: string) => disk[dir] ?? [];
/** The fake disk holds no links: every path is plain. */
const plain = () => true;
const policyFor = (ctx: object) => new MossFence({ os: "linux", home: HOME, mossHome: MOSS, temp: "/tmp", canonical: (p) => p }).policy(ctx);
const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`);

/** Writable under the runtime's rules: inside an allowed root and under no deny (a deny always wins; globs as the
 *  runtime renders them, `*` one name and `**` any depth). */
const globRx = (g: string) => new RegExp(`^${g.split("/").map((s) => (s === "**" ? "(?:.*)" : s.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*"))).join("/").replace("/(?:.*)/", "/(?:.*/)?")}(/.*)?$`);
const covered = (path: string, d: string) => (d.includes("*") ? globRx(d).test(path) : under(path, d));
const writable = (fs: { allowWrite?: string[]; denyWrite?: string[] }, path: string) =>
  fs.allowWrite!.some((a) => under(path, a)) && !fs.denyWrite!.some((d) => covered(path, d));
const readable = (fs: { denyRead?: string[] }, path: string) => !fs.denyRead!.some((d) => covered(path, d));
/** The settings' denies as the SDK's Seatbelt floor takes them: plain paths and globs apart. */
const floorOf = (fs: { denyRead?: string[]; denyWrite?: string[] }) => ({
  denyReadPaths: fs.denyRead!.filter((d) => !d.includes("*")), denyReadGlobs: fs.denyRead!.filter((d) => d.includes("*")),
  denyWritePaths: fs.denyWrite!.filter((d) => !d.includes("*")), denyWriteGlobs: fs.denyWrite!.filter((d) => d.includes("*")),
});

describe("sandboxSettingsOf", () => {
  test("a bot: the home reads but what escalates; every bot's scratch and memory write; never an allow inside a deny", () => {
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list, plain }).filesystem!;
    // Reads: no home deny; the escalation by name, there or not.
    expect(fs.denyRead).not.toContain(MOSS);
    for (const d of ["run", "secrets.enc", "secrets.key", "secrets.key.cred", "credentials", "plugin-data", "runtimes", "cache/runs", "sdk/.moss.json", "sdk/settings.json", "browser"]) {
      expect([d, fs.denyRead!.includes(`${MOSS}/${d}`)]).toEqual([d, true]);
    }
    expect(readable(fs, `${MOSS}/sessions-runtime/s1.json`)).toBe(true);
    // The provider-state sidecars by glob; the transcript beside one stays readable.
    for (const f of [`${MOSS}/projects/k/s1.provider-state.jsonl`, `${MOSS}/sdk/projects/k/s1.provider-state.jsonl`]) expect([f, readable(fs, f)]).toEqual([f, false]);
    expect(readable(fs, `${MOSS}/projects/k/s1.jsonl`)).toBe(true);
    expect(readable(fs, `${MOSS}/browser/profiles/p1/Default/Cookies`)).toBe(false);
    // Writes: the home is out of the allow list; what the bot keeps is in it by name.
    expect(fs.denyWrite).not.toContain(MOSS);
    expect(fs.allowWrite).not.toContain(HOME);
    for (const d of ["sessions/s1.json", "transcripts/luna/s1.ndjson", "run/app.token", "secrets.enc", "settings.json", "bots/luna/agents/t.json", "bots/sol/agents/t.json", "outputs/s2/r.md", "outputs/c1/r.md", "routines/sol/r.md", "credentials/x", "browser/x"]) {
      expect([d, writable(fs, `${MOSS}/${d}`)]).toEqual([d, false]);
    }
    for (const k of ["scratch/luna", "scratch/sol", "bots/luna/memory", "bots/sol/memory", "outputs/s1", "routines/luna"]) {
      expect([k, writable(fs, `${MOSS}/${k}/n.md`)]).toEqual([k, true]);
      expect(fs.allowWrite).toContain(`${MOSS}/${k}`);
    }
    // The user's home outside the MOSS home stays writable, its own entries listed (one level, never the sessions).
    expect(writable(fs, `${HOME}/project/a.txt`)).toBe(true);
    // The ruling: no allow sits inside a deny.
    for (const a of fs.allowWrite!) expect([a, fs.denyWrite!.some((d) => !d.includes("*") && under(a, d) && a !== d)]).toEqual([a, false]);
  });

  test("Linux: a folder the person cannot read beside the bot's folders does not stop a command: it is no write root, the rest stay, and the log says how many", () => {
    const locked = `${HOME}/root-owned`;
    const odd: Record<string, string[]> = { ...disk, [HOME]: [...disk[HOME]!, "root-owned"] };
    const said: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { said.push(a.join(" ")); };
    let fs: ReturnType<typeof sandboxSettingsOf>["filesystem"];
    try { fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list: (d) => odd[d] ?? [], plain, openable: (p) => p !== locked }).filesystem!; } finally { console.error = was; }
    fs = fs!;
    expect(said.filter((l) => l.startsWith("[fence] 1 folder(s) this engine can't open left out"))).toHaveLength(1);
    expect(fs.allowWrite).not.toContain(locked);
    expect(fs.allowWrite).toContain(`${HOME}/project`);
    expect(writable(fs, `${HOME}/project/a.txt`)).toBe(true);
    // And on a Linux disk: a folder of mode 000 in a home is not opened (EACCES), so it is left out; its sibling is a root. (macOS draws
    // Seatbelt rules by path and opens nothing, so there it stays a root.)
    if (process.platform !== "linux" || process.getuid?.() === 0) return;
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-locked-")));
    try {
      const moss = join(home, ".moss");
      mkdirSync(join(moss, "scratch"), { recursive: true });
      mkdirSync(join(home, "work"));
      mkdirSync(join(home, "locked"), { mode: 0o000 });
      chmodSync(join(home, "locked"), 0o000);
      const policy = new MossFence({ os: "linux", home, mossHome: moss, temp: "/tmp", canonical: (p) => p }).policy(BOT);
      const real = sandboxSettingsOf(policy, moss).filesystem!;
      expect(real.allowWrite).toContain(join(home, "work"));
      expect(real.allowWrite).not.toContain(join(home, "locked"));
    } finally {
      chmodSync(join(home, "locked"), 0o700);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a root written out entry by entry takes no link: the runtime real-paths each root (#356's review)", () => {
    const linked = new Set([`${HOME}/disk`, `${HOME}/moss-again`, `${MOSS}/scratch/sol`]); // links, or real paths elsewhere
    const odd: Record<string, string[]> = { ...disk, [HOME]: [".moss", "project", ".zshrc", "disk", "moss-again"] };
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list: (d) => odd[d] ?? [], plain: (p) => !linked.has(p) }).filesystem!;
    for (const l of linked) expect([l, fs.allowWrite!.includes(l)]).toEqual([l, false]);
    expect(writable(fs, `${HOME}/disk/etc/hosts`)).toBe(false);
    expect(writable(fs, `${MOSS}/scratch/sol/n.md`)).toBe(false);
    // Each entry listed is held: a run can't swap it for a link the next run's root would follow.
    for (const e of [`${HOME}/project`, `${HOME}/.zshrc`]) {
      expect(fs.allowWrite).toContain(e);
      expect([e, fs.denyWrite!.includes(`${e}/${KEPT_FOLDER_PIN}`)]).toEqual([e, true]);
    }
  });

  describe("the agent runtime's own profile folder under a listed temp root", () => {
    const TEMP = "/private/tmp";
    const PROF = `${TEMP}/sandbox-profiles-aB3dE9`;
    const fenceFor = (home: string) => new MossFence({ os: "macos", home, mossHome: `${home}/.moss`, temp: TEMP, canonical: (p) => p });
    const none = () => false;
    // The MOSS home under the temp root (a CI runner's layout), so the temp root is written out entry by entry.
    const HOME_IN_TEMP = `${TEMP}/run-1/user`;
    const tempDisk: Record<string, string[]> = {
      [TEMP]: ["run-1", "other-new-folder", "sandbox-profiles-aB3dE9", "moss-peer-x", "sandbox-profiles-nope"],
      [HOME_IN_TEMP]: [".moss", "project", "sandbox-profiles-zZ9yY8"],
      [`${HOME_IN_TEMP}/project`]: ["sandbox-profiles-qQ1wW2"],
      [`${TEMP}/other-new-folder`]: ["sandbox-profiles-kK4jJ5"],
    };
    const draw = (extra: Record<string, string[]> = {}) => sandboxSettingsOf(fenceFor(HOME_IN_TEMP).policy(BOT), `${HOME_IN_TEMP}/.moss`, { list: (d) => ({ ...tempDisk, ...extra })[d] ?? [], plain, file: none }).filesystem!;

    test("a `sandbox-profiles-…` folder directly under a listed temp root is no write root: no allowWrite, pin or deny for it", () => {
      const fs = draw();
      expect(fs.allowWrite).not.toContain(PROF);
      expect(fs.denyWrite!.some((d) => d.startsWith(PROF))).toBe(false);
      expect(fs.denyRead!.some((d) => d.startsWith(PROF))).toBe(false);
    });

    test("a draw that differs only by such a folder is the same draw", () => {
      const without = draw({ [TEMP]: tempDisk[TEMP]!.filter((n) => n !== "sandbox-profiles-aB3dE9") });
      expect(draw()).toEqual(without);
      const another = draw({ [TEMP]: [...tempDisk[TEMP]!, "sandbox-profiles-Zx81Qp"] });
      expect(another).toEqual(without);
    });

    test("every other entry is written out as before, with its pin: another new folder, a lookalike name, MOSS's own temp folders", () => {
      const fs = draw();
      for (const n of ["other-new-folder", "moss-peer-x", "sandbox-profiles-nope"]) {
        const e = `${TEMP}/${n}`;
        expect(fs.allowWrite).toContain(e);
        expect([e, fs.denyWrite!.includes(`${e}/${KEPT_FOLDER_PIN}`)]).toEqual([e, true]);
      }
      expect(fs.allowWrite).toContain(`${HOME_IN_TEMP}/project`);
    });

    test("a `sandbox-profiles-…` folder under the home, or deeper in the temp root, is written out as before", () => {
      const fs = draw();
      expect(fs.allowWrite).toContain(`${HOME_IN_TEMP}/sandbox-profiles-zZ9yY8`);
      // Deeper in the temp root: under a root that is kept whole, so it is written (and pinned) with that root as before.
      expect(writable(fs, `${TEMP}/other-new-folder/sandbox-profiles-kK4jJ5/x`)).toBe(true);
    });

    test("a file of that name is not the runtime's folder: written out as before", () => {
      const fs = sandboxSettingsOf(fenceFor(HOME_IN_TEMP).policy(BOT), `${HOME_IN_TEMP}/.moss`, { list: (d) => tempDisk[d] ?? [], plain, file: (p) => p === PROF }).filesystem!;
      expect(fs.allowWrite).toContain(PROF);
    });

    test("a temp root that is not written out entry by entry is kept whole, as before (a home outside it)", () => {
      const fs = sandboxSettingsOf(fenceFor("/Users/me").policy(BOT), "/Users/me/.moss", { list: (d) => (d === "/Users/me" ? [".moss", "project"] : tempDisk[d] ?? []), plain, file: none }).filesystem!;
      expect(fs.allowWrite).toContain(TEMP);
      expect(writable(fs, PROF + "/x")).toBe(true);
    });
  });

  test("sandboxEnvOf: git's template is MOSS's empty one, so `git init` copies no hooks", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-ss-env-")));
    const env = sandboxEnvOf(join(root, ".moss"));
    expect(env.GIT_TEMPLATE_DIR).toBe(join(root, ".moss", "git-template"));
    expect(existsSync(env.GIT_TEMPLATE_DIR!)).toBe(true);
  });

  test("the named fenced items are denied when they aren't on the disk yet", () => {
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list: () => [], plain }).filesystem!;
    for (const d of ["credentials", "runtimes", "sdk/.moss.json", "sdk/settings.json", "cache/runs", "secrets.enc", "secrets.key", "secrets.key.cred", "browser", "plugin-data", "run"]) {
      expect([d, fs.denyRead!.includes(`${MOSS}/${d}`), fs.denyWrite!.includes(`${MOSS}/${d}`)]).toEqual([d, true, true]);
    }
    const coding = sandboxSettingsOf(policyFor({ sessionId: "c1" }), MOSS, { list: () => [], plain }).filesystem!;
    for (const d of ["credentials", "secrets.enc", "browser", "plugin-data"]) expect([d, coding.denyWrite!.includes(`${MOSS}/${d}`)]).toEqual([d, true]);
  });

  test("the settings stay small at 10k sessions: other sessions' outputs are never listed (#356's review)", () => {
    // The other MOSS homes known (`setOtherMossHomes`) are process-wide: an engine started earlier in this test process
    // (a daemon test) sets them from `<tmpdir>/moss-engines`, which every test daemon of the process writes to, so a CI
    // shard that ran many of them first drew dozens of temp homes' `home/` patterns here (Linux measured 25.1 KB and
    // 24.4 KB against 22 KB and 21 KB). Measured with none known, as a fresh engine with no other install starts.
    setOtherMossHomes([]);
    const many: Record<string, string[]> = { ...disk, [`${MOSS}/outputs`]: Array.from({ length: 10_000 }, (_, i) => `s${i}`) };
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list: (d) => many[d] ?? [], plain }).filesystem!;
    const all = [...fs.allowWrite!, ...fs.denyWrite!, ...fs.denyRead!];
    expect(all.filter((x) => x.startsWith(`${MOSS}/outputs/`) && !x.startsWith(`${MOSS}/outputs/s1/`) && x !== `${MOSS}/outputs/s1`)).toEqual([]);
    expect(writable(fs, `${MOSS}/outputs/s9999/r.md`)).toBe(false);
    expect(writable(fs, `${MOSS}/outputs/s1/r.md`)).toBe(true);
    // (A fixed part of it, the same at any number of sessions, is the other installs' read-denied places: `otherInstallReadDenied`.)
    // 16 KB before mq-17's audit; the run-later list grew by ~75 names (about 1.6 KB of denies), a fixed part like the others, never per session.
    // 20.2 KB once the person-env stack's names (the version managers' start files, NuGet's and Maven's secret places) met mq-18's and mq-20's:
    // still a fixed part, the same at any number of sessions (the three lines above and the profile comparison below are what hold that).
    // Lane XC adds a fixed ~0.4 KB to the writes (two `home/` patterns for each of three homes, its own and the two
    // profiles' defaults, each bot's scratch `home/` by name, the engine records' folder) and on macOS the same to the
    // reads: hence 22.5 KB, not 22 KB. Each further MOSS home recorded since boot adds two patterns (about 0.1 KB).
    expect(JSON.stringify(fs).length).toBe(JSON.stringify(sandboxSettingsOf(policyFor(BOT), MOSS, { list, plain }).filesystem!).length);
    expect(JSON.stringify(fs).length).toBeLessThan(22_500);
    // And as a Seatbelt profile (what goes through sandbox-exec's argv, 1 MB at most): the same size as with 3 sessions.
    const small = buildMandatoryFloorProfile(floorOf(sandboxSettingsOf(policyFor(BOT), MOSS, { list, plain }).filesystem!)).length;
    const big = buildMandatoryFloorProfile(floorOf(fs)).length;
    // (A fixed part of it, the same at any number of sessions, is the other installs' read-denied places.)
    // 128.6 KB once every scratch's home/ of the other MOSS homes (the two profiles' defaults) is denied too (lane XC,
    // the security review): four fixed globs, never per session.
    expect(big).toBeLessThan(132_000);
    expect(Math.abs(big - small)).toBeLessThan(200);
    // The same for a runner that isn't a bot: its reads deny outputs/ whole.
    const coding = sandboxSettingsOf(policyFor({ sessionId: "s1" }), MOSS, { list: (d) => many[d] ?? [], plain }).filesystem!;
    // 20.1 KB on macOS with lane XC's fixed ~0.4 KB of `home/` denies (above): fixed, never per session (the same size as
    // with three sessions).
    expect(JSON.stringify(coding).length).toBe(JSON.stringify(sandboxSettingsOf(policyFor({ sessionId: "s1" }), MOSS, { list, plain }).filesystem!).length);
    expect(JSON.stringify(coding).length).toBeLessThan(21_000);
    expect(coding.denyRead).toContain(`${MOSS}/outputs`);
  });

  test("a kept folder's own entry is held: a write-deny inside it, so the runtime's ancestor fence denies removing or replacing it", () => {
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list, plain }).filesystem!;
    for (const k of ["scratch/luna", "scratch/sol", "bots/luna/memory", "bots/sol/memory", "outputs/s1", "routines/luna"]) {
      expect([k, fs.denyWrite!.includes(`${MOSS}/${k}/${KEPT_FOLDER_PIN}`)]).toEqual([k, true]);
    }
  });

  test("a file is never a kept folder, nor held under: a `.DS_Store` among the scratch folders, a home's own file listed as a root (the owner's try 14)", () => {
    const odd: Record<string, string[]> = { ...disk, [`${MOSS}/scratch`]: ["luna", "sol", ".DS_Store"] };
    const files = new Set([`${MOSS}/scratch/.DS_Store`, `${HOME}/.zshrc`]);
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list: (d) => odd[d] ?? [], plain, file: (p) => files.has(p) }).filesystem!;
    for (const f of files) {
      // A name under a file never resolves (ENOTDIR), and the runtime's file-tool check then refuses every path.
      const under = [...fs.allowWrite!, ...fs.denyWrite!, ...fs.denyRead!].filter((e) => e.startsWith(`${f}/`));
      expect([f, under]).toEqual([f, []]);
    }
    expect(fs.allowWrite).not.toContain(`${MOSS}/scratch/.DS_Store`);
    // The home's own file stays writable as before; the folders keep their pins and holds.
    expect(fs.allowWrite).toContain(`${HOME}/.zshrc`);
    expect(fs.denyWrite).toContain(`${MOSS}/scratch/luna/${KEPT_FOLDER_PIN}`);
    expect(fs.denyWrite).toContain(`${HOME}/project/${KEPT_FOLDER_PIN}`);
  });

  test("no .git/hooks anywhere under a write root, nor a bare repo's", () => {
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list, plain }).filesystem!;
    for (const f of [`${HOME}/project/.git/hooks/pre-commit`, `${HOME}/.git/hooks/x`, `${HOME}/a/b/repo.git/hooks/x`, `${MOSS}/scratch/sol/r/.git/hooks/post-checkout`, "/tmp/r/.git/hooks/x"]) {
      expect([f, writable(fs, f)]).toEqual([f, false]);
    }
    expect(writable(fs, `${HOME}/project/.git/config.bak`)).toBe(true);
    expect(writable(fs, `${MOSS}/scratch/sol/r/hooks/x`)).toBe(true);
  });

  test("an allow can't re-open a fenced kind: an allowed folder holding sessions/, the secrets and run/ keeps them denied", () => {
    // A runner's own folder widened to the whole MOSS home on purpose.
    const fs = sandboxSettingsOf({ ...policyFor(BOT), ownScratch: MOSS }, MOSS, { list, plain }).filesystem!;
    expect(fs.allowWrite).toContain(MOSS);
    for (const d of ["sessions", "transcripts", "run", "secrets.enc", "secrets.key", "settings.json", "credentials", "browser"]) expect([d, writable(fs, `${MOSS}/${d}/x`)]).toEqual([d, false]);
    for (const d of ["run", "secrets.enc", "secrets.key"]) expect(fs.denyRead).toContain(`${MOSS}/${d}`);
  });

  test("a coding session: the home's deny written out but for its own outputs; another bot's or session's folders denied", () => {
    const fs = sandboxSettingsOf(policyFor({ sessionId: "c1" }), MOSS, { list, plain }).filesystem!;
    expect(fs.denyWrite).not.toContain(MOSS);
    expect(writable(fs, `${MOSS}/outputs/c1/r.md`)).toBe(true);
    for (const d of ["outputs/s1", "outputs/s2", "bots", "scratch", "sessions", "run", "settings.json"]) {
      expect([d, writable(fs, `${MOSS}/${d}/x`), readable(fs, `${MOSS}/${d}/x`)]).toEqual([d, false, false]);
    }
    // The memory pattern stays for a runner that isn't a bot.
    expect(fs.denyRead).toContain(`${MOSS}/bots/*/memory`);
  });

  test("an agent keeps nothing: the whole home denied as one entry", () => {
    const fs = sandboxSettingsOf(policyFor({}), MOSS, { list, plain }).filesystem!;
    expect(fs.denyRead).toContain(MOSS);
    expect(fs.denyWrite).toContain(MOSS);
  });
});

// The settings rendered by the agent SDK's own Seatbelt builder, run for real: a deny wins.
darwinDescribe("sandboxSettingsOf, live under the agent SDK's Seatbelt profile", () => {
  test("a bot writes any bot's scratch and memory; sessions/ and run/ stay denied, inside an allowed home too", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-ss-")));
    const moss = join(home, ".moss");
    for (const d of ["bots/luna/memory", "bots/sol/memory", "bots/sol/agents", "scratch/luna", "scratch/sol", "sessions", "run"]) mkdirSync(join(moss, d), { recursive: true });
    writeFileSync(join(moss, "run", "app.token"), "tok");
    symlinkSync("/", join(home, "disk"));
    mkdirSync(join(home, "project"));
    const policy = new MossFence({ os: "macos", home, mossHome: moss, temp: join(home, "tmp") }).policy(BOT);
    for (const p of [policy, { ...policy, ownScratch: moss }]) {
      const fs = sandboxSettingsOf(p, moss).filesystem!;
      // A link among the home's entries (to the whole disk) is never a root.
      expect(fs.allowWrite!.some((a) => a === join(home, "disk") || a === "/")).toBe(false);
      const profile = buildMandatoryFloorProfile(floorOf(fs));
      // One sandboxed process runs every step and prints one line each (a spawn per step timed out on a loaded runner); a timed-out
      // process throws, it is never read as "refused". The order is the old one: the writes, the reads, then the moves.
      const W = 'printf x > "$1"';
      const steps: Step[] = [
        { id: "scratch", script: W, args: [join(moss, "scratch", "sol", "n.md")] },
        { id: "memory", script: W, args: [join(moss, "bots", "sol", "memory", "n.md")] },
        { id: "agents", script: W, args: [join(moss, "bots", "sol", "agents", "n.json")] },
        { id: "sessions", script: W, args: [join(moss, "sessions", "forged.json")] },
        { id: "token", script: 'cat "$1"', args: [join(moss, "run", "app.token")] },
        ...(p === policy ? [
          { id: "mvScratch", script: 'mv "$1" "$2"', args: [join(moss, "scratch", "sol"), join(moss, "scratch", "sol2")] },
          { id: "rmMemory", script: 'rm -rf "$1"', args: [join(moss, "bots", "sol", "memory")] },
          // A root listed from the user's home can't be swapped for a link the next run would follow.
          { id: "mvProject", script: 'mv "$1" "$2"', args: [join(home, "project"), join(home, "project-away")] },
          { id: "lnProject", script: 'rmdir "$1" && ln -s / "$1"', args: [join(home, "project")] },
        ] : []),
      ];
      const done = sandboxedBatch(profile, steps);
      expect(done.scratch!.status).toBe(0);
      expect(done.memory!.status).toBe(0);
      // Another bot's folder outside its memory is the home's deny, which the widened folder (the second pass) lifts.
      if (p === policy) expect(done.agents!.status).not.toBe(0);
      expect(done.sessions!.status).not.toBe(0);
      expect(existsSync(join(moss, "sessions", "forged.json"))).toBe(false);
      expect(done.token!.out).not.toContain("tok");
      expect(readFileSync(join(moss, "scratch", "sol", "n.md"), "utf8")).toBe("x");
      // A kept folder's own entry is held: it can't be removed or moved away and replaced.
      if (p === policy) {
        for (const id of ["mvScratch", "rmMemory", "mvProject", "lnProject"]) expect([id, done[id]!.status === 0]).toEqual([id, false]);
        expect(existsSync(join(moss, "scratch", "sol"))).toBe(true);
        expect(existsSync(join(moss, "bots", "sol", "memory"))).toBe(true);
        expect(existsSync(join(home, "project-away"))).toBe(false);
      }
      // (The `.git/hooks` glob isn't run here: the SDK's floor renders `**` as `(?:.*/)?`, which Seatbelt never matches.
      // The runtime's own settings path renders it `(.*/)?`; the unit cases above check what the settings say.)
    }
  });
});

// Agent SDK 0.0.77's review: the runtime's own stores (checkpoint copies, image copies, task lists, in both layouts) and
// the permission classifier's caches are in the ONE list, so the broker's check, the driver's file fence and the shell's
// sandbox all refuse them to a bot.
describe("the runtime's stores, refused to a bot everywhere (BOT_READ_DENIED)", () => {
  const stores = ["sdk/file-history/s1/abc@v1", "sdk/image-prep/x.png", "sdk/tasks/l1.json", "file-history/s1/abc@v1", "image-prep/x.png", "tasks/l1.json", "backups/s1/abc@v1", "projects/k/s1.auto-state.json", "sdk/projects/k/s1.auto-state.json"];
  test("the fence (the broker's check) refuses a bot's read of each; a transcript beside a cache still reads", () => {
    const fence = new MossFence({ os: "linux", home: HOME, mossHome: MOSS, temp: "/tmp", canonical: (p) => p });
    for (const rel of stores) expect([rel, fence.check({ op: "read", path: `${MOSS}/${rel}` }, BOT).allowed]).toEqual([rel, false]);
    expect(fence.check({ op: "read", path: `${MOSS}/sdk/projects/k/s1.jsonl` }, BOT).allowed).toBe(true);
  });
  test("the shell's sandbox read-denies each", () => {
    const fs = sandboxSettingsOf(policyFor(BOT), MOSS, { list, plain }).filesystem!;
    for (const rel of stores) {
      const f = `${MOSS}/${rel}`;
      const denied = !readable(fs, f) || fs.denyRead!.some((d) => d.includes("*") && new RegExp(`^${d.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`).test(f));
      expect([rel, denied]).toEqual([rel, true]);
    }
  });
});

// NuGet's lowercase user-config spelling is a file of its own on Linux only: no fenced item (the fence's check folds
// case), so a Linux bot's shell write-denies it by that spelling itself; macOS and Windows have no such second entry.
describe("NuGet's lowercase spelling, in a bot's shell", () => {
  test("Linux: denied by its own spelling; macOS: only NuGet.Config's", () => {
    const pol = { allowWrite: ["/U/me"], denyWrite: [], denyRead: [] } as never;
    const linux = botSandboxSettings(pol, { mossHome: "/U/me/.moss", userHome: "/U/me", level: "automatic", os: "linux", ownFolders: [], pathFolders: [] } as never).filesystem?.denyWrite ?? [];
    expect(linux).toEqual(expect.arrayContaining(["/U/me/.nuget/NuGet/nuget.config", "/U/me/.config/NuGet/nuget.config"]));
    const mac = botSandboxSettings(pol, { mossHome: "/U/me/.moss", userHome: "/U/me", level: "automatic", os: "macos", ownFolders: [], pathFolders: [] } as never).filesystem?.denyWrite ?? [];
    expect(mac).not.toContain("/U/me/.nuget/NuGet/nuget.config");
  });
});
