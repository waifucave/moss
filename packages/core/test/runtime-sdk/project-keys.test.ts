// A session's project keys (src/runtime-sdk/project-keys.ts): worked out off the loop at each child's start, kept for that
// child's life, the same as the direct call for every repository layout; a live folder's from its path alone; a slow thread
// waited for, a failed one tried once more, then a plain refusal; a build without the thread's entry still starts.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compatibilityKeys } from "@waifucave/clover-agent-sdk";
import { _clearRepoRootCacheForTests, repoRootFor } from "../../src/agent/memory-dir";
import { liveMounts } from "../../src/fence/live-mounts";
import { codeSessionProjectKeys } from "../../src/runtime-sdk/mode-options";
import type { MemberFiles } from "../../src/runtime-sdk/project-keys-worker";
import { sessionMetaPath } from "../../src/sessions/ids";
import { prepareMemberFiles, ProjectKeysRefusal, forgetProjectKeys, keptProjectKeys, projectKeysForStart, projectKeysOffLoop, projectRootsOffLoop, setProjectKeysWorkerEntryForTests, tempProjectKeyFor } from "../../src/runtime-sdk/project-keys";
import { setGitAskForTests } from "../../src/platform/git-ask";
import { askGitTop } from "../../src/runtime-sdk/git-top";
import { _clearGitRootCacheForTests, gitRootFor, projectScopeRootFor, projectScopeTrusted } from "../../src/runtime-sdk/run-home-input";

const REAL_WORKER = fileURLToPath(new URL("../../src/runtime-sdk/project-keys-worker.ts", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  setProjectKeysWorkerEntryForTests();
  setGitAskForTests();
  forgetProjectKeys();
  _clearRepoRootCacheForTests();
  _clearGitRootCacheForTests();
  for (const d of dirs.splice(0)) {
    try { chmodSync(d, 0o755); } catch { /* gone */ }
    rmSync(d, { recursive: true, force: true });
  }
});

