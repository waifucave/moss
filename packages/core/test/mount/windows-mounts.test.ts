// The Windows live folder's engine side (src/mount/windows-mounts.ts) with a fake helper on its standard input and
// output: live once it says hello and mount.mounted; the token only on stdin; a lease sends mount.callers and settles
// on mount.callersApplied; the lease is let go after its last holder; a helper that exits fails the start with its
// sentence; WinFsp absent is a sentence naming what to install; no job, no helper.
import { describe, expect, test } from "bun:test";
import { MOUNT_DEADLINE, MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { LiveMounts } from "../../src/fence/live-mounts";
import { liveFolderInput, liveFolderTreeTools } from "../../src/mount/live-folder-input";
import { LeaseLate, leaseLateLine, WINFSP_MISSING, WindowsStarter, windowsLeaser, windowsMountPiece, windowsMountPieceAsync, windowsMountTreePath, winfspInstallDirOf, winfspInstalled, type HelperJob, type WinHelper } from "../../src/mount/windows-mounts";

const ACCOUNT = "S-1-5-21-1111111111-2222222222-3333333333-1013";
const SCRATCH = "C:\\Users\\p\\.moss\\scratch\\luna";
const POINT = `${SCRATCH}\\home\\Studio`;

type Fake = { argv?: readonly string[]; stdin: string[]; sent: Record<string, unknown>[]; killed: boolean; die(code: number | null): void; reply(msg: unknown): void };

/** A helper that, on its token, says hello, then mount.mounted, and applies every mount.callers it is sent. */
function fakeSpawn(f: Fake, b: { exitAtStart?: string; noApply?: boolean } = {}) {
  return (argv: readonly string[]): WinHelper => {
    f.argv = argv;
    let exited = false;
    let exitWith!: (c: number | null) => void;
    const exit = new Promise<number | null>((r) => { exitWith = (c) => { exited = true; r(c); }; });
    f.die = (c) => { if (!exited) exitWith(c); };
    let onData: (c: Uint8Array) => void = () => {};
    let id = 0;
    const send = (m: unknown) => onData(new TextEncoder().encode(`${JSON.stringify(m)}\n`));
    f.reply = send;
    return {
      pid: 4242, running: () => !exited, exit, stderr: () => b.exitAtStart ?? "",
      kill: () => { f.killed = true; if (!exited) exitWith(null); },
      onData: (fn) => { onData = fn; },
      write: (bytes) => {
        const text = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
        for (const line of text.split("\n").filter((l) => l !== "")) {
          if (f.stdin.length === 0) {
            f.stdin.push(line);
            if (b.exitAtStart !== undefined) { queueMicrotask(() => exitWith(3)); continue; }
            queueMicrotask(() => {
              send({ jsonrpc: "2.0", id: id++, method: "mount.hello", params: { protocol: MOUNT_PROTOCOL, token: line, os: "windows", mechanism: "winfsp" } });
              send({ jsonrpc: "2.0", id: id++, method: "mount.mounted", params: { mountPoint: POINT, fstype: "winfsp", source: "\\Device\\Volume{0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b}\\" } });
            });
            continue;
          }
          f.stdin.push(line);
          const m = JSON.parse(line) as { method?: string; params?: { generation?: number } };
          f.sent.push(m as Record<string, unknown>);
          if (m.method === "mount.callers" && !b.noApply) queueMicrotask(() => send({ jsonrpc: "2.0", id: id++, method: "mount.callersApplied", params: { generation: m.params!.generation } }));
          if (m.method === "mount.end") queueMicrotask(() => exitWith(0));
        }
      },
    };
  };
}

function fake(): Fake {
  return { stdin: [], sent: [], killed: false, die: () => {}, reply: () => {} };
}

function job(seen: { closed: boolean; assigned?: number }): () => HelperJob {
  return () => ({ assign: (pid) => { seen.assigned = pid; return true; }, close: () => { seen.closed = true; } });
}

function starter(f: Fake, j: { closed: boolean; assigned?: number }, b: { exitAtStart?: string; noApply?: boolean } = {}) {
  return new WindowsStarter({
    helperPath: () => "C:\\Program Files\\MOSS\\moss-mount.exe", requests: () => async () => ({ ok: true }), writable: () => true,
    spawn: fakeSpawn(f, b), job: job(j), readyMs: 500, endMs: 200, appliedMs: 200,
  });
}

describe("the Windows starter", () => {
  test("live on hello and mount.mounted, inside the engine's job; the token only on stdin; end says mount.end", async () => {
    const f = fake(), j = { closed: false } as { closed: boolean; assigned?: number };
    const s = starter(f, j);
    const m = await s.start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    expect(f.argv).toEqual(["C:\\Program Files\\MOSS\\moss-mount.exe", "--mount", POINT, "--expect", "1:2,1:3"]);
    expect(f.stdin[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(f.argv!.includes(f.stdin[0]!)).toBe(false);
    expect(j.assigned).toBe(4242);
    expect(s.mounts().length).toBe(1);
    expect(m.alive()).toBe(true);
    await m.end("the session ended");
    expect(f.sent.map((x) => x.method)).toContain("mount.end");
    expect(j.closed).toBe(true);
    expect(s.mounts().length).toBe(0);
  });

  test("a Windows link's hello says the long deadline, 55000 ms a request", async () => {
    const f = fake(), j = { closed: false };
    const m = await starter(f, j).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    const hello = f.sent.find((x) => x["id"] === 0 && x["result"] !== undefined)!.result as { deadlineMs: number };
    expect(hello.deadlineMs).toBe(55_000);
    expect(MOUNT_DEADLINE.windowsEngineMs).toBe(55_000);
    await m.end("done");
  });

  test("a lease sends the account and settles once applied; let go after its last holder", async () => {
    const f = fake(), j = { closed: false };
    const m = await starter(f, j).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    const a = await m.lease(ACCOUNT);
    const b = await m.lease(ACCOUNT);
    const callers = f.sent.filter((x) => x.method === "mount.callers").map((x) => (x.params as { callers: unknown[] }).callers);
    expect(callers).toEqual([[{ sid: `${ACCOUNT}/*`, access: "rw" }]]);
    await a();
    expect(f.sent.filter((x) => x.method === "mount.callers").length).toBe(1); // still held by b
    await b();
    const last = f.sent.filter((x) => x.method === "mount.callers").at(-1)!.params as { callers: unknown[]; generation: number };
    expect(last.callers).toEqual([]);
    expect(last.generation).toBe(2);
    await m.end("done");
  });

  test("a lease the helper never applies is refused in time; not an account SID is refused", async () => {
    const f = fake(), j = { closed: false };
    const m = await starter(f, j, { noApply: true }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    await expect(m.lease(ACCOUNT)).rejects.toThrow("didn't take the command's account in time");
    await expect(m.lease("S-1-5-18")).rejects.toThrow("not a sandbox account's SID");
    await m.end("done");
  });

  test("a late lease stays held and is taken when its answer comes: the next command holding it waits for nothing, and it comes off with its command", async () => {
    const f = fake(), j = { closed: false };
    const m = await starter(f, j, { noApply: true }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    const applied = (g: unknown) => f.reply({ jsonrpc: "2.0", id: 900 + Number(g), method: "mount.callersApplied", params: { generation: g } });
    const lastCallers = () => f.sent.filter((x) => x.method === "mount.callers").at(-1)!.params as { generation: number; callers: { sid: string }[] };
    const first = await m.lease(ACCOUNT).catch((e: unknown) => e);
    expect(first).toBeInstanceOf(LeaseLate);
    expect(lastCallers().callers).toEqual([{ sid: `${ACCOUNT}/*`, access: "rw" } as never]);
    // The helper's answer comes late: the account is in force, and a command holding it now waits for nothing.
    applied(lastCallers().generation);
    const t0 = Date.now();
    const second = await m.lease(ACCOUNT);
    expect(Date.now() - t0).toBeLessThan(100);
    expect(f.sent.filter((x) => x.method === "mount.callers").length).toBe(1);
    // Both let go: the account is taken off (one generation, answered), and the helper is not ended.
    await (first as LeaseLate).letGo();
    const off = second();
    await Promise.resolve();
    expect(lastCallers().callers).toEqual([]);
    applied(lastCallers().generation);
    await off;
    expect(f.killed).toBe(false);
    await m.end("done");
  });

  test("a helper that exits at start fails it with its own sentence, and its job is closed", async () => {
    const f = fake(), j = { closed: false };
    await expect(starter(f, j, { exitAtStart: "moss-mount: WinFsp isn't installed\n" }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] })).rejects.toThrow("WinFsp isn't installed");
    expect(j.closed).toBe(true);
  });

  test("a refusal behind a test build's trace lines: the reason is the refusal line, not the trace", async () => {
    const f = fake(), j = { closed: false };
    const err = "moss-mount trace: stage hello answered at +3 ms\r\nmoss-mount: the mount was refused (input/output error)\r\n";
    await expect(starter(f, j, { exitAtStart: err }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] })).rejects.toThrow("the mount was refused (input/output error)");
  });

  const STATUS = "moss-mount: deadline 2000 ms a request, the kernel's limit 9000 ms a request\r\nmoss-mount: hardened: ok\r\nmoss-mount: kept for 1000 ms: file information and attributes (security and listings never)\r\n";

  test("a refusal behind the deadline/hardened/kept-for lines is the reason the manager retries", async () => {
    const f = fake(), j = { closed: false };
    const why = await starter(f, j, { exitAtStart: `${STATUS}moss-mount: the mount was refused (input/output error)\r\n` }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] }).then(() => "", (e: Error) => e.message);
    expect(why).toBe("the mount was refused (input/output error)");
    expect(/mount was refused|input\/output error|timed out/i.test(why)).toBe(true);
  });

  test("stderr of only trace and status lines: the exit-code text shows, never a status line", async () => {
    const f = fake(), j = { closed: false };
    const why = await starter(f, j, { exitAtStart: `moss-mount trace: stage hello answered at +3 ms\r\n${STATUS}` }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] }).then(() => "", (e: Error) => e.message);
    expect(why).toBe("the mount helper exited (3)");
  });

  test("a final failure behind status lines shows its own error, never a status line", async () => {
    const f = fake(), j = { closed: false };
    const why = await starter(f, j, { exitAtStart: `${STATUS}moss-mount: creating the volume: NTSTATUS 0xc0000001\r\n` }).start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] }).then(() => "", (e: Error) => e.message);
    expect(why).toBe("creating the volume: NTSTATUS 0xc0000001");
    expect(/mount was refused|input\/output error|timed out/i.test(why)).toBe(false);
  });

  test("no job for the helper: no helper is started", async () => {
    const f = fake();
    const s = new WindowsStarter({ helperPath: () => "C:\\m.exe", requests: () => async () => ({ ok: true }), writable: () => true, spawn: fakeSpawn(f), job: () => null });
    await expect(s.start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] })).rejects.toThrow("a job of its own");
    expect(f.argv).toBeUndefined();
  });

  test("clearLeftover: exit 0 is cleared, anything else a plain sentence", async () => {
    const ok = new WindowsStarter({ helperPath: () => "C:\\m.exe", requests: () => async () => ({}), writable: () => true, run: async (argv) => { expect(argv).toEqual(["C:\\m.exe", "--clear-leftover", "--mount", POINT, "--expect", "1:2,1:3"]); return { code: 0, out: "" }; } });
    expect(await ok.clearLeftover({ point: POINT, expect: "1:2,1:3" })).toBe(true);
    const left = new WindowsStarter({ helperPath: () => "C:\\m.exe", requests: () => async () => ({}), writable: () => true, run: async () => ({ code: 4, out: "clear-leftover: a live folder is there\n" }) });
    expect(await left.clearLeftover({ point: POINT, expect: "1:2,1:3" })).toBe("home/Studio in your scratch folder couldn't be cleared (a live folder is there)");
  });
});

