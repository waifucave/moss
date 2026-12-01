// Rule 8d (lane PW, srt-win patch 0008): what is new in the profile read grant's containers is looked at at each
// command's start and granted by srt-win's `profile grant --refresh-children`. The watch on the real disk (a temp
// folder), and the Windows spawner's use of it against a fake launcher: when it asks, what it skips, and that a
// refresh that fails never stops the command. The refresh itself is srt-win's (its unit test runs in the
// windows-fence workflow's srt-win step); the end-to-end row is in win-fenced.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { winFencedSpawner, type WinFencedDeps } from "../../src/fence/win-fenced";
import { diskChildrenFs, NewFolderWatch, parseRecordedPaths, type ChildrenFs } from "../../src/fence/win-new-folders";
import { formatInstallMarker, type LeaseStore } from "../../src/fence/win-sandbox";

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

describe("the watch: each container's change time, one level listed only when it changed", () => {
  const counting = () => {
    const lists: string[] = [];
    const fs: ChildrenFs = { stamp: diskChildrenFs.stamp, list: (d) => { lists.push(d); return diskChildrenFs.list(d); } };
    return { fs, lists };
  };

  test("at the first look: what srt-win hasn't recorded is new, less a link, a file at the top and what it leaves ungranted", () => {
    const home = temp();
    for (const d of ["Documents", "made-after-the-plan", "Temp", ".cargo"]) mkdirSync(join(home, d));
    writeFileSync(join(home, "notes.txt"), "x");
    writeFileSync(join(home, ".cargo", "config.toml"), "x");
    symlinkSync(join(home, "Documents"), join(home, "a-link"));
    const w = new NewFolderWatch(home);
    expect(w.seeded).toBe(false);
    const fresh = w.seed({ containers: [home, join(home, ".cargo")], recorded: new Set([join(home, "Documents").toLowerCase(), join(home, ".cargo").toLowerCase()]), ungranted: [join(home, "Temp")] });
    expect(fresh.sort()).toEqual([join(home, ".cargo", "config.toml"), join(home, "made-after-the-plan")].sort());
    expect(w.seeded).toBe(true);
    expect(w.size).toBe(2);
  });

  test("nothing changed: no listing at all; a new folder at the top or a new file below it is new once; a new link never", () => {
    const home = temp();
    mkdirSync(join(home, ".cargo"));
    const { fs, lists } = counting();
    const w = new NewFolderWatch(home, fs);
    w.seed({ containers: [home, join(home, ".cargo")], recorded: new Set([join(home, ".cargo").toLowerCase()]), ungranted: [] });
    lists.length = 0;
    expect(w.check()).toEqual([]);
    expect(lists).toEqual([]);
    mkdirSync(join(home, ".rustup"));
    mkdirSync(join(home, ".cargo", "registry"));
    writeFileSync(join(home, ".cargo", "credentials.toml"), "x");
    writeFileSync(join(home, "top.txt"), "x");
    symlinkSync(join(home, ".cargo"), join(home, "cargo-link"));
    expect(w.check().sort()).toEqual([join(home, ".cargo", "credentials.toml"), join(home, ".cargo", "registry"), join(home, ".rustup")].sort());
    expect(w.check()).toEqual([]);
    // A name removed and made again is not new (the next engine start grants it).
    rmSync(join(home, ".rustup"), { recursive: true });
    mkdirSync(join(home, ".rustup"));
    expect(w.check()).toEqual([]);
    w.reset();
    expect(w.seeded).toBe(false);
    expect(w.size).toBe(0);
  });

  test("a container that is gone is skipped; made again, it and what is in it are new (srt-win names it replaced and grants nothing in it)", () => {
    const home = temp();
    mkdirSync(join(home, ".m2"));
    const w = new NewFolderWatch(home);
    w.seed({ containers: [home, join(home, ".m2")], recorded: new Set([join(home, ".m2").toLowerCase()]), ungranted: [] });
    rmSync(join(home, ".m2"), { recursive: true });
    expect(w.check()).toEqual([]);
    mkdirSync(join(home, ".m2", "repository"), { recursive: true });
    expect(w.check().sort()).toEqual([join(home, ".m2"), join(home, ".m2", "repository")].sort());
  });
});

