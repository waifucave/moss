// Rule 8d (lane PW, srt-win patch 0008): what is new in the profile read grant's containers is looked at at each
// command's start and granted by srt-win's `profile grant --refresh-children`. The watch on the real disk (a temp
// folder), and the Windows spawner's use of it against a fake launcher: when it asks, what it skips, and that a
// refresh that fails never stops the command. The refresh itself is srt-win's (its unit test runs in the
// windows-fence workflow's srt-win step); the end-to-end row is in win-fenced.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import type { RegistryState } from "../../src/fence/win-home-registry";
import { holdAccountHere, holdReadsForRefresh, lateDeniesUnder, planFromPolicy, refreshReadsCount, winFencedSpawner, type WinFencedDeps } from "../../src/fence/win-fenced";
import { diskChildrenFs, MOSS_HOME_LOOK_MAX, mossHomeIn, NEW_FOLDER_TRIES, NewFolderWatch, parseRecordedPaths, type ChildrenFs } from "../../src/fence/win-new-folders";
import { formatInstallMarker, poolLockPath, type LeaseStore } from "../../src/fence/win-sandbox";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-newfolders-"))); made.push(d); return d; };

const status = (o: { state?: string; containers: string[]; recorded?: string[]; ungranted?: string[] }) => JSON.stringify({
  state: o.state ?? "current",
  ungranted_only: (o.ungranted ?? []).map((p) => `\\\\?\\${p}`),
  paths: [...o.containers.map((p) => ({ path: `\\\\?\\${p}`, kind: "container" })), ...(o.recorded ?? []).map((p) => ({ path: `\\\\?\\${p}`, kind: "granted" }))],
});

describe("srt-win's record, from `profile status --paths`", () => {
  test("its containers, every recorded path (in lower case, no `\\\\?\\`) and what it leaves ungranted; nothing unless current", () => {
    const r = parseRecordedPaths(`noise\n${status({ containers: ["C:\\Users\\Me", "C:\\Users\\Me\\AppData"], recorded: ["C:\\Users\\Me\\Documents"], ungranted: ["C:\\Users\\Me\\AppData\\Local\\Temp"] })}\n`);
    expect(r?.containers).toEqual(["C:\\Users\\Me", "C:\\Users\\Me\\AppData"]);
    expect([...r!.recorded].sort()).toEqual(["c:\\users\\me", "c:\\users\\me\\appdata", "c:\\users\\me\\documents"]);
    expect(r?.ungranted).toEqual(["C:\\Users\\Me\\AppData\\Local\\Temp"]);
    for (const state of ["none", "outdated", "incomplete", "in_progress", "unknown"]) expect(parseRecordedPaths(status({ state, containers: ["C:\\x"] }))).toBeNull();
    expect(parseRecordedPaths("")).toBeNull();
    expect(parseRecordedPaths("{not json")).toBeNull();
  });
});