describe("the fence's lease hook", () => {
  test("a session with a live folder: its command's account leased and its grants taken; let go after", async () => {
    const f = fake(), j = { closed: false };
    const s = starter(f, j);
    const m = await s.start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    const held: [string, string | undefined][] = [];
    const released: string[] = [];
    const hook = windowsLeaser({
      starter: s, sessionsAt: () => ["b_luna"],
      takeGrants: (session, command) => (session === "b_luna" && command === "cp a b" ? "k1" : undefined),
      releaseGrants: async (k) => { released.push(k); },
      holds: (a, k) => { held.push([a, k]); },
    });
    const let1 = await hook({ kind: "session", sessionId: "b_luna" } as never, ACCOUNT, "cp a b");
    expect(let1).not.toBeNull();
    expect(held).toEqual([[ACCOUNT, "k1"]]);
    await let1!();
    expect(held.at(-1)).toEqual([ACCOUNT, undefined]);
    expect(released).toEqual(["k1"]);
    // Another session, or no session: launched as before.
    expect(await hook({ kind: "session", sessionId: "b_other" } as never, ACCOUNT, "ls")).toBeNull();
    expect(await windowsLeaser({ starter: s, sessionsAt: () => [], holds: () => {} })({ kind: "session", sessionId: "b_luna" } as never, ACCOUNT, "ls")).toBeNull();
    await m.end("done");
  });

  test("a lease the helper doesn't take in time: the command still runs and the session is told one line beside its result", async () => {
    const f = fake(), j = { closed: false };
    const s = starter(f, j, { noApply: true });
    const m = await s.start({ computer: "Studio", point: POINT, expect: "1:2,1:3", sessions: ["b_luna"] });
    const told: [string, string][] = [];
    const hook = windowsLeaser({ starter: s, sessionsAt: () => ["b_luna"], holds: () => {}, tell: (session, line) => { told.push([session, line]); } });
    const let1 = await hook({ kind: "session", sessionId: "b_luna" } as never, ACCOUNT, "type seed.txt");
    expect(let1).not.toBeNull();
    expect(told).toEqual([["b_luna", leaseLateLine("Studio")]]);
    expect(leaseLateLine("Studio")).toBe("home\\Studio wasn't ready for that command (its live folder didn't take the command in time), so files there may have been refused: run it again.");
    await let1!();
    await m.end("done");
  });
});

