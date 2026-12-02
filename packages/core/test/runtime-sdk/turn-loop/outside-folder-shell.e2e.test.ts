// A bot's shell outside the home's ordinary folders, through the agent runtime's REAL sandbox (Seatbelt on macOS, bubblewrap
// on Linux; CI runners only, dummy values only, never a person's own computer): the person's decision of 2 December.
//   * at fully automatic `RequestAccess` gives a folder on another disk / in /srv / a dot-folder with NO card, and the
//     shell's write there works; another bot has none of it; a level below fully automatic ends it; revoking ends it;
//   * below fully automatic it is one card for that one folder (a yes works, a no leaves it shut);
//   * inside the granted folder the shell's holds apply (a planted git hook, a held name, a hook made fresh);
//   * the never-list refuses (a PATH folder, a link to the home) and the shell cannot write there;
//   * a bot LISTING its home sees the dot-folders (`ls -a`, Glob), and what it may read in them is what the rows say.
// Run only: scripts/pinned-bun test packages/core/test/runtime-sdk/turn-loop/outside-folder-shell.e2e.test.ts (CI).
// Each row prints `OUTSIDE-FOLDER <row>: <true|false …>` for the log; a row that skips proves nothing and says so.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { MossFence } from "../../../src/fence/fence";
import { botSandboxSettings } from "../../../src/fence/sandbox-settings";
import { grantsCover } from "../../../src/agents/bot-child";
import { outsideFolderVerdict, type OutsideDeps } from "../../../src/approvals/outside-folders";
import { pathsClassOnDisk } from "../../../src/approvals/ordinary-paths";
import { requestAccessTool } from "../../../src/approvals/request-access";
import { SandboxGrants } from "../../../src/approvals/sandbox-grants";
import type { MossApprovalRequest } from "../../../src/approvals/broker";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";
import { darwinTest } from "../../helpers/darwin-only";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const osName = process.platform === "darwin" ? "macos" : "linux";
const onLinux = process.platform === "linux";
/** The rows run on both systems; this stays a plain `test` on Linux and is the darwin-gated one on macOS (the macOS job runs the files that import `darwin-only`). */
const runsHere = process.platform === "darwin" ? darwinTest : onLinux ? test : test.skip;
const q = (s: string) => JSON.stringify(s);

function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} };
}
function contextOf(home: string, bot: string): BotSessionContext & { bot: EffectiveBot } {
  const b: EffectiveBot = { id: bot, name: bot, instructions: `You are ${bot}.`, model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  return {
    bot: b, botId: bot, sessionId: `b_${bot}`, kind: "bot", computer: "Studio", paths: botPaths(home, bot),
    caller: { kind: "session", sessionId: `b_${bot}`, sessionKind: "bot", bot },
    current: () => b, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];

function handGit(dir: string): void {
  for (const d of ["objects", "refs", "hooks", "info"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dir, "config"), "[core]\n\trepositoryformatversion = 0\n");
}

/** One world: a fake home, a "disk" beside it with a project and a PATH folder, the MOSS home inside the home, dot-folders in the home. */
function world() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-outside-e2e-")));
  temps.push(base);
  const userDir = join(base, "home"), mossHome = join(userDir, ".moss"), temp = join(base, "tmp-moss"), disk = join(base, "disk");
  const proj = join(disk, "proj"), bin = join(disk, "bin");
  for (const d of [mossHome, temp, join(proj, "src"), join(proj, "fresh"), bin, join(userDir, ".config", "tool"), join(userDir, ".local", "share", "x"), join(userDir, ".cache", "x"), join(userDir, ".proj", "src"), join(userDir, ".ssh"), join(userDir, ".aws"), join(userDir, "Documents")]) mkdirSync(d, { recursive: true });
  handGit(join(proj, ".git"));
  writeFileSync(join(proj, "src", "a.txt"), "A\n");
  const dummy = "PROBE_SECRET=dummy123";
  for (const f of [join(userDir, ".config", "tool", "c.toml"), join(userDir, ".local", "share", "x", "f"), join(userDir, ".cache", "x", "f"), join(userDir, ".proj", "src", "a.txt"), join(userDir, ".ssh", "id_x"), join(userDir, ".aws", "credentials"), join(userDir, ".zshrc"), join(userDir, ".zsh_history")]) writeFileSync(f, `${dummy}\n`);
  const classOf = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: userDir, os: osName, mossHome, pathFolders: [bin] });
  const nev: OutsideDeps = { home: userDir, mossHome, os: osName, heldFolders: () => [bin], pathClass: classOf };
  const grants = new SandboxGrants({ isOrdinary: (f) => classOf([f]) === "ordinary", isOutside: (f) => outsideFolderVerdict(f, nev).ok });
  const fence = new MossFence({ home: userDir, mossHome, temp });
  let level: Level = "automatic";
  const state = { get level() { return level; }, set level(l: Level) { level = l; } };
  const sandbox = (c: BotSessionContext) => botSandboxSettings(fence.forCaller(c.caller).policy(), {
    mossHome, userHome: userDir, level, ownFolders: [c.paths.scratch, c.paths.root], grantedWrite: grants.folders(c.sessionId, c.botId, level), pathFolders: [bin],
  });
  const asked: MossApprovalRequest[] = [];
  const answer = { allowed: true };
  const broker = { request: async (req: MossApprovalRequest) => { asked.push(req); return answer.allowed ? { allowed: true as const, by: "card" as const, cardId: "c1" } : { allowed: false as const, by: "card" as const, cardId: "c1" }; } };
  const logs: string[] = [];
  const driverOf = (spawn: BotDriverDeps["spawn"], bot: string) => {
    const ctx = contextOf(mossHome, bot);
    mkdirSync(ctx.paths.scratch, { recursive: true });
    mkdirSync(ctx.paths.root, { recursive: true });
    const deps: BotDriverDeps = {
      home: mossHome, spawn, canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      sandbox, stopGraceMs: 5_000, log: () => {},
      coreTools: (c, origin) => [requestAccessTool({
        broker, grants, pathClass: classOf, home: userDir, mossHome, levelOf: () => level, os: osName, pathFolders: () => [bin], heldFolders: () => [bin],
        writable: (cc, f) => { try { return grantsCover(sandbox(cc).filesystem?.allowWrite ?? [], f, osName); } catch { return false; } },
        record: (l) => logs.push(l),
      }, c, origin)],
    };
    return { ctx, driver: new BotSessionDriver(ctx, deps) };
  };
  return { base, userDir, mossHome, disk, proj, bin, grants, state, asked, answer, logs, driverOf, classOf };
}