const temp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-keys-")));
  dirs.push(d);
  return d;
};
const git = (cwd: string, ...args: string[]): void => {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "protocol.file.allow=always", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
};
const repo = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  writeFileSync(join(dir, "f"), "x");
  git(dir, "add", "f");
  git(dir, "commit", "-q", "-m", "one");
  return dir;
};
/** The direct answer, on this thread, with nothing remembered. */
const direct = (cwd: string) => {
  _clearRepoRootCacheForTests();
  const k = compatibilityKeys(cwd);
  return { transcriptProjectKey: k.transcriptProjectKey, memoryProjectKey: k.memoryProjectKey, tempProjectKey: k.tempProjectKey, mossMemoryRoot: repoRootFor(cwd), gitTop: askGitTop(cwd) };
};
/** Runs `f` and says whether it started git on this thread (`askGit`, the one door of the project roots' questions; the row below shows it sees them). */
const gitRunIn = async (_root: string, f: () => unknown): Promise<boolean> => {
  let ran = false;
  setGitAskForTests({ asked: () => { ran = true; } });
  try { await f(); } finally { setGitAskForTests(); }
  return ran;
};
/** A Worker entry of the test's own, beside the real one's imports. */
const fixture = (dir: string, body: string): string => {
  const p = join(dir, `worker-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(p, body);
  return p;
};

describe("the keys from the door are the direct call's", () => {
  test("a plain folder, a repository (from inside it), a linked worktree, a submodule and an explicit core.worktree", async () => {
    const root = temp();
    const plain = join(root, "plain");
    mkdirSync(plain);
    const main = repo(join(root, "main"));
    mkdirSync(join(main, "sub", "deeper"), { recursive: true });
    git(main, "worktree", "add", "-q", join(root, "linked"));
    const outer = repo(join(root, "outer"));
    git(outer, "submodule", "add", "-q", main, "mod");
    const wt = join(root, "wt");
    mkdirSync(wt);
    git(root, "init", "-q", "--separate-git-dir", join(root, "gd"), wt);
    git(root, "--git-dir", join(root, "gd"), "config", "core.worktree", wt);
    for (const cwd of [plain, join(main, "sub", "deeper"), join(root, "linked"), join(outer, "mod"), wt]) {
      const want = direct(cwd);
      expect([cwd, await projectKeysForStart(cwd)]).toEqual([cwd, want]);
      expect([cwd, tempProjectKeyFor(cwd)]).toEqual([cwd, want.tempProjectKey]);
    }
  }, 60_000);
});

describe("a session keeps its child's keys", () => {
  test("a git init above the folder during a session changes nothing until the next start", async () => {
    const root = temp();
    const cwd = join(root, "project", "app");
    mkdirSync(cwd, { recursive: true });
    const first = await projectKeysForStart(cwd, { sessionId: "s1" });
    expect(first.memoryProjectKey).toBe(first.transcriptProjectKey);
    git(join(root, "project"), "init", "-q");
    // The running child: its keys, and the fence's, as they were.
    expect(keptProjectKeys(cwd, "s1")).toEqual(first);
    const home = join(root, "home");
    const before = codeSessionProjectKeys(cwd, home, "s1");
    expect(before).toContain(first.memoryProjectKey);
    // The next child's start: the repository's key, kept for it.
    const next = await projectKeysForStart(cwd, { sessionId: "s1" });
    expect(next.memoryProjectKey).toBe(direct(cwd).memoryProjectKey);
    expect(next.memoryProjectKey).not.toBe(first.memoryProjectKey);
    expect(codeSessionProjectKeys(cwd, home, "s1")).toContain(next.memoryProjectKey);
  }, 30_000);
});

describe("a live folder's keys come from its path alone", () => {
  test("three spellings of one live-folder cwd give one key, and nothing under the mount is looked at or asked", async () => {
    const root = temp();
    const point = join(root, "scratch", "home", "Beta");
    mkdirSync(point, { recursive: true });
    symlinkSync(join(root, "scratch"), join(root, "link"));
    const mark = join(root, "worker-loaded");
    setProjectKeysWorkerEntryForTests(fixture(root, `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "loaded");\nawait import(${JSON.stringify(REAL_WORKER)});\n`));
    chmodSync(point, 0o000); // anything under the mount point would fail to be read
    liveMounts.add({ point, computer: "Beta", session: "s" });
    try {
      const spellings = [join(point, "proj"), join(root, "link", "home", "Beta", "proj"), `${join(root, "scratch", "home", "other")}/../Beta/proj`];
      const keys = await Promise.all(spellings.map((cwd, i) => projectKeysForStart(cwd, { sessionId: `live-${i}` })));
      expect(new Set(keys.map((k) => k.memoryProjectKey)).size).toBe(1);
      expect(keys[0]!.mossMemoryRoot).toBe(join(point, "proj"));
      expect(new Set(keys.map((k) => k.transcriptProjectKey)).size).toBe(1);
      expect(existsSync(mark)).toBe(false);
    } finally {
      liveMounts.remove(point);
      chmodSync(point, 0o755);
    }
  });
});

describe("the engine's project roots for a live folder", () => {
  test("a live-folder cwd never reaches git through repoRootFor, gitRootFor or projectScopeRootFor, and its rules key is one for every spelling", async () => {
    const root = temp();
    const point = join(root, "scratch", "home", "Beta");
    mkdirSync(point, { recursive: true });
    symlinkSync(join(root, "scratch"), join(root, "link"));
    liveMounts.add({ point, computer: "Beta", session: "s" });
    try {
      const spellings = [join(point, "proj"), join(root, "link", "home", "Beta", "proj"), `${join(root, "scratch", "home", "other")}/../Beta/proj`];
      const roots: string[] = [];
      const ran = await gitRunIn(root, () => {
        for (const cwd of spellings) roots.push(repoRootFor(cwd), gitRootFor(cwd) ?? "none", projectScopeRootFor(cwd));
      });
      expect(ran).toBe(false);
      expect(new Set(roots)).toEqual(new Set([join(point, "proj")]));
      // The same git is reached for a folder that isn't in one.
      const plain = join(root, "plain");
      mkdirSync(plain);
      expect(await gitRunIn(root, () => repoRootFor(plain))).toBe(true);
    } finally {
      liveMounts.remove(point);
    }
  });

  test("folders worked out off the loop (the memory-key migration, the boot's backfill) ask git nothing on the engine's thread afterwards", async () => {
    const root = temp();
    const main = repo(join(root, "main"));
    mkdirSync(join(main, "sub"));
    const linked = join(root, "linked");
    git(main, "worktree", "add", "-q", linked);
    const cwds = [join(main, "sub"), linked];
    const want = cwds.map((cwd) => direct(cwd));
    _clearRepoRootCacheForTests();
    _clearGitRootCacheForTests();
    await projectKeysOffLoop(cwds);
    const got: (string | null)[] = [];
    expect(await gitRunIn(root, () => { for (const cwd of cwds) got.push(repoRootFor(cwd), gitRootFor(cwd)); })).toBe(false);
    expect(got).toEqual(want.flatMap((k) => [k.mossMemoryRoot, k.gitTop]));
  }, 30_000);
});

describe("a slow or failing thread", () => {
  test("a thread that answers after 5 s: the start waits with the loop turning, says what it waits for, and gets the right keys", async () => {
    const root = temp();
    const cwd = repo(join(root, "r"));
    setProjectKeysWorkerEntryForTests(fixture(root, `await Bun.sleep(5000);\nawait import(${JSON.stringify(REAL_WORKER)});\n`));
    const lines: string[] = [];
    let turns = 0;
    let on = true;
    const tick = (): void => { turns += 1; if (on) setTimeout(tick, 10); };
    tick();
    const keys = await projectKeysForStart(cwd, { sessionId: "slow", log: (l) => lines.push(l) });
    on = false;
    expect(keys).toEqual(direct(cwd));
    expect(turns).toBeGreaterThan(100);
    expect(lines.filter((l) => l.includes(`working out the project's keys for ${cwd}`)).length).toBeGreaterThanOrEqual(2);
  }, 30_000);

  test("simultaneous starts fill each folder's roots once, and a fresh start still asks for its own keys", async () => {
    const root = temp(), a = repo(join(root, "first")), b = repo(join(root, "second"));
    const mark = join(root, "starts");
    setProjectKeysWorkerEntryForTests(fixture(root, `
      import { appendFileSync } from "node:fs";
      appendFileSync(${JSON.stringify(mark)}, "x");
      await import(${JSON.stringify(REAL_WORKER)});
    `));
    await Promise.all([a, b, a, b, a, a, a, a, a, a].map(projectRootsOffLoop));
    expect(readFileSync(mark, "utf8")).toBe("xx");
    expect(await gitRunIn(root, () => {
      for (const dir of [a, b]) expect([repoRootFor(dir), gitRootFor(dir)]).toEqual([dir, dir]);
    })).toBe(false);
    await projectKeysForStart(a);
    expect(readFileSync(mark, "utf8")).toBe("xxx");
    _clearRepoRootCacheForTests();
    _clearGitRootCacheForTests();
    await projectRootsOffLoop(a);
    expect(readFileSync(mark, "utf8")).toBe("xxxx");
  }, 30_000);

  test("a thread that dies once: a fresh one gives the right keys", async () => {
    const root = temp();
    const cwd = repo(join(root, "r"));
    const mark = join(root, "died-once");
    setProjectKeysWorkerEntryForTests(fixture(root, [
      `const fs = require("node:fs");`,
      `if (!fs.existsSync(${JSON.stringify(mark)})) {`,
      `  fs.writeFileSync(${JSON.stringify(mark)}, "");`,
      `  self.onmessage = () => { throw new Error("its git was killed"); };`,
      `  self.postMessage({ ready: true });`,
      `} else await import(${JSON.stringify(REAL_WORKER)});`,
    ].join("\n")));
    const lines: string[] = [];
    expect(await projectKeysForStart(cwd, { sessionId: "once", log: (l) => lines.push(l) })).toEqual(direct(cwd));
    expect(lines.some((l) => l.includes("asking a fresh one"))).toBe(true);
  }, 30_000);

  test("a thread that dies while loading, once: a fresh one gives the right keys, and it isn't taken for a build fault", async () => {
    const root = temp();
    const cwd = repo(join(root, "r"));
    const mark = join(root, "died-loading");
    setProjectKeysWorkerEntryForTests(fixture(root, [
      `const fs = require("node:fs");`,
      `if (!fs.existsSync(${JSON.stringify(mark)})) { fs.writeFileSync(${JSON.stringify(mark)}, ""); throw new Error("it crashed while loading"); }`,
      `await import(${JSON.stringify(REAL_WORKER)});`,
    ].join("\n")));
    const errors: string[] = [];
    const was = console.error;
    console.error = (l: unknown) => { errors.push(String(l)); };
    let keys;
    try { keys = await projectKeysForStart(cwd, { sessionId: "loading", log: () => {} }); } finally { console.error = was; }
    expect(keys).toEqual(direct(cwd));
    expect(errors.some((l) => l.includes("a build fault"))).toBe(false);
  }, 30_000);

  for (const [how, silent] of [["loads and never answers", "self.postMessage({ ready: true });"], ["never loads", ""]] as const) {
    test(`a thread that ${how}: a fresh one is asked beside it, for a start and for a coding agent's folder, and the log says so`, async () => {
      const root = temp();
      const r = repo(join(root, "r"));
      const mark = join(root, "asked");
      const entry = fixture(root, `
        import { writeFileSync } from "node:fs";
        let first = true;
        try { writeFileSync(${JSON.stringify(mark)}, "", { flag: "wx" }); } catch { first = false; }
        if (first) { (self as any).onmessage = () => {}; ${silent} } else await import(${JSON.stringify(REAL_WORKER)});
      `);
      const wanted = direct(r);
      setProjectKeysWorkerEntryForTests(entry, 400);
      const lines: string[] = [];
      // Once a fresh one is asked it has all the time it takes: however slow the machine, only a second question would be another line.
      const log = (l: string): void => { lines.push(l); if (l.includes("asking a fresh one beside it")) setProjectKeysWorkerEntryForTests(entry, 600_000); };
      expect(await projectKeysForStart(r, { log })).toEqual(wanted);
      expect(lines.filter((l) => l.includes("asking a fresh one beside it")).length).toBe(1);

      rmSync(mark);
      setProjectKeysWorkerEntryForTests(entry, 400);
      _clearRepoRootCacheForTests();
      _clearGitRootCacheForTests();
      await projectRootsOffLoop(r);
      expect(await gitRunIn(root, () => { repoRootFor(r); gitRootFor(r); })).toBe(false);
    }, 60_000);
  }

  test("a slow thread is still heard after a fresh one was asked beside it", async () => {
    const root = temp();
    const keys = { transcriptProjectKey: "a", memoryProjectKey: "b", tempProjectKey: "c", mossMemoryRoot: "d", gitTop: null };
    const mark = join(root, "asked");
    const entry = fixture(root, `
      import { existsSync, writeFileSync } from "node:fs";
      const first = !existsSync(${JSON.stringify(mark)});
      writeFileSync(${JSON.stringify(mark)}, "");
      (self as any).onmessage = () => { if (first) setTimeout(() => self.postMessage({ ok: true, keys: ${JSON.stringify(keys)} }), 1_500); };
      self.postMessage({ ready: true });
    `);
    setProjectKeysWorkerEntryForTests(entry, 300);
    expect(await projectKeysForStart(root, { log: () => {} })).toEqual(keys);
  }, 20_000);

  test("git asked on this thread is seen: a folder nobody worked out", async () => {
    const root = repo(temp());
    expect(await gitRunIn(root, () => repoRootFor(root))).toBe(true);
    expect(await gitRunIn(root, () => gitRootFor(root))).toBe(true);
    expect(await gitRunIn(root, () => { repoRootFor(root); gitRootFor(root); })).toBe(false);
  });

  test("git that gives no answer in time is no repository's absence: the start is refused, no root is made up or kept, and the next one asks again", async () => {
    const root = repo(temp()), inside = join(root, "a", "b"), never = join(temp(), "never.ts");
    mkdirSync(inside, { recursive: true });
    writeFileSync(never, "await Bun.sleep(20_000);");
    const slow = { command: [process.execPath, never], limitMs: 300 };
    const ask = fileURLToPath(new URL("../../src/platform/git-ask.ts", import.meta.url));
    setProjectKeysWorkerEntryForTests(fixture(temp(), `(await import(${JSON.stringify(ask)})).setGitAskForTests(${JSON.stringify(slow)});\nawait import(${JSON.stringify(REAL_WORKER)});\n`));
    expect(await gitRunIn(root, async () => {
      const refused = await projectKeysForStart(inside, { log: () => {} }).then(() => undefined, (e: unknown) => e as ProjectKeysRefusal);
      expect([refused instanceof ProjectKeysRefusal, refused?.silent, refused?.reason]).toEqual([true, true, "git gave no answer in 0.3 s"]);
      await expect(projectRootsOffLoop(inside)).rejects.toThrow("git gave no answer");
    })).toBe(false);
    // On this thread the same: thrown, and nothing kept.
    setGitAskForTests(slow);
    expect(() => repoRootFor(inside)).toThrow("git gave no answer");
    expect(() => gitRootFor(inside)).toThrow("git gave no answer");
    expect(() => projectScopeTrusted(inside, { isTrusted: (d) => d === root })).toThrow("git gave no answer");
    setGitAskForTests();
    setProjectKeysWorkerEntryForTests();
    expect([repoRootFor(inside), gitRootFor(inside)]).toEqual([root, root]);
    expect((await projectKeysForStart(inside, { log: () => {} })).mossMemoryRoot).toBe(root);
    expect(projectScopeTrusted(inside, { isTrusted: (d) => d === root })).toBe(true);
  }, 30_000);

  test("no thread answers: the start is refused in time with its one sentence, git isn't asked on the engine's thread, and the next start works", async () => {
    const root = temp();
    const r = repo(join(root, "r"));
    setProjectKeysWorkerEntryForTests(fixture(root, "(self as any).onmessage = () => {}; self.postMessage({ ready: true });"), 100, 700);
    const from = Date.now();
    const err = await projectKeysForStart(r, { log: () => {} }).catch((e: unknown) => e as ProjectKeysRefusal) as ProjectKeysRefusal;
    expect([err instanceof ProjectKeysRefusal, err.silent, Date.now() - from < 5_000]).toEqual([true, true, true]);
    expect(err.message).toContain("starting it again tries again");
    let roots: unknown;
    expect(await gitRunIn(root, async () => { roots = await projectRootsOffLoop(r).catch((e: unknown) => e); })).toBe(false);
    expect(roots).toBeInstanceOf(ProjectKeysRefusal);
    setProjectKeysWorkerEntryForTests();
    expect(await projectKeysForStart(r, { log: () => {} })).toEqual(direct(r));
  }, 30_000);

  describe("a project member's first files", () => {
    const files = (home: string): MemberFiles => ({
      home, daemon: { v: 1, sessionId: "agent_member01", backend: "moss-code", computer: "Studio", root: "home/Studio/r", startedAt: 1 } as never,
      record: { v: 1, sessionId: "agent_member01", backend: "moss-code", computer: "Studio", root: "home/Studio/r", startedAt: 1 } as never, meta: { meta: 1, id: "agent_member01", kind: "coding" },
    });
    const written = (home: string) => JSON.parse(readFileSync(sessionMetaPath(home, undefined, "agent_member01"), "utf8")) as unknown;
    test("a thread that writes nothing and one that never says it was done: a fresh one is asked, and the files are there once", async () => {
      for (const first of ["(self as any).onmessage = () => {}; self.postMessage({ ready: true });", `
        const say = (self as any).postMessage.bind(self); (self as any).postMessage = (m: any) => { if (m.ready) say(m); };
        await import(${JSON.stringify(REAL_WORKER)});`]) {
        const root = temp();
        setProjectKeysWorkerEntryForTests(fixture(root, first), 700);
        const lines: string[] = [];
        // The one asked next is the real one, and has all the time it takes: only a third question would be another line.
        await prepareMemberFiles(files(join(root, "home")), (l) => { lines.push(l); setProjectKeysWorkerEntryForTests(REAL_WORKER, 600_000); });
        expect(written(join(root, "home"))).toEqual(files("").meta);
        expect(lines.length).toBe(1);
      }
    }, 30_000);

    test("no thread answers: it is refused in time; files of another member under that name still are", async () => {
      const root = temp(), home = join(root, "home");
      setProjectKeysWorkerEntryForTests(fixture(root, "(self as any).onmessage = () => {}; self.postMessage({ ready: true });"), 100);
      await expect(prepareMemberFiles(files(home), () => {})).rejects.toThrow("Could not prepare the member's session files.");
      setProjectKeysWorkerEntryForTests();
      await prepareMemberFiles(files(home));
      await expect(prepareMemberFiles(files(home))).rejects.toThrow();
    }, 30_000);
  });

  test("a thread that dies twice: one plain refusal, nothing kept under any key, and the next start works", async () => {
    const root = temp();
    const cwd = repo(join(root, "r"));
    setProjectKeysWorkerEntryForTests(fixture(root, `self.onmessage = () => { throw new Error("its git was killed"); };\nself.postMessage({ ready: true });\n`));
    const said = await projectKeysForStart(cwd, { sessionId: "twice", log: () => {} }).then(() => "started", (e: Error) => e);
    expect(said).toBeInstanceOf(ProjectKeysRefusal);
    expect((said as Error).message).toBe(`this session can't start: MOSS couldn't work out the folder keys for ${cwd} (its git was killed); nothing was written, and starting it again tries again`);
    // Nothing kept: a caller that can't wait finds no start's keys for this session or folder (it works them out itself).
    const errors: string[] = [];
    const was = console.error;
    console.error = (l: unknown) => { errors.push(String(l)); };
    try { keptProjectKeys(cwd, "twice"); } finally { console.error = was; }
    expect(errors.some((l) => l.includes("no start kept them"))).toBe(true);
    setProjectKeysWorkerEntryForTests();
    expect(await projectKeysForStart(cwd, { sessionId: "twice" })).toEqual(direct(cwd));
  }, 30_000);

  test("a build without the thread's entry: the start still gets the right keys, worked out here, and says so in one error line", async () => {
    const root = temp();
    const cwd = repo(join(root, "r"));
    setProjectKeysWorkerEntryForTests(join(root, "no-such-worker.ts"));
    const errors: string[] = [];
    const was = console.error;
    console.error = (l: unknown) => { errors.push(String(l)); };
    let keys;
    try { keys = await projectKeysForStart(cwd, { sessionId: "nobuild", log: () => {} }); } finally { console.error = was; }
    expect(keys).toEqual(direct(cwd));
    expect(errors.filter((l) => l.includes("no-such-worker.ts") && l.includes("a build fault")).length).toBe(1);
  }, 30_000);
});

describe("the thread that works the keys out", () => {
  test("loads little: not the model catalog, nor the runtime's host (18 MB of code at every start of a session before 2026-12-25)", async () => {
    const built = await Bun.build({ entrypoints: [join(import.meta.dir, "../../src/runtime-sdk/project-keys-worker.ts")], target: "bun", ...{ macros: false } });
    expect(built.success).toBe(true);
    expect(built.outputs[0]!.size).toBeLessThan(2_000_000);
  });
});