describe("this environment's Windows piece", () => {
  test("a fresh helper lookup sees removal between commands and checks WinFsp only with a helper", async () => {
    let present = true, reads = 0;
    const probe = () => windowsMountPieceAsync({ helper: "C:\\m.exe", exists: async () => present, installed: async () => { reads++; return true; } });
    expect(await probe()).toEqual({ helper: "C:\\m.exe" });
    present = false;
    expect(await probe()).toEqual({ why: "no mount helper is installed beside the engine" });
    expect(reads).toBe(1);
  });

  test("WinFsp absent is a sentence naming what to install, told to the bot; no helper is a plain none", () => {
    expect(windowsMountPiece({ helper: "C:\\m.exe", exists: () => true, installed: () => false })).toEqual({ why: WINFSP_MISSING, tell: true });
    expect(WINFSP_MISSING).toContain("https://winfsp.dev");
    expect(windowsMountPiece({ helper: "C:\\m.exe", exists: () => false, installed: () => true })).toEqual({ why: "no mount helper is installed beside the engine" });
    expect(windowsMountPiece({ helper: "C:\\m.exe", exists: () => true, installed: () => true })).toEqual({ helper: "C:\\m.exe" });
  });

  test("WinFsp found by its DLL in the folder its installer recorded", () => {
    const dir = "D:\\Tools\\WinFsp\\";
    expect(winfspInstalled({ installDir: () => dir, exists: (p) => p === "D:\\Tools\\WinFsp\\bin\\winfsp-x64.dll" })).toBe(true);
    expect(winfspInstalled({ installDir: () => dir, exists: () => false })).toBe(false);
    expect(winfspInstalled({ installDir: () => null, exists: () => true })).toBe(false);
    const record = Buffer.from("C:\\Program Files (x86)\\WinFsp\\\0", "utf16le");
    expect(winfspInstallDirOf(record, record.length)).toBe("C:\\Program Files (x86)\\WinFsp\\");
    expect(winfspInstallDirOf(record, record.length - 2)).toBeNull();
    expect(winfspInstallDirOf(record, 0)).toBeNull();
    expect(winfspInstallDirOf(record, record.length + 2)).toBeNull();
  });

  test("a file tool's path in a live folder, as the tree names it: absolute, or home\\<Environment>\\… with backslashes", () => {
    const live = new LiveMounts();
    live.add({ point: `${SCRATCH}\\home\\Studio`, computer: "Studio", session: "b_luna" });
    const fake = { treePathOf: (p: string) => (p.startsWith(`${SCRATCH}\\home\\Studio\\`) ? `home/Studio/${p.slice(SCRATCH.length + 13).replace(/\\/g, "/")}` : undefined), points: () => live.points() };
    expect(windowsMountTreePath(fake, "windows", `${SCRATCH}\\home\\Studio\\a\\b.txt`)).toBe("home/Studio/a/b.txt");
    expect(windowsMountTreePath(fake, "windows", "home\\studio\\a\\b.txt")).toBe("home/Studio/a/b.txt");
    expect(windowsMountTreePath(fake, "windows", "home\\Studio")).toBe("home/Studio");
    expect(windowsMountTreePath(fake, "windows", "home\\notes.txt")).toBeUndefined();
    expect(windowsMountTreePath(fake, "windows", "home\\Laptop\\a.txt")).toBeUndefined();
    expect(windowsMountTreePath(fake, "linux", "home\\Studio\\a.txt")).toBeUndefined();
  });
});

