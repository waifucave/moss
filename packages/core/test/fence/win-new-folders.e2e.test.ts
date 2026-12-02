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
//  - the security reviewer's row: a long command is running; a folder appears with a place the fence holds by PATTERN
//    in it (another app home's `projects\<p>\<x>.provider-state.jsonl`, taken from the bot's own read denies; a dummy); a second command's start grants the folder; the
//    FIRST command still can't read the held file, while it reads the folder's other file (the grant reached it).
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1. Lines start `[nf]`; it prints only whether the dummies were read.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { WATCHED_FOLDERS } from "../../src/fence/win-new-folders";
import { isFreshGeneration, poolStateDir, poolStateFiles } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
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
    rmSync(moss, { recursive: true, force: true });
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
    for (const p of [top, big, store, ...apps, ...tops]) rmSync(p, { recursive: true, force: true });
    if (made.cargo) rmSync(cargo, { recursive: true, force: true });
    if (made.appHome) rmSync(appHome, { recursive: true, force: true });
    rmSync(moss, { recursive: true, force: true });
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
    for (const c of costs) { const m = /^(\d+)\/0 ms$/.exec(c); if (m !== null) expect(Number(m[1])).toBeLessThan(1_000); }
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
});
