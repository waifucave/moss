// The session-scoped starter (src/mount/helper-starter.ts, lane XC's engine slice 2) with a fake helper that is this
// test's own client on the channel's real socket (so the kernel names this process as the peer): the token only on
// stdin, never on argv; live on hello and the ready byte; a helper that exits, never mounts or loses its link fails the
// start with a plain reason and is killed; `end` says mount.end and waits for the exit; a lost link or an exit is `gone`.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { HelperStarter, type SpawnedHelper } from "../../src/mount/helper-starter";

const POSIX = process.platform !== "win32";
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The run folder: this test process's own temp root itself (a folder under it would push a socket's path past the
 *  kernel's 104 bytes on macOS); its `mounts/` goes after each test. */
function runDir(): string {
  const d = tmpdir();
  dirs.push(join(d, "mounts"));
  return d;
}

type Behaviour = { hello?: boolean; ready?: boolean; exitAt?: "start" | "never"; stderr?: string; wrongToken?: boolean };

/** A fake helper: on its token it connects to `--socket`, says hello, and writes its ready byte, as told. */
function fakeSpawn(b: Behaviour, seen: { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } }) {
  return (argv: readonly string[]): SpawnedHelper => {
    seen.argv = argv;
    let exited = false;
    let exitWith!: (c: number | null) => void;
    const exit = new Promise<number | null>((r) => { exitWith = (c) => { exited = true; r(c); }; });
    let readyNow!: () => void;
    const ready = new Promise<void>((r) => { readyNow = r; });
    const socket = argv[argv.indexOf("--socket") + 1]!;
    return {
      pid: process.pid, running: () => !exited, exit, ready, stderr: () => b.stderr ?? "",
      kill: () => { seen.killed = true; if (!exited) exitWith(null); },
      giveToken: (line) => {
        if (b.exitAt === "start") { queueMicrotask(() => exitWith(2)); return; }
        void (async () => {
          const s = await Bun.connect({ unix: socket, socket: {
            data(_s, d) { const lines = new TextDecoder().decode(d).split("\n").filter((l) => l !== ""); seen.got.push(...lines); if (b.ready !== false) readyNow(); if (lines.some((l) => l.includes("\"mount.end\""))) exitWith(0); },
            close() { if (b.exitAt !== "never") exitWith(0); },
          } });
          seen.client = s;
          if (b.hello === false) return;
          const token = b.wrongToken ? "0".repeat(64) : line.trim();
          s.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "mount.hello", params: { protocol: MOUNT_PROTOCOL, token, os: "macos", mechanism: "nfs3" } })}\n`);
        })();
      },
    };
  };
}

function starter(run: string, b: Behaviour, seen: { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } }) {
  return new HelperStarter({
    runDir: run, helperPath: () => "/opt/moss/moss-mount", requests: () => async () => ({ ok: true }), writable: () => false,
    readyMs: 300, endMs: 200, spawn: fakeSpawn(b, seen), ...(POSIX ? { uid: process.getuid!() } : {}),
  });
}

describe("the session-scoped starter", () => {
  test("live on hello and the ready byte; the token only on stdin; the socket gone once taken", async () => {
    if (!POSIX) return;
    const run = runDir();
    const seen = { got: [] as string[], killed: false } as { argv?: readonly string[]; got: string[]; killed: boolean; client?: { end(): void } };
    const h = await starter(run, {}, seen).start({ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4", sessions: ["b_luna"] });
    expect(h.mountId).toMatch(/^m_[A-Za-z0-9_-]{16}$/);
    expect(seen.argv!.slice(0, 1)).toEqual(["/opt/moss/moss-mount"]);
    expect(seen.argv!.slice(3)).toEqual(["--mount", "/s/home/Studio", "--expect", "1:2,1:3,1:4", "--ready-fd", "3"]);
    expect(seen.argv!.some((a) => /^[0-9a-f]{64}$/.test(a))).toBe(false);
    const hello = JSON.parse(seen.got[0]!).result;
    expect(hello).toMatchObject({ mountId: h.mountId, computer: "Studio", writable: false });
    expect(readdirSync(join(run, "mounts"))).toEqual([]);
    await h.end("the session ended");
    expect(seen.killed).toBe(false); // it exited on mount.end, as a helper does
    expect(seen.got.map((l) => JSON.parse(l).method)).toContain("mount.end");
  });

  test("a helper that exits at once: the start fails with its stderr's first line", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    await expect(starter(runDir(), { exitAt: "start", stderr: "\nmount_nfs: can't mount: Operation not permitted\nmore" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] }))
      .rejects.toThrow("mount_nfs: can't mount: Operation not permitted");
  });

  test("a helper that never mounts: killed at the deadline, the start fails plainly, nothing left listening", async () => {
    if (!POSIX) return;
    const run = runDir();
    const seen = { got: [] as string[], killed: false };
    await expect(starter(run, { ready: false, exitAt: "never" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] })).rejects.toThrow("didn't mount in time");
    expect(seen.killed).toBe(true);
    expect(existsSync(join(run, "mounts")) ? readdirSync(join(run, "mounts")) : []).toEqual([]);
  });

  test("a wrong token: the link ends, the start fails, the helper is killed", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false };
    await expect(starter(runDir(), { wrongToken: true, ready: false, exitAt: "never" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] })).rejects.toThrow("link ended");
    expect(seen.killed).toBe(true);
  });

  test("a live mount whose link is lost is gone, and its helper killed", async () => {
    if (!POSIX) return;
    const seen = { got: [] as string[], killed: false } as { got: string[]; killed: boolean; client?: { end(): void } };
    const h = await starter(runDir(), { exitAt: "never" }, seen).start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] });
    seen.client!.end();
    expect(await h.gone).toBe("the helper's link closed");
    expect(seen.killed).toBe(true);
  });

  test("no helper for this computer: refused before anything is made", async () => {
    const run = runDir();
    const s = new HelperStarter({ runDir: run, helperPath: () => undefined, requests: () => async () => ({}), writable: () => false });
    await expect(s.start({ computer: "Studio", point: "/p", expect: "1:2,1:3,1:4", sessions: [] })).rejects.toThrow("no mount helper");
    expect(existsSync(join(run, "mounts"))).toBe(false);
  });
});
