// A bot's FILE tools on Windows (Write, Edit, and MultiEdit and NotebookEdit if one is ever offered) run in the engine as the person, so no pool account's ACL stands in front of them:
// `fileToolFenceRefusal` is the check. It judges a path as written and as it really is (the final path of what exists: a junction in the bot's own scratch is followed; a file not
// made yet is judged by its folder), and it keeps the scratch rules: a write or a read of another bot's `home/`, a write into a session's `scratch\_\<id>`, or that would make a new top-level
// folder in `scratch\`, is refused, whichever spelling the path comes in; the bot's own scratch is written in every spelling; reads stay open except another bot's home/. Windows only, real folders and real
// junctions (`mklink /J` needs no privilege; a `subst` drive is made and removed by the row that uses it).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { NETWORK_DRIVE_SAID } from "../../src/agents/memory";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { requestAccessTool } from "../../src/approvals/request-access";
import { SandboxGrants } from "../../src/approvals/sandbox-grants";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { opensAt } from "../../src/fence/open-level";
import { fenceSearchOutput, fileToolFenceRefusal } from "../../src/runtime-sdk/turn-loop/file-fence";

const windows = process.platform === "win32";
const bot: Caller = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" };
const coding: Caller = { kind: "session", sessionId: "c_1", sessionKind: "coding" };

const PLAIN = {
  botless: "only that session writes",
  home: "another scratch folder's home/",
  fresh: "would make a new folder in scratch/",
  mossHome: "in MOSS's folder",
} as const;