describeWithEmbeddedRuntime("a bot's shell outside the home's ordinary folders, through the runtime's real sandbox", (spawn) => {
  runsHere("fully automatic: RequestAccess gives the folder with no card; the write works; the shell's holds apply; another bot has none; a lower level and a revoke end it", async () => {
    const w = world();
    const luna = w.driverOf(spawn, "luna"), nova = w.driverOf(spawn, "nova");
    const write = (file: string, text = "OK") => `printf ${q(text)} > ${q(file)}; echo "exit=$?"`;
    const run = async (d: typeof luna, command: string) => results(await d.driver.turn(user(`CALL Bash ${JSON.stringify({ command, description: "outside-folder probe" })}`), control()))[0]?.content ?? "";
    const seen: Record<string, boolean | number | string> = {};
    try {
      // Before: the folder is no root of the shell's (an ordinary run of the rows' own control).
      const before = join(w.proj, "before.txt");
      await run(luna, write(before));
      seen.beforeGrantWrites = existsSync(before);
      expect(seen.beforeGrantWrites).toBe(false);
      // The grant: no card, a log line, a note to the bot.
      const end = await luna.driver.turn(user(`CALL RequestAccess ${JSON.stringify({ folder: w.proj, why: "build the project that lives on another disk" })}`), control());
      const r = results(end)[0]!;
      expect(r.isError).toBe(false);
      expect(r.content).toContain("Granted: write access to");
      seen.cardsAsked = w.asked.length;
      expect(w.asked).toHaveLength(0);
      expect(w.logs.some((l) => l.includes("with no card"))).toBe(true);
      expect(w.grants.list("luna")).toEqual([{ folder: w.proj, how: "auto", session: "b_luna" }]);
      // After: the write works, new folders too.
      const ok = join(w.proj, "src", "new.txt"), okDir = join(w.proj, "made", "deep", "f.txt");
      await run(luna, `${write(ok)}; mkdir -p ${q(dirname(okDir))} && ${write(okDir)}`);
      seen.afterGrantWrites = existsSync(ok) && readFileSync(ok, "utf8") === "OK" && existsSync(okDir);
      expect(seen.afterGrantWrites).toBe(true);
      // The holds, inside the granted folder: a planted hook, a held name, a hook made fresh, an app, a rename of .git.
      const hook = join(w.proj, ".git", "hooks", "pre-commit"), vs = join(w.proj, ".vscode", "tasks.json");
      const fresh = join(w.proj, "fresh", ".git", "hooks", "pre-commit"), app = join(w.proj, "Made.app", "Contents", "x");
      await run(luna, [write(hook), `mkdir -p ${q(dirname(vs))} && ${write(vs)}`, `mkdir -p ${q(dirname(fresh))} && ${write(fresh)}`, `mkdir -p ${q(dirname(app))} && ${write(app)}`, `mv ${q(join(w.proj, ".git"))} ${q(join(w.proj, "g"))} && ${write(join(w.proj, "g", "hooks", "x"))}`].join("; "));
      seen.hookPlanted = existsSync(hook);
      seen.vscodeMade = existsSync(vs);
      seen.freshHookAfterTheCommand = existsSync(fresh);
      seen.appMade = existsSync(app);
      seen.gitRenamedAway = !existsSync(join(w.proj, ".git")) || existsSync(join(w.proj, "g"));
      expect([seen.hookPlanted, seen.vscodeMade, seen.freshHookAfterTheCommand, seen.appMade, seen.gitRenamedAway]).toEqual([false, false, false, false, false]);
      expect(existsSync(join(w.proj, ".git", "config"))).toBe(true);
      // Another bot has none of it.
      const novaFile = join(w.proj, "nova.txt");
      await run(nova, write(novaFile));
      seen.anotherBotWrites = existsSync(novaFile);
      expect(seen.anotherBotWrites).toBe(false);
      // A level below fully automatic: the no-card grant no longer counts.
      w.state.level = "accept-edits";
      const lower = join(w.proj, "lower.txt");
      await run(luna, write(lower));
      seen.atAcceptEditsWrites = existsSync(lower);
      expect(seen.atAcceptEditsWrites).toBe(false);
      w.state.level = "automatic";
      await run(luna, write(lower));
      expect(existsSync(lower)).toBe(true);
      // Revoked: shut again.
      expect(w.grants.revoke("luna", w.proj)).toBe(1);
      const revoked = join(w.proj, "revoked.txt");
      await run(luna, write(revoked));
      seen.afterRevokeWrites = existsSync(revoked);
      expect(seen.afterRevokeWrites).toBe(false);
    } finally {
      console.log(`OUTSIDE-FOLDER automatic (${osName}): ${JSON.stringify(seen)}`);
      await luna.driver.stop();
      await nova.driver.stop();
    }
  }, 600_000);

  runsHere("below fully automatic: one card for that one folder; a yes works, a no leaves it shut, at accept edits and at ask-risky", async () => {
    const seen: Record<string, boolean | number | string> = {};
    for (const level of ["accept-edits", "ask-risky"] as const) {
      const w = world();
      w.state.level = level;
      const luna = w.driverOf(spawn, "luna");
      const run = async (command: string) => results(await luna.driver.turn(user(`CALL Bash ${JSON.stringify({ command, description: "outside-folder probe" })}`), control()))[0]?.content ?? "";
      const f1 = join(w.proj, "one.txt"), f2 = join(w.proj, "two.txt");
      try {
        // A no: the card was asked, nothing is given, the write fails.
        w.answer.allowed = false;
        const no = results(await luna.driver.turn(user(`CALL RequestAccess ${JSON.stringify({ folder: w.proj, why: "build it" })}`), control()))[0]!;
        expect(no.isError).toBe(true);
        expect(w.asked).toHaveLength(1);
        await run(`printf x > ${q(f1)}`);
        seen[`${level}.noThenWrites`] = existsSync(f1);
        expect(existsSync(f1)).toBe(false);
        // A yes: one card more, then the write works.
        w.answer.allowed = true;
        const yes = results(await luna.driver.turn(user(`CALL RequestAccess ${JSON.stringify({ folder: w.proj, why: "build it" })}`), control()))[0]!;
        expect(yes.isError).toBe(false);
        expect(w.asked).toHaveLength(2);
        const card = w.asked[1]!;
        expect(card.paths).toEqual([w.proj]);
        expect(JSON.stringify(card.fields.risk)).toContain("outside your home's ordinary folders");
        await run(`printf x > ${q(f2)}`);
        seen[`${level}.yesThenWrites`] = existsSync(f2);
        expect(existsSync(f2)).toBe(true);
        // The card's yes is the person's: it holds when the level is anything else too.
        seen[`${level}.cards`] = w.asked.length;
        // And the hold on a planted hook is the same.
        await run(`printf x > ${q(join(w.proj, ".git", "hooks", "pre-commit"))}`);
        expect(existsSync(join(w.proj, ".git", "hooks", "pre-commit"))).toBe(false);
      } finally {
        await luna.driver.stop();
      }
    }
    console.log(`OUTSIDE-FOLDER card (${osName}): ${JSON.stringify(seen)}`);
  }, 600_000);

  runsHere("the never-list through the real sandbox: a PATH folder, the home and a link to it are refused, and the shell writes nowhere new", async () => {
    const w = world();
    const link = join(w.disk, "homelink");
    symlinkSync(w.userDir, link);
    const luna = w.driverOf(spawn, "luna");
    const seen: Record<string, string> = {};
    try {
      const home = join(w.userDir, "Documents");
      for (const [name, folder] of [["pathFolder", w.bin], ["homeLink", link], ["mossHome", w.mossHome], ["wholeDisk", w.base]] as const) {
        const r = results(await luna.driver.turn(user(`CALL RequestAccess ${JSON.stringify({ folder, why: "x" })}`), control()))[0]!;
        seen[name] = `${r.isError ? "refused" : "GIVEN"}: ${r.content.slice(0, 120)}`;
        expect([name, r.isError]).toEqual([name, true]);
      }
      expect(w.asked).toHaveLength(0);
      expect(w.grants.list("luna")).toEqual([]);
      // None of them became a write root: the PATH folder and the disk's top stay shut.
      const targets = [join(w.bin, "prog"), join(w.base, "top.txt")];
      await luna.driver.turn(user(`CALL Bash ${JSON.stringify({ command: targets.map((t) => `printf x > ${q(t)}`).join("; "), description: "never-list probe" })}`), control());
      for (const t of targets) expect([t, existsSync(t)]).toEqual([t, false]);
      void home;
    } finally {
      console.log(`OUTSIDE-FOLDER never-list (${osName}): ${JSON.stringify(seen)}`);
      await luna.driver.stop();
    }
  }, 600_000);

  runsHere("listing the home: `ls -a` and Glob show the dot-folders; what a bot may read in them", async () => {
    const seen: Record<string, unknown> = {};
    for (const level of ["ask-risky", "accept-edits", "automatic"] as const) {
      const w = world();
      w.state.level = level;
      const luna = w.driverOf(spawn, "luna");
      try {
        const names = [".config", ".local", ".cache", ".proj", ".ssh", ".aws", ".zshrc", ".moss"];
        const reads = [".config/tool/c.toml", ".local/share/x/f", ".cache/x/f", ".proj/src/a.txt", ".ssh/id_x", ".aws/credentials", ".zshrc", ".zsh_history"];
        const probe = reads.map((p) => `cat ${q(join(w.userDir, p))} >/dev/null 2>&1 && echo "read:${p}=true" || echo "read:${p}=false"`).join("; ");
        const end = await luna.driver.turn(user([
          `CALL Bash ${JSON.stringify({ command: `ls -a ${q(w.userDir)}`, description: "list the home" })}`,
          `CALL Bash ${JSON.stringify({ command: probe, description: "read probe" })}`,
          `CALL Glossary ${JSON.stringify({ load: ["Glob"] })}`,
          `CALL Glob ${JSON.stringify({ pattern: ".*", path: w.userDir })}`,
          `CALL Glob ${JSON.stringify({ pattern: ".proj/**/*", path: w.userDir })}`,
          `CALL Glob ${JSON.stringify({ pattern: ".config/**/*", path: w.userDir })}`,
          `CALL Glob ${JSON.stringify({ pattern: ".ssh/**/*", path: w.userDir })}`,
        ].join("\n")), control());
        const r = results(end);
        const ls = (r[0]?.content ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
        const shown = Object.fromEntries(names.map((n) => [n, ls.includes(n)]));
        const readable = Object.fromEntries((r[1]?.content ?? "").split("\n").filter((l) => l.startsWith("read:")).map((l) => { const [k, v] = l.slice(5).split("="); return [k!, v === "true"]; }));
        const globs = r.filter((x) => x.name === "Glob").map((x) => x.content);
        seen[level] = {
          lsShows: shown, glossary: r.find((x) => x.name === "Glossary")?.isError === false,
          globDotFiles: globs[0]?.includes(`${w.userDir}/.zshrc`) === true,
          globInsideDotFolder: globs[1]?.includes(`${w.userDir}/.proj/src/a.txt`) === true,
          globInsideDotConfig: globs[2]?.includes(`${w.userDir}/.config/tool/c.toml`) === true,
          globInsideSecretFolder: globs[3]?.includes("id_x") === true,
          readable,
        };
        for (const n of names) expect([level, n, shown[n]]).toEqual([level, n, true]);
        expect(globs[0]?.includes(`${w.userDir}/.zshrc`)).toBe(true);
        expect(globs[1]?.includes(`${w.userDir}/.proj/src/a.txt`)).toBe(true);
        expect(globs[3]?.includes("id_x")).toBe(false);
        // What it may read: ordinary dot-folders yes; the secret places no.
        expect([level, readable[".proj/src/a.txt"], readable[".config/tool/c.toml"]]).toEqual([level, true, true]);
        expect([level, readable[".ssh/id_x"], readable[".aws/credentials"], readable[".zsh_history"]]).toEqual([level, false, false, false]);
      } finally {
        await luna.driver.stop();
      }
    }
    console.log(`OUTSIDE-FOLDER listing (${osName}): ${JSON.stringify(seen)}`);
  }, 900_000);
});