describe("the watch: a few containers' change times, one level listed only when one changed", () => {
  /** srt-win's recorded paths, as `parseRecordedPaths` keys them. */
  const rk = (...p: string[]) => new Set(p.map((x) => x.replace(/\//g, "\\").toLowerCase()));
  const counting = () => {
    const lists: string[] = [];
    const fs: ChildrenFs = { stamp: diskChildrenFs.stamp, list: (d) => { lists.push(d); return diskChildrenFs.list(d); } };
    return { fs, lists };
  };

  test("at the first look: what srt-win hasn't recorded is new, less a link, a file at the top and what it leaves ungranted", async () => {
    const home = temp();
    for (const d of ["Documents", "made-after-the-plan", "Temp", ".cargo"]) mkdirSync(join(home, d));
    writeFileSync(join(home, "notes.txt"), "x");
    writeFileSync(join(home, ".cargo", "config.toml"), "x");
    symlinkSync(join(home, "Documents"), join(home, "a-link"));
    const w = new NewFolderWatch(home);
    expect(w.seeded).toBe(false);
    const fresh = await w.seed({ containers: [home, join(home, ".cargo")], recorded: rk(join(home, "Documents"), join(home, ".cargo")), ungranted: [join(home, "Temp")] });
    expect(fresh.sort()).toEqual([join(home, ".cargo", "config.toml"), join(home, "made-after-the-plan")].sort());
    expect(w.seeded).toBe(true);
    expect(w.size).toBe(2);
  });

  test("only the home's top and the stores' and tool homes' folders are watched: never an `AppData\\Local\\<app>` container", async () => {
    const home = temp();
    for (const d of ["AppData/Local/SomeApp", "AppData/Roaming", ".m2", "projects"]) mkdirSync(join(home, ...d.split("/")), { recursive: true });
    const { fs, lists } = counting();
    const w = new NewFolderWatch(home, fs);
    await w.seed({ containers: [home, join(home, "AppData"), join(home, "AppData", "Local"), join(home, "AppData", "Local", "SomeApp"), join(home, "AppData", "Roaming"), join(home, ".m2"), join(home, "projects")], recorded: rk(), ungranted: [] });
    expect(lists.sort()).toEqual([home, join(home, ".m2"), join(home, "AppData"), join(home, "AppData", "Roaming")].sort());
    expect(w.watches(join(home, "AppData", "Local", "SomeApp"))).toBe(false);
    expect(w.watches(join(home, "AppData", "Local"))).toBe(false);
    expect(w.watches(join(home, "go", "pkg"))).toBe(true);
  });

  test("nothing changed: no listing at all; a new folder at the top or a new file below it is new once; a new link never", async () => {
    const home = temp();
    mkdirSync(join(home, ".cargo"));
    const { fs, lists } = counting();
    const w = new NewFolderWatch(home, fs);
    await w.seed({ containers: [home, join(home, ".cargo")], recorded: rk(join(home, ".cargo")), ungranted: [] });
    lists.length = 0;
    expect(await w.check()).toEqual([]);
    expect(lists).toEqual([]);
    mkdirSync(join(home, ".rustup"));
    mkdirSync(join(home, ".cargo", "registry"));
    writeFileSync(join(home, ".cargo", "credentials.toml"), "x");
    writeFileSync(join(home, "top.txt"), "x");
    symlinkSync(join(home, ".cargo"), join(home, "cargo-link"));
    expect((await w.check()).sort()).toEqual([join(home, ".cargo", "credentials.toml"), join(home, ".cargo", "registry"), join(home, ".rustup")].sort());
    expect(await w.check()).toEqual([]);
    // A name removed and made again is not new (the next engine start grants it).
    rmSync(join(home, ".rustup"), { recursive: true });
    mkdirSync(join(home, ".rustup"));
    expect(await w.check()).toEqual([]);
    w.reset();
    expect(w.seeded).toBe(false);
    expect(w.size).toBe(0);
  });

  test("a name whose refresh failed is looked at again, NEW_FOLDER_TRIES times in all; one past the cap is owed without a try", async () => {
    const home = temp();
    const w = new NewFolderWatch(home);
    await w.seed({ containers: [home], recorded: rk(), ungranted: [] });
    mkdirSync(join(home, "newproj"));
    const first = await w.check();
    expect(first).toEqual([join(home, "newproj")]);
    for (let i = 1; i < NEW_FOLDER_TRIES; i++) { expect(w.owe(first)).toEqual([]); expect(await w.check()).toEqual(first); }
    expect(w.owe(first)).toEqual(first);
    expect(await w.check()).toEqual([]);
    mkdirSync(join(home, "capped"));
    const capped = await w.check();
    w.defer(capped);
    expect(await w.check()).toEqual(capped);
    w.settled(capped);
    expect(await w.check()).toEqual([]);
  });

  test("a container that is gone is skipped; made again, it and what is in it are new (srt-win names it replaced and grants nothing in it)", async () => {
    const home = temp();
    mkdirSync(join(home, ".m2"));
    const w = new NewFolderWatch(home);
    await w.seed({ containers: [home, join(home, ".m2")], recorded: rk(join(home, ".m2")), ungranted: [] });
    rmSync(join(home, ".m2"), { recursive: true });
    expect(await w.check()).toEqual([]);
    mkdirSync(join(home, ".m2", "repository"), { recursive: true });
    expect((await w.check()).sort()).toEqual([join(home, ".m2"), join(home, ".m2", "repository")].sort());
  });
});

describe("another MOSS home in a new folder (rule 8d's layer 3: a home no engine named)", () => {
  test("by its name, by what it holds or one level in; a file is none; failing closed on an unlistable folder or too many folders", async () => {
    const root = temp();
    const mk = (rel: string, file?: string) => { mkdirSync(join(root, rel), { recursive: true }); if (file !== undefined) writeFileSync(join(root, rel, file), "x"); return join(root, rel); };
    expect(await mossHomeIn(mk(".moss-dev"))).toBe(join(root, ".moss-dev"));
    expect(await mossHomeIn(mk("plain"))).toBeNull();
    expect(await mossHomeIn(mk("a", "secrets.enc"))).toBe(join(root, "a"));
    mk("b/inner/run"); mk("b/inner", "settings.json");
    expect(await mossHomeIn(join(root, "b"))).toBe(join(root, "b", "inner"));
    mk("c/x/run", "home.marker");
    expect(await mossHomeIn(join(root, "c"))).toBe(join(root, "c", "x"));
    mk("d/sessions"); mk("d", "notes.txt");
    expect(await mossHomeIn(join(root, "d"))).toBeNull();
    writeFileSync(join(root, "f.txt"), "x");
    expect(await mossHomeIn(join(root, "f.txt"))).toBeNull();
    for (let i = 0; i <= MOSS_HOME_LOOK_MAX; i++) mkdirSync(join(root, "big", `d${i}`), { recursive: true });
    expect(await mossHomeIn(join(root, "big"))).toBe(join(root, "big"));
    expect(await mossHomeIn(join(root, "big"), diskChildrenFs, { failClosed: false })).toBeNull();
    const unlistable: ChildrenFs = { stamp: async () => 1, list: async () => null };
    expect(await mossHomeIn("C:\\h\\locked", unlistable)).toBe("C:\\h\\locked");
    expect(await mossHomeIn("C:\\h\\locked", unlistable, { failClosed: false })).toBeNull();
  });
});

describe("the running commands' denies inside a new folder (stamped for them before the refresh grants it)", () => {
  // Windows paths against a fake disk: `C:\h\newproj` new, with what the fence holds there by name and by pattern.
  const disk = new Set(["C:\\h", "C:\\h\\newproj", "C:\\h\\newproj\\keys", "C:\\h\\newproj\\keys\\a.pem", "C:\\h\\newproj\\deep", "C:\\h\\newproj\\deep\\x",
    "C:\\h\\newproj\\deep\\x\\b.pem", "C:\\h\\.otherapp", "C:\\h\\.otherapp\\projects", "C:\\h\\.otherapp\\projects\\p", "C:\\h\\.otherapp\\projects\\p\\s.provider-state.jsonl", "C:\\h\\old", "C:\\h\\old\\c.pem"]);
  const o = {
    exists: (p: string) => disk.has(p),
    isDir: (p: string) => disk.has(p) && !/\.[a-z]+$/.test(p),
    list: (d: string) => [...disk].filter((p) => win32.dirname(p) === d && p !== d).map((p) => win32.basename(p)),
  };
  test("a literal deny inside it, a glob whose fixed part is inside it, a `**` glob re-based on it; nothing outside it", () => {
    const got = lateDeniesUnder(["C:\\h\\newproj\\keys\\a.pem", "C:\\h\\old\\c.pem", "C:\\h\\**\\*.pem", "C:\\h\\.otherapp\\projects\\*\\*.provider-state.jsonl"], ["C:\\h\\newproj", "C:\\h\\.otherapp"], o);
    expect(got.sort()).toEqual(["C:\\h\\.otherapp\\projects\\p\\s.provider-state.jsonl", "C:\\h\\newproj\\deep\\x\\b.pem", "C:\\h\\newproj\\keys\\a.pem"].sort());
    expect(lateDeniesUnder(["C:\\h\\old\\c.pem", "C:\\h\\other\\*\\x"], ["C:\\h\\newproj"], o)).toEqual([]);
  });
});

const posixOf = (p: string) => p.replaceAll("\\", "/");
const BOT = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } as Extract<Caller, { kind: "session" }>;

/** Makes, in `home`, another app's home whose state file the bot's read denies name by pattern (`projects\*\*.provider-state.jsonl`,
 *  the app's home taken from the bot's own plan, not MOSS's), as a new folder at the home's top. */
function heldAppState(home: string): string {
  const fence = new MossFence({ home, mossHome: join(home, ".moss"), os: "windows" });
  const top = planFromPolicy(fence, BOT, home).denyRead
    .map((d) => /^(.*)\\projects\\\*\\\*\.provider-state\.jsonl$/.exec(d)?.[1])
    .find((d): d is string => d !== undefined && win32.dirname(d) === win32.normalize(home) && !d.endsWith("\\.moss"));
  if (top === undefined) throw new Error("no pattern-held app home in the bot's read denies");
  const local = join(home, win32.basename(top));
  mkdirSync(join(local, "projects", "p1"), { recursive: true });
  writeFileSync(join(local, "projects", "p1", "x.provider-state.jsonl"), "PROBE_SECRET=dummy123");
  return local;
}

/** A fake machine whose launcher answers `profile status --paths` with the home as srt-win's one container. */
function machine(refresh: { code: number; stdout?: string; stderr?: string }, o: { startReapMs?: number; unavailable?: Set<string>; resetWatchMs?: number; resetPollMs?: number; onRelease?: (lock: string) => void; mossHomes?: () => RegistryState } = {}) {
  const home = temp();
  // What the engine makes at its first command (the home's temp folder, MOSS's own), there before the first look.
  for (const d of [join(home, ".moss", "git-template"), join(home, "AppData", "Local", "Temp")]) mkdirSync(d, { recursive: true });
  const held = new Set<string>();
  const take = (p: string) => (held.has(p) ? null : (held.add(p), { release: () => { held.delete(p); o.onRelease?.(p); } }));
  // As lane WA's store: says why there is no lock (a lock file that can't be opened is `unavailable`).
  const leases = { tryLock: take, tryLockEx: (p: string) => {
    if (o.unavailable?.has(p)) return { guard: null, why: "unavailable" as const };
    const g = take(p);
    return g === null ? { guard: null, why: "held" as const } : { guard: g };
  } } as LeaseStore;
  const execs: (readonly string[])[] = [];
  const times: number[] = [];
  const files: Record<string, string> = { "moss-sb-aaaaaa-1.gen": "1".repeat(32), "moss-sb-aaaaaa-1.used": "", "moss-sb-aaaaaa-2.gen": "2".repeat(32), "moss-sb-aaaaaa-2.used": "", "moss-sb-aaaaaa-1.reap": "", "moss-sb-aaaaaa-2.reap": "" };
  const marker = formatInstallMarker({ version: 2, ownerSid: "S-1-5-21-1", members: [
    { principal: "moss-sb-aaaaaa-1", principalSid: "S-1-5-21-1001", sublayer: "x" }, { principal: "moss-sb-aaaaaa-2", principalSid: "S-1-5-21-1002", sublayer: "y" },
  ] });
  const deps: WinFencedDeps = {
    launcher: "C:\\srt-win.exe",
    launcherProblem: () => null,
    ownerSid: "S-1-5-21-1",
    programData: "C:\\ProgramData",
    systemRoot: "C:\\Windows",
    shells: { bash: "C:\\Program Files\\Git\\bin\\bash.exe", powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" },
    leases: () => leases,
    leasesDir: "C:\\ProgramData\\MOSS Sandbox\\pool\\S-1-5-21-1",
    async exec(argv) {
      execs.push(argv);
      times.push(Date.now());
      if (argv[0] === "reg") return { code: 0, stdout: "    SandboxUserSid    REG_SZ    S-1-5-21-1002\r\n", stderr: "" };
      if (argv[1] === "user" && argv[2] === "status") return { code: 0, stdout: JSON.stringify({ persistent_grants: { state: "none", roots: [], pending: [] } }), stderr: "" };
      if (argv[1] === "profile" && argv[2] === "status" && argv.includes("--paths")) return { code: 0, stdout: status({ containers: [home, join(home, ".moss")], recorded: [join(home, "AppData"), join(home, ".moss", "git-template")] }), stderr: "" };
      if (argv[1] === "profile" && argv.includes("--refresh-children")) return { code: refresh.code, stdout: refresh.stdout ?? "", stderr: refresh.stderr ?? "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    readFile: (p) => (p.endsWith("S-1-5-21-1.json") ? marker : files[win32.basename(p)] ?? null),
    writeFile: async (p, text) => { const k = win32.basename(p); if (!(k in files)) return false; files[k] = text; return true; },
    leaseTimeoutMs: 0,
    profileBusyPollMs: 1,
    // A remade generation is looked for briefly (no reset remakes one here): what a command registered goes soon after it.
    resetWatchMs: o.resetWatchMs ?? 100,
    resetPollMs: o.resetPollMs ?? 5,
    mossHomes: o.mossHomes ?? (() => ({ kind: "ok", homes: [] })),
    // This disk in Windows spelling (the plan's paths are drawn as Windows paths).
    lateWalk: { exists: (p) => existsSync(posixOf(p)), isDir: (p) => { try { return statSync(posixOf(p)).isDirectory(); } catch { return false; } }, list: (d) => { try { return readdirSync(posixOf(d)); } catch { return []; } } },
    // No start reap in these rows (lane WA's start duties: every account counts as confirmed).
    startReapMs: o.startReapMs ?? 0,
    comProblem: async () => null,
  };
  const fence = new MossFence({ home, mossHome: join(home, ".moss"), os: "windows" });
  const spawner = winFencedSpawner({ fence, deps, grantAhead: false });
  const run = () => spawner.run({ command: "echo hi", cwd: home, env: {}, timeoutMs: 1000, who: { caller: BOT } }).catch(() => undefined);
  const refreshes = () => execs.filter((a) => a.includes("--refresh-children"));
  return { home, execs, times, run, refreshes, held, files, leasesDir: deps.leasesDir };
}

describe("the Windows spawner: srt-win's refresh only when something is new, and never in a command's way", () => {
  test("nothing new: no refresh; a new folder at the top: one refresh at the next command, before its session grant; then none", async () => {
    const m = machine({ code: 0, stdout: JSON.stringify({ containers: 0, granted: 1, files: 0, not_owned: [] }) });
    await m.run();
    expect(m.refreshes()).toHaveLength(0);
    mkdirSync(join(m.home, ".nuget"));
    await m.run();
    expect(m.refreshes()).toEqual([["C:\\srt-win.exe", "profile", "grant", "--refresh-children", "--quiet", "--json", "--skip", join(m.home, ".moss"), "--only", join(m.home, ".nuget")]]);
    const refreshAt = m.execs.findIndex((a) => a.includes("--refresh-children"));
    const grantAt = m.execs.findIndex((a, i) => i > refreshAt && a[1] === "acl" && a[2] === "grant");
    expect(grantAt).toBeGreaterThan(refreshAt);
    await m.run();
    expect(m.refreshes()).toHaveLength(1);
  });

  test("lane WA's start duties first: no srt-win call of rule 8d (the record, a late stamp, the refresh) before the start reap has answered or run out", async () => {
    // The reap is asked and never answers (no `.reaped` file): the start duties end at their bound, 600 ms. A new folder is
    // there from the first look on, so the first command's start would refresh at once if it could.
    const m = machine({ code: 0, stdout: "{}" }, { startReapMs: 600 });
    mkdirSync(join(m.home, ".nuget"));
    const t0 = Date.now();
    await m.run();
    const rule8d = m.execs.map((a, i) => ({ a, t: m.times[i]! })).filter(({ a }) => (a[1] === "profile" && ((a[2] === "status" && a.includes("--paths")) || a.includes("--refresh-children"))) || (a[1] === "acl" && a[2] === "stamp"));
    expect(rule8d.length).toBeGreaterThan(0);
    for (const { t } of rule8d) expect(t - t0).toBeGreaterThanOrEqual(550);
  });

  test("another engine's command holding a pool account: no refresh, the name stays owed (no try counted), one note; granted once the lock is free", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    // A second MOSS home's engine runs a command on account 2 (its lease's lock), which this engine can't stamp for.
    const other = poolLockPath(m.leasesDir, "moss-sb-aaaaaa-2");
    m.held.add(other);
    mkdirSync(join(m.home, ".gradle"));
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try {
      for (let i = 0; i < 4; i++) await m.run();
    } finally { console.error = was; }
    expect(m.refreshes()).toHaveLength(0);
    expect(logged.filter((l) => l.includes("wait: moss-sb-aaaaaa-2"))).toHaveLength(1);
    // Four looks while it was held, more than NEW_FOLDER_TRIES: still owed, then granted once the lock is free.
    m.held.delete(other);
    await m.run();
    expect(m.refreshes().map((a) => a[a.length - 1])).toEqual([join(m.home, ".gradle")]);
  });

  // One MOSS: after every command this engine asks the account's reset, which holds the account's lock while it remakes it
  // (10-30 s). A command in that time is not waiting on "another MOSS": the refresh goes on, and no note says otherwise.
  test("one engine: the next command during its own command's reset still refreshes; no note of another MOSS", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    // Command 1 ran on account 1: its generation marked used, the reset asked; the reset now holds account 1's lock.
    expect(m.files["moss-sb-aaaaaa-1.used"]).toBe("1".repeat(32));
    const resetting = poolLockPath(m.leasesDir, "moss-sb-aaaaaa-1");
    m.held.add(resetting);
    mkdirSync(join(m.home, ".cargo"));
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { await m.run(); } finally { console.error = was; m.held.delete(resetting); }
    expect(m.refreshes().map((a) => a[a.length - 1])).toEqual([join(m.home, ".cargo")]);
    expect(logged.filter((l) => l.includes(" wait: "))).toEqual([]);
  });

  test("an account held with a generation this engine didn't use (a reset another MOSS asked, or its command) still waits", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    // Account 1 was remade and leased again elsewhere: its generation is another, marked used, its lock held.
    m.files["moss-sb-aaaaaa-1.gen"] = "3".repeat(32);
    m.files["moss-sb-aaaaaa-1.used"] = "3".repeat(32);
    const other = poolLockPath(m.leasesDir, "moss-sb-aaaaaa-1");
    m.held.add(other);
    mkdirSync(join(m.home, ".m2"));
    const was = console.error;
    console.error = () => {};
    try { await m.run(); } finally { console.error = was; m.held.delete(other); }
    expect(m.refreshes()).toHaveLength(0);
  });

  test("an account whose lock file can't be opened is nobody's command: the refresh goes on", async () => {
    const m = machine({ code: 0, stdout: "{}" }, { unavailable: new Set(["C:\\ProgramData\\MOSS Sandbox\\pool\\S-1-5-21-1\\moss-sb-aaaaaa-2.lock"]) });
    await m.run();
    mkdirSync(join(m.home, ".gradle"));
    await m.run();
    expect(m.refreshes().map((a) => a[a.length - 1])).toEqual([join(m.home, ".gradle")]);
  });

  test("a command's entry stays registered after it ends until its account's generation is remade", async () => {
    const m = machine({ code: 0, stdout: "{}" }, { resetWatchMs: 10_000 });
    const until = Date.now() + 2_000;
    while (refreshReadsCount() > 0 && Date.now() < until) await Bun.sleep(5); // what earlier rows left, gone with their short watch
    const before = refreshReadsCount();
    await m.run();
    await Bun.sleep(50);
    expect(refreshReadsCount()).toBe(before + 1);
    m.files["moss-sb-aaaaaa-1.gen"] = "4".repeat(32);
    while (refreshReadsCount() > before && Date.now() < until + 2_000) await Bun.sleep(5);
    expect(refreshReadsCount()).toBe(before);
  });

  test("a reset that never comes: the command's entry is kept past the watch, until a remade generation", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    const until = Date.now() + 2_000;
    while (refreshReadsCount() > 0 && Date.now() < until) await Bun.sleep(5); // what earlier rows left
    const before = refreshReadsCount();
    await m.run();
    // Well past this machine's watch (100 ms): no reset came, so the entry stays.
    await Bun.sleep(400);
    expect(refreshReadsCount()).toBe(before + 1);
    m.files["moss-sb-aaaaaa-1.gen"] = "5".repeat(32);
    while (refreshReadsCount() > before && Date.now() < until + 4_000) await Bun.sleep(5);
    expect(refreshReadsCount()).toBe(before);
  });

  // The Windows reviewer's races at a command's end. (1) A reset that takes the lock the moment the command lets it go and
  // writes the next generation, which another engine then leases: that engine's command is not this engine's reset.
  test("the generation recorded at a command's end is the one its lease used, not one a reset wrote after the lock was let go", async () => {
    let files: Record<string, string> | null = null;
    // Only once command 1's lease marked its generation used (earlier looks at the lock let it go too).
    const m = machine({ code: 0, stdout: "{}" }, { onRelease: (lock) => {
      if (files !== null && lock.endsWith("moss-sb-aaaaaa-1.lock") && files["moss-sb-aaaaaa-1.used"] === "1".repeat(32)) files["moss-sb-aaaaaa-1.gen"] = "6".repeat(32);
    } });
    files = m.files;
    await m.run();
    expect(m.files["moss-sb-aaaaaa-1.gen"]).toBe("6".repeat(32));
    // Another engine leases the remade generation and runs a command on it.
    m.files["moss-sb-aaaaaa-1.used"] = "6".repeat(32);
    const other = poolLockPath(m.leasesDir, "moss-sb-aaaaaa-1");
    m.held.add(other);
    files = null;
    mkdirSync(join(m.home, ".nuget"));
    const was = console.error;
    console.error = () => {};
    try { await m.run(); } finally { console.error = was; m.held.delete(other); }
    expect(m.refreshes()).toHaveLength(0);
  });

  // (2) An ended command's entry, its account remade but not yet seen by the watch: nothing is stamped for it, as the
  // stamps would deny the account's next holder.
  test("an ended command's entry stamps nothing once its account's generation is remade", async () => {
    const m = machine({ code: 0, stdout: "{}" }, { resetWatchMs: 60_000, resetPollMs: 30_000 });
    await m.run();
    const stampsFor1001 = () => m.execs.filter((a) => a[1] === "acl" && a[2] === "stamp" && a.includes("S-1-5-21-1001")).length;
    m.files["moss-sb-aaaaaa-1.gen"] = "7".repeat(32);
    const before = stampsFor1001();
    heldAppState(m.home);
    await m.run();
    const refreshAt = m.execs.findIndex((a) => a.includes("--refresh-children"));
    expect(refreshAt).toBeGreaterThanOrEqual(0);
    expect(m.execs.slice(0, refreshAt).filter((a) => a[1] === "acl" && a[2] === "stamp" && a.includes("S-1-5-21-1001")).length).toBe(before);
  });

  test("an ended command's entry, its account not remade, still stamps its denies inside a new folder", async () => {
    const m = machine({ code: 0, stdout: "{}" }, { resetWatchMs: 60_000, resetPollMs: 30_000 });
    await m.run();
    const before = m.execs.filter((a) => a[1] === "acl" && a[2] === "stamp" && a.includes("S-1-5-21-1001")).length;
    heldAppState(m.home);
    await m.run();
    const refreshAt = m.execs.findIndex((a) => a.includes("--refresh-children"));
    expect(refreshAt).toBeGreaterThanOrEqual(0);
    expect(m.execs.slice(0, refreshAt).filter((a) => a[1] === "acl" && a[2] === "stamp" && a.includes("S-1-5-21-1001")).length).toBe(before + 1);
  });

  // Rule 8d's guard (the security reviewer's two-homes row): another MOSS home is never granted whole by a refresh.
  test("a new folder that is a home named in this user's list, one inside it, or one that holds it: no refresh; a note", async () => {
    let homes: string[] = [];
    const m = machine({ code: 0, stdout: "{}" }, { mossHomes: () => ({ kind: "ok", homes }) });
    await m.run();
    const other = join(m.home, "work-b");
    homes = [join(other, "mh")];
    mkdirSync(other);
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { await m.run(); } finally { console.error = was; }
    expect(m.refreshes()).toHaveLength(0);
    expect(logged.some((l) => l.includes("are, or hold, a MOSS home") && l.includes("work-b"))).toBe(true);
    // An ordinary new folder beside it is granted at the next command.
    mkdirSync(join(m.home, "plain"));
    await m.run();
    expect(m.refreshes().map((a) => a[a.length - 1])).toEqual([join(m.home, "plain")]);
  });

  test("the list of homes can't be read, or doesn't parse: no new folder is granted, and the log says which", async () => {
    let state: RegistryState = { kind: "unreadable" };
    const m = machine({ code: 0, stdout: "{}" }, { mossHomes: () => state });
    await m.run();
    mkdirSync(join(m.home, "plain"));
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { await m.run(); await m.run(); } finally { console.error = was; }
    expect(m.refreshes()).toHaveLength(0);
    expect(logged.filter((l) => l.includes("list of MOSS homes") && l.includes("can't be read"))).toHaveLength(1);
    state = { kind: "damaged" };
    mkdirSync(join(m.home, "plain2"));
    logged.length = 0;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { await m.run(); } finally { console.error = was; }
    expect(m.refreshes()).toHaveLength(0);
    expect(logged.filter((l) => l.includes("doesn't parse (the next start of MOSS sets it aside and makes it again)"))).toHaveLength(1);
  });

  test("a new folder that holds a home no engine named (its secrets file, one level in): no refresh", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    mkdirSync(join(m.home, "restored", "mh"), { recursive: true });
    writeFileSync(join(m.home, "restored", "mh", "secrets.enc"), "x");
    const was = console.error;
    console.error = () => {};
    try { await m.run(); } finally { console.error = was; }
    expect(m.refreshes()).toHaveLength(0);
  });

  test("a home that appears later inside a folder a refresh granted: its secret items are denied to the next command and stamped for a running one", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    const top = join(m.home, "projects-x");
    mkdirSync(top);
    await m.run();
    expect(m.refreshes().map((a) => a[a.length - 1])).toEqual([top]);
    const stamped: string[][] = [];
    const release = holdReadsForRefresh({ denyRead: [], walk: { exists: (p) => existsSync(posixOf(p)), isDir: (p) => { try { return statSync(posixOf(p)).isDirectory(); } catch { return false; } }, list: (d) => { try { return readdirSync(posixOf(d)); } catch { return []; } } },
      lateStamped: new Set(), stamp: async (paths) => { stamped.push([...paths]); return true; } });
    try {
      // A home copied into it: its run folder and secrets file.
      mkdirSync(join(top, "copied", "run"), { recursive: true });
      writeFileSync(join(top, "copied", "secrets.enc"), "PROBE_SECRET=dummy123");
      const was = console.error;
      const logged: string[] = [];
      console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
      try { await m.run(); } finally { console.error = was; }
      expect(logged.some((l) => l.includes("a MOSS home inside a folder made readable earlier"))).toBe(true);
      const win = (p: string) => p.replaceAll("/", "\\");
      expect(stamped.flat().map(win).sort()).toEqual([win(join(top, "copied", "run")), win(join(top, "copied", "secrets.enc"))].sort());
      // A later command's own per-exec denies carry them too: measured on the runner (win-new-folders.e2e.test.ts).
    } finally { release(); }
  });

  // Lane WA's session affinity (the Windows reviewer's conditions for whichever branch merges second): a session keeps its
  // account between commands, its lock held by THIS engine while idle. A stand-in "bound, idle" lease: account 2's lock
  // held, marked as this process's own (`holdAccountHere`), its denies registered (`holdReadsForRefresh`).
  test("an idle binding of THIS engine: its account's lock is not another engine's, and the refresh goes on", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    const lock = poolLockPath(m.leasesDir, "moss-sb-aaaaaa-2");
    m.held.add(lock);
    const letGo = holdAccountHere(m.leasesDir, "moss-sb-aaaaaa-2");
    try {
      mkdirSync(join(m.home, ".m2"));
      await m.run();
      expect(m.refreshes().map((a) => a[a.length - 1])).toEqual([join(m.home, ".m2")]);
    } finally { letGo(); m.held.delete(lock); }
  });

  test("an idle binding's denies inside the new folder are stamped before the allow; a stamp that can't be made grants nothing", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    const order: string[] = [];
    const fresh = join(m.home, "newproj");
    const secret = join(fresh, "id_key.pem");
    const disk = new Set([fresh, secret]);
    let allow = false;
    const stamped: string[][] = [];
    const winSecret = secret.replaceAll("/", "\\");
    const release = holdReadsForRefresh({
      denyRead: [secret],
      walk: { exists: (p) => disk.has(p), isDir: (p) => p === fresh, list: (d) => (d === fresh ? ["id_key.pem"] : []) },
      lateStamped: new Set(),
      stamp: async (paths) => { stamped.push([...paths]); order.push(`stamp ${m.execs.length}`); return allow; },
    });
    try {
      mkdirSync(fresh);
      await m.run();
      // The stamp couldn't be made: nothing granted, the name still owed.
      expect(stamped).toEqual([[winSecret]]);
      expect(m.refreshes()).toHaveLength(0);
      allow = true;
      await m.run();
      expect(stamped).toEqual([[winSecret], [winSecret]]);
      const refreshAt = m.execs.findIndex((a) => a.includes("--refresh-children"));
      expect(refreshAt).toBeGreaterThanOrEqual(0);
      // The second stamp came before the refresh was asked for.
      expect(Number(order[1]!.split(" ")[1])).toBeLessThanOrEqual(refreshAt);
    } finally { release(); }
  });

  test("something new only in MOSS's own home: no refresh (its folders are each caller's own, never granted by one)", async () => {
    const m = machine({ code: 0, stdout: "{}" });
    await m.run();
    mkdirSync(join(m.home, ".moss", "remote-reads"), { recursive: true });
    await m.run();
    expect(m.refreshes()).toHaveLength(0);
  });

  test("a refresh that fails: one log line naming the folder, and the command goes on to its session grant as without it", async () => {
    const m = machine({ code: 9, stderr: "srt-win: error: profile grant: no complete profile read grant of this list is recorded" });
    await m.run();
    mkdirSync(join(m.home, ".gradle"));
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { await m.run(); } finally { console.error = was; }
    const refreshAt = m.execs.findIndex((a) => a.includes("--refresh-children"));
    expect(refreshAt).toBeGreaterThanOrEqual(0);
    expect(m.execs.some((a, i) => i > refreshAt && a[1] === "acl" && a[2] === "grant")).toBe(true);
    const line = logged.filter((l) => l.includes("weren't made readable"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain(join(m.home, ".gradle"));
    expect(line[0]).toContain("srt-win exit 9");
  });
});