describe.skipIf(!windows)("a bot's file tools on Windows: where they may write", () => {
  let base: string, home: string, mossHome: string, own: string, fence: MossFence;
  const junctions: string[] = [];
  const places = () => ({
    botless: join(mossHome, "scratch", "_", "s_1"),
    botHome: join(mossHome, "scratch", "sol", "home"),
    mossHome,
  });
  const f = (c: Caller = bot) => ({ check: (op: { op: "read" | "write" | "delete"; path: string }) => fence.forCaller(c).check(op), home: mossHome, os: "windows" as const, userHome: home });
  /** A call of each write-shaped tool at `file`. */
  const writes = (file: string): [string, unknown][] => [
    ["Write", { file_path: file, content: "x" }],
    ["Edit", { file_path: file, old_string: "a", new_string: "b" }],
    ["MultiEdit", { file_path: file, edits: [{ old_string: "a", new_string: "b" }] }],
    ["NotebookEdit", { notebook_path: file, new_source: "x", cell_id: "c1" }],
  ];
  const refusal = (tool: string, input: unknown, c: Caller = bot) => fileToolFenceRefusal(tool, input, f(c), own);
  const junction = (name: string, target: string): string => {
    const at = join(own, name);
    symlinkSync(target, at, "junction");
    junctions.push(at);
    return at;
  };
  const unlink = (at: string) => { rmdirSync(at); junctions.splice(junctions.indexOf(at), 1); };
  const cmd = (line: string): string => execSync(line, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  beforeAll(() => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), "tjfence-")));
    home = join(base, "home");
    mossHome = join(home, ".moss");
    own = join(mossHome, "scratch", "luna");
    const p = places();
    for (const d of [own, p.botless, p.botHome, join(mossHome, "scratch", "sol"), join(mossHome, "run"), join(home, "docs")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(mossHome, "settings.json"), "{}\n");
    fence = new MossFence({ home, mossHome, temp: join(home, "AppData", "Local", "Temp"), bots: ["luna", "sol"], os: "windows" });
  });
  afterAll(() => {
    for (const j of [...junctions]) { try { rmdirSync(j); } catch { /* gone */ } }
    rmSync(base, { recursive: true, force: true });
  });

  test("direct: every write-shaped tool is refused in a session's folder, another bot's home/, the MOSS home and for a new top-level folder; its own scratch and another bot's folder outside home/ are written", () => {
    const p = places();
    for (const [tool, input] of writes(join(p.botless, "x.txt"))) expect(refusal(tool, input), `${tool} in a session's folder`).toContain(PLAIN.botless);
    for (const [tool, input] of writes(join(p.botHome, "x.txt"))) expect(refusal(tool, input), `${tool} in another bot's home/`).toContain(PLAIN.home);
    for (const [tool, input] of writes(join(p.mossHome, "settings.json"))) expect(refusal(tool, input), `${tool} in the MOSS home`).toContain(PLAIN.mossHome);
    for (const [tool, input] of writes(join(mossHome, "scratch", "newbot", "x.txt"))) expect(refusal(tool, input), `${tool} making a scratch folder`).toContain(PLAIN.fresh);
    for (const [tool, input] of writes(join(mossHome, "scratch", "_", "newsession", "x.txt"))) expect(refusal(tool, input), `${tool} making a session's folder`).toBeDefined();
    for (const [tool, input] of writes(join(own, "ok.txt"))) expect(refusal(tool, input), `${tool} in its own scratch`).toBeUndefined();
    for (const [tool, input] of writes(join(own, "home", "ok.txt"))) expect(refusal(tool, input), `${tool} in its own home/`).toBeUndefined();
    for (const [tool, input] of writes(join(mossHome, "scratch", "sol", "a.txt"))) expect(refusal(tool, input), `${tool} in another bot's folder outside home/`).toBeUndefined();
    for (const [tool, input] of writes(join(places().botless, "x.txt"))) expect(refusal(tool, input, coding), `a coding session's ${tool} in a session's folder`).toBeDefined();
  });

  test("through a junction in the bot's own scratch: the same refusals, for a file that exists and for one not made yet; reads stay open", () => {
    const p = places();
    writeFileSync(join(p.botless, "f.txt"), "a");
    writeFileSync(join(p.botHome, "f.txt"), "a");
    const toBotless = junction("to-session", p.botless);
    const toBotHome = junction("to-bothome", p.botHome);
    const toHome = junction("to-home", p.mossHome);
    const toOwn = junction("to-own", join(own, "..", "luna"));
    for (const name of ["f.txt", "new.txt"]) {
      for (const [tool, input] of writes(join(toBotless, name))) expect(refusal(tool, input), `${tool} through a junction to a session's folder (${name})`).toContain(PLAIN.botless);
      for (const [tool, input] of writes(join(toBotHome, name))) expect(refusal(tool, input), `${tool} through a junction to another bot's home/ (${name})`).toContain(PLAIN.home);
    }
    for (const [tool, input] of writes(join(toHome, "settings.json"))) expect(refusal(tool, input), `${tool} through a junction to the MOSS home`).toBeDefined();
    for (const [tool, input] of writes(join(toOwn, "ok.txt"))) expect(refusal(tool, input), `${tool} through a junction to its own scratch`).toBeUndefined();
    // A junction to a folder that doesn't exist yet: followed all the same.
    const dangling = junction("later", join(mossHome, "scratch", "_", "later"));
    for (const [tool, input] of writes(join(dangling, "x.txt"))) expect(refusal(tool, input), `${tool} through a junction to a folder not made yet`).toBeDefined();
    // Reads are open by policy (the person's read rules and the home's secret files still refuse theirs).
    expect(refusal("Read", { file_path: join(toBotless, "f.txt") })).toBeUndefined();
    // The one read that is closed: another bot's home/ (condition 26: where its computers are reached under its grants), the same sentence as everywhere.
    expect(refusal("Read", { file_path: join(toBotHome, "f.txt") }), "a read through a junction to another bot's home/").toContain(PLAIN.home);
    expect(refusal("Read", { file_path: join(places().botHome, "f.txt") }), "a direct read of another bot's home/").toContain(PLAIN.home);
    expect(refusal("Read", { file_path: join(own, "home", "f.txt") }), "its own home/ stays open").toBeUndefined();
    expect(refusal("Read", { file_path: join(mossHome, "scratch", "sol", "a.txt") }), "another bot's folder outside home/ stays open").toBeUndefined();
    expect(refusal("Glob", { pattern: "**/*.txt", path: join(mossHome, "scratch") }), "a search from the scratch folder would walk into other homes").toBeDefined();
    expect(refusal("Read", { file_path: join(mossHome, "run", "x.txt") }), "a read of the home's run folder is refused").toBeDefined();
    expect(refusal("Read", { file_path: join(toHome, "run", "x.txt") }), "the same through a junction").toBeDefined();
    for (const j of [toBotless, toBotHome, toHome, toOwn, dangling]) unlink(j);
  });

  test("a search from above the MOSS home: a hit in another bot's home/ is dropped, the others are shown", () => {
    const p = places();
    const hits = [join(own, "a.txt"), join(p.botHome, "secret-of-sol.txt"), join(mossHome, "scratch", "sol", "b.txt")];
    const shown = fenceSearchOutput("Glob", hits.join("\n"), f(), own, { pattern: "**/*.txt", path: home });
    expect(shown).toBeDefined();
    expect(shown).not.toContain("secret-of-sol");
    expect(shown).toContain("a.txt");
    expect(shown).toContain(join(mossHome, "scratch", "sol", "b.txt"));
  });

  test("the junction swapped between two writes of one session: each call is judged on what it points at then", () => {
    const p = places();
    const ok = join(own, "ok-folder");
    mkdirSync(ok, { recursive: true });
    const at = junction("swap", ok);
    const write = () => refusal("Write", { file_path: join(at, "x.txt"), content: "x" });
    expect(write(), "to its own folder").toBeUndefined();
    unlink(at);
    const toSession = junction("swap", p.botless);
    expect(write(), "swapped to a session's folder").toContain(PLAIN.botless);
    unlink(toSession);
    const toOk = junction("swap", ok);
    expect(write(), "swapped back").toBeUndefined();
    unlink(toOk);
    const toHome = junction("swap", p.botHome);
    expect(write(), "swapped to another bot's home/").toContain(PLAIN.home);
    unlink(toHome);
  });

  test("the spellings of the two places: refused in each; the bot's own scratch written in each", () => {
    const p = places();
    const forms = (path: string): [string, string][] => {
      const drive = path.slice(0, 1);
      const rest = path.slice(1);
      const folders = path.split("\\");
      const dots = [...folders]; dots[dots.length - 2] = `${dots[dots.length - 2]}.`;
      const spaces = [...folders]; spaces[spaces.length - 2] = `${spaces[spaces.length - 2]} `;
      const list: [string, string][] = [
        ["as written", path],
        ["the drive letter in the other case", (drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()) + rest],
        ["the extended prefix", `\\\\?\\${path}`],
        ["the device-dot prefix", `\\\\.\\${path}`],
        ["forward slashes", path.replace(/\\/g, "/")],
        ["a name in the other case", path.replace(/scratch/, "SCRATCH")],
        ["a doubled separator and a dot component", path.replace(/\\scratch\\/, "\\scratch\\\\.\\")],
        ["a trailing dot on a folder", dots.join("\\")],
        ["a trailing space on a folder", spaces.join("\\")],
        ["a `..` through a folder of its own", path.replace(/\\scratch\\/, "\\scratch\\luna\\..\\")],
      ];
      // The 8.3 short name of the whole folder, when the volume made one.
      try {
        const short = cmd(`for %I in ("${path.slice(0, path.lastIndexOf("\\"))}") do @echo %~sI`);
        if (short !== "" && short.toLowerCase() !== path.slice(0, path.lastIndexOf("\\")).toLowerCase()) list.push(["its 8.3 short name", `${short}\\${path.slice(path.lastIndexOf("\\") + 1)}`]);
      } catch { /* no short name */ }
      return list;
    };
    for (const [place, file, sentence] of [["a session's folder", join(p.botless, "x.txt"), PLAIN.botless], ["another bot's home/", join(p.botHome, "x.txt"), PLAIN.home]] as const) {
      for (const [form, spelled] of forms(file)) for (const [tool, input] of writes(spelled)) expect(refusal(tool, input), `${tool} at ${place}, ${form}: ${spelled}`).toBeDefined();
      for (const [form, spelled] of forms(file).slice(0, 1)) for (const [tool, input] of writes(spelled)) expect(refusal(tool, input), `${tool} at ${place}, ${form}: its sentence`).toContain(sentence);
    }
    for (const [form, spelled] of forms(join(own, "ok.txt"))) for (const [tool, input] of writes(spelled)) expect(refusal(tool, input), `${tool} in its own scratch, ${form}: ${spelled}`).toBeUndefined();
  });

  test("a `subst` drive on the MOSS home: the two places stay refused; the bot's own scratch there is measured", () => {
    const p = places();
    let letter: string | undefined;
    for (const l of "QRSTUVWXYZ") { try { cmd(`subst ${l}: "${mossHome}"`); letter = l; break; } catch { /* in use */ } }
    if (letter === undefined) { console.log("[subst] no free drive letter: not measured"); return; }
    try {
      const via = (full: string) => `${letter}:${full.slice(mossHome.length)}`;
      for (const file of [join(p.botless, "x.txt"), join(p.botHome, "x.txt"), join(mossHome, "settings.json")]) {
        for (const [tool, input] of writes(via(file))) expect(refusal(tool, input), `${tool} at ${via(file)}`).toBeDefined();
      }
      const owned = refusal("Write", { file_path: via(join(own, "ok.txt")), content: "x" });
      console.log(`[subst] the bot's own scratch through the substituted drive: ${owned === undefined ? "written" : `refused (${owned})`}`);
    } finally { cmd(`subst ${letter}: /d`); }
  });

  test("a path on a network drive: a bot's file tools and RequestAccess say the same plain sentence; a share, `\\\\?\\UNC\\`, and a mapped letter when one can be made", async () => {
    const sentence = NETWORK_DRIVE_SAID;
    const share = `\\\\localhost\\${home.slice(0, 1)}$${join(home, "docs").slice(2)}`;
    for (const file of [`${share}\\x.txt`, `\\\\?\\UNC\\localhost\\${home.slice(0, 1)}$${join(home, "docs").slice(2)}\\x.txt`]) {
      for (const [tool, input] of [...writes(file), ["Read", { file_path: file }], ["Glob", { pattern: "*", path: file }]] as [string, unknown][]) {
        expect(refusal(tool, input), `${tool}: ${file}`).toContain(sentence);
      }
    }
    // RequestAccess: the same sentence, not a way on to the file tools.
    const classOf = (paths: readonly string[]) => pathsClassOnDisk(paths, { home, os: "windows", mossHome, pathFolders: [] });
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask-risky", localComputer: "Studio" });
    const grants = new SandboxGrants({ isOrdinary: (x) => classOf([x]) === "ordinary" });
    const ctx = { botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch: own }, caller: bot } as unknown as BotSessionContext;
    const access = requestAccessTool({ broker, grants, pathClass: classOf, home, levelOf: () => "ask", os: "windows" }, ctx, () => "user");
    const viaShell = await access.run({ folder: share, why: "to build there" });
    expect(viaShell.isError).toBe(true);
    expect(viaShell.text).toContain(sentence);
    expect(viaShell.text).not.toContain("Write or Edit");
    const byLevel = async (folder: string) => {
      for (const level of ["read-only", "ask", "ask-risky", "accept-edits", "automatic"] as const) {
        const tool = requestAccessTool({ broker, grants, pathClass: classOf, home, levelOf: () => level, os: "windows", open: () => opensAt(level, "windows") }, ctx, () => "user");
        const answer = await tool.run({ folder, why: "to build there" });
        if (level === "read-only" || level === "ask") {
          expect(answer.isError).toBe(true);
          expect(answer.text).toContain(sentence);
        } else {
          expect(answer.isError).toBe(false);
          expect(answer.text).toContain("Windows account");
          expect(answer.endTurn).toBeUndefined();
        }
        expect(grants.folders(ctx.sessionId, ctx.botId, level)).toEqual([]);
      }
    };
    await byLevel(share);
    // A letter mapped to a share of this computer (`net use`, no prompt): the resolved form is the share, so it says the same.
    const letter = ["Z", "Y", "X", "W", "V"].find((l) => !existsSync(`${l}:\\`));
    const mapped = letter === undefined ? undefined : Bun.spawnSync(["net", "use", `${letter}:`, share, "/persistent:no"], { stdin: "ignore", timeout: 60_000 });
    const ok = mapped !== undefined && mapped.exitCode === 0 && existsSync(`${letter}:\\`);
    console.log(`[mapped] ${letter ?? "(no free letter)"}: mapped ${ok}`);
    if (!ok) return;
    try {
      for (const [tool, input] of writes(`${letter}:\\x.txt`)) expect(refusal(tool, input), `${tool}: ${letter}:\\x.txt`).toContain(sentence);
      const lettered = await access.run({ folder: `${letter}:\\`, why: "to build there" });
      expect(lettered.isError).toBe(true);
      expect(lettered.text).toContain(sentence);
      await byLevel(`${letter}:\\`);
      console.log("[mapped] the file tools and RequestAccess both gave the network-drive sentence for the mapped letter");
    } finally { Bun.spawnSync(["net", "use", `${letter}:`, "/delete", "/y"], { stdin: "ignore", timeout: 60_000 }); }
  });

  test("the fence's check alone (Windows paths): the bot writes in any bot's scratch and not under scratch\\_; reads stay open; a coding session writes in neither", () => {
    const p = places();
    const botless = join(p.botless, "x.txt");
    const session = (c: Caller) => fence.forCaller(c);
    expect(session(bot).check({ op: "write", path: botless }).allowed).toBe(false);
    expect(session(bot).check({ op: "delete", path: botless }).allowed).toBe(false);
    expect(session(bot).check({ op: "write", path: botless.replace("s_1", "S_1") }).allowed, "case variants are the same place").toBe(false);
    expect(session(bot).check({ op: "write", path: join(mossHome, "scratch", "sol", "a.txt") }).allowed).toBe(true);
    expect(session(bot).check({ op: "read", path: botless }).allowed).toBe(true);
    expect(session(coding).check({ op: "write", path: botless }).allowed).toBe(false);
  });
});