describe("a file tool's call handed to the environment that holds a live folder", () => {
  test("each path naming a live folder goes as its tree path; anything else as it was", async () => {
    const tp = (p: string) => (p.startsWith(POINT) ? `home/Studio${p.slice(POINT.length).replace(/\\/g, "/")}` : p.startsWith("home\\Studio") ? `home/Studio${p.slice(11).replace(/\\/g, "/")}` : undefined);
    expect(liveFolderInput({ file_path: `${POINT}\\a.txt`, content: "x" }, tp)).toEqual({ file_path: "home/Studio/a.txt", content: "x" });
    expect(liveFolderInput({ path: "home\\Studio\\sub", pattern: "*.ts" }, tp)).toEqual({ path: "home/Studio/sub", pattern: "*.ts" });
    const plain = { file_path: "home/Studio/a.txt" };
    expect(liveFolderInput(plain, tp)).toBe(plain);
    expect(liveFolderInput({ command: "ls" }, tp)).toEqual({ command: "ls" });
    const ran: unknown[] = [];
    const tools = liveFolderTreeTools({ run: async (_t: string, input: unknown, _c: number) => { ran.push(input); return "ok"; } }, tp);
    expect(await tools.run("Read", { file_path: `${POINT}\\a.txt` }, 1)).toBe("ok");
    expect(ran).toEqual([{ file_path: "home/Studio/a.txt" }]);
    expect(tools.fetchShownLocally).toBeUndefined();
  });
});
