// `host.ready` comes from the installed host's own program (Windows and Linux; macOS names the signed program at the hello). Real
// processes: the installed host (a copy of this runtime placed where the apps' records say the host is) is accepted, and a stand-in
// (the runtime under its own name) that holds the token and says hello as the host is refused without touching the real host's start.
// It runs in the tree job on Windows and Linux (Windows through OpenProcess + QueryFullProcessImageNameW), and is a no-op on macOS.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppInstallRecord } from "@waifucave/moss-protocol";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeHostWorld } from "../../src/contracts/fakes/host-supervisor";
import { hostDoor } from "../../src/host/door";
import { EngineHostSupervisor } from "../../src/host/supervisor";
import { EngineTabFrames } from "../../src/host/tab-frames";
import { hostImageCheck, imageForm, peerImage } from "../../src/host/host-image";
import type { MossConn } from "../../src/ipc/moss";
import { hostExecutables } from "../../src/platform/login/host-exe";

const os = process.platform === "win32" ? "win32" : process.platform === "linux" ? "linux" : "darwin";
const temps: string[] = [];
const kids: { kill(): void }[] = [];
afterAll(() => { for (const k of kids) { try { k.kill(); } catch { /* gone */ } } for (const t of temps) rmSync(t, { recursive: true, force: true }); });

