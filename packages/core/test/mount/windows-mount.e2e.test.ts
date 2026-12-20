// The Windows live folder end to end, as the daemon wires it: the engine's MountManager and WindowsStarter start the real
// helper (moss-mount.exe, WinFsp) in each bot's scratch folder, and a bot's Bash runs through the real launcher (srt-win)
// as a sandbox account the fence leased, which the lease hook names to the helper for that command alone. Another
// computer's folder is a plain folder here (a disk holder behind the real `mountRequests`, with the real write grants).
// Rows: a command with no live folder launches as today; the live folder is there at the bot's first command (list, read);
// a command's settled write grant lets it write, rename and delete there, and one without a grant changes nothing; a file
// tool's path in the bot's own home\<Computer> goes to that computer and is not refused; through the bot driver, a
// first command in PowerShell gets the folder and writes through it, and Read and Write of the folder's own path run on
// that computer; the other computer going offline ends the folder; the session's end takes it down.
//
// Runs only on Windows with MOSS_WIN_MOUNT_E2E=1 and WM_HELPER (the helper), in the standard user's own password task
// (Session 0, native/mount/ci/windows/session0.ps1). Lines start `[wme]`. It writes a throwaway MOSS home in that user's
// profile (`.moss-wme`) and a holder folder beside it, and removes both after; every file holds a dummy value.
// `MOSS_WIN_MOUNT_ABSENT=1` instead: WinFsp isn't installed here; the bot is told, once, what to install.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, realpathSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, openSync, writeSync, closeSync, ftruncateSync, utimesSync, readlinkSync } from "node:fs";
import { join, win32 } from "node:path";
import type { Caller, FileStat, TreeWalkEntry } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { windowsGrantsSettled } from "../../src/fence/win-fenced";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { liveMounts } from "../../src/fence/live-mounts";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { fileToolFenceRefusal, type FileFence } from "../../src/runtime-sdk/turn-loop/file-fence";
import { realPathOf } from "../../src/agents/memory";
import { MountManager, type MountSupport } from "../../src/mount/manager";
import { EngineGrants, RefusedChanges } from "../../src/mount/grants";
import { mountRequests } from "../../src/mount/requests";
import { liveFolderTreeTools } from "../../src/mount/live-folder-input";
import { setWindowsMountLeaser, WINFSP_MISSING, windowsLeaser, windowsMountPiece, windowsMountTreePath, WindowsStarter, winfspInstalled } from "../../src/mount/windows-mounts";
import { BotSessionDriver, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { botPaths } from "../../src/bots/paths";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import type { SessionMounts } from "../../src/mount/manager";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import type { Holder } from "../../src/tree/holder";

const run = process.platform === "win32" && process.env.MOSS_WIN_MOUNT_E2E === "1" && !!process.env.WM_HELPER;
const absent = process.platform === "win32" && process.env.MOSS_WIN_MOUNT_ABSENT === "1";
const helper = process.env.WM_HELPER ?? "";
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-wme");
const scratch = join(moss, "scratch");
const scratchA = join(scratch, "wma"), scratchB = join(scratch, "wmb");
const studio = join(home, "wme-studio");
const BOT_A = { kind: "session", sessionId: "b_wma", sessionKind: "bot", bot: "wma" } as Extract<Caller, { kind: "session" }>;
const BOT_B = { kind: "session", sessionId: "b_wmb", sessionKind: "bot", bot: "wmb" } as Extract<Caller, { kind: "session" }>;
const BOT_C = { kind: "session", sessionId: "b_wmc", sessionKind: "bot", bot: "wmc" } as Extract<Caller, { kind: "session" }>;
const say = (fact: string, value: unknown, detail = "") => console.log(`[wme] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const flat = (t: string) => t.replace(/\s+/g, " ").slice(0, 300);

/** Another computer's folder as a plain folder: the tree holder's calls on `home/Studio/…`, on `studio`. */
function diskHolder(root: string): Holder {
  const ids = new Map<string, string>();
  let next = 100;
  const real = (tree: string) => {
    const rest = tree.split("/").slice(2);
    if (rest.some((p) => p === ".." || p === "." || p === "")) throw new Error("not a plain path");
    return join(root, ...rest);
  };
  const idOf = (tree: string) => { let id = ids.get(tree); if (id === undefined) { id = String(next++); ids.set(tree, id); } return id; };
  const stat = (tree: string): FileStat | null => {
    let st;
    try { st = lstatSync(real(tree)); } catch { return null; }
    return { path: tree, type: st.isDirectory() ? "dir" : st.isFile() ? "file" : "other", size: st.isDirectory() ? 0 : st.size, modifiedAt: st.mtimeMs, executable: false, id: idOf(tree) } as FileStat;
  };
  const h = {
    stat: async (p: string) => stat(p),
    read: async (p: string, c: { offset?: number; length?: number }) => {
      const all = readFileSync(real(p));
      const from = c.offset ?? 0;
      return { encoding: "base64", data: all.subarray(from, c.length === undefined ? undefined : from + c.length).toString("base64") };
    },
    walk: async (p: string) => ({ entries: readdirSync(real(p)).map((n) => stat(`${p}/${n}`)).filter((e): e is FileStat => e !== null) as TreeWalkEntry[] }),
    list: async (p: string) => readdirSync(real(p)).map((n) => stat(`${p}/${n}`)).filter((e): e is FileStat => e !== null),
    writeAt: async (p: string, offset: number, d: { data: string }) => {
      const fd = openSync(real(p), "r+");
      try { writeSync(fd, Buffer.from(d.data, "base64"), 0, undefined, offset); } finally { closeSync(fd); }
      return stat(p)!;
    },
    create: async (p: string, c: { exclusive: boolean }) => { writeFileSync(real(p), "", { flag: c.exclusive ? "wx" : "w" }); return stat(p)!; },
    mkdir: async (p: string) => { mkdirSync(real(p)); },
    remove: async (p: string, c: { kind?: "file" | "dir" }) => { rmSync(real(p), { recursive: false, force: false, ...(c.kind === "dir" ? { recursive: true } : {}) }); },
    move: async (from: string, to: string) => {
      renameSync(real(from), real(to));
      const id = ids.get(from); if (id !== undefined) { ids.delete(from); ids.set(to, id); }
    },
    setattr: async (p: string, c: { size?: number; mtime?: number; atime?: number }) => {
      if (c.size !== undefined) { const fd = openSync(real(p), "r+"); try { ftruncateSync(fd, c.size); } finally { closeSync(fd); } }
      if (c.mtime !== undefined || c.atime !== undefined) { const st = statSync(real(p)); utimesSync(real(p), (c.atime ?? st.atimeMs) / 1000, (c.mtime ?? st.mtimeMs) / 1000); }
      return stat(p)!;
    },
    readlink: async (p: string) => readlinkSync(real(p)),
    symlink: async () => { throw new Error("no links here"); },
  };
  return h as unknown as Holder;
}

describe.skipIf(!absent)("WinFsp not installed (before it is)", () => {
  test("the bot is told once what to install; nothing is mounted", async () => {
    const installed = winfspInstalled();
    const piece = windowsMountPiece({ helper });
    say("WinFsp installed here", installed, JSON.stringify(piece));
    expect(installed).toBe(false);
    expect(piece).toEqual({ why: WINFSP_MISSING, tell: true });
    const s = join(home, ".moss-wme-absent", "scratch", "wma");
    mkdirSync(s, { recursive: true });
    try {
      let starts = 0;
      const m = new MountManager({
        os: "windows", live: liveMounts, others: () => [{ name: "Studio", online: true }], profileGuard: () => true,
        support: () => ("helper" in piece ? { scope: "session" } : { none: piece.why, ...(piece.tell === true ? { tell: true } : {}) }) as MountSupport,
        starter: { byHandle: true, start: async () => { starts++; throw new Error("never"); } },
      });
      await m.before("b_wma", s);
      const lines = m.notes("b_wma");
      say("what the bot is told", lines.join(" | "));
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain("install it from https://winfsp.dev");
      await m.before("b_wma", s);
      expect(m.notes("b_wma")).toEqual([]);
      expect(starts).toBe(0);
      await m.close("b_wma");
    } finally { rmSync(join(home, ".moss-wme-absent"), { recursive: true, force: true }); }
  });
});

describe.skipIf(!run)("a bot's live folder on Windows (the standard user's own task, Session 0)", () => {
  let fence: MossFence;
  let manager: MountManager;
  let starter: WindowsStarter;
  let online = true;
  const grants = new EngineGrants(() => Date.now());
  const held = new Map<string, string>();
  /** The requests the helpers sent, by method. */
  const asked = new Map<string, number>();
  const tools: Record<string, { bash: CoreToolDef; pwsh: CoreToolDef }> = {};
  const settingsOf = (caller: Extract<Caller, { kind: "session" }>, own: string) => () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(caller).policy(), {
    mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [own, join(moss, "bots", caller.bot!)], pathFolders: [],
  }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
  /** A bot's command as the driver runs it: its live folders made first (PreToolUse), then the fenced Bash. */
  const bash = async (who: Extract<Caller, { kind: "session" }>, own: string, command: string) => {
    await manager.before(who.sessionId, own);
    return (await tools[who.sessionId]!.bash.run({ command })).text;
  };

  beforeAll(() => {
    for (const d of [moss, studio]) rmSync(d, { recursive: true, force: true });
    for (const d of [scratchA, scratchB, join(scratch, "wmc"), join(moss, "bots", "wma", "memory"), join(moss, "bots", "wmb", "memory"), join(moss, "bots", "wmc", "memory"), join(moss, "run"), join(studio, "sub")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(studio, "a.txt"), "PROBE_VALUE=wme1\n");
    writeFileSync(join(studio, "sub", "b.txt"), "PROBE_VALUE=wme2\n");
    fence = new MossFence({ home, mossHome: moss });
    const holder = diskHolder(studio);
    starter = new WindowsStarter({
      helperPath: () => helper, writable: () => true, log: (l) => say("log", l),
      requests: (computer, sessions) => {
        const r = mountRequests({
          computer, grants, refused: new RefusedChanges(), sessions: () => manager.sessionsOf(sessions[0]!),
          reach: (_tree, session) => ({ holder, call: { as: { kind: "session", sessionId: session, sessionKind: "bot" } as Caller } }),
          commandOfLease: (lease) => held.get(lease.split("/")[0] ?? ""),
        });
        // Each request the helper sends, counted by method (the lookups row).
        return (method, params, signal) => { asked.set(method, (asked.get(method) ?? 0) + 1); return r(method, params, signal); };
      },
    });
    manager = new MountManager({
      os: "windows", live: liveMounts, others: () => [{ name: "Studio", online }], starter, profileGuard: () => true,
      support: () => ({ scope: "session" }), log: (l) => say("log", l),
    });
    setWindowsMountLeaser(windowsLeaser({
      starter, sessionsAt: (p) => manager.sessionsAt(p),
      takeGrants: (s, c) => { const k = grants.settledKey(s, c); if (k !== undefined) grants.take(k, k); return k; },
      releaseGrants: async (k) => { grants.release(k); },
      holds: (a, k) => { if (k === undefined) held.delete(a); else held.set(a, k); },
    }));
    for (const [who, own] of [[BOT_A, scratchA], [BOT_B, scratchB], [BOT_C, join(scratch, "wmc")]] as const) {
      const t = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: who, kind: "bot", cwd: () => own, sandbox: settingsOf(who, own), userHome: home, temp: fence.temp, mossHome: moss, wake: async () => {} });
      tools[who.sessionId] = { bash: t.find((x) => x.name === "Bash")!, pwsh: t.find((x) => x.name === "PowerShell")! };
    }
  });
  afterAll(async () => {
    setWindowsMountLeaser(undefined);
    await manager.endAll("the rows ended").catch(() => {});
    await windowsGrantsSettled().catch(() => {});
    for (const d of [moss, studio]) for (let i = 0; i < 10; i++) { try { rmSync(d, { recursive: true, force: true }); break; } catch { await Bun.sleep(1000); } }
  });

  test("a command with no live folder launches as today", async () => {
    const out = (await tools[BOT_B.sessionId]!.bash.run({ command: "echo plain-ok; echo rc=$?" })).text;
    say("no live folder: the command ran / mounts now", `${out.includes("plain-ok")} / ${starter.mounts().length}`, flat(out));
    expect(out).toContain("plain-ok");
    expect(starter.mounts().length).toBe(0);
  }, 600_000);

  test("the live folder is there at the bot's first command: it lists and reads the other environment's folder", async () => {
    const out = await bash(BOT_A, scratchA, "ls home/Studio; cat home/Studio/a.txt; cat home/Studio/sub/b.txt; echo rc=$?");
    const point = join(scratchA, "home", "Studio");
    say("first command: lists / reads / reads below / mounts", `${out.includes("a.txt") && out.includes("sub")} / ${out.includes("wme1")} / ${out.includes("wme2")} / ${starter.mounts().length}`, flat(out));
    say("the point is live in the engine's record", liveMounts.isPoint(point, "windows"));
    expect(out).toContain("a.txt");
    expect(out).toContain("wme1");
    expect(out).toContain("wme2");
    expect(liveMounts.isPoint(point, "windows")).toBe(true);
    // Its lease is let go once the command has ended.
    expect(held.size).toBe(0);
  }, 600_000);

  test("everyday speed: one ls and one cat through the live folder ask the other environment for few lookups", async () => {
    // Before the helper kept anything (its volume's FileInfoTimeout and DirInfoTimeout 0, no attributes kept), one ls and
    // one cat through home/Beta cost 27 mount.getattr (the computers unit on Windows, run 47335058795, row 165's trace).
    const before = new Map(asked);
    const out = await bash(BOT_A, scratchA, "ls home/Studio; cat home/Studio/a.txt; echo rc=$?");
    const n = (m: string) => (asked.get(m) ?? 0) - (before.get(m) ?? 0);
    say("lookups for one ls and one cat: mount.getattr / readdir / read (before the keep: 27 mount.getattr)", `${n("mount.getattr")} / ${n("mount.readdir")} / ${n("mount.read")}`, flat(out));
    expect(out).toContain("a.txt");
    expect(out).toContain("wme1");
    expect(n("mount.getattr")).toBeLessThan(27);
  }, 600_000);

  test("the engine's own account: a path in the live folder answers \"not there\" at once, so the engine's own checks of it go by its text", async () => {
    // The runtime's permission check resolves each path a call names as the engine's account; an answer of "refused" there
    // denied the call (the computers unit's rows 165 and 167), "not there" lets it resolve the path by its text.
    const p = join(scratchA, "home", "Studio", "a.txt");
    const t0 = Date.now();
    let code = "resolved";
    try { realpathSync(p); } catch (e) { code = String((e as NodeJS.ErrnoException).code); }
    const ms = Date.now() - t0;
    say("the engine's own account resolving a path in the live folder: answer / ms", `${code} / ${ms}`);
    expect(code).toBe("ENOENT");
    expect(ms).toBeLessThan(5_000);
  }, 600_000);

  test("a command's settled write grant lets it write, rename and delete there; one without a grant changes nothing", async () => {
    // A rename inside a folder too: Windows hands a rename's new name over with its folders in its own case (`SUB\\d.txt`),
    // which a rename at the top of the folder never shows (computers unit, run 47335058795, row 165).
    const cmd = "echo PROBE_VALUE=wme3 > home/Studio/new.txt; mv home/Studio/new.txt home/Studio/moved.txt; rm home/Studio/sub/b.txt; mkdir home/Studio/made; echo PROBE_VALUE=wme5 > home/Studio/sub/c.txt; mv home/Studio/sub/c.txt home/Studio/sub/d.txt; echo rc=$?";
    // What MountWrites.before settles in the driver's PreToolUse for exactly this command (the holder's grant).
    grants.settle(EngineGrants.key(BOT_A.sessionId, "toolu_w1", cmd), [{ id: "g1", session: BOT_A.sessionId, computer: "Studio", folder: "home/Studio", expiresAt: Date.now() + 600_000 }]);
    const out = await bash(BOT_A, scratchA, cmd);
    const moved = existsSync(join(studio, "moved.txt")) ? readFileSync(join(studio, "moved.txt"), "utf8") : "";
    const inSub = existsSync(join(studio, "sub", "d.txt")) ? readFileSync(join(studio, "sub", "d.txt"), "utf8") : "";
    say("granted: written and renamed / deleted / folder made / renamed inside a folder", `${moved.includes("wme3")} / ${!existsSync(join(studio, "sub", "b.txt"))} / ${existsSync(join(studio, "made"))} / ${inSub.includes("wme5") && !existsSync(join(studio, "sub", "c.txt"))}`, flat(out));
    expect(moved).toContain("wme3");
    expect(inSub).toContain("wme5");
    expect(existsSync(join(studio, "sub", "c.txt"))).toBe(false);
    expect(existsSync(join(studio, "new.txt"))).toBe(false);
    expect(existsSync(join(studio, "sub", "b.txt"))).toBe(false);
    expect(existsSync(join(studio, "made"))).toBe(true);
    const none = await bash(BOT_A, scratchA, "echo PROBE_VALUE=x > home/Studio/nogrant.txt; rm home/Studio/a.txt; echo rc=$?");
    say("no grant: nothing made / nothing removed", `${!existsSync(join(studio, "nogrant.txt"))} / ${existsSync(join(studio, "a.txt"))}`, flat(none));
    expect(existsSync(join(studio, "nogrant.txt"))).toBe(false);
    expect(existsSync(join(studio, "a.txt"))).toBe(true);
  }, 600_000);

  test("a file tool's path in the bot's own home\\Studio goes to that environment and is not refused by the file fence", async () => {
    await bash(BOT_B, scratchB, "echo b-ready");
    const own = join(scratchA, "home", "Studio", "a.txt"), other = join(scratchB, "home", "Studio", "a.txt");
    say("the bot's own point resolves to", realPathOf(own, scratchA));
    const routed = [own, "home\\Studio\\a.txt", "home/Studio/a.txt"].map((p) => windowsMountTreePath(liveMounts, "windows", p) ?? p);
    say("the file tools' tree path for the absolute, backslash and tree spellings", routed.join(" | "));
    expect(routed).toEqual(["home/Studio/a.txt", "home/Studio/a.txt", "home/Studio/a.txt"]);
    const ff: FileFence = { check: () => ({ allowed: true }), home: moss, os: "windows" };
    const read = fileToolFenceRefusal("Read", { file_path: own }, ff, scratchA);
    const write = fileToolFenceRefusal("Write", { file_path: join(scratchA, "home", "Studio", "w.txt"), content: "x" }, ff, scratchA);
    const others = fileToolFenceRefusal("Read", { file_path: other }, ff, scratchA);
    // Another bot's live folder of the same computer: the tree path of that computer, run there as THIS bot's own call
    // (its own grants and the holder's judgement), never through the other bot's mount.
    say("own Read / own Write / another bot's point (fence; tree path)", `${read ?? "works"} / ${write ?? "works"} / ${others ?? "not refused here"}; ${windowsMountTreePath(liveMounts, "windows", other)}`);
    expect(read).toBeUndefined();
    expect(write).toBeUndefined();
    expect(windowsMountTreePath(liveMounts, "windows", other)).toBe("home/Studio/a.txt");
  }, 600_000);

  test("through the bot driver: a first command in PowerShell gets the live folder and writes through it; Read and Write of the folder's own path run on Studio", async () => {
    const paths = botPaths(moss, "wmc");
    const bot: EffectiveBot = { id: "wmc", name: "Wmc", instructions: "x", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "wmc", sessionId: BOT_C.sessionId, kind: "bot", computer: "Here", paths, caller: BOT_C,
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    const mounts: SessionMounts = {
      canMount: () => manager.canMount(), homeHeld: () => false, before: (s, sc) => manager.before(s, sc), notes: (s) => manager.notes(s),
      folders: (s) => manager.folders(s), close: (s) => manager.close(s),
    };
    // MountWrites as the daemon wires it, with the holder's grant given at once (its card is the holder's).
    const writes: NonNullable<BotDriverDeps["mountWrites"]> = {
      before: async (w) => { grants.settle(EngineGrants.key(w.session, w.toolUseId, w.command), [{ id: `g-${w.toolUseId}`, session: w.session, computer: "Studio", folder: "home/Studio", expiresAt: Date.now() + 600_000 }]); },
      after: async (w) => { grants.release(EngineGrants.key(w.session, w.toolUseId, w.command)); return undefined; },
      dropSession: async (s) => { grants.dropSession(s); },
    };
    // Studio's tree tools (the other computer's side: tree paths only, as its own take them).
    const ran: string[] = [];
    const studioTools = {
      run: async (tool: string, input: unknown) => {
        const i = input as { file_path?: string; content?: string };
        const p = i.file_path ?? "";
        ran.push(`${tool} ${p}`);
        if (!p.startsWith("home/Studio/")) return { output: { error: "invalid", message: `${p} isn't in the folder tree` }, isError: true, computer: "Studio" };
        const real = join(studio, ...p.slice("home/Studio/".length).split("/"));
        if (tool === "Read") return { output: readFileSync(real, "utf8"), isError: false, computer: "Studio" };
        if (tool === "Write") { writeFileSync(real, i.content ?? ""); return { output: `wrote ${p}`, isError: false, computer: "Studio" }; }
        return { output: "no such tool", isError: true, computer: "Studio" };
      },
    };
    const treePath = (path: string) => windowsMountTreePath(liveMounts, "windows", path);
    const driver = new BotSessionDriver(ctx, {
      home: moss, spawn: (() => { throw new Error("no runtime in these rows"); }) as never, sandbox: () => ({}), log: (l) => say("driver", l),
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      mounts, mountWrites: writes,
      tree: {
        directory: { self: () => "Here", get: (n: string) => (n === "Studio" ? { name: "Studio", aliases: [], online: true, level: "auto" } : undefined) } as never,
        resolve: (path: string) => ({ computer: path.split("/")[1]!, path }), names: () => ["Here", "Studio"],
        mountTreePath: treePath, tools: liveFolderTreeTools(studioTools as never, treePath) as never,
      },
    });
    const h = driver.treeHooksForTest();
    const sig = () => new AbortController().signal;
    try {
      // The bot's first command is PowerShell: its PreToolUse makes the folder and settles the grants, then it runs, then its PostToolUse.
      const command = "Set-Content -LiteralPath home/Studio/ps.txt -Value PROBE_VALUE=wme4; Get-Content -LiteralPath home/Studio/a.txt";
      const pre = await h.preTool({ hook_event_name: "PreToolUse", tool_name: "PowerShell", tool_use_id: "toolu_ps1", tool_input: { command } }, "toolu_ps1", sig());
      const out = (await tools[BOT_C.sessionId]!.pwsh.run({ command })).text;
      await h.postTool({ hook_event_name: "PostToolUse", tool_name: "PowerShell", tool_use_id: "toolu_ps1", tool_input: { command }, tool_response: out }, "toolu_ps1", sig());
      const wrote = existsSync(join(studio, "ps.txt")) ? readFileSync(join(studio, "ps.txt"), "utf8") : "";
      say("PowerShell first: folder made / read / written", `${liveMounts.isPoint(join(paths.scratch, "home", "Studio"), "windows")} / ${out.includes("wme1")} / ${wrote.includes("wme4")}`, `${JSON.stringify(pre).slice(0, 200)} | ${flat(out)}`);
      expect(out).toContain("wme1");
      expect(wrote).toContain("wme4");
      // Read and Write given the folder's own path (absolute, and home\Studio\… with backslashes): sent to Studio as tree paths.
      const own = join(paths.scratch, "home", "Studio");
      const call = async (id: string, tool: string, input: Record<string, unknown>) => {
        const raw = { hook_event_name: "PreToolUse", tool_name: tool, tool_use_id: id, tool_input: input };
        const p = await h.preTool(raw, id, sig());
        if (JSON.stringify(p).includes("\"deny\"")) return JSON.stringify(p);
        return JSON.stringify(await h.handOff(raw, id, sig()));
      };
      const read = await call("toolu_r1", "Read", { file_path: join(own, "a.txt") });
      const readBs = await call("toolu_r2", "Read", { file_path: "home\\Studio\\a.txt" });
      const write = await call("toolu_w1", "Write", { file_path: join(own, "fw.txt"), content: "PROBE_VALUE=wme5" });
      say("file tools: Read absolute / Read backslash / Write absolute", `${read.includes("wme1")} / ${readBs.includes("wme1")} / ${existsSync(join(studio, "fw.txt"))}`, `${ran.join(", ")} | ${flat(read)}`);
      expect(read).toContain("wme1");
      expect(readBs).toContain("wme1");
      expect(readFileSync(join(studio, "fw.txt"), "utf8")).toBe("PROBE_VALUE=wme5");
      expect(ran).toEqual(["Read home/Studio/a.txt", "Read home/Studio/a.txt", "Write home/Studio/fw.txt"]);
    } finally {
      await driver.stop();
    }
    expect(existsSync(join(paths.scratch, "home", "Studio"))).toBe(false);
  }, 600_000);

  test("the other environment going offline ends the live folder; the session's end takes the other down", async () => {
    const pointA = join(scratchA, "home", "Studio"), pointB = join(scratchB, "home", "Studio");
    online = false;
    await manager.computersChanged();
    say("offline: A's point gone / live in the record", `${!existsSync(pointA)} / ${liveMounts.isPoint(pointA, "windows")}`);
    expect(liveMounts.isPoint(pointA, "windows")).toBe(false);
    expect(existsSync(pointA)).toBe(false);
    online = true;
    await manager.computersChanged();
    const back = await bash(BOT_A, scratchA, "cat home/Studio/a.txt");
    say("back online: the next command reads again", back.includes("wme1"), flat(back));
    expect(back).toContain("wme1");
    await manager.close(BOT_B.sessionId);
    say("B's session ended: its point gone / mounts left", `${!existsSync(pointB)} / ${starter.mounts().length}`);
    expect(existsSync(pointB)).toBe(false);
    await manager.close(BOT_A.sessionId);
    expect(existsSync(pointA)).toBe(false);
    expect(starter.mounts().length).toBe(0);
  }, 600_000);
});
