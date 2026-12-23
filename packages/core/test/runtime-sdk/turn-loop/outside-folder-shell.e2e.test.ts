// A bot's shell outside the home's ordinary folders, through the agent runtime's REAL sandbox (Seatbelt on macOS, bubblewrap
// on Linux; CI runners only, dummy values only, never a person's own computer): the person's decision of 2 December.
//   * at fully automatic `RequestAccess` gives a folder on another disk / in /srv / a dot-folder with NO card, and the
//     shell's write there works; another bot has none of it; a level below fully automatic ends it; revoking ends it;
//   * below fully automatic it is one card for that one folder (a yes works, a no leaves it shut);
//   * inside the granted folder the shell's holds apply (a held name, an app; a `.git` is free at fully automatic and its hooks held below it);
//   * the never-list refuses (a PATH folder, a link to the home) and the shell cannot write there;
//   * on a Mac a command stopped at such a folder is asked for by MOSS itself (`stopped-writes.ts`), and the bot runs it again;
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
import { stoppedWrites } from "../../../src/approvals/stopped-writes";
import { SandboxGrants } from "../../../src/approvals/sandbox-grants";
import { shellGrantWatch } from "../../../src/approvals/shell-grant-watch";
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
/** A bot asks for a folder as it does on Linux and Windows: the tool isn't loaded from the start, so it loads it first. */
const askFolder = (input: { folder: string; why: string }): TurnInput => user(`CALL Glossary ${JSON.stringify({ load: ["RequestAccess"] })}\nCALL RequestAccess ${JSON.stringify(input)}`);
const answerOf = (end: { text?: string }) => results(end).find((r) => r.name === "RequestAccess")!;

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
  const heldMore: string[] = [];
  const nev: OutsideDeps = { home: userDir, mossHome, os: osName, heldFolders: () => [bin, ...heldMore], pathClass: classOf };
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
  const notices: { kind: string; text: string; where: { bot: string } }[] = [];
  const watch = shellGrantWatch({ grants, levelOf: () => level, notice: (n) => notices.push(n) });
  const driverOf = (spawn: BotDriverDeps["spawn"], bot: string, asksItself = false) => {
    const ctx = contextOf(mossHome, bot);
    mkdirSync(ctx.paths.scratch, { recursive: true });
    mkdirSync(ctx.paths.root, { recursive: true });
    const access = {
      broker, grants, pathClass: classOf, home: userDir, mossHome, levelOf: () => level, os: osName, pathFolders: () => [bin, ...heldMore], heldFolders: () => [bin, ...heldMore],
      writable: (cc: BotSessionContext, f: string) => { try { return grantsCover(sandbox(cc).filesystem?.allowWrite ?? [], f, osName); } catch { return false; } },
      record: (l: string) => logs.push(l), granted: (cc: BotSessionContext, f: string) => watch.granted(cc, f),
    } as const;
    const deps: BotDriverDeps = {
      ...(asksItself ? { stoppedWrites: (c, origin) => stoppedWrites(access, c, origin) } : {}),
      home: mossHome, spawn, canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      sandbox, stopGraceMs: 5_000, log: () => {},
      shellGrants: watch,
      coreTools: (c, origin) => [{
        // The level goes down in the middle of a turn (the person's change at the computer), by a call of its own.
        name: "LowerLevel", description: "Lowers the level.", inputSchema: { type: "object", properties: {} },
        run: async () => { level = "accept-edits"; return { text: "lowered", isError: false }; },
      }, ...(asksItself ? [] : [requestAccessTool(access, c, origin)])],
    };
    return { ctx, driver: new BotSessionDriver(ctx, deps) };
  };
  return { base, userDir, mossHome, disk, proj, bin, heldMore, grants, state, asked, answer, logs, notices, driverOf, classOf };
}

