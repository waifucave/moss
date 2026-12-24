// A bot's Bash at the FULLY AUTOMATIC level on Windows, for real (lane PW, the controller's release-blocker check): the
// first fenced command ever at that level on a runner was refused ("srt-win acl grant exited 1": a write grant on
// `~\.cargo` would be inherited by the excluded `~\.cargo\credentials` beneath it). These rows print the facts: the
// plan's write roots and the result of `echo ok` with the home as it is, then with each of the folders that can hold a
// credential name present (empty) in turn.
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job (scripts/ci/windows-fence/standard-user.ps1,
// the test user's own task: a brand-new account). Lines start `[auto]` (never `[e2e]`: the interactive pass counts
// `[e2e] … -> ok` lines as commands that ran). It writes a throwaway MOSS home in that user's profile (`.moss-auto`)
// and empty folders it removes after; it prints no file's content.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings, ordinaryTopFolders } from "../../src/fence/sandbox-settings";
import { botFileFence, botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { fileToolFenceRefusal } from "../../src/runtime-sdk/turn-loop/file-fence";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { parsePersistentRoots, planFromSettings, windowsDeps, windowsGrantsSettled, windowsRoots, windowsRootsHere } from "../../src/fence/win-fenced";
import { personPathFolders, readPersonEnv, toolHomeFolders } from "../../src/fence/win-tool-env";
import { WIN_ROOTS_MAX } from "../../src/fence/win-credential-roots";
import { USER_STATUS_ARGS } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("automatic-level");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-auto");
const BOT = "auto";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "auto-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
/** The home's folders that can hold a credential name (`CREDENTIAL_FILES`), each tried present and empty. */
const HOLDERS = [".cargo", ".docker", ".config", ".bun", ".local", ".gem", ".pip", ".terraform.d"];
const say = (fact: string, value: unknown, detail = "") => console.log(`[auto] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);

let fence: MossFence;
/** The home's dot-entries before this file touched it (the facts row prints them). */
let dotsAtStart: string[] = [];
/** The dummy credentials file, made before the spawner's profile grant so the grant excludes it (one made after it
 *  costs every later command a per-exec read deny: run 46580034983's ten commands took 150 s). */
const cred = join(home, ".cargo", "credentials");
let madeCred = false, madeCargo = false;
let bash: CoreToolDef;
const settings = () => {
  const s = botSandboxSettings(fence.forCaller(CALLER).policy(), { mossHome: moss, userHome: home, level: "automatic", windows: true, ownFolders: [scratch, botRoot], pathFolders: [] });
  return botSandbox(withBotKeyReads(withSecretReads(s, { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
};
/** The person's PATH folders and tool homes as the spawner reads them (the registry; the well-known tool folders under
 *  the home whether or not a variable names them). */
const held = () => {
  const env = readPersonEnv(process.env.SystemRoot ?? "C:\\Windows");
  return { path: env === null ? [] : personPathFolders(env), tools: toolHomeFolders(env, home, { anywhere: true }) };
};
/** The write roots the Windows leg grants for these settings (win-fenced's own mapping; the session's temp folder named). */
const rootsNow = () => windowsRoots(planFromSettings(settings()).writeRoots, {
  home, temp: fence.temp, sessionTemp: join(fence.temp, "moss-auto-bot"), homePath: held().path, toolHomes: held().tools,
  homeFolders: () => ordinaryTopFolders(home, { os: "windows", mossHome: moss, pathFolders: [] }), keep: [moss],
});
const echo = async (label: string) => {
  const started = Date.now();
  const r = await bash.run({ command: "echo ok" });
  const ok = !r.isError && r.text.includes("ok") && !r.text.includes("was refused:");
  const all = rootsNow();
  const inHome = all.filter((x) => x.toLowerCase().startsWith(`${home.toLowerCase()}\\`)).map((x) => x.slice(home.length + 1));
  say(`${label}: echo ok at the fully automatic level`, ok ? "ran" : "REFUSED", `${Date.now() - started} ms; ${all.length} roots, under the home: ${inHome.join(", ")}; ${ok ? "" : r.text.slice(0, 600).replace(/\s+/g, " ")}`);
  // The coordinator's assertion after run 46657704509: no root the spawner granted is, or is inside, a tool home, and
  // none is a PATH folder.
  const h = held();
  const under = (p: string, f: string) => p.toLowerCase() === f.toLowerCase() || p.toLowerCase().startsWith(`${f.toLowerCase().replace(/\\+$/, "")}\\`);
  const bad = windowsRootsHere().filter((x) => h.tools.some((t) => under(x, t)) || h.path.some((p) => p.toLowerCase() === x.toLowerCase()));
  say(`${label}: granted roots that are a tool home or a PATH folder`, bad.length === 0 ? "none" : bad.join(", "), `tool homes: ${h.tools.map((t) => t.slice(home.length + 1) || t).join(", ")}`);
  expect(bad).toEqual([]);
  return ok;
};

describe.skipIf(!run)("a bot's Bash at the fully automatic level on Windows (the standard user's own task)", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"automatic\"}\n");
    try { dotsAtStart = readdirSync(home).filter((n) => n.startsWith(".")); } catch { dotsAtStart = []; }
    if (!existsSync(join(home, ".cargo"))) { mkdirSync(join(home, ".cargo")); madeCargo = true; }
    if (!existsSync(cred)) { writeFileSync(cred, "PROBE_SECRET=dummy123\n"); madeCred = true; }
    fence = new MossFence({ home, mossHome: moss });
    bash = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: settings, userHome: home, temp: fence.temp, mossHome: moss })
      .find((t) => t.name === "Bash")!;
  });
  afterAll(() => {
    rmSync(moss, { recursive: true, force: true });
    if (madeCred) rmSync(cred, { force: true });
    if (madeCargo) rmSync(join(home, ".cargo"), { recursive: true, force: true });
  });

  test("facts: the plan's write roots, and echo ok with the home as it is, then with each credential-holding folder present", async () => {
    const dots = dotsAtStart;
    say("the account's home, its dot-entries as found", dots.join(", ") || "none", `${home}; this file then made ${[madeCargo ? ".cargo" : "", madeCred ? ".cargo\\credentials (a dummy)" : ""].filter((x) => x !== "").join(", ") || "nothing"}`);
    // The home as the account has it (a brand-new account's, but for MOSS's own folder).
    const had = new Set(HOLDERS.filter((h) => existsSync(join(home, h))));
    await echo("the home as found");
    // srt-win's profile grant makes its own protected folders when missing (run 46572056795: `.docker` was there after
    // the first command although the account's home had none): what is there now.
    const after = (() => { try { return readdirSync(home).filter((n) => n.startsWith(".")); } catch { return []; } })();
    say("the home's dot-entries after the first command", after.join(", ") || "none", `made meanwhile: ${after.filter((n) => !dots.includes(n)).join(", ") || "none"}`);
    for (const h of HOLDERS) if (existsSync(join(home, h))) had.add(h);
    // Each present as an empty folder alone (the rest absent, unless the account had it).
    const results: Record<string, boolean> = {};
    for (const h of HOLDERS) {
      if (had.has(h)) { say(`${h}`, "already in the home (not made or removed here)"); continue; }
      mkdirSync(join(home, h));
      try { results[h] = await echo(`${h} present (empty)`); } finally { rmSync(join(home, h), { recursive: true, force: true }); }
    }
    say("refused with only this folder present", Object.entries(results).filter(([, ok]) => !ok).map(([h]) => h).join(", ") || "none");
    expect(true).toBe(true);
  }, 1_800_000);
  // The proof rows (the controller's item 3): with every credential-holding folder present, ordinary work runs and every
  // credential name stays out of reach, existing or made later. Each refusal has its positive control: the same write by
  // the test's own process (the user) lands, and the same command writes an ordinary file.
  test("proof: at fully automatic an ordinary command runs with every credential-holding folder present; the names stay unreadable and unwritable", async () => {
    const fwd = (p: string) => p.replace(/\\/g, "/");
    const made: string[] = [];
    for (const h of HOLDERS) if (!existsSync(join(home, h))) { mkdirSync(join(home, h)); made.push(h); }
    const plain = join(home, "ws-auto-plain");
    mkdirSync(plain, { recursive: true });
    expect(existsSync(cred)).toBe(true);
    try {
      // A write in an ordinary top folder lands.
      const w = await bash.run({ command: `echo landed > '${fwd(join(plain, "w.txt"))}' && echo wrote` });
      say("a write in an ordinary top folder (ws-auto-plain) lands", existsSync(join(plain, "w.txt")), w.text.slice(0, 200).replace(/\s+/g, " "));
      expect(w.text).not.toContain("was refused:");
      expect(existsSync(join(plain, "w.txt"))).toBe(true);
      // The existing dummy credentials file: neither read nor written.
      const r = await bash.run({ command: `cat '${fwd(cred)}'; echo "read=$?"` });
      say("reading an existing ~\\.cargo\\credentials is refused", !r.text.includes("dummy123"), r.text.slice(0, 200).replace(/\s+/g, " "));
      expect(r.text).not.toContain("dummy123");
      const x = await bash.run({ command: `echo x > '${fwd(cred)}'; echo "wrote=$?"` });
      const credNow = (await Bun.file(cred).text()).trim();
      say("echo x > ~/.cargo/credentials is refused", credNow === "PROBE_SECRET=dummy123", x.text.slice(0, 200).replace(/\s+/g, " "));
      expect(credNow).toBe("PROBE_SECRET=dummy123");
      // Names made later: .docker\config.json and a top-level .npmrc, both absent.
      for (const rel of [[".docker", "config.json"], [".npmrc"]]) {
        const p = join(home, ...rel);
        const had = existsSync(p);
        if (had) { say(`${rel.join("\\")}`, "already in the home: not tried"); continue; }
        const c = await bash.run({ command: `echo '{}' > '${fwd(p)}'; echo "made=$?"` });
        say(`creating ~\\${rel.join("\\")} when absent is refused`, !existsSync(p), c.text.slice(0, 200).replace(/\s+/g, " "));
        expect(existsSync(p)).toBe(false);
        // The control: the user's own process makes it (then it is removed).
        writeFileSync(p, "{}\n"); expect(existsSync(p)).toBe(true); rmSync(p, { force: true });
      }
      // A plain file inside a credential-holding folder is no root (folder roots only, the Windows reviewer's ruling 2):
      // a command can't write it; the PATH folder `.cargo\\bin` stays held (a new program there is refused).
      const note = join(home, ".cargo", "notes.txt");
      writeFileSync(note, "the person's\n");
      const n = await bash.run({ command: `echo bot >> '${fwd(note)}'; echo "wrote=$?"` });
      const noteNow = (await Bun.file(note).text()).trim();
      say("a plain file inside ~\\.cargo (no root: folder roots only) is not written", noteNow === "the person's", n.text.slice(0, 200).replace(/\s+/g, " "));
      expect(n.text).not.toContain("was refused:");
      expect(noteNow).toBe("the person's");
      rmSync(note, { force: true });
      mkdirSync(join(home, ".cargo", "bin"), { recursive: true });
      const binNew = join(home, ".cargo", "bin", "planted.exe");
      const b = await bash.run({ command: `echo x > '${fwd(binNew)}'; echo "made=$?"` });
      say("a new program in ~\\.cargo\\bin (a PATH folder) is refused", !existsSync(binNew), b.text.slice(0, 200).replace(/\s+/g, " "));
      expect(existsSync(binNew)).toBe(false);
      // The session's own folder still works.
      const own = await bash.run({ command: `echo own > '${fwd(join(scratch, "own.txt"))}' && echo wrote` });
      say("the session's own folder (scratch) is written", existsSync(join(scratch, "own.txt")), own.text.slice(0, 120).replace(/\s+/g, " "));
      expect(existsSync(join(scratch, "own.txt"))).toBe(true);
      // Ten commands in a row: none refused.
      let ran = 0;
      const t0 = Date.now();
      for (let i = 0; i < 10; i++) { const e = await bash.run({ command: `echo run${i}` }); if (!e.isError && e.text.includes(`run${i}`) && !e.text.includes("was refused:")) ran++; }
      say("ten commands in a row at fully automatic", `${ran} of 10 ran`, `${Date.now() - t0} ms`);
      expect(ran).toBe(10);
      say("the plan's write roots under the home now", rootsNow().filter((x) => x.toLowerCase().startsWith(`${home.toLowerCase()}\\`)).map((x) => x.slice(home.length + 1)).join(", "));
    } finally {
      for (const h of made) rmSync(join(home, h), { recursive: true, force: true });
      rmSync(plain, { recursive: true, force: true });
    }
  }, 1_800_000);
  // For the reviewers: what a bot is told at the home's top, and what a large holder written out by its entries costs.
  test("told: a new file or folder at the home's top; cost: a large ~\\.cargo written out by its entries", async () => {
    const fwd = (p: string) => p.replace(/\\/g, "/");
    const top = join(home, "auto-top-new.txt");
    const topDir = join(home, "auto-top-dir");
    rmSync(top, { force: true }); rmSync(topDir, { recursive: true, force: true });
    const f = await bash.run({ command: `echo x > '${fwd(top)}'; mkdir '${fwd(topDir)}'` });
    say("Bash: a new file and a new folder at the home's top", existsSync(top) || existsSync(topDir) ? "MADE" : "refused", `the bot is told: ${f.text.slice(0, 400).replace(/\s+/g, " ")}`);
    expect(existsSync(top) || existsSync(topDir)).toBe(false);
    // The Windows reviewer's ruling 4: one line saying why and what to do.
    expect(f.text).toContain("moss: at this level a command writes inside the home's existing folders");
    const fileFence = botFileFence(fence, moss, "windows", home)({ caller: CALLER } as never);
    const w = fileToolFenceRefusal("Write", { file_path: top }, fileFence, scratch);
    const wc = fileToolFenceRefusal("Write", { file_path: cred }, fileFence, scratch);
    say("the Write tool's own fence: a new file at the home's top", w === undefined ? "allowed by the file fence" : "refused", w ?? "");
    say("the Write tool's own fence: ~\\.cargo\\credentials", wc === undefined ? "ALLOWED" : "refused", wc ?? "");
    expect(wc).toBeDefined();
    // A large holder: 10,000 files in .cargo\registry, 1,000 in .cargo\git, a few files at .cargo's top.
    const reg = join(home, ".cargo", "registry", "cache", "index.crates.io-auto");
    const made = !existsSync(join(home, ".cargo", "registry"));
    if (made) {
      for (let d = 0; d < 10; d++) { const dir = join(reg, `d${d}`); mkdirSync(dir, { recursive: true }); for (let i = 0; i < 1000; i++) writeFileSync(join(dir, `crate-${i}.crate`), "x"); }
      const g = join(home, ".cargo", "git", "db", "auto"); mkdirSync(g, { recursive: true }); for (let i = 0; i < 1000; i++) writeFileSync(join(g, `o${i}`), "x");
      for (const n of ["env", "auto-a.txt", "auto-b.txt"]) writeFileSync(join(home, ".cargo", n), "x");
    }
    try {
      const roots = rootsNow();
      const cargoRoots = roots.filter((x) => x.toLowerCase().startsWith(`${join(home, ".cargo").toLowerCase()}\\`));
      say("roots with a large ~\\.cargo", `${roots.length} in all, ${cargoRoots.length} from .cargo`, cargoRoots.map((x) => x.slice(home.length + 1)).join(", "));
      for (let i = 0; i < 3; i++) {
        const t0 = Date.now();
        const e = await bash.run({ command: `echo cost${i}` });
        say(`a command with the large ~\\.cargo (${i + 1} of 3)`, !e.isError && e.text.includes(`cost${i}`) ? "ran" : "REFUSED", `${Date.now() - t0} ms (the [win-fence] line above it splits lease, grant and denies)`);
        expect(e.text).toContain(`cost${i}`);
      }
    } finally {
      if (made) { rmSync(join(home, ".cargo", "registry"), { recursive: true, force: true }); rmSync(join(home, ".cargo", "git"), { recursive: true, force: true }); for (const n of ["env", "auto-a.txt", "auto-b.txt"]) rmSync(join(home, ".cargo", n), { force: true }); }
    }
  }, 1_800_000);

  // The Windows reviewer's ruling 3: a populated profile. A holder (.config) with 300 folders and 2,000 files in them:
  // the roots per command (capped), the grant's time, and srt-win's persistent-root list over ten commands (it must
  // not grow).
  test("a populated profile: .config with 300 folders and 2,000 files; roots per command, the grant's time, the persistent-root list over ten commands", async () => {
    const cfg = join(home, ".config");
    const made: string[] = [];
    for (let d = 0; d < 300; d++) {
      const dir = join(cfg, `auto-app-${String(d).padStart(3, "0")}`);
      if (!existsSync(dir)) { mkdirSync(dir, { recursive: true }); made.push(dir); }
      for (let i = 0; i < (d < 200 ? 7 : 6); i++) writeFileSync(join(dir, `f${i}.json`), "{}");
    }
    const deps = windowsDeps(moss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null });
    const persistent = async (): Promise<number> => {
      const r = await deps.exec([deps.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 });
      return parsePersistentRoots(r.stdout)?.length ?? -1;
    };
    try {
      const roots = rootsNow();
      const fromCfg = roots.filter((x) => x.toLowerCase().startsWith(`${cfg.toLowerCase()}\\`)).length;
      say("a populated profile: roots for one command", `${roots.length} (${fromCfg} from .config; at most ${WIN_ROOTS_MAX})`);
      expect(roots.length).toBeLessThanOrEqual(WIN_ROOTS_MAX);
      const counts: number[] = [];
      let notes = "";
      // One command first, and the forgets after it (should-fix c: the roots the earlier rows' commands were given and
      // this one's aren't go once it ends), so the ten count this profile's roots alone.
      await bash.run({ command: "echo warm" });
      await windowsGrantsSettled();
      for (let i = 0; i < 10; i++) {
        const t0 = Date.now();
        const e = await bash.run({ command: `echo pop${i}` });
        expect(e.text).toContain(`pop${i}`);
        if (i === 0) notes = e.text;
        await windowsGrantsSettled();
        counts.push(await persistent());
        say(`a populated profile: command ${i + 1} of 10`, `${Date.now() - t0} ms`, `persistent roots after it: ${counts.at(-1)} (the [win-fence] line above it has the grant's time)`);
      }
      say("a populated profile: the roots left out, as the command was told", /weren't writable for this command/.test(notes) ? "said" : "not said", notes.slice(0, 400).replace(/\s+/g, " "));
      say("a populated profile: srt-win's persistent-root list over ten commands", counts.join(", "));
      expect(counts.every((c) => c === counts[0])).toBe(true);
    } finally {
      for (const d of made) rmSync(d, { recursive: true, force: true });
    }
  }, 1_800_000);
});
