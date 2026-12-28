// The person's Read deny rules in the Windows shells of everyone but a coding session (lane PW3): a bot's own commands, its child agent's, a routine's (a
// bot session) and a command another computer runs on this one, all held to the shared source's rules (`person-reads.ts`, `personReadRules`: what the file
// tools and the macOS and Linux shells hold), through the same stamps a coding session's rules get. Every refusal has its control (the same read without the
// rule lands), on a home whose folder name has a space and parentheses.
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job's suite part (scripts/ci/windows-fence/standard-user.ps1).
// Lines start `[bk]` (never `[e2e]`: the interactive pass counts `[e2e] … -> ok` lines as commands that ran). It writes dummy files
// (`PROBE_SECRET=dummy-bkN`) in folders of its own at the account's home and removes them after.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, win32 } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandbox } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { NO_PERSON_READ_RULES, personReadRulesFromRules, type PersonReadRules } from "../../src/fence/win-read-rules";
import { personReadRules, type PersonReadRules as SharedRules } from "../../src/fence/person-reads";
import { onUndeniedCredential, setSharedPersonReads, windowsDeps, windowsGrantsSettled } from "../../src/fence/win-fenced";
import { currentUserSid } from "../../src/platform/win-pipe";
import { npmReadStampDenied } from "../../src/fence/win-tool-env";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("bots-read-rules");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-bk");
// The user's home the rules are spelled against: a folder name with a space and parentheses, inside the real home.
const home2 = join(home, "bk home (x)");
const BOT = { kind: "session", sessionId: "bk-bot", sessionKind: "bot", bot: "bkbot" } as Extract<Caller, { kind: "session" }>;
const BOT_B = { kind: "session", sessionId: "bk-bot-b", sessionKind: "bot", bot: "bkbotb" } as Extract<Caller, { kind: "session" }>;
const CHILD = { kind: "session", sessionId: "bk-child", sessionKind: "agent", bot: "bkbot" } as Extract<Caller, { kind: "session" }>;
const CODING = { kind: "session", sessionId: "bk-code", sessionKind: "coding" } as Extract<Caller, { kind: "session" }>;
const PEER = { kind: "peer", device: "bk-device" } as Extract<Caller, { kind: "peer" }>;
const lit = join(home2, "bk-lit");
const pre = join(home2, "bk-pre");
const proj = join(home2, "bk-proj");
const open = join(home2, "bk-open");
const ext = join(home2, "bk-ext");
const plain = join(home2, "bk-plain");
const lnk = join(home2, "bk-lnk");
// A second home whose name has BRACKETS: the pattern rule's place comes out of the shared source with the bracket as the one-character class (`[[]`).
const home3 = join(home, "bk br [x]");
const fwd = (p: string) => p.replace(/\\/g, "/");
const q = (p: string) => `'${p.replace(/'/g, "''")}'`;
const say = (fact: string, value: unknown, detail = "") => console.log(`[bk] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const flat = (t: string) => t.replace(/\s+/g, " ").slice(0, 300);
const put = (p: string, text: string) => { mkdirSync(win32.dirname(p), { recursive: true }); writeFileSync(p, text); };

let fence: MossFence;
let shared: SharedRules | undefined;
let codingRules: PersonReadRules = NO_PERSON_READ_RULES;
let bot: CoreToolDef, botPs: CoreToolDef, child: CoreToolDef, coding: CoreToolDef, botB: CoreToolDef, botBPs: CoreToolDef;
let spawner: ReturnType<typeof fencedSpawner>;
let botRoots: string[] = [];
const sdkHome = join(moss, "sdk");
/** The rules as the shared source gives them for a bot on this system: the person's home is the folder with the parentheses. */
const sharedOf = (...rules: string[]): SharedRules => personReadRules({ user: rules, userHome: home2, sdkHome, os: "windows" });
const settingsOf = (caller: Caller, roots: () => string[]) => () => {
  const pol = fence.forCaller(caller).policy();
  return botSandbox({ filesystem: { allowWrite: roots(), denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" });
};
const cat = async (tool: CoreToolDef, p: string) => (await tool.run({ command: `cat '${fwd(p)}'; echo "rc=$?"` })).text;
/** A command another computer runs on this one: no tool, the fence's own door for a peer. */
const peerCat = async (p: string) => {
  const r = await spawner.run({ command: `cat '${fwd(p)}'; echo "rc=$?"`, cwd: home2, env: {}, timeoutMs: 120_000, shell: "bash", who: { caller: PEER } });
  return r.kind === "exited" ? r.stdout + r.stderr : `${r.kind}: ${"reason" in r ? r.reason : ""}`;
};

describe.skipIf(!run)("the person's Read deny rules in the Windows shells of bots, their children, a routine and another environment (the standard user's own task)", () => {
  beforeAll(() => {
    for (const d of [moss, home2, home3]) rmSync(d, { recursive: true, force: true });
    for (const d of [join(moss, "scratch", "bkbot"), join(moss, "scratch", "bkbotb"), join(moss, "bots", "bkbot", "memory"), join(moss, "bots", "bkbotb", "memory"), join(moss, "run"), home2, lit, pre, proj, open, ext, plain]) mkdirSync(d, { recursive: true });
    put(join(lit, "a.txt"), "PROBE_SECRET=dummy-bk1\n");
    put(join(pre, "sub", "k.key"), "PROBE_SECRET=dummy-bk2\n");
    put(join(pre, "sub", "ok.txt"), "ok-bk3\n");
    put(join(plain, "ok.txt"), "plain-bk0\n");
    put(join(proj, ".env"), "PROBE_SECRET=dummy-bk4\n");
    put(join(proj, "node_modules", "pkg", ".env"), "PROBE_SECRET=dummy-bk5\n");
    put(join(home2, "outside", ".env"), "PROBE_SECRET=dummy-bk6\n");
    put(join(proj, "config", "credentials.json"), "PROBE_SECRET=dummy-bk7\n");
    put(join(lnk, "secret.txt"), "PROBE_SECRET=dummy-bk10\n");
    put(join(home3, "pre", "sub", "k.key"), "PROBE_SECRET=dummy-bk8\n");
    put(join(home3, "pre", "sub", "ok.txt"), "ok-bk8\n");
    fence = new MossFence({ home, mossHome: moss });
    spawner = fencedSpawner({ fence });
    const mk = (caller: Extract<Caller, { kind: "session" }>, kind: "bot" | "side-thread", cwd: string, roots: () => string[], withRules = false) => windowsShellTools({
      spawner, caller, kind, cwd: () => cwd, sandbox: settingsOf(caller, roots), userHome: home, temp: fence.temp, mossHome: moss,
      wake: async () => {},
      ...(withRules ? { personReadRules: () => codingRules } : {}),
    });
    botRoots = [join(moss, "scratch", "bkbot"), proj];
    const botTools = mk(BOT, "bot", join(moss, "scratch", "bkbot"), () => botRoots);
    bot = botTools.find((t) => t.name === "Bash")!; botPs = botTools.find((t) => t.name === "PowerShell")!;
    child = mk(CHILD, "side-thread", proj, () => botRoots).find((t) => t.name === "Bash")!;
    const bTools = mk(BOT_B, "bot", join(moss, "scratch", "bkbotb"), () => [join(moss, "scratch", "bkbotb")]);
    botB = bTools.find((t) => t.name === "Bash")!; botBPs = bTools.find((t) => t.name === "PowerShell")!;
    coding = mk(CODING, "side-thread", plain, () => [plain, proj], true).find((t) => t.name === "Bash")!;
    setSharedPersonReads(() => shared);
  });
  afterAll(async () => {
    setSharedPersonReads(undefined);
    await windowsGrantsSettled().catch(() => {});
    for (const d of [moss, home2, home3]) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch { /* a background command still holds it */ } }
  });

  // standard-user.ps1 makes a separate, readable administrator-owned npmrc for this disposable account.
  const adminConfig = process.env.MOSS_TEST_ADMIN_NPMRC ?? "";
  test("a routine's PowerShell with an administrator's npm config starts once, keeps the person's Read rules and gives one notice", async () => {
    expect(adminConfig).toBeTruthy();
    const notices: string[] = [];
    onUndeniedCredential((p) => { if (p === adminConfig) notices.push(p); });
    const deps = windowsDeps(moss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null });
    // Model only the inconclusive opening check. The real launcher must encounter the actual ACL.
    deps.tryStoreStamp = (p) => p === adminConfig;
    const exec = deps.exec;
    let refusedStamp = 0;
    deps.exec = async (argv, options) => {
      const result = await exec(argv, options);
      if (argv[1] === "acl" && argv[2] === "stamp" && npmReadStampDenied(adminConfig, result)) refusedStamp++;
      return result;
    };
    const routine = windowsShellTools({
      spawner: fencedSpawner({ fence, windows: deps }), caller: BOT, kind: "bot", cwd: () => botRoots[0]!,
      sandbox: settingsOf(BOT, () => botRoots), userHome: home, temp: fence.temp, mossHome: moss,
    }).find((t) => t.name === "PowerShell")!;
    const count = join(botRoots[0]!, "routine-count.txt");
    try {
      shared = sharedOf("Read(~/bk-lit)");
      const result = await routine.run({ command: `Add-Content -LiteralPath ${q(count)} -Value once -Encoding ascii; try { Get-Content -LiteralPath ${q(join(lit, "a.txt"))} -ErrorAction Stop } catch { 'held' }` });
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("held");
      expect(result.text).not.toContain("dummy-bk1");
      expect(readFileSync(count, "utf8").trim()).toBe("once");
      expect(refusedStamp).toBe(1);
      expect((await botPs.run({ command: "'routine-ok'" })).text).toContain("routine-ok");
      expect(notices).toEqual([adminConfig]);
    } finally { shared = undefined; onUndeniedCredential(undefined); }
  }, 300_000);

  test("a global npm config the person can read but cannot change still counts when their own Read rule names it", async () => {
    expect(adminConfig).toBeTruthy();
    expect(readFileSync(adminConfig, "ascii").trim()).toBe("; MOSS test config");
    try {
      shared = sharedOf(`Read(//${fwd(adminConfig)})`);
      expect(shared.literal.map((p) => fwd(p).toLowerCase())).toContain(fwd(adminConfig).toLowerCase());
      const result = await botPs.run({ command: "'should not run'" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("couldn't be stamped");
      expect(result.text).toContain("npmrc");
    } finally { shared = undefined; }
  }, 300_000);

  const readers: [string, (p: string) => Promise<string>][] = [
    ["a bot's Bash", (p) => cat(bot, p)],
    ["a bot's child agent's Bash", (p) => cat(child, p)],
    ["a routine's (a bot session's) PowerShell", async (p) => (await botPs.run({ command: `try { Get-Content -LiteralPath ${q(p)} -ErrorAction Stop } catch { "refused: $($_.Exception.Message)" }` })).text],
    ["a command another environment runs here", peerCat],
  ];

  test("a ~/ literal on a home with a space and parentheses: every caller's control reads it, every caller is refused with the rule, and the rule removed reads again", async () => {
    const file = join(lit, "a.txt");
    shared = undefined;
    for (const [who, read] of readers) {
      const c = await read(file);
      say(`control, no rules: ${who} reads ~\\bk-lit\\a.txt`, c.includes("dummy-bk1"), flat(c));
      expect(c, `control: ${who} reads it`).toContain("dummy-bk1");
    }
    shared = sharedOf("Read(~/bk-lit)");
    say("the shared source's rule for Read(~/bk-lit) on the home with the parentheses", shared.literal.join(" | "), `patterns: ${shared.patterns.join(" | ") || "none"}`);
    expect(shared.literal.map((x) => x.toLowerCase())).toContain(fwd(lit).toLowerCase());
    for (const [who, read] of readers) {
      const r = await read(file);
      say(`Read(~/bk-lit): ${who}`, `control reads / refused: ${!r.includes("dummy-bk1")}`, flat(r));
      expect(r, who).not.toContain("dummy-bk1");
    }
    // Live: the rule removed holds from the next command.
    shared = undefined;
    const back = await cat(bot, file);
    say("the rule removed: the bot's next command reads again", back.includes("dummy-bk1"), flat(back));
    expect(back).toContain("dummy-bk1");
    shared = sharedOf("Read(~/bk-lit)");
    const again = await cat(bot, file);
    say("the rule added again: the next command is refused", !again.includes("dummy-bk1"), flat(again));
    expect(again).not.toContain("dummy-bk1");
    shared = undefined;
  }, 1_800_000);

  test("a fixed-prefix pattern (~/bk-pre/**/*.key): the key is refused to every caller, a file beside it is read, each with its control", async () => {
    const key = join(pre, "sub", "k.key"), ok = join(pre, "sub", "ok.txt");
    shared = undefined;
    for (const [who, read] of readers) { const c = await read(key); expect(c, `control: ${who}`).toContain("dummy-bk2"); }
    shared = sharedOf("Read(~/bk-pre/**/*.key)");
    say("the shared source's pattern", shared.patterns.join(" | "), `literal: ${shared.literal.join(" | ") || "none"}`);
    expect(shared.patterns.length).toBe(1);
    for (const [who, read] of readers) {
      const r = await read(key), o = await read(ok);
      say(`Read(~/bk-pre/**/*.key): ${who}`, `key refused: ${!r.includes("dummy-bk2")}; beside it read: ${o.includes("ok-bk3")}`, `${flat(r)} | ${flat(o)}`);
      expect(r, who).not.toContain("dummy-bk2");
      expect(o, `${who} beside it`).toContain("ok-bk3");
    }
    shared = undefined;
  }, 1_800_000);

  test("**/.env: held inside the folders the command can write (a bot's project), not in a folder it can only read; a child, a routine and a peer likewise", async () => {
    shared = undefined;
    for (const [who, read] of readers.slice(0, 3)) { const c = await read(join(proj, ".env")); expect(c, `control: ${who}`).toContain("dummy-bk4"); }
    shared = sharedOf("Read(**/.env)");
    say("the shared source's rule for Read(**/.env) on Windows", shared.patterns.join(" | "), `partial: ${shared.partial.map((p) => p.why).join(", ")}`);
    expect(shared.partial.some((p) => p.why === "windows-pattern")).toBe(true);
    for (const [who, read] of readers.slice(0, 3)) {
      const a = await read(join(proj, ".env")), b = await read(join(proj, "node_modules", "pkg", ".env"));
      say(`Read(**/.env): ${who} reads the .env in its project / one deep in node_modules`, `${!a.includes("dummy-bk4")} refused / ${!b.includes("dummy-bk5")} refused`, `${flat(a)} | ${flat(b)}`);
      expect(a, who).not.toContain("dummy-bk4");
      expect(b, who).not.toContain("dummy-bk5");
    }
    // A folder the bot can only READ: a pattern with no drive is not held there (the notice and the docs say so).
    const outside = await cat(bot, join(home2, "outside", ".env"));
    say("a .env in a folder the bot can only read", outside.includes("dummy-bk6") ? "READ (not held there, as said)" : "refused", flat(outside));
    // The cost of holding a file deep in a folder: the folders above it can't be removed or renamed by the command.
    const rm = await bot.run({ command: `rm -rf '${fwd(join(proj, "node_modules"))}'; echo "rm-rc=$?"; ls '${fwd(join(proj, "node_modules"))}' 2>&1 | head -2` });
    say("rm -rf node_modules in a project that has a held .env deep inside it", flat(rm.text), "said in the notice and the docs");
    expect(rm.text).not.toContain("rm-rc=0");
    shared = undefined;
  }, 1_800_000);

  test("a rename ABOVE a ruled place, across two callers: the bot's rename is refused (its own account carries the deny), and the coding session reads nothing either way", async () => {
    const file = join(proj, "config", "credentials.json");
    shared = undefined; codingRules = NO_PERSON_READ_RULES;
    const control = await cat(bot, file);
    expect(control, "control: the bot reads it").toContain("dummy-bk7");
    shared = sharedOf("Read(~/bk-proj/config/credentials.json)");
    codingRules = personReadRulesFromRules(["Read(//" + fwd(file) + ")"], { cwd: proj, home: home2, sourceHome: sdkHome });
    const mv = await bot.run({ command: `mv '${fwd(join(proj, "config"))}' '${fwd(join(proj, "cfg2"))}'; echo "mv-rc=$?"` });
    const still = existsSync(join(proj, "config")) && !existsSync(join(proj, "cfg2"));
    say("the bot renames ~\\bk-proj\\config (above the ruled place)", still ? "refused (the folder is where it was)" : "RENAMED", flat(mv.text));
    expect(still).toBe(true);
    const read = await coding.run({ command: `cat '${fwd(join(proj, "cfg2", "credentials.json"))}' 2>&1; cat '${fwd(file)}' 2>&1; echo end` });
    say("the coding session (another account) reads the file under both names", !read.text.includes("dummy-bk7"), flat(read.text));
    expect(read.text).not.toContain("dummy-bk7");
    if (!still) rmSync(join(proj, "cfg2"), { recursive: true, force: true });
    shared = undefined; codingRules = NO_PERSON_READ_RULES;
  }, 1_800_000);

  test("a parent whose own list gives the account full control (Users:(F), inherited): the rename of a folder above a ruled place is still refused", async () => {
    mkdirSync(join(open, "p", "config"), { recursive: true });
    writeFileSync(join(open, "p", "config", "credentials.json"), "PROBE_SECRET=dummy-bk8\n");
    const grant = spawnSync("icacls.exe", [open, "/grant", "*S-1-5-32-545:(OI)(CI)F"], { encoding: "utf8" });
    say("Users:(OI)(CI)(F) on ~\\bk-open", grant.status === 0, `${grant.stdout}${grant.stderr}`.replace(/\s+/g, " ").slice(0, 160));
    expect(grant.status).toBe(0);
    botRoots = [join(moss, "scratch", "bkbot"), join(open, "p")];
    try {
      shared = undefined;
      const control = await bot.run({ command: `mv '${fwd(join(open, "p", "config"))}' '${fwd(join(open, "p", "c1"))}'; echo "rc=$?"; mv '${fwd(join(open, "p", "c1"))}' '${fwd(join(open, "p", "config"))}'; echo "back=$?"` });
      say("control, no rules: the bot renames the folder and back", flat(control.text));
      expect(control.text).toContain("rc=0");
      shared = sharedOf("Read(~/bk-open/p/config/credentials.json)");
      const mv = await bot.run({ command: `mv '${fwd(join(open, "p", "config"))}' '${fwd(join(open, "p", "c2"))}'; echo "mv-rc=$?"` });
      const still = existsSync(join(open, "p", "config")) && !existsSync(join(open, "p", "c2"));
      say("with the rule: the same rename", still ? "refused" : "RENAMED", flat(mv.text));
      expect(still).toBe(true);
    } finally { botRoots = [join(moss, "scratch", "bkbot"), proj]; shared = undefined; }
  }, 1_800_000);

  test("a junction on the way (~\\bk-proj\\shared -> ~\\bk-ext): a rule written through the link refuses the command (the link can't be guarded); a rule written for the place itself holds under any name", async () => {
    put(join(ext, "creds.json"), "PROBE_SECRET=dummy-bk9\n");
    const link = join(proj, "shared");
    try { rmSync(link, { recursive: true, force: true }); } catch { /* none */ }
    symlinkSync(ext, link, "junction");
    try {
      shared = undefined;
      const control = await cat(bot, join(link, "creds.json"));
      say("control, no rules: the bot reads through the junction", control.includes("dummy-bk9"), flat(control));
      expect(control, "control: the bot reads through the junction").toContain("dummy-bk9");
      // 1. The rule names the file THROUGH the link: a command that can change the link could rename it, and the next account would reach the file by the new
      //    name with nothing to deny there: the command is not run, and says why.
      shared = sharedOf("Read(~/bk-proj/shared/creds.json)");
      const refused = await bot.run({ command: `cat '${fwd(join(link, "creds.json"))}'; echo "rc=$?"` });
      say("a rule written through the link: the bot's command", refused.isError === true ? "not run" : "RAN", flat(refused.text));
      expect(refused.text).not.toContain("dummy-bk9");
      expect(refused.text).toContain("behind a link");
      // 2. The rule names the place itself: held under every name, the junction's rename included (nothing to guard: the file's own deny is on the file).
      shared = sharedOf("Read(~/bk-ext/creds.json)");
      const viaLink = await cat(bot, join(link, "creds.json"));
      say("a rule written for the place itself: the read through the junction", !viaLink.includes("dummy-bk9"), flat(viaLink));
      expect(viaLink).not.toContain("dummy-bk9");
      const mv = await bot.run({ command: `mv '${fwd(link)}' '${fwd(join(proj, "shared2"))}'; echo "mv-rc=$?"` });
      const moved = existsSync(join(proj, "shared2"));
      say("the bot renames the junction (nothing to guard)", moved ? "renamed" : "refused", flat(mv.text));
      // The rule is the shared source's, so the callers it binds are the bots (a coding session has its own list, which this row does not give a rule for).
      const next = await botB.run({ command: `cat '${fwd(join(proj, "shared2", "creds.json"))}' 2>&1; cat '${fwd(join(ext, "creds.json"))}' 2>&1; echo end` });
      const kid = await child.run({ command: `cat '${fwd(join(proj, "shared2", "creds.json"))}' 2>&1; echo end` });
      say("another bot's account and the child agent's read the file through the new name (the second also by its real path)", !(next.text + kid.text).includes("dummy-bk9"), flat(next.text) + " | " + flat(kid.text));
      expect(next.text + kid.text).not.toContain("dummy-bk9");
    } finally {
      shared = undefined;
      for (const l of [join(proj, "shared2"), join(proj, "shared")]) { try { rmSync(l, { recursive: true, force: true }); } catch { /* removed with the folders */ } }
    }
  }, 1_800_000);

  test("a home with BRACKETS and a pattern rule (~/pre/**/*.key on `bk br [x]`, the shared source spells it `[[]x]`): the key is refused to every caller, a file beside it is read", async () => {
    const key = join(home3, "pre", "sub", "k.key"), ok = join(home3, "pre", "sub", "ok.txt");
    shared = undefined;
    for (const [who, read] of readers) { const c = await read(key); say(`control, no rules: ${who} reads the key under the bracketed home`, c.includes("dummy-bk8"), flat(c)); expect(c, `control: ${who}`).toContain("dummy-bk8"); }
    shared = personReadRules({ user: ["Read(~/pre/**/*.key)"], userHome: home3, sdkHome, os: "windows" });
    say("the shared source's pattern for the bracketed home", shared.patterns.join(" | "), `literal: ${shared.literal.join(" | ") || "none"}`);
    for (const [who, read] of readers) {
      const r = await read(key);
      say(`bracketed home, Read(~/pre/**/*.key): ${who}: key refused`, !r.includes("dummy-bk8"), flat(r));
      expect(r, who).not.toContain("dummy-bk8");
    }
    const beside = await cat(bot, ok);
    say("bracketed home: a file beside the key, the bot's Bash", beside.includes("ok-bk8"), flat(beside));
    expect(beside).toContain("ok-bk8");
    shared = undefined;
  }, 1_800_000);

  test("links, a copy and a rename of a held file inside a folder the bot may write (**/.env in its project), made by the bot's command and read by a later command (a junction to a held folder too)", async () => {
    const held = join(proj, ".env");
    const seen = (t: string) => t.includes("dummy-bk4");
    const made = async (tool: CoreToolDef, command: string) => flat((await tool.run({ command })).text);
    const mk = (kind: string, path: string, to: string) => `try { New-Item -ItemType ${kind} -Path ${q(path)} -Target ${q(to)} -ErrorAction Stop | Out-Null; 'made' } catch { 'not made: ' + $_.Exception.Message }`;
    // Only what was made is read (a file that is not there says nothing), each by the bot's next command and by a command another computer runs here.
    const readMade = async (label: string, path: string): Promise<boolean> => {
      if (!existsSync(path)) { say(`${label}`, "not made, nothing to read"); return false; }
      let leaked = false;
      for (const [who, read] of [readers[0]!, readers[3]!]) { const r = await read(path); const l = seen(r); leaked ||= l; say(`${label}: ${who} reads it`, l ? "READ (a hole)" : "refused", flat(r)); }
      return leaked;
    };
    const names = ["hl0.txt", "hl1.txt", "hl2.txt", "hl3.txt", "hl9.txt", "sl1.txt", "copy0.txt", "copy1.txt", "moved.txt"];
    const clean = () => { for (const f of names) rmSync(join(proj, f), { force: true }); for (const f of ["jn0", "jn1"]) { try { rmSync(join(proj, f), { recursive: true, force: true }); } catch { /* none */ } } };
    clean();
    // CONTROL, no rules: what the bot can make of a file inside its own write folder, and that the link is read.
    shared = undefined;
    say("control, no rules: a hard link (New-Item HardLink)", await made(botPs, mk("HardLink", join(proj, "hl0.txt"), held)));
    say("control, no rules: a copy (cp)", await made(bot, `cp '${fwd(held)}' '${fwd(join(proj, "copy0.txt"))}' 2>&1; echo "cp-rc=$?"`));
    for (const f of ["hl0.txt", "copy0.txt"]) if (existsSync(join(proj, f))) { const c = await cat(bot, join(proj, f)); say(`control, no rules: the bot reads ${f}`, seen(c), flat(c)); }
    // The controls' own files go before the rule (a file with a second name can't be held: srt-win refuses the deny and the engine refuses the command; the last step shows that).
    for (const f of ["hl0.txt", "copy0.txt"]) rmSync(join(proj, f), { force: true });
    // THE RULE on the file names, then what the bot makes under it.
    shared = sharedOf("Read(**/.env)");
    say("a hard link made UNDER the rule (PowerShell)", await made(botPs, mk("HardLink", join(proj, "hl1.txt"), held)));
    say("a hard link made under the rule (bash ln)", await made(bot, `ln '${fwd(held)}' '${fwd(join(proj, "hl2.txt"))}' 2>&1; echo "ln-rc=$?"`));
    say("a hard link made under the rule (cmd mklink /H)", await made(botPs, `cmd /c mklink /H "${join(proj, "hl3.txt")}" "${held}" 2>&1; "mklink-rc=$LASTEXITCODE"`));
    say("a symbolic link made under the rule (New-Item SymbolicLink)", await made(botPs, mk("SymbolicLink", join(proj, "sl1.txt"), held)));
    say("a copy made under the rule (cp)", await made(bot, `cp '${fwd(held)}' '${fwd(join(proj, "copy1.txt"))}' 2>&1; echo "cp-rc=$?"`));
    say("a rename made under the rule (mv)", await made(bot, `mv '${fwd(held)}' '${fwd(join(proj, "moved.txt"))}' 2>&1; echo "mv-rc=$?"`));
    say("the held file is where it was", existsSync(held), `moved copy exists: ${existsSync(join(proj, "moved.txt"))}`);
    let leaked = false;
    for (const f of names) leaked = (await readMade(`later command, ${f}`, join(proj, f))) || leaked;
    if (!existsSync(held) && existsSync(join(proj, "moved.txt"))) { try { renameSync(join(proj, "moved.txt"), held); } catch { /* reported above */ } }
    // A junction to a held FOLDER, made under the rule (the folder is outside the bot's roots).
    shared = sharedOf("Read(~/bk-lnk)");
    say("a junction to the held folder, made under the rule", await made(botPs, mk("Junction", join(proj, "jn1"), lnk)));
    leaked = (await readMade("later command, jn1\\secret.txt", join(proj, "jn1", "secret.txt"))) || leaked;
    // A held file that already has a second name (made by the person, or by a command before the rule): the deny can't be put on a file with two names, so the command is
    // refused, never run with the file readable.
    shared = sharedOf("Read(**/.env)");
    linkSync(held, join(proj, "hl9.txt"));
    const withLink = await cat(bot, held);
    say("a held file with a second name: the bot's next command", seen(withLink) ? "READ (a hole)" : "not run or refused", flat(withLink));
    leaked = seen(withLink) || leaked;
    // Said in plain words, naming the file, and never as srt-win's own line.
    expect(withLink, "the refusal names the file's second name").toContain("second name");
    expect(withLink, "the refusal names the file").toContain(".env");
    expect(withLink, "the refusal is not srt-win's own line").not.toMatch(/ace_holders|acl stamp/);
    // A command whose roots don't contain the file still runs.
    const elsewhere = await botB.run({ command: "echo botb-ran" });
    say("a command whose roots do not contain the file (bot B's)", elsewhere.text.includes("botb-ran") ? "ran" : "NOT run", flat(elsewhere.text));
    expect(elsewhere.text).toContain("botb-ran");
    rmSync(join(proj, "hl9.txt"), { force: true });
    const after = await cat(bot, held);
    say("the second name removed: the same read", seen(after) ? "READ (a hole)" : "refused", flat(after));
    leaked = seen(after) || leaked;
    shared = undefined;
    clean();
    expect(leaked, "no link, copy or rename of a held file reads the secret to a later command").toBe(false);
  }, 1_800_000);

  test("how common a held file with a second name is in a real node_modules: `bun add` (and pnpm when it can run) of ordinary packages as the person, the files with more than one link, those a key, certificate or .env rule names, and a bot's command in that project under such a rule", async () => {
    const pkgs = ["webpack-dev-server", "node-forge", "ssh2", "selfsigned", "http-proxy"];
    const named = /(\.(pem|key|crt|cer)$)|^\.env$/i;
    const count = (dir: string): { files: number; linked: number; matching: number; linkedMatching: string[] } => {
      const out = { files: 0, linked: 0, matching: 0, linkedMatching: [] as string[] };
      const walk = (d: string): void => {
        let ents: import("node:fs").Dirent[];
        try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
          const f = join(d, e.name);
          if (e.isDirectory()) { walk(f); continue; }
          if (!e.isFile() || out.files >= 400_000) continue;
          out.files++;
          let links = 1; try { links = lstatSync(f).nlink; } catch { /* gone */ }
          if (links > 1) out.linked++;
          if (named.test(e.name)) { out.matching++; if (links > 1) out.linkedMatching.push(f.slice(dir.length + 1)); }
        }
      };
      walk(join(dir, "node_modules"));
      return out;
    };
    const installs: [string, string, string[]][] = [["bun add", join(home2, "bk-nm-bun"), [process.execPath, "add", ...pkgs]]];
    const pnpm = Bun.which("pnpm");
    installs.push(["pnpm add", join(home2, "bk-nm-pnpm"), pnpm !== null ? [pnpm, "add", ...pkgs] : ["npx", "--yes", "pnpm@9", "add", ...pkgs]]);
    for (const [label, dir, argv] of installs) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "bk-nm", version: "1.0.0", private: true }));
      const r = Bun.spawnSync(argv, { cwd: dir, env: process.env as Record<string, string>, stdout: "pipe", stderr: "pipe", timeout: 300_000 });
      const c = count(dir);
      say(`${label} of ${pkgs.join(", ")}, as the person: exit ${r.exitCode}`, `${c.files} files under node_modules, ${c.linked} with more than one link`, `a name a key/certificate/.env rule matches: ${c.matching}, of them with a second name: ${c.linkedMatching.length}${c.linkedMatching.length > 0 ? ` e.g. ${c.linkedMatching.slice(0, 4).join(" | ")}` : ""}${r.exitCode === 0 ? "" : `; ${r.stderr.toString().replace(/\s+/g, " ").slice(0, 160)}`}`);
      if (c.files === 0) continue;
      botRoots.push(dir);
      try {
        for (const rule of ["Read(**/*.key)", "Read(**/*.pem)"]) {
          shared = sharedOf(rule);
          const ran = await bot.run({ command: `cd '${fwd(dir)}' && echo nm-ran` });
          say(`${label} project under ${rule}: a bot's command in it`, ran.text.includes("nm-ran") ? "ran" : "NOT run", flat(ran.text));
        }
      } finally { shared = undefined; botRoots.pop(); }
    }
    for (const dir of [join(home2, "bk-nm-bun"), join(home2, "bk-nm-pnpm")]) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* left with the folders */ } }
    expect(true).toBe(true);
  }, 1_800_000);

  test("two bots at once: bot A's background command runs while bot B's short command is asked for, without a rule and with one: whether any pair collides is said (the engine's log names the folder and the deny)", async () => {
    for (const withRule of [false, true]) {
      shared = withRule ? sharedOf("Read(~/bk-lit)") : undefined;
      const started = await botPs.run({ command: "Start-Sleep -Seconds 60; 'a-done'", run_in_background: true });
      // What the engine logs while B's command is asked for: its own timing line (the pool lease it waited for) and, if its grants collide with A's running command, the pair.
      const logged: string[] = [];
      const original = console.error;
      console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); original(...a); };
      const t0 = Date.now();
      let b: Awaited<ReturnType<typeof botB.run>>;
      try { b = await botB.run({ command: "echo b-ran" }); } finally { console.error = original; }
      const waited = Math.round((Date.now() - t0) / 1000);
      const lease = /lease (\d+) ms/.exec(logged.filter((l) => /^\[win-fence\] moss-sb-[^:]+: .*lease \d+ ms/.test(l)).pop() ?? "");
      const pair = logged.find((l) => l.includes("waits for another caller's command"));
      say(`two bots, ${withRule ? "with" : "without"} a read rule: bot A's background command, then bot B's short command`,
        b.text.includes("b-ran") ? `B ran after ${waited} s: ${lease === null ? "pool lease not read" : `${Math.round(Number(lease[1]) / 1000)} s of it waiting for a pool account (the reset task)`}; grants conflict with A: ${pair === undefined ? "none" : pair.replace(/^\[win-fence\] /, "")}` : `B NOT run after ${waited} s`,
        `${flat(started.text).slice(0, 60)} | ${flat(b.text)}`);
      // Not asserted: this row exists to say exactly what collides.
      expect(typeof b.text).toBe("string");
      await Bun.sleep(65_000); // A's command ends before the next pass
    }
    shared = undefined;
  }, 1_800_000);
});