describeWithEmbeddedRuntime("a bot's shell outside the home's ordinary folders, through the runtime's real sandbox", (spawn) => {
  darwinTest("a Mac: a command stopped at such a folder is asked for by MOSS itself: no card at fully automatic, one below it; the command isn't run a second time, and the bot's own next run works", async () => {
    for (const level of ["automatic", "ask-risky"] as const) {
      const w = world();
      w.state.level = level;
      const luna = w.driverOf(spawn, "luna", true);
      const file = join(w.proj, `${level}.txt`);
      const command = `printf OK >> ${q(file)}`;
      const run = async () => results(await luna.driver.turn(user(`CALL Bash ${JSON.stringify({ command, description: "Writes the build's note" })}`), control()));
      try {
        await run();
        const first = { landed: existsSync(file), open: w.grants.folders(luna.ctx.sessionId, "luna", level) };
        const r = await run();
        console.log(`OUTSIDE-FOLDER stopped-command ${level}: ${JSON.stringify({ firstLanded: first.landed, open: first.open.length, cards: w.asked.length, secondFailed: r[0]?.isError, text: existsSync(file) ? readFileSync(file, "utf8") : "" })}`);
        expect([level, first]).toEqual([level, { landed: false, open: [w.proj] }]);
        expect(w.asked.map((c) => (c.fields.reason as { code: string }).code)).toEqual(level === "automatic" ? [] : ["Writes the build's note"]);
        expect(readFileSync(file, "utf8")).toBe("OK");
      } finally {
        await luna.driver.stop();
      }
    }
  }, 120_000);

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
      const end = await luna.driver.turn(askFolder({ folder: w.proj, why: "build the project that lives on another disk" }), control());
      const r = answerOf(end);
      expect(r.isError).toBe(false);
      expect(r.content).toContain("Granted: write access to");
      seen.cardsAsked = w.asked.length;
      expect(w.asked).toHaveLength(0);
      expect(w.logs.some((l) => l.includes("with no card"))).toBe(true);
      expect(w.grants.list("luna")).toEqual([{ folder: w.proj, how: "auto", session: "b_luna" }]);
      // The person is told, once for the turn, in plain words, with the folder named.
      seen.notices = w.notices.length;
      expect(w.notices).toHaveLength(1);
      expect(w.notices[0]!.text).toContain(w.proj);
      expect(w.notices[0]!.text).toContain("no card");
      // After: the write works, new folders too.
      const ok = join(w.proj, "src", "new.txt"), okDir = join(w.proj, "made", "deep", "f.txt");
      await run(luna, `${write(ok)}; mkdir -p ${q(dirname(okDir))} && ${write(okDir)}`);
      seen.afterGrantWrites = existsSync(ok) && readFileSync(ok, "utf8") === "OK" && existsSync(okDir);
      expect(seen.afterGrantWrites).toBe(true);
      // The holds, inside the granted folder: a held name and an app. A `.git` is free at fully automatic (ruled 2026-12-15 on the
      // owner's standing rule: function wins at fully automatic, cards below), so a hook planted in it, and one made fresh, land.
      const hook = join(w.proj, ".git", "hooks", "pre-commit"), vs = join(w.proj, ".vscode", "tasks.json");
      const fresh = join(w.proj, "fresh", ".git", "hooks", "pre-commit"), app = join(w.proj, "Made.app", "Contents", "x");
      await run(luna, [write(hook), `mkdir -p ${q(dirname(vs))} && ${write(vs)}`, `mkdir -p ${q(dirname(fresh))} && ${write(fresh)}`, `mkdir -p ${q(dirname(app))} && ${write(app)}`].join("; "));
      seen.hookPlanted = existsSync(hook);
      expect(seen.hookPlanted).toBe(true);
      // Names made new by the command: refused on macOS. On Linux they are recorded and pinned as they are today; this row is changed on purpose when the runtime's end-of-command walk reaches a session's shell.
      seen.newNamesInside = JSON.stringify([existsSync(vs), existsSync(fresh), existsSync(app)]);
      expect([existsSync(vs), existsSync(fresh), existsSync(app)]).toEqual(process.platform === "darwin" ? [false, true, false] : [true, true, true]);
      expect(existsSync(join(w.proj, ".git", "config"))).toBe(true);
      // The same three made new inside an ordinary folder of the home, at fully automatic, with no grant at all: the level's own roots, for comparison.
      const hd = join(w.userDir, "Documents", "p");
      const hvs = join(hd, ".vscode", "tasks.json"), hfresh = join(hd, "fresh", ".git", "hooks", "pre-commit"), happ = join(hd, "Made.app", "Contents", "x");
      await run(luna, [`mkdir -p ${q(dirname(hvs))} && ${write(hvs)}`, `mkdir -p ${q(dirname(hfresh))} && ${write(hfresh)}`, `mkdir -p ${q(dirname(happ))} && ${write(happ)}`].join("; "));
      seen.homeNewNamesInside = JSON.stringify([existsSync(hvs), existsSync(hfresh), existsSync(happ)]);
      if (process.platform === "darwin") expect([existsSync(hvs), existsSync(hfresh), existsSync(happ)]).toEqual([false, true, false]);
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
        const no = answerOf(await luna.driver.turn(askFolder({ folder: w.proj, why: "build it" }), control()));
        expect(no.isError).toBe(true);
        expect(w.asked).toHaveLength(1);
        await run(`printf x > ${q(f1)}`);
        seen[`${level}.noThenWrites`] = existsSync(f1);
        expect(existsSync(f1)).toBe(false);
        // A yes: one card more, then the write works.
        w.answer.allowed = true;
        const yes = answerOf(await luna.driver.turn(askFolder({ folder: w.proj, why: "build it" }), control()));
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
        const r = answerOf(await luna.driver.turn(askFolder({ folder, why: "x" }), control()));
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

  runsHere("the level goes down in the middle of a turn: the very next shell command is not run, and the turn goes on under the narrower sandbox", async () => {
    const w = world();
    const luna = w.driverOf(spawn, "luna");
    const seen: Record<string, boolean | string> = {};
    try {
      const grant = answerOf(await luna.driver.turn(askFolder({ folder: w.proj, why: "build it" }), control()));
      expect(grant.isError).toBe(false);
      const one = join(w.proj, "one.txt"), two = join(w.proj, "two.txt"), three = join(w.proj, "three.txt");
      const end = await luna.driver.turn(user([
        `CALL Bash ${JSON.stringify({ command: `printf x > ${q(one)}`, description: "before the level goes down" })}`,
        "CALL LowerLevel {}",
        `CALL Bash ${JSON.stringify({ command: `printf x > ${q(two)}`, description: "right after" })}`,
      ].join("\n")), control());
      seen.beforeWrites = existsSync(one);
      seen.afterLowerWrites = existsSync(two);
      seen.turnEnded = end.reason === "end_turn";
      expect(seen.beforeWrites).toBe(true);
      expect(seen.afterLowerWrites).toBe(false);
      expect(end.reason).toBe("end_turn");
      const refused = results(end).find((r) => r.name === "Bash" && r.content.includes("level went down"));
      seen.refusedSaysWhy = refused !== undefined;
      expect(seen.refusedSaysWhy).toBe(true);
      // The next turn runs under the narrower sandbox: still shut.
      await luna.driver.turn(user(`CALL Bash ${JSON.stringify({ command: `printf x > ${q(three)}`, description: "next turn" })}`), control());
      seen.nextTurnWrites = existsSync(three);
      expect(seen.nextTurnWrites).toBe(false);
    } finally {
      console.log(`OUTSIDE-FOLDER level-lowered (${osName}): ${JSON.stringify(seen)}`);
      await luna.driver.stop();
    }
  }, 600_000);

  runsHere("another MOSS profile's home, and a folder holding a PATH folder deeper down, are refused by the real tool with no card", async () => {
    const w = world();
    const dev = join(w.userDir, ".moss-dev"), x = join(w.disk, "opt-x");
    mkdirSync(join(dev, "sdk"), { recursive: true });
    mkdirSync(join(x, "a", "bin"), { recursive: true });
    const luna = w.driverOf(spawn, "luna");
    const seen: Record<string, string> = {};
    try {
      // This engine's home is `.moss`: the other profile's is never given; the PATH folder is two folders down inside `opt-x`.
      w.heldMore.push(join(x, "a", "bin"));
      for (const [name, folder] of [["otherProfileHome", dev], ["otherProfileInside", join(dev, "sdk")], ["holdsPathFolderDeeper", x]] as const) {
        const r = answerOf(await luna.driver.turn(askFolder({ folder, why: "x" }), control()));
        seen[name] = `${r.isError ? "refused" : "GIVEN"}: ${r.content.slice(0, 110)}`;
        expect([name, r.isError]).toEqual([name, true]);
      }
      expect(w.asked).toHaveLength(0);
      expect(w.grants.list("luna")).toEqual([]);
      // The rename a held folder's parent could take (`mv a a2; mkdir -p a/bin`) lands nowhere writable: the folder was never a root.
      await luna.driver.turn(user(`CALL Bash ${JSON.stringify({ command: `mv ${q(join(x, "a"))} ${q(join(x, "a2"))}; mkdir -p ${q(join(x, "a", "bin"))}; printf x > ${q(join(x, "a", "bin", "prog"))}`, description: "rename probe" })}`), control());
      seen.renameThenWrite = String(existsSync(join(x, "a", "bin", "prog")));
      // Where the level's own sandbox already reaches the home (fully automatic), the other profile's home is held whole with no grant at all.
      await luna.driver.turn(user(`CALL Bash ${JSON.stringify({ command: `printf x > ${q(join(dev, "sdk", "probe.txt"))}`, description: "probe" })}`), control());
      seen.otherProfileWrittenByShellWithNoGrant = String(existsSync(join(dev, "sdk", "probe.txt")));
      expect(existsSync(join(dev, "sdk", "probe.txt"))).toBe(false);
      expect(existsSync(join(x, "a", "bin", "prog"))).toBe(false);
    } finally {
      console.log(`OUTSIDE-FOLDER refusals (${osName}): ${JSON.stringify(seen)}`);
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