/** A running process whose program is the file at `exe`, up (its image is the file's, not this runner's from before the exec). */
async function run(exe: string): Promise<number> {
  const child = Bun.spawn([exe, "-e", 'console.log("up"); setTimeout(() => {}, 60000)'], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  kids.push(child);
  const reader = child.stdout.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain("up");
  return child.pid;
}

function install() {
  const root = mkdtempSync(join(tmpdir(), "moss-host-image-"));
  temps.push(root);
  const folder = join(root, "moss-code-install");
  mkdirSync(folder, { recursive: true });
  const exe = join(folder, os === "win32" ? "MOSS Code.exe" : "moss-code");
  copyFileSync(process.execPath, exe);
  const home = join(root, "home");
  mkdirSync(join(home, "apps"), { recursive: true });
  const rec: AppInstallRecord = { record: 1, program: "code", bundlePath: folder, release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1 };
  writeFileSync(join(home, "apps", "code.json"), JSON.stringify(rec));
  return { root, folder, exe, home };
}

describe("a host.ready is the installed host's own program", () => {
  test("the installed host is accepted and a stand-in refused, by the pid's own image", async () => {
    if (os === "darwin") return;
    const { exe, home } = install();
    const hostPid = await run(exe);
    const standInPid = await run(process.execPath);
    expect(imageForm(peerImage(hostPid, os)!, os)).toBe(imageForm(exe, os));
    expect(imageForm(peerImage(standInPid, os)!, os)).toBe(imageForm(process.execPath, os));
    // The installed host's path comes from the apps' record, as the engine's own start finds it.
    expect(hostExecutables(home, os).map((h) => imageForm(h.bin, os))).toEqual([imageForm(exe, os)]);
    const check = hostImageCheck({ home, os, dist: true, env: {} });
    expect(check(hostPid)).toEqual({ ok: true });
    const refused = check(standInPid);
    expect(refused.ok).toBe(false);
    expect(check(undefined).ok).toBe(false);
    expect(check(0).ok).toBe(false);
    // A pid that is gone names no program: refused.
    expect(check(2 ** 22 - 3).ok).toBe(false);
  }, 30_000);

  test("a release build never takes MOSS_HOST_COMMAND or a peer when no host is installed; a development build does, and says so once", async () => {
    if (os === "darwin") return;
    const { exe, home } = install();
    const standInPid = await run(process.execPath);
    const lines: string[] = [];
    const env = { MOSS_HOST_COMMAND: JSON.stringify([process.execPath, "host.js"]) };
    // Release: the command is ignored, the stand-in refused; and with no host installed nothing is known to compare with.
    expect(hostImageCheck({ home, os, dist: true, env })(standInPid).ok).toBe(false);
    expect(hostImageCheck({ home: join(home, "none"), os, dist: true, env })(standInPid).ok).toBe(false);
    // Development: the checkout's own host command is the host; with no installed host at all, any peer is taken (logged once).
    expect(hostImageCheck({ home, os, dist: false, env })(standInPid)).toEqual({ ok: true });
    const loose = hostImageCheck({ home: join(home, "none"), os, dist: false, env: {}, log: (l) => lines.push(l) });
    expect(loose(standInPid).ok).toBe(true);
    expect(loose(undefined).ok).toBe(true);
    expect(lines).toHaveLength(1);
    // A development build with a host installed still refuses a stand-in that is not the installed one or the checkout's command.
    expect(hostImageCheck({ home, os, dist: false, env: {} })(standInPid).ok).toBe(false);
    expect(hostImageCheck({ home, os, dist: false, env: {} })(await run(exe)).ok).toBe(true);
  }, 30_000);

  test("the door refuses a stand-in's host.ready before anything is recorded: the real host's start is not held back, and its own ready is taken", async () => {
    if (os === "darwin") return;
    const { exe, home } = install();
    const hostPid = await run(exe);
    const standInPid = await run(process.execPath);
    const clock = new FakeClock();
    const world = new FakeHostWorld();
    const app: AppInstallRecord = { record: 1, program: "code", bundlePath: "/x", release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1 };
    world.app = app;
    const supervisor = new EngineHostSupervisor({ clock, world });
    const conns: MossConn[] = [];
    const ask = async () => ({ ok: true });
    const lines: string[] = [];
    const door = hostDoor({
      supervisor, frames: new EngineTabFrames({ connections: () => conns, ask, viewport: () => undefined, now: () => 1 }), ask, now: () => 1, lockPid: () => null,
      emit: () => {}, midWork: () => ({ turns: 0, agents: 0, routines: 0 }), openApp: async () => {}, quitEverything: () => {}, tab: () => undefined, log: (l) => lines.push(l),
      hostImage: hostImageCheck({ home, os, dist: true, env: {} }),
    });
    let id = 1;
    const conn = (peerPid: number | undefined): MossConn => ({
      connId: id++, role: "app", caller: { kind: "user", client: "app" } as MossConn["caller"], features: [], clientName: "host", surface: "host", program: "host",
      areas: new Set(), follows: new Map(), send: () => "1", notify: () => {}, ...(peerPid !== undefined ? { peerPid } : {}),
    });
    const ready = { release: "1.111.1", bundlePath: "/x", safeMode: false, parts: { surfaces: 1, background: 0, tabs: [] } };
    const call = (c: MossConn) => Promise.resolve().then(() => door.handlers["host.ready"]!(c, ready));
    await supervisor.boot();
    const before = supervisor.status().state;
    // The stand-in: refused, nothing recorded.
    await expect(call(conn(standInPid))).rejects.toThrow("installed host program's alone");
    await expect(call(conn(undefined))).rejects.toThrow("installed host program's alone");
    expect(door.hostConn()).toBeUndefined();
    expect(supervisor.status().state).toBe(before);
    expect(supervisor.status().state).not.toBe("running");
    expect(lines.filter((l) => l.includes("was refused"))).toHaveLength(2);
    // The real host's own ready is taken at once, never "another host connection is still live".
    expect(await call(conn(hostPid))).toEqual({ ok: true });
    expect(supervisor.status().state).toBe("running");
  }, 30_000);

  test("imageForm: a deleted-on-update suffix, case and slashes on Windows", () => {
    expect(imageForm("/opt/moss-code/moss-code (deleted)", "linux")).toBe("/opt/moss-code/moss-code");
    expect(imageForm("C:/Program Files/MOSS Code/MOSS Code.exe", "win32")).toBe("c:\\program files\\moss code\\moss code.exe");
  });

  test("the verdicts, with the images given (every OS runs this row): macOS is the signed program's, Linux and Windows the installed file's", () => {
    const images: Record<number, string | null> = { 10: "/opt/moss-code/moss-code", 11: "/tmp/stand-in", 12: "/opt/moss-code/moss-code (deleted)", 13: null };
    const base = { home: "/h", dist: true, env: {}, installed: () => ["/opt/moss-code/moss-code"], imageOf: (p: number) => images[p] ?? null } as const;
    const linux = hostImageCheck({ ...base, os: "linux" });
    expect(linux(10)).toEqual({ ok: true });
    expect(linux(12)).toEqual({ ok: true });
    expect([linux(11).ok, linux(13).ok, linux(undefined).ok, linux(99).ok]).toEqual([false, false, false, false]);
    const win = hostImageCheck({ ...base, os: "win32", installed: () => ["C:\\Apps\\MOSS Code\\MOSS Code.exe"], imageOf: (p) => (p === 1 ? "c:\\apps\\moss code\\MOSS CODE.EXE" : "C:\\Evil\\x.exe") });
    expect(win(1)).toEqual({ ok: true });
    expect(win(2).ok).toBe(false);
    expect(hostImageCheck({ ...base, os: "darwin" })(11)).toEqual({ ok: true });
  });
});
