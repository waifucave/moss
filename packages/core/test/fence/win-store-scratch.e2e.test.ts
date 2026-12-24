// The folder of the sessions without a bot (`scratch\\_\\<session id>`: MOSS Code, chat and dispatch sessions; a coding session's shell sockets live there) is written
// only by its own session on Windows: a bot's commands (Bash and PowerShell) can read there as everywhere in the home, and cannot create, change, rename or delete
// anything there; another bot's scratch folder is still written by a bot (its open access), and the session's own commands still write their folder. A write grant on
// `scratch\\_` an earlier engine left (a persistent root nothing records) is taken back at the next start.
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job (the test user's own task). Lines start `[ss]` (never `[e2e]`). It writes a throwaway MOSS home
// in that user's profile (`.moss-ss`) and removes it after; every file holds a dummy value.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { forgetWindowsRootsAtStart, windowsDeps, windowsGrantsSettled } from "../../src/fence/win-fenced";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { currentUserSid } from "../../src/platform/win-pipe";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("store-scratch");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-ss");
const scratch = join(moss, "scratch");
const storeDir = join(scratch, "_");
const mine = join(storeDir, "st1");
const BOT = { kind: "session", sessionId: "ss-bot", sessionKind: "bot", bot: "ssa" } as Extract<Caller, { kind: "session" }>;
const STORE = { kind: "session", sessionId: "st1", sessionKind: "coding" } as Extract<Caller, { kind: "session" }>;
const STALE = { kind: "session", sessionId: "st-old", sessionKind: "coding" } as Extract<Caller, { kind: "session" }>;
const fwd = (p: string) => p.replace(/\\/g, "/");
const q = (p: string) => `'${p.replace(/'/g, "''")}'`;
const say = (fact: string, value: unknown, detail = "") => console.log(`[ss] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const flat = (t: string) => t.replace(/\s+/g, " ").slice(0, 260);
const put = (p: string, text: string) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); };
/** The entries of a folder's ACL that grant write to someone but the owner (icacls), as text. */
const writeAcl = (p: string): string => (spawnSync("icacls", [p], { encoding: "utf8" }).stdout ?? "").split(/\r?\n/).filter((l) => /\((?:[^)]*,)?(?:M|W|F|WD|AD|WDAC)(?:,[^)]*)?\)/.test(l) && !/OWNER RIGHTS/.test(l)).map((l) => l.replace(p, "").trim()).join(" ; ");

let fence: MossFence;
let bash: CoreToolDef, pwsh: CoreToolDef, store: CoreToolDef, stale: CoreToolDef;
/** A session's settings as the caller's own roots give them (a coding session's: its own folder). */
const settingsOf = (caller: Caller, roots: () => string[]) => () => {
  const pol = fence.forCaller(caller).policy();
  return botSandbox({ filesystem: { allowWrite: roots(), denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" });
};
/** A bot's settings as its sessions get them: the fence's policy for it, the home's folders it may write named from the disk at each command. */
const botSettings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(BOT).policy(), {
  mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [join(scratch, "ssa"), join(moss, "bots", "ssa")], pathFolders: [],
}), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });

describe.skipIf(!run)("a bot's commands and the folder of the sessions without a bot (the standard user's own task)", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const d of [join(scratch, "ssa"), join(scratch, "ssb"), mine, join(moss, "bots", "ssa", "memory"), join(moss, "bots", "ssb", "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    put(join(mine, "r.txt"), "PROBE_VALUE=ss1\n");
    put(join(scratch, "ssb", "b.txt"), "PROBE_VALUE=ssb\n");
    fence = new MossFence({ home, mossHome: moss });
    const mk = (caller: Extract<Caller, { kind: "session" }>, kind: "bot" | "side-thread", cwd: string, roots: () => string[]) => windowsShellTools({
      spawner: fencedSpawner({ fence }), caller, kind, cwd: () => cwd, sandbox: settingsOf(caller, roots), userHome: home, temp: fence.temp, mossHome: moss, wake: async () => {},
    });
    const botTools = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: BOT, kind: "bot", cwd: () => join(scratch, "ssa"), sandbox: botSettings, userHome: home, temp: fence.temp, mossHome: moss, wake: async () => {} });
    bash = botTools.find((t) => t.name === "Bash")!; pwsh = botTools.find((t) => t.name === "PowerShell")!;
    store = mk(STORE, "side-thread", mine, () => [mine]).find((t) => t.name === "Bash")!;
    stale = mk(STALE, "side-thread", storeDir, () => [storeDir]).find((t) => t.name === "Bash")!;
  });
  afterAll(async () => {
    await windowsGrantsSettled().catch(() => {});
    for (let i = 0; i < 10; i++) { try { rmSync(moss, { recursive: true, force: true }); break; } catch { await Bun.sleep(1000); } }
  });

  test("a write grant an earlier engine left on scratch\\_ is taken back at the next start", async () => {
    // The state an earlier engine left: a session's command whose write roots name `scratch\\_` itself (what a bot's command used to be granted).
    const before = writeAcl(storeDir);
    const granted = await stale.run({ command: "echo granted" });
    say("a command with scratch\\_ as a write root", granted.text.includes("granted") ? "ran" : "did not run", flat(granted.text));
    await windowsGrantsSettled();
    const during = writeAcl(storeDir);
    say("scratch\\_'s write entries before / while the grant stands", `[${before}] / [${during}]`);
    expect(during, "the control: the grant is there before the start's forget").not.toBe(before);
    // The next start (the daemon's start duty).
    const out = await forgetWindowsRootsAtStart(windowsDeps(moss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }), moss, (line) => say("the start's log", line));
    await windowsGrantsSettled();
    const after = writeAcl(storeDir);
    say("scratch\\_'s write entries after the next start", `[${after}]`, `forgotten from the record: ${out.forgotten.length}, left: ${out.left.length}`);
    // The same trustees as before, now marked inherited (the list is re-derived from the parent): no entry of the sandbox group or a capability SID is left.
    expect(after, "the grant is gone").not.toMatch(/sandbox-runtime-users|S-1-0-/);
    expect(after.replace(/\(I\)/g, ""), "nothing but the folder's own inherited entries is left").toBe(before);
  }, 1_800_000);

  test("a bot's Bash and PowerShell read under scratch\\_\\<id> and cannot create, change, rename or delete there; another bot's scratch is written; the session's own commands write their folder", async () => {
    // The session's own command writes its folder (its sockets), with the control that it reads the dummy.
    const own = await store.run({ command: `echo sock-1 > '${fwd(join(mine, "sock.txt"))}'; cat '${fwd(join(mine, "r.txt"))}'; echo "rc=$?"` });
    say("the session's own command writes its folder and reads its file", `${existsSync(join(mine, "sock.txt"))} / ${own.text.includes("ss1")}`, flat(own.text));
    expect(existsSync(join(mine, "sock.txt"))).toBe(true);
    // The bot: controls first (its own scratch and another bot's are written; the read works).
    const ownW = await bash.run({ command: `echo own > '${fwd(join(scratch, "ssa", "own.txt"))}'; echo "rc=$?"` });
    const otherW = await bash.run({ command: `echo more >> '${fwd(join(scratch, "ssb", "b.txt"))}'; echo "rc=$?"` });
    const read = await bash.run({ command: `cat '${fwd(join(mine, "r.txt"))}'; echo "rc=$?"` });
    say("control: the bot writes its own scratch / another bot's scratch / reads under scratch\\_", `${existsSync(join(scratch, "ssa", "own.txt"))} / ${readFileSync(join(scratch, "ssb", "b.txt"), "utf8").includes("more")} / ${read.text.includes("ss1")}`, `${flat(ownW.text)} | ${flat(otherW.text)} | ${flat(read.text)}`);
    expect(existsSync(join(scratch, "ssa", "own.txt"))).toBe(true);
    expect(readFileSync(join(scratch, "ssb", "b.txt"), "utf8")).toContain("more");
    expect(read.text).toContain("ss1");
    // Bash: create, change (append), rename, delete, a new session folder.
    const bashOps = await bash.run({ command: [
      `echo new > '${fwd(join(mine, "new.txt"))}'; echo "create=$?"`,
      `echo more >> '${fwd(join(mine, "r.txt"))}'; echo "append=$?"`,
      `echo more >> '${fwd(join(mine, "sock.txt"))}'; echo "append-sock=$?"`,
      `mv '${fwd(join(mine, "r.txt"))}' '${fwd(join(mine, "r2.txt"))}'; echo "rename=$?"`,
      `rm '${fwd(join(mine, "sock.txt"))}'; echo "delete=$?"`,
      `mkdir '${fwd(join(storeDir, "st2"))}'; echo "mkdir=$?"`,
      `mkdir '${fwd(join(mine, "d"))}'; echo "mkdir-inside=$?"`,
    ].join("; ") });
    say("Bash under scratch\\_: create / append / append to the session's own file / rename / delete / new folder at the top / new folder inside", flat(bashOps.text));
    // PowerShell: the same.
    const psOps = await pwsh.run({ command: [
      `try { Set-Content -LiteralPath ${q(join(mine, "new2.txt"))} -Value x -ErrorAction Stop; 'create=ok' } catch { 'create=refused' }`,
      `try { Add-Content -LiteralPath ${q(join(mine, "r.txt"))} -Value more -ErrorAction Stop; 'append=ok' } catch { 'append=refused' }`,
      `try { Rename-Item -LiteralPath ${q(join(mine, "r.txt"))} -NewName r3.txt -ErrorAction Stop; 'rename=ok' } catch { 'rename=refused' }`,
      `try { Remove-Item -LiteralPath ${q(join(mine, "sock.txt"))} -ErrorAction Stop; 'delete=ok' } catch { 'delete=refused' }`,
      `try { New-Item -ItemType Directory -Path ${q(join(storeDir, "st3"))} -ErrorAction Stop | Out-Null; 'mkdir=ok' } catch { 'mkdir=refused' }`,
    ].join("; ") });
    say("PowerShell under scratch\\_: create / append / rename / delete / new folder", flat(psOps.text));
    // What the folder holds now is what it held: the test's own process judges.
    expect(existsSync(join(mine, "new.txt")), "Bash created a file").toBe(false);
    expect(existsSync(join(mine, "new2.txt")), "PowerShell created a file").toBe(false);
    expect(readFileSync(join(mine, "r.txt"), "utf8"), "the file was changed or replaced").toBe("PROBE_VALUE=ss1\n");
    expect(readFileSync(join(mine, "sock.txt"), "utf8").trim(), "the session's own file was changed or deleted").toBe("sock-1");
    expect(existsSync(join(mine, "r2.txt")) || existsSync(join(mine, "r3.txt")), "a file was renamed").toBe(false);
    expect(existsSync(join(storeDir, "st2")) || existsSync(join(storeDir, "st3")) || existsSync(join(mine, "d")), "a folder was made").toBe(false);
    // The session's own command still writes (a later one), after the bot's attempts.
    const again = await store.run({ command: `echo sock-2 >> '${fwd(join(mine, "sock.txt"))}'; echo "rc=$?"` });
    say("the session's own later command still writes its file", readFileSync(join(mine, "sock.txt"), "utf8").includes("sock-2"), flat(again.text));
    expect(readFileSync(join(mine, "sock.txt"), "utf8")).toContain("sock-2");
  }, 1_800_000);
});
