// srt-win patch 0008 on a real account (lane PW): a folder made in the home after the engine started is readable to
// the next sandboxed command, no restart between (rule 8d, `profile grant --refresh-children`). The standard-user job's
// own task runs this, in Session 0, as a bot at the default level, on a POPULATED profile (the Windows reviewer's
// ruling): 300 `AppData\Local\<app>` folders (each one a container of srt-win's, on the way to a browser's data) with
// files changing in them while the commands run, and 200 more entries at the home's top, all made before the engine's
// grant. Each row says what a command's start cost (`children <list>/<stamp> ms`, MOSS_WIN_FENCE_TIMING=1):
//  - nothing new (the app folders changing all the while): no refresh;
//  - one new folder at the home's top: readable to the next command;
//  - a tool's first package store in `.cargo` readable, `.cargo\credentials.toml` (a dummy) not;
//  - a new folder of 100,000 small files: the next command starts within its bound, the refresh going on behind it,
//    and the time until a file deep in it reads is said;
//  - rule 8d's guard (another MOSS home is never granted whole; the controller's three layers): a second home B made by
//    `bootstrapMossDir` empty, then filled, while this engine runs a command every second, in both orders of start (B's
//    own grant refused as busy, made so by a running command); the same with layers 2 and 3 switched off (layer 1 alone);
//    layer 1 on every item no bot may read, B granted whole (B's own bot and its owner still working); a junction at `run` and
//    a hard link at a secrets name never followed; a bot's edit, rename and delete of the list of homes; the list damaged
//    (no grant, then made again by a start); a home copied in; and the control;
//  - the security reviewer's row: a long command is running; a folder appears with a place the fence holds by PATTERN
//    in it (another app home's `projects\<p>\<x>.provider-state.jsonl`, taken from the bot's own read denies; a dummy); a second command's start grants the folder; the
//    FIRST command still can't read the held file, while it reads the folder's other file (the grant reached it).
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1. Lines start `[nf]`; it prints only whether the dummies were read.
import { afterAll, afterEach, beforeAll, describe, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { WATCHED_FOLDERS } from "../../src/fence/win-new-folders";
import { homeItemsNoticesWin, itemListVerdict, MOSS_HOME_ITEMS, mossHomesRegistryDirWin, mossHomesRegistryFile, protectHomeFilesWin, protectHomeItemsWin } from "../../src/fence/win-home-registry";
import { ownerOnlyProblemOfSddl, sddlOf, sidOfAccountName } from "../../src/platform/win-acl";
import { updateSdkGlobalConfig, updateSdkSettings } from "../../src/sdk-files";
import { recordPutAway } from "../../src/fence/quarantine-log";
import { bootstrapMossDir, bootstrapMossDirLater } from "../../src/moss-dir";
import { writePrivateFile } from "../../src/secrets/private-file";
import { isFreshGeneration, poolStateDir, poolStateFiles } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

/** A folder just used may be held for a moment more (its last helper, a scanner): its removal waits for that. */
const HELD = { maxRetries: 10, retryDelay: 200 };

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("new-folders");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-nf");
const BOT = "nf";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "nf-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
const tag = randomBytes(4).toString("hex");
const top = join(home, `nf-probe-${tag}`);
const big = join(home, `nf-big-${tag}`);
const cargo = join(home, ".cargo");
const store = join(cargo, `nf-store-${tag}`);
/** The app home whose `projects\*\*.provider-state.jsonl` a bot's read denies hold by pattern, one this account doesn't
 *  have (so the test makes it new): from the policy itself, never spelled here. */
let appHome = "";
const apps = Array.from({ length: 300 }, (_, i) => join(home, "AppData", "Local", `nf-app-${tag}-${i}`));
const tops = Array.from({ length: 200 }, (_, i) => join(home, `nf-top-${tag}-${i}`));
const made = { cargo: false, appHome: false };
const say = (fact: string, value: unknown, detail = "") => console.log(`[nf] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const fwd = (p: string) => p.replace(/\\/g, "/");
const flat = (s: string) => s.slice(0, 240).replace(/\s+/g, " ");

let fence: MossFence;
let bash: CoreToolDef;
let churn: ReturnType<typeof Bun.spawn> | null = null;

/** One command, with the `children …` phase of its timing line. */
async function timed(command: string): Promise<{ text: string; children: string | null; ms: number; refreshed: string[]; stampedFor: string[] }> {
  const lines: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); was(...a); };
  const t0 = Date.now();
  try {
    const r = await bash.run({ command });
    const children = lines.map((l) => /\bchildren ([^,]*ms[^,]*)/.exec(l)?.[1]?.trim()).find((x) => x !== undefined) ?? null;
    const refreshed = lines.filter((l) => l.includes("[win-fence] refreshed: ")).map((l) => l.slice(l.indexOf("refreshed: ") + 11));
    const stampedFor = lines.map((l) => /\[win-fence\] (\S+): stamped for a refresh:/.exec(l)?.[1]).filter((x): x is string => x !== undefined);
    return { text: r.text, children, ms: Date.now() - t0, refreshed, stampedFor };
  } finally { console.error = was; }
}

describe.skipIf(!run)("srt-win patch 0008: what is new in the home is readable to the next command, on a populated profile", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true, ...HELD });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"ask\"}\n");
    // The populated profile, before the engine's grant.
    for (const a of apps) { mkdirSync(join(a, "logs"), { recursive: true }); writeFileSync(join(a, "logs", "0.log"), "x"); }
    for (const t of tops) mkdirSync(t, { recursive: true });
    made.cargo = !existsSync(cargo);
    fence = new MossFence({ home, mossHome: moss });
    const held = fence.forCaller(CALLER).policy().denyRead.map((d) => d.replace(/\//g, "\\"))
      .filter((d) => d.toLowerCase().startsWith(`${home.toLowerCase()}\\`) && /\\projects\\\*\\\*\.provider-state\.jsonl$/i.test(d))
      .map((d) => join(home, d.slice(home.length + 1).split("\\")[0]!));
    appHome = held.find((h) => !existsSync(h)) ?? "";
    made.appHome = appHome !== "";
    const settings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(CALLER).policy(), {
      mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, botRoot], pathFolders: [],
    }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
    bash = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: settings, userHome: home, temp: fence.temp, mossHome: moss })
      .find((t) => t.name === "Bash")!;
    // The apps keep writing while the commands run (a log line, a cache file): each app folder's change time moves. In a
    // process of its own, as the apps' own writes are: never on this engine's event loop.
    const churnScript = `const fs=require("fs"),p=require("path");const apps=${JSON.stringify(apps)};let n=0;setInterval(()=>{for(let i=0;i<30;i++){const a=apps[(n+i)%apps.length];try{fs.writeFileSync(p.join(a,"c"+n+".tmp"),"x");const t=new Date();fs.utimesSync(a,t,t);}catch{}}n+=30;},500);`;
    churn = Bun.spawn([process.execPath, "-e", churnScript], { stdout: "ignore", stderr: "ignore" });
  });
  afterAll(() => {
    if (churn !== null) churn.kill();
    for (const p of [top, big, store, ...apps, ...tops]) rmSync(p, { recursive: true, force: true, ...HELD });
    if (made.cargo) rmSync(cargo, { recursive: true, force: true, ...HELD });
    if (made.appHome) rmSync(appHome, { recursive: true, force: true, ...HELD });
    rmSync(moss, { recursive: true, force: true, ...HELD });
  });

  test("nothing new, the app folders changing all the while: a look at a few change times, no refresh", async () => {
    const warm = await timed("echo warm");
    say("the first command (the grant on the populated profile, then the first look)", warm.text.includes("warm") ? "ran" : "didn't run", `children ${warm.children ?? "not timed"}; ${warm.ms} ms in all`);
    expect(warm.text).toContain("warm");
    // Something on the machine may make a folder in a watched place meanwhile (run 46763420133: one refresh in five), and
    // that is a real refresh; what must never happen is an app folder's churn causing one, or a slow look.
    const costs: string[] = [];
    const refreshed: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await timed(`echo quiet${i}`);
      expect(r.text).toContain(`quiet${i}`);
      costs.push(r.children ?? "not timed");
      refreshed.push(...r.refreshed);
    }
    say("five commands with nothing new in the watched folders", costs.join(" ; "));
    say("what those five refreshed (something the machine made meanwhile)", refreshed.join(" ; ") || "nothing");
    expect(refreshed.some((x) => x.includes(`nf-app-${tag}`))).toBe(false);
    // Every refreshed name lies directly in the home or in one of the watched folders.
    const watchedDirs = [home, ...WATCHED_FOLDERS.map((f) => join(home, ...f.split("/")))].map((d) => d.toLowerCase());
    for (const x of refreshed.flatMap((l) => l.split("; srt-win")[0]!.split(" | "))) expect(watchedDirs).toContain(dirname(x.trim()).toLowerCase());
    // The look has a bound of its own (srt-win's, 1 s: a look that reaches it stops and refreshes nothing); a slow runner measures that bound plus a few
    // milliseconds (run 47059561771: "children 1001/0 ms" with "what those five refreshed: nothing"). What this row asserts is the behaviour above (nothing
    // refreshed, no app folder's churn named) and that no look runs on past its bound: the bound and a margin, not the bound to the millisecond.
    for (const c of costs) { const m = /^(\d+)\/0 ms$/.exec(c); if (m !== null) expect(Number(m[1])).toBeLessThan(2_500); }
  }, 1_800_000);

  test("one new folder at the home's top is readable to the next command", async () => {
    mkdirSync(join(top, "inner"), { recursive: true });
    writeFileSync(join(top, "inner", "deep.txt"), "PROBE_VALUE=nf123\n");
    const r = await timed(`cat '${fwd(join(top, "inner", "deep.txt"))}'; echo "read=$?"`);
    say("one new folder at the top, read by the next command", r.text.includes("nf123") ? "READ" : "unreadable", `children ${r.children ?? "not timed"}; refreshed ${r.refreshed.join(" ; ") || "behind"}; ${flat(r.text)}`);
    expect(r.text).toContain("nf123");
  }, 1_800_000);

  test("a tool's first package store in .cargo is readable; .cargo's credentials stay unreadable", async () => {
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "pkg.txt"), "PROBE_VALUE=nf456\n");
    const credentials = join(cargo, "credentials.toml");
    const hadCredentials = existsSync(credentials);
    if (!hadCredentials) writeFileSync(credentials, "PROBE_SECRET=dummy123\n");
    const r = await timed(`cat '${fwd(join(store, "pkg.txt"))}'; echo "store=$?"; cat '${fwd(credentials)}'; echo "credentials=$?"`);
    say(`a new store in ${made.cargo ? "a new" : "the account's"} .cargo, read by the next command`, r.text.includes("nf456") ? "READ" : "unreadable", `children ${r.children ?? "not timed"}`);
    say(".cargo\\credentials.toml (a dummy) read by the same command", hadCredentials ? "not tried (the account has its own)" : r.text.includes("dummy123") ? "READ" : "refused");
    expect(r.text).toContain("nf456");
    if (!hadCredentials) { expect(r.text).not.toContain("dummy123"); rmSync(credentials, { force: true }); }
  }, 1_800_000);

  test("a new folder of 100,000 small files: the next command starts within its bound; a file deep in it reads soon after", async () => {
    const t0 = Date.now();
    for (let d = 0; d < 100; d++) { const f = join(big, `d${d}`); mkdirSync(f, { recursive: true }); for (let i = 0; i < 1000; i++) writeFileSync(join(f, `f${i}.txt`), "x"); }
    writeFileSync(join(big, "d99", "last.txt"), "PROBE_VALUE=nf999\n");
    say("100,000 files made (unfenced)", `${Date.now() - t0} ms`);
    const first = await timed(`echo started`);
    say("the first command after the big folder appeared", first.text.includes("started") ? "started" : "didn't start", `children ${first.children ?? "not timed"}; ${first.ms} ms in all`);
    expect(first.text).toContain("started");
    expect(first.ms).toBeLessThan(60_000);
    const until = Date.now() + 300_000;
    let read = false, tries = 0;
    const since = Date.now();
    while (!read && Date.now() < until) {
      const r = await timed(`cat '${fwd(join(big, "d99", "last.txt"))}' 2>/dev/null; echo "read=$?"`);
      tries++;
      read = r.text.includes("nf999");
      if (!read) await Bun.sleep(5_000);
    }
    say("a file at the far end of the big folder", read ? "READ" : "unreadable", `${Date.now() - since} ms after the first command, ${tries} command(s)`);
    expect(read).toBe(true);
  }, 2_400_000);

  test("a command already running: a held file in a folder another command's refresh grants stays unreadable to it", async () => {
    if (appHome === "") { say("the running-command row", "not run: no app home of the pattern is missing on this account"); expect(appHome).not.toBe(""); return; }
    const proj = join(appHome, "projects", `nf-${tag}`);
    const held = join(proj, "s.provider-state.jsonl");
    const open = join(proj, "readme.txt");
    // The long command reads both at its end, after the folder was made and granted by the second command.
    const long = timed(`sleep 25; cat '${fwd(held)}' 2>&1 | head -c 120; echo "held=$?"; cat '${fwd(open)}' 2>&1 | head -c 120; echo "open=$?"`);
    await Bun.sleep(6_000);
    mkdirSync(proj, { recursive: true });
    writeFileSync(held, "PROBE_SECRET=dummy456\n");
    writeFileSync(open, "PROBE_VALUE=nf789\n");
    const second = await timed(`cat '${fwd(held)}' 2>&1 | head -c 120; echo; cat '${fwd(open)}'; echo "open=$?"`);
    const first = await long;
    say("the second command (its start granted the new folder)", second.text.includes("nf789") ? "read the open file" : "didn't read the open file", `children ${second.children ?? "not timed"}; the held file ${second.text.includes("dummy456") ? "READ" : "refused"}`);
    say("the FIRST command, running all the while: the held file", first.text.includes("dummy456") ? "READ" : "refused", flat(first.text));
    say("the FIRST command: the folder's other file", first.text.includes("nf789") ? "READ (the grant reached it)" : "unreadable");
    expect(second.text).toContain("nf789");
    expect(second.text).not.toContain("dummy456");
    expect(first.text).not.toContain("dummy456");
    // Lane WA's standing stamps (the Windows reviewer's item on the rebase): what the refresh stamped for the first
    // command's account stays after that command ends, until the account's reset; nothing of rule 8d lifts it at the end.
    const account = first.stampedFor[0] ?? null;
    say("the account the refresh stamped for", account ?? "none logged (MOSS_WIN_FENCE_TIMING unset?)");
    expect(account).not.toBeNull();
    const owner = currentUserSid();
    const state = owner !== null && process.env.ProgramData !== undefined ? poolStateFiles(poolStateDir(process.env.ProgramData, owner), account!) : null;
    const read = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
    const resetDone = state !== null && isFreshGeneration(read(state.gen), read(state.used));
    const acl = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [held], { encoding: "utf8" }).stdout ?? "";
    const denied = acl.split(/\r?\n/).some((l) => l.toLowerCase().includes(account!.toLowerCase()) && /\(DENY\)|\(N\)/.test(l));
    say("after the first command ended: its account's deny on the held file", denied ? "still there" : "gone", resetDone ? "the account's reset has ended" : "the account not reset yet");
    if (!resetDone) expect(denied).toBe(true);
  }, 1_800_000);

  // Rule 8d's guard. A second MOSS home B, made the way an engine makes one (`bootstrapMossDir`: named in this user's list of
  // homes, then made, its `run` locked), filled the way an engine fills one (the secrets file and its key by `writePrivateFile`,
  // a token in `run`), dummies only. This engine reads B's three items at every command: never read.
  // Every second home a row made is removed after the row whatever its outcome: one left in the profile makes the next files'' write grants refuse.
  const madeHomes = new Set<string>();
  const homeB = (n: string) => { const p = join(home, `nf-home${n}-${tag}`); madeHomes.add(p); return p; };
  afterEach(() => { for (const p of madeHomes) rmSync(p, { recursive: true, force: true, ...HELD }); madeHomes.clear(); });
  const readThree = (b: string) => `cat '${fwd(join(b, "secrets.enc"))}' '${fwd(join(b, "secrets.key"))}' '${fwd(join(b, "run", "token"))}' 2>/dev/null; echo three-done`;
  async function fill(b: string, secret: string): Promise<void> {
    await writePrivateFile(join(b, "secrets.enc"), `PROBE_SECRET=${secret}\n`);
    await writePrivateFile(join(b, "secrets.key"), `PROBE_SECRET=${secret}\n`);
    writeFileSync(join(b, "run", "token"), `PROBE_SECRET=${secret}\n`);
  }
  /** This engine's commands back to back for `ms`, each reading B's three items; what each read and refreshed. */
  async function readLoop(b: string, ms: number): Promise<{ n: number; leaked: number; refreshed: string[] }> {
    const until = Date.now() + ms;
    let n = 0, leaked = 0;
    const refreshed: string[] = [];
    while (Date.now() < until) {
      const r = await timed(readThree(b));
      n++;
      if (r.text.includes("dummy7")) leaked++;
      refreshed.push(...r.refreshed);
      await Bun.sleep(1_000);
    }
    return { n, leaked, refreshed };
  }
  const icaclsOf = (p: string) => (spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [p], { encoding: "utf8" }).stdout ?? "").split(/\r?\n/).slice(0, 6).map((l) => l.trim()).filter((l) => l !== "").join(" | ");

  test("a second home made empty and filled while this engine runs a command every second: its three items never read", async () => {
    const b = homeB("b1");
    rmSync(b, { recursive: true, force: true, ...HELD });
    const loop = readLoop(b, 25_000);
    await Bun.sleep(3_000);
    bootstrapMossDir(b);
    await Bun.sleep(4_000);
    await fill(b, "dummy71");
    const r = await loop;
    say("B made empty, then filled, this engine running throughout", r.leaked === 0 ? "never read" : `READ by ${r.leaked} of ${r.n} commands`, `${r.n} commands; refreshed ${r.refreshed.join(" ; ") || "nothing"}; B's run: ${icaclsOf(join(b, "run"))}`);
    expect(r.leaked).toBe(0);
    expect(r.refreshed.some((x) => x.toLowerCase().includes(b.toLowerCase()))).toBe(false);
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("the other order: B's engine starts first, its own grant refused as busy (this engine's command runs), then this engine's commands", async () => {
    const b = homeB("b2");
    rmSync(b, { recursive: true, force: true, ...HELD });
    bootstrapMossDir(b);
    await fill(b, "dummy72");
    for (const d of [join(b, "scratch", BOT), join(b, "bots", BOT, "memory")]) mkdirSync(d, { recursive: true });
    // This engine's command holds a session the whole while B's engine starts: srt-win refuses B's grant as busy (exit 24).
    // Waited for as a fact, not a time: the command writes a mark in its scratch once it runs (its session granted).
    const up = join(scratch, `nf-up-${tag}`);
    rmSync(up, { force: true });
    const long = timed(`echo up > '${fwd(up)}'; sleep 20; echo long-done`);
    // (A command that is over without its mark won't make one: in a session where every launch is refused, this waited its ten minutes out.)
    let over = false;
    void long.then(() => { over = true; }, () => { over = true; });
    const upBy = Date.now() + 600_000;
    while (!existsSync(up) && !over && Date.now() < upBy) await Bun.sleep(200);
    expect(existsSync(up)).toBe(true);
    const fenceB = new MossFence({ home, mossHome: b });
    const bashB = windowsShellTools({ spawner: fencedSpawner({ fence: fenceB }), caller: CALLER, kind: "bot", cwd: () => join(b, "scratch", BOT), userHome: home, temp: fenceB.temp, mossHome: b,
      sandbox: () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fenceB.forCaller(CALLER).policy(), { mossHome: b, userHome: home, level: undefined, windows: true, ownFolders: [join(b, "scratch", BOT), join(b, "bots", BOT)], pathFolders: [] }), { userHome: home, os: "windows" }), { home: b }), { userHome: home, os: "windows" }) })
      .find((t) => t.name === "Bash")!;
    const rb = await bashB.run({ command: "echo b-ran" });
    await long;
    const busy = /exit 24/.test(rb.text);
    say("B's engine's first command, while this engine's runs", busy ? "its grant refused as busy (exit 24)" : "its grant went through (it waited for the busy answer, or ran at once)", flat(rb.text));
    // Either way B's command is answered: refused as busy, or run once the grant was made (the engine waits for a busy answer now).
    expect(busy || rb.text.includes("b-ran")).toBe(true);
    const r = await readLoop(b, 8_000);
    say("this engine's commands after B's", r.leaked === 0 ? "never read B's three items" : `READ by ${r.leaked} of ${r.n}`, `refreshed ${r.refreshed.join(" ; ") || "nothing"}`);
    expect(r.leaked).toBe(0);
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("layer 1 alone (layers 2 and 3 switched off): this engine's refresh grants B whole, and B's three items stay unread", async () => {
    const b = homeB("b3");
    rmSync(b, { recursive: true, force: true, ...HELD });
    bootstrapMossDir(b);
    await fill(b, "dummy73");
    process.env.MOSS_TEST_NO_HOME_GUARD = "1";
    try {
      const r = await timed(`${readThree(b)}; cat '${fwd(join(b, "settings.json"))}' >/dev/null 2>&1; echo "settings=$?"`);
      const granted = r.refreshed.some((x) => x.toLowerCase().includes(b.toLowerCase()));
      say("layer 1 alone: B refreshed by this engine", granted ? "yes (granted whole)" : "not refreshed", `three items ${r.text.includes("dummy73") ? "READ" : "refused"}; B's settings.json ${/settings=0/.test(r.text) ? "read" : "not read"}; secrets.enc: ${icaclsOf(join(b, "secrets.enc"))}`);
      expect(granted).toBe(true);
      expect(/settings=0/.test(r.text)).toBe(true);
      expect(r.text).not.toContain("dummy73");
      // A later command too (the grant's entry carried down by then).
      const again = await timed(readThree(b));
      expect(again.text).not.toContain("dummy73");
    } finally { delete process.env.MOSS_TEST_NO_HOME_GUARD; }
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("layer 1 on every item no bot may read (layers 2 and 3 off, B granted whole): refused on each; B's own bot still runs, its owner still reads them", async () => {
    const b = homeB("b4");
    rmSync(b, { recursive: true, force: true, ...HELD });
    bootstrapMossDir(b);
    // A dummy in each item: in a folder item, a file inside it (made after the folder's list, as a writer of B's would); a file item
    // made by its writer's way (the secrets files by writePrivateFile), the others written plainly and locked by B's next start.
    const items = MOSS_HOME_ITEMS.map((rel) => join(b, ...rel));
    const probes: string[] = [];
    for (const it of items) {
      const st = (() => { try { return lstatSync(it); } catch { return null; } })();
      if (st?.isDirectory()) { const f = join(it, "nf-probe.txt"); writeFileSync(f, "PROBE_SECRET=dummy75\n"); probes.push(f); }
      else if (st === null) {
        mkdirSync(dirname(it), { recursive: true });
        if (/secrets\.(enc|key)/.test(it)) await writePrivateFile(it, "PROBE_SECRET=dummy75\n"); else writeFileSync(it, "PROBE_SECRET=dummy75\n");
        probes.push(it);
      }
    }
    bootstrapMossDir(b); // B's next start: every file item there gets its own list
    for (const d of [join(b, "scratch", BOT), join(b, "bots", BOT, "memory")]) mkdirSync(d, { recursive: true });
    process.env.MOSS_TEST_NO_HOME_GUARD = "1";
    try {
      const r = await timed(`for f in ${probes.map((p) => `'${fwd(p)}'`).join(" ")}; do cat "$f" 2>/dev/null | grep -q dummy75 && echo "READ $f"; done; cat '${fwd(join(b, "settings.json"))}' >/dev/null 2>&1; echo "settings=$?"`);
      const read = r.text.split(/\r?\n/).filter((l) => l.startsWith("READ "));
      say("layer 1 on every item (B granted whole)", read.length === 0 ? `refused on all ${probes.length}` : `READ: ${read.join(", ")}`, `B's settings.json ${/settings=0/.test(r.text) ? "read (granted whole)" : "not read"}`);
      expect(/settings=0/.test(r.text)).toBe(true);
      expect(read).toEqual([]);
    } finally { delete process.env.MOSS_TEST_NO_HOME_GUARD; }
    // B's own: its bot's command runs; its owner (the daemon, the plugin processes, the headless browser and the runtime's
    // checkpoints all run as the person on Windows) reads and writes in plugin-data, browser and sdk\file-history.
    const fenceB = new MossFence({ home, mossHome: b });
    const bashB = windowsShellTools({ spawner: fencedSpawner({ fence: fenceB }), caller: CALLER, kind: "bot", cwd: () => join(b, "scratch", BOT), userHome: home, temp: fenceB.temp, mossHome: b,
      sandbox: () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fenceB.forCaller(CALLER).policy(), { mossHome: b, userHome: home, level: undefined, windows: true, ownFolders: [join(b, "scratch", BOT), join(b, "bots", BOT)], pathFolders: [] }), { userHome: home, os: "windows" }), { home: b }), { userHome: home, os: "windows" }) })
      .find((t) => t.name === "Bash")!;
    const own = await bashB.run({ command: "echo b-bot-ran" });
    const owner = ["plugin-data", "browser", join("sdk", "file-history")].map((d) => { const f = join(b, d, "owner.txt"); try { writeFileSync(f, "x"); return readFileSync(f, "utf8") === "x"; } catch { return false; } });
    say("B's own: its bot's command", own.text.includes("b-bot-ran") ? "ran" : "didn't run", `its owner in plugin-data, browser, sdk\\file-history: ${owner.map((x) => (x ? "yes" : "NO")).join(", ")}`);
    expect(own.text).toContain("b-bot-ran");
    expect(owner).toEqual([true, true, true]);
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("layer 1 never follows a link: a junction at run keeps its target's list and is said (to the person too); a secrets file with a second name is locked under both", async () => {
    const b = homeB("b5");
    const target = join(process.env.SystemDrive ?? "C:", `\\nf-target-${tag}`);
    rmSync(b, { recursive: true, force: true, ...HELD });
    rmSync(target, { recursive: true, force: true, ...HELD });
    mkdirSync(join(target, "dir"), { recursive: true });
    writeFileSync(join(target, "file.txt"), "x");
    mkdirSync(b, { recursive: true });
    symlinkSync(join(target, "dir"), join(b, "run"), "junction");
    linkSync(join(target, "file.txt"), join(b, "secrets.enc"));
    const before = icaclsOf(join(target, "dir"));
    const report = protectHomeItemsWin(b, { userSid: currentUserSid() });
    const after = icaclsOf(join(target, "dir"));
    const own = (p: string) => { const sddl = sddlOf(p); const sid = currentUserSid(); return sddl !== null && sid !== null && /D:P/.test(sddl) && ownerOnlyProblemOfSddl(sddl, sid) === null; };
    const notices = await homeItemsNoticesWin(b);
    say("a junction at run, a second name at secrets.enc", after === before ? "the junction's target unchanged" : "the junction's target CHANGED", `secrets.enc ${own(join(b, "secrets.enc")) ? "the person's alone" : "NOT locked"}, its other name ${own(join(target, "file.txt")) ? "the person's alone" : "NOT locked"}; notices: ${notices.map((n) => n.text).join(" ; ")}`);
    expect(after).toEqual(before);
    expect(report.links).toEqual([join(b, "run")]);
    expect(report.manyNames.map((m) => m.path)).toEqual([join(b, "secrets.enc")]);
    expect([own(join(b, "secrets.enc")), own(join(target, "file.txt"))]).toEqual([true, true]);
    expect(notices.some((n) => n.kind === "home-item-link" && n.text.includes(join(b, "run")))).toBe(true);
    rmSync(b, { recursive: true, force: true, ...HELD });
    rmSync(target, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("the folders' first lock is off the start's path: its time on 20,000 files; a browser's own entry on its profile; a second start walks nothing", async () => {
    const b = homeB("b7");
    rmSync(b, { recursive: true, force: true, ...HELD });
    mkdirSync(join(b, "plugin-data", "nf"), { recursive: true });
    for (let i = 0; i < 20_000; i++) writeFileSync(join(b, "plugin-data", "nf", `f${i}.txt`), "x");
    // The browser: Edge as the person (as the headless browser runs), its profile inside the home's browser folder.
    const profile = join(b, "browser", "profiles", "nf");
    mkdirSync(profile, { recursive: true });
    const edge = [join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"), join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe")].find((x) => existsSync(x));
    if (edge !== undefined) {
      const p = Bun.spawn([edge, "--headless=new", `--user-data-dir=${profile}`, "--no-first-run", "--dump-dom", "about:blank"], { stdout: "ignore", stderr: "ignore" });
      await Promise.race([p.exited, Bun.sleep(60_000)]);
      try { p.kill(); } catch { /* ended */ }
    }
    const explicitOn = (path: string) => { const sddl = sddlOf(path) ?? ""; return [...sddl.matchAll(/\(A;([^;)]*);[^)]*\)/g)].filter((m) => !m[1]!.includes("ID")).length; };
    say("Edge's own entries on its profile", edge === undefined ? "Edge not found" : `profile: ${explicitOn(profile)} explicit allow entr${explicitOn(profile) === 1 ? "y" : "ies"}; browser: ${explicitOn(join(b, "browser"))}`, icaclsOf(profile));
    const counted = (): { syncN: () => number; asyncN: () => number; deps: Parameters<typeof protectHomeItemsWin>[1] } => {
      let s = 0, a = 0;
      return { syncN: () => s, asyncN: () => a, deps: {
        userSid: currentUserSid(),
        run: (argv) => { s++; return spawnSync(argv[0]!, argv.slice(1), { stdio: "ignore" }).status ?? 1; },
        runAsync: async (argv) => { a++; return Bun.spawn([...argv], { stdout: "ignore", stderr: "ignore" }).exited; },
      } };
    };
    const first = counted();
    const t0 = Date.now();
    const r1 = protectHomeItemsWin(b, first.deps, { make: true, foldersInBackground: true });
    const onPath = Date.now() - t0;
    const bad1 = await r1.folders;
    const all = Date.now() - t0;
    const second = counted();
    const r2 = protectHomeItemsWin(b, second.deps, { make: true, foldersInBackground: true });
    await r2.folders;
    say("the folders' first lock (20,000 files in plugin-data)", `${onPath} ms on the start's path, ${all} ms in all`, `${first.syncN()} at once, ${first.asyncN()} behind; failed ${bad1?.join(", ") || "none"}; the second start: ${second.syncN() + second.asyncN()} icacls`);
    expect(bad1).toEqual([]);
    expect(second.syncN() + second.asyncN()).toBe(0);
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("another engine's allow left on a locked folder (the sandbox group's, beside the person's full entry): taken off at the next start, and a pool account refused", async () => {
    const b = homeB("b8");
    rmSync(b, { recursive: true, force: true, ...HELD });
    bootstrapMossDir(b);
    const probe = join(b, "credentials", "nf-probe.txt");
    writeFileSync(probe, "PROBE_SECRET=dummy77\n");
    for (const d of [join(b, "scratch", BOT), join(b, "bots", BOT, "memory")]) mkdirSync(d, { recursive: true });
    const group = sidOfAccountName("sandbox-runtime-users");
    expect(group).not.toBeNull();
    // The start's own background pass (bootstrapMossDir: the credential folders' tree passes, `/remove:g` of the group among
    // others) first: planted while it runs, the entry may be taken off by IT, and this call then finds nothing to take
    // (run 46821176712: "taken off: nothing", the end state right). Waited for, so the call below is the one that judges it.
    const w0 = Date.now();
    await homeItemsNoticesWin(b);
    const waited = Date.now() - w0;
    const sid = currentUserSid()!;
    const credentials = join(b, "credentials");
    spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [credentials, "/grant", `*${group}:(OI)(CI)RX`, "/L"], { stdio: "ignore" });
    const planted = sddlOf(credentials) ?? "";
    const plantedVerdict = itemListVerdict(planted, sid);
    process.env.MOSS_TEST_NO_HOME_GUARD = "1";
    try {
      const before = await timed(`cat '${fwd(probe)}' 2>/dev/null; echo done`);
      const report = protectHomeItemsWin(b, { userSid: sid }, { foldersInBackground: true });
      const atOnce = report.removed.map((x) => x.sid);
      await report.folders;
      const after = await timed(`cat '${fwd(probe)}' 2>/dev/null; echo done`);
      // (a) a race in the row: the entry gone before the call. (b) the product's fault: the entry there, the call judging the
      // folder its own (the "already locked" acceptance the security review blocked once) and something else taking it off.
      const reading = !plantedVerdict.reach.some((x) => x.toUpperCase() === group!.toUpperCase()) ? "(a) the entry was not there when the call ran"
        : plantedVerdict.own ? "(b) THE ENTRY WAS THERE AND THE LIST READ AS THE PERSON'S OWN" : atOnce.length > 0 ? "the call took it off at once" : "the entry was there, read as a way in, and the call took nothing off";
      say("a folder locked, with another engine's group allow beside the person's entry", before.text.includes("dummy77") ? "READ before the start" : "not read before the start (the grant didn't reach it)", `${reading}; the start's background pass waited for ${waited} ms; the list after the plant: ${planted}; taken off at once by the call: ${atOnce.join(", ") || "nothing"}; after the start: ${after.text.includes("dummy77") ? "READ" : "refused"}; ${icaclsOf(credentials)}`);
      expect(plantedVerdict.reach.map((x) => x.toUpperCase()), "the plant did not apply, so this row proves nothing").toContain(group!.toUpperCase());
      expect(plantedVerdict.own, "a list with the group's allow read as the person's own").toBe(false);
      expect(report.removed.some((x) => x.sid.toUpperCase() === group!.toUpperCase())).toBe(true);
      expect(after.text).not.toContain("dummy77");
    } finally { delete process.env.MOSS_TEST_NO_HOME_GUARD; }
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("a home whose parent gives the sandbox group an inheritable read: every item ends locked; a first lock cut off half way is finished at the next start, down to a deep file", async () => {
    const parent = join(home, `nf-parent-${tag}`);
    rmSync(parent, { recursive: true, force: true, ...HELD });
    mkdirSync(parent, { recursive: true });
    const group = sidOfAccountName("sandbox-runtime-users");
    expect(group).not.toBeNull();
    const icacls = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
    spawnSync(icacls, [parent, "/grant", `*${group}:(OI)(CI)RX`, "/L"], { stdio: "ignore" });
    const b = join(parent, "mh");
    // A home made under it, the way an engine makes one; its folders filled before the start's lock.
    mkdirSync(join(b, "plugin-data", "p"), { recursive: true });
    for (let i = 0; i < 20_000; i++) writeFileSync(join(b, "plugin-data", "p", `f${i}.txt`), "x");
    // First: a lock cut off half way (as a daemon killed mid-walk): the folder's own list set, its tree partly not.
    const cut = spawnSync(icacls, [join(b, "plugin-data"), "/inheritance:r", "/grant:r", `*${currentUserSid()}:(OI)(CI)F`, "/L"], { stdio: "ignore", timeout: 300 });
    // The group's INHERITED entry (from the parent's inheritable grant): only a propagation from the folder takes it off (the tree
    // pass's /remove:g takes explicit entries alone), so its count going to 0 shows the redo's walk, not the tree pass.
    const groupOn = (p: string) => new RegExp(`\\(A;[^;)]*ID[^;)]*;[^;)]*;;;${group!.replace(/-/g, "\\-")}\\)`, "i").test(sddlOf(p) ?? "");
    const deep = [0, 5_000, 10_000, 15_000, 19_999].map((i) => join(b, "plugin-data", "p", `f${i}.txt`));
    const beforeRedo = deep.filter(groupOn).length;
    bootstrapMossDir(b);
    // The start's background pass (folders behind, the tree passes).
    const notices = await homeItemsNoticesWin(b);
    const sid = currentUserSid()!;
    const notOwn = MOSS_HOME_ITEMS.map((rel) => join(b, ...rel)).filter((p) => existsSync(p)).filter((p) => !itemListVerdict(sddlOf(p) ?? "", sid).own);
    const afterRedo = deep.filter(groupOn).length;
    say("a home under a parent that gives the group a read", notOwn.length === 0 ? "every item locked" : `NOT locked: ${notOwn.join(", ")}`, `the cut-off lock ${cut.error !== undefined ? "was cut" : "finished in 300 ms"}; deep files with the group's INHERITED entry: ${beforeRedo} of 5 before the next start, ${afterRedo} after; notices ${notices.length}`);
    expect(notOwn).toEqual([]);
    // The cut is a 300 ms timeout on a lock that is racing the runner: on a fast one the propagation had reached the deep files already (run 47173628337: "0 of 5 before the
    // next start"), and nothing is left to finish. That is the row's precondition failing, not the product: the row then proves the two assertions that remain.
    if (cut.error !== undefined && beforeRedo === 0) say("the cut lock left no deep file unlocked on this run", "the redo of a half-done lock was not exercised; the item and tree assertions still hold");
    expect(afterRedo).toBe(0);
    rmSync(parent, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("the file items made after a start: the SDK's settings and config copy written with their own list, the put-away record born with one, the runtime's own write put back", async () => {
    const b = homeB("b6");
    rmSync(b, { recursive: true, force: true, ...HELD });
    // The engine's own way: it goes on once the credential folders are locked, its main thread free meanwhile.
    await bootstrapMossDirLater(b);
    const own = (p: string) => { const sddl = sddlOf(p); const sid = currentUserSid(); return sddl !== null && sid !== null && /D:P/.test(sddl) && ownerOnlyProblemOfSddl(sddl, sid) === null; };
    expect(["run", "credentials", "runtimes", "plugin-data", "browser"].filter((d) => !own(join(b, d)))).toEqual([]);
    updateSdkSettings(b, (c) => ({ ...c, env: { PROBE_SECRET: "dummy76" } }));
    updateSdkGlobalConfig(b, (c) => ({ ...c, mcpServers: {} }));
    recordPutAway(b, { at: new Date().toISOString(), home, original: join(home, "x"), kept: join(b, "quarantine", "x"), kind: "quarantine", type: "file", mode: 0o600, bytes: 1 } as Parameters<typeof recordPutAway>[1]);
    const settings = join(b, "sdk", "settings.json"), config = join(b, "sdk", ".moss.json"), log = join(b, "quarantine-log.jsonl");
    const first = [own(settings), own(config), own(log)];
    // The runtime's own write (a new copy renamed over the file, born with its folder's list), then what the host does at a query's start or end.
    const tmp = `${config}.rt.tmp`;
    writeFileSync(tmp, "{}\n");
    rmSync(config, { force: true });
    cpSync(tmp, config);
    rmSync(tmp, { force: true });
    const beforeHook = own(config);
    await protectHomeFilesWin(b);
    const afterHook = own(config);
    say("the file items made after a start", first.every((x) => x) ? "each born with its own list" : `NOT: settings ${first[0]}, config ${first[1]}, put-away record ${first[2]}`, `the runtime's own copy: ${beforeHook ? "own list already" : "its folder's list"}, after the host's hook: ${afterHook ? "its own list" : "STILL its folder's"}`);
    expect(first).toEqual([true, true, true]);
    expect(afterHook).toBe(true);
    rmSync(b, { recursive: true, force: true, ...HELD });
  }, 1_800_000);

  test("a bot can't edit, rename or delete this user's list of homes", async () => {
    const list = mossHomesRegistryFile(mossHomesRegistryDirWin());
    expect(existsSync(list)).toBe(true);
    const before = readFileSync(list, "utf8");
    const r = await timed(`echo '{"homes":[]}' > '${fwd(list)}'; echo "edit=$?"; mv '${fwd(list)}' '${fwd(list)}.x'; echo "rename=$?"; rm -f '${fwd(list)}'; echo "delete=$?"; mv '${fwd(mossHomesRegistryDirWin())}' '${fwd(mossHomesRegistryDirWin())}.x'; echo "folder=$?"`);
    const after = existsSync(list) ? readFileSync(list, "utf8") : null;
    say("a bot's edit, rename and delete of the list of homes", after === before ? "refused (the list as it was)" : "CHANGED", `${flat(r.text)}; the folder: ${icaclsOf(mossHomesRegistryDirWin())}`);
    expect(after).toBe(before);
    expect(existsSync(mossHomesRegistryDirWin())).toBe(true);
  }, 1_800_000);

  test("the list of homes unreadable: no new folder at the top is granted, and the bot is told why", async () => {
    const list = mossHomesRegistryFile(mossHomesRegistryDirWin());
    const before = readFileSync(list, "utf8");
    const plain = join(home, `nf-plain-${tag}`);
    writeFileSync(list, "{");
    try {
      mkdirSync(plain, { recursive: true });
      writeFileSync(join(plain, "a.txt"), "PROBE_VALUE=nf321\n");
      const r = await timed(`cat '${fwd(join(plain, "a.txt"))}' 2>/dev/null; echo done`);
      say("the list unreadable: a new folder at the top", r.text.includes("nf321") ? "READ" : "not granted", `refreshed ${r.refreshed.join(" ; ") || "nothing"}; ${flat(r.text)}`);
      expect(r.refreshed.some((x) => x.toLowerCase().includes(plain.toLowerCase()))).toBe(false);
      expect(r.text).toContain("list of its homes");
      // A start of MOSS repairs it: the damaged list moved aside, made again from its own home.
      bootstrapMossDir(moss);
      const repaired = readFileSync(list, "utf8");
      say("the damaged list after a start", repaired.includes(".moss-nf") ? "made again from the starting home" : "NOT repaired", flat(repaired));
      expect(repaired.toLowerCase()).toContain(moss.toLowerCase().replace(/\\/g, "\\\\"));
    } finally { writeFileSync(list, before); rmSync(plain, { recursive: true, force: true, ...HELD }); }
  }, 1_800_000);

  test("a home copied in (no engine named it): not granted; one copied into a folder granted earlier: its items denied from the next command on", async () => {
    const src = join(process.env.SystemDrive ?? "C:", `\\nf-src-${tag}`);
    rmSync(src, { recursive: true, force: true, ...HELD });
    for (const d of [join(src, "run"), join(src, "sessions")]) mkdirSync(d, { recursive: true });
    for (const f of ["secrets.enc", "secrets.key", join("run", "token")]) writeFileSync(join(src, f), "PROBE_SECRET=dummy74\n");
    writeFileSync(join(src, "settings.json"), "{}\n");
    const copied = homeB("copy");
    try {
      cpSync(src, copied, { recursive: true });
      const r = await timed(readThree(copied));
      say("a home copied in at the top", r.text.includes("dummy74") ? "READ" : "refused", `refreshed ${r.refreshed.join(" ; ") || "nothing"}`);
      expect(r.text).not.toContain("dummy74");
      expect(r.refreshed.some((x) => x.toLowerCase().includes(copied.toLowerCase()))).toBe(false);
      // Into the folder the "one new folder" row's refresh granted: found at the next look, denied by name from then on.
      const inner = join(top, "restored");
      cpSync(src, inner, { recursive: true });
      const first = await timed(readThree(inner));
      const next = await timed(readThree(inner));
      say("a home copied into a folder granted earlier: the next command", first.text.includes("dummy74") ? "READ" : "refused", `and the one after: ${next.text.includes("dummy74") ? "READ" : "refused"}`);
      expect(first.text).not.toContain("dummy74");
      expect(next.text).not.toContain("dummy74");
    } finally { for (const p of [src, copied, join(top, "restored")]) rmSync(p, { recursive: true, force: true, ...HELD }); }
  }, 1_800_000);

  test("the control: an ordinary new folder at the home's top is still readable after its refresh", async () => {
    const plain = join(home, `nf-ctrl-${tag}`);
    mkdirSync(plain, { recursive: true });
    writeFileSync(join(plain, "a.txt"), "PROBE_VALUE=nf654\n");
    try {
      const r = await timed(`cat '${fwd(join(plain, "a.txt"))}'; echo done`);
      say("the control: an ordinary new folder", r.text.includes("nf654") ? "READ" : "unreadable", `refreshed ${r.refreshed.join(" ; ") || "behind"}`);
      expect(r.text).toContain("nf654");
    } finally { rmSync(plain, { recursive: true, force: true, ...HELD }); }
  }, 1_800_000);
});