const BOT = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } as Extract<Caller, { kind: "session" }>;

/** A fake machine whose launcher answers `profile status --paths` with the home as srt-win's one container. */
function machine(refresh: { code: number; stdout?: string; stderr?: string }) {
  const home = temp();
  // What the engine makes at its first command (the home's temp folder, MOSS's own), there before the first look.
  for (const d of [join(home, ".moss", "git-template"), join(home, "AppData", "Local", "Temp")]) mkdirSync(d, { recursive: true });
  const held = new Set<string>();
  const leases: LeaseStore = { tryLock: (p) => (held.has(p) ? null : (held.add(p), { release: () => { held.delete(p); } })) };
  const execs: (readonly string[])[] = [];
  const files: Record<string, string> = { "moss-sb-aaaaaa-1.gen": "1".repeat(32), "moss-sb-aaaaaa-1.used": "", "moss-sb-aaaaaa-2.gen": "2".repeat(32), "moss-sb-aaaaaa-2.used": "" };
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
      if (argv[0] === "reg") return { code: 0, stdout: "    SandboxUserSid    REG_SZ    S-1-5-21-1002\r\n", stderr: "" };
      if (argv[1] === "user" && argv[2] === "status") return { code: 0, stdout: JSON.stringify({ persistent_grants: { state: "none", roots: [], pending: [] } }), stderr: "" };
      if (argv[1] === "profile" && argv[2] === "status" && argv.includes("--paths")) return { code: 0, stdout: status({ containers: [home, join(home, ".moss")], recorded: [join(home, "AppData"), join(home, ".moss", "git-template")] }), stderr: "" };
      if (argv[1] === "profile" && argv.includes("--refresh-children")) return { code: refresh.code, stdout: refresh.stdout ?? "", stderr: refresh.stderr ?? "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    readFile: (p) => (p.endsWith("S-1-5-21-1.json") ? marker : files[win32.basename(p)] ?? null),
    writeFile: (p, text) => { const k = win32.basename(p); if (!(k in files)) return false; files[k] = text; return true; },
    leaseTimeoutMs: 0,
    profileBusyPollMs: 1,
  };
  const fence = new MossFence({ home, mossHome: join(home, ".moss"), os: "windows" });
  const spawner = winFencedSpawner({ fence, deps, grantAhead: false });
  const run = () => spawner.run({ command: "echo hi", cwd: home, env: {}, timeoutMs: 1000, who: { caller: BOT } }).catch(() => undefined);
  const refreshes = () => execs.filter((a) => a.includes("--refresh-children"));
  return { home, execs, run, refreshes };
}

describe("the Windows spawner: srt-win's refresh only when something is new, and never in a command's way", () => {
  test("nothing new: no refresh; a new folder at the top: one refresh at the next command, before its session grant; then none", async () => {
    const m = machine({ code: 0, stdout: JSON.stringify({ containers: 0, granted: 1, files: 0, not_owned: [] }) });
    await m.run();
    expect(m.refreshes()).toHaveLength(0);
    mkdirSync(join(m.home, ".nuget"));
    await m.run();
    expect(m.refreshes()).toEqual([["C:\\srt-win.exe", "profile", "grant", "--refresh-children", "--quiet", "--json", "--only", join(m.home, ".nuget")]]);
    const refreshAt = m.execs.findIndex((a) => a.includes("--refresh-children"));
    const grantAt = m.execs.findIndex((a, i) => i > refreshAt && a[1] === "acl" && a[2] === "grant");
    expect(grantAt).toBeGreaterThan(refreshAt);
    await m.run();
    expect(m.refreshes()).toHaveLength(1);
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
