// `host.ready` comes from the installed host's own program (Windows and Linux; macOS names the signed program at the hello). Real
// processes: the installed host (a copy of this runtime placed where the apps' records say the host is) is accepted, and a stand-in
// (the runtime under its own name) that holds the token and says hello as the host is refused without touching the real host's start.
// It runs in the tree job on Windows and Linux (Windows through OpenProcess + QueryFullProcessImageNameW), and is a no-op on macOS.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppInstallRecord } from "@waifucave/moss-protocol";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeHostWorld } from "../../src/contracts/fakes/host-supervisor";
import { hostDoor } from "../../src/host/door";
import { EngineHostSupervisor } from "../../src/host/supervisor";
import { EngineTabFrames } from "../../src/host/tab-frames";
import { hostImageCheck } from "../../src/host/host-image";
import { fileIdentity, peerImageIdentity } from "../../src/platform/image-identity";
import type { MossConn } from "../../src/ipc/moss";
import { hostExecutables } from "../../src/platform/login/host-exe";
import { recordedHostPid } from "../../src/host/world";

const os = process.platform === "win32" ? "win32" : process.platform === "linux" ? "linux" : "darwin";
const temps: string[] = [];
const kids: { kill(): void; exited?: Promise<unknown> }[] = [];
afterAll(async () => {
  // Wait for each killed process to be gone (Windows keeps a running image locked), then remove the folders; a folder that will not go is
  // left and named, never a failure of the file.
  for (const k of kids) { try { k.kill(); } catch { /* gone */ } }
  for (const k of kids) { try { await Promise.race([k.exited, Bun.sleep(5_000)]); } catch { /* gone */ } }
  for (const t of temps) {
    let left = true;
    for (let i = 0; i < 20 && left; i++) {
      try { rmSync(t, { recursive: true, force: true }); left = false; } catch { await Bun.sleep(250); }
    }
    if (left) console.error(`host-image.test: left the folder ${t} (a process still holds a file in it)`);
  }
});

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
  test("the installed host is accepted and a stand-in refused, by the identity of the file each pid runs", async () => {
    if (os === "darwin") return;
    const { exe, home } = install();
    const hostPid = await run(exe);
    const standInPid = await run(process.execPath);
    const hostId = peerImageIdentity(hostPid, os);
    const standInId = peerImageIdentity(standInPid, os);
    expect(hostId).toBe(fileIdentity(exe));
    expect(standInId).toBe(fileIdentity(process.execPath));
    expect(hostId).not.toBe(standInId);
    // The installed host's path comes from the apps' record, as the engine's own start finds it.
    expect(hostExecutables(home, os).map((h) => fileIdentity(h.bin))).toEqual([fileIdentity(exe)]);
    const check = hostImageCheck({ home, os, dist: true, env: {} });
    expect(check(hostId!)).toEqual({ ok: true });
    expect(check(standInId!).ok).toBe(false);
    expect(check(undefined).ok).toBe(false);
    // A pid that is gone names no program.
    expect(peerImageIdentity(2 ** 22 - 3, os)).toBeNull();
  }, 30_000);

  test("a host whose file was replaced since it started (an update) is refused: its identity is the old file's, not the file now at the path", async () => {
    if (os !== "linux") return; // Windows will not replace a running program's file
    const { exe, home, folder } = install();
    const hostPid = await run(exe);
    const before = peerImageIdentity(hostPid, os);
    const next = join(folder, "next");
    copyFileSync(process.execPath, next);
    renameSync(next, exe);
    expect(peerImageIdentity(hostPid, os)).toBe(before);
    expect(fileIdentity(exe)).not.toBe(before);
    expect(hostImageCheck({ home, os, dist: true, env: {} })(before!).ok).toBe(false);
  }, 30_000);

  test("a release build never takes MOSS_HOST_COMMAND or a peer when no host is installed; a development build does, and says so once", async () => {
    if (os === "darwin") return;
    const { exe, home } = install();
    const standInPid = await run(process.execPath);
    const lines: string[] = [];
    const env = { MOSS_HOST_COMMAND: JSON.stringify([process.execPath, "host.js"]) };
    // Release: the command is ignored, the stand-in refused; and with no host installed nothing is known to compare with.
    const standIn = peerImageIdentity(standInPid, os)!;
    expect(hostImageCheck({ home, os, dist: true, env })(standIn).ok).toBe(false);
    expect(hostImageCheck({ home: join(home, "none"), os, dist: true, env })(standIn).ok).toBe(false);
    // Development: the checkout's own host command is the host; with no installed host at all, any peer is taken (logged once).
    expect(hostImageCheck({ home, os, dist: false, env })(standIn)).toEqual({ ok: true });
    const loose = hostImageCheck({ home: join(home, "none"), os, dist: false, env: {}, log: (l) => lines.push(l) });
    expect(loose(standIn).ok).toBe(true);
    expect(loose(undefined).ok).toBe(true);
    expect(lines).toHaveLength(1);
    // A development build with a host installed still refuses a stand-in that is not the installed one or the checkout's command.
    expect(hostImageCheck({ home, os, dist: false, env: {} })(standIn).ok).toBe(false);
    expect(hostImageCheck({ home, os, dist: false, env: {} })(peerImageIdentity(await run(exe), os)!).ok).toBe(true);
  }, 30_000);

  test("the door refuses a stand-in's host.ready before anything is recorded, ends an old host that holds the place, and takes the real host", async () => {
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
    const ended: number[] = [];
    let held: number | null = null;
    const door = hostDoor({
      supervisor, frames: new EngineTabFrames({ connections: () => conns, ask, viewport: () => undefined, now: () => 1 }), ask, now: () => 1, lockPid: () => null,
      emit: () => {}, midWork: () => ({ turns: 0, agents: 0, routines: 0 }), openApp: async () => {}, quitEverything: () => {}, tab: () => undefined, log: (l) => lines.push(l),
      hostImage: hostImageCheck({ home, os, dist: true, env: {} }),
      heldHostPid: () => held, endHost: (pid) => { ended.push(pid); },
    });
    let id = 1;
    // What the server keeps at the hello: the pid off the socket and the identity of the program it ran then.
    const conn = (peerPid: number | undefined): MossConn => {
      const peerImageId = peerImageIdentity(peerPid, os);
      return {
        connId: id++, role: "app", caller: { kind: "user", client: "app" } as MossConn["caller"], features: [], clientName: "host", surface: "host", program: "host",
        areas: new Set(), follows: new Map(), send: () => "1", notify: () => {}, ...(peerPid !== undefined ? { peerPid } : {}), ...(peerImageId !== null ? { peerImageId } : {}),
      };
    };
    const ready = { release: "1.111.1", bundlePath: "/x", safeMode: false, parts: { surfaces: 1, background: 0, tabs: [] } };
    const call = (c: MossConn) => Promise.resolve().then(() => door.handlers["host.ready"]!(c, ready));
    await supervisor.boot();
    const before = supervisor.status().state;
    // The stand-in: refused, nothing recorded, nothing ended (it holds no place).
    await expect(call(conn(standInPid))).rejects.toThrow("installed host program's alone");
    await expect(call(conn(undefined))).rejects.toThrow("installed host program's alone");
    expect(door.hostConn()).toBeUndefined();
    expect(supervisor.status().state).toBe(before);
    expect(supervisor.status().state).not.toBe("running");
    expect(lines.filter((l) => l.includes("was refused"))).toHaveLength(2);
    expect(ended).toEqual([]);
    // An old host (its file replaced by an update) that holds the host's place is ended, once, with one log line.
    held = standInPid;
    await expect(call(conn(standInPid))).rejects.toThrow("installed host program's alone");
    expect(ended).toEqual([standInPid]);
    expect(lines.filter((l) => l.includes("is ended for the current host to start"))).toHaveLength(1);
    // The real host's own ready is taken at once, never "another host connection is still live".
    held = null;
    expect(await call(conn(hostPid))).toEqual({ ok: true });
    expect(supervisor.status().state).toBe("running");
  }, 30_000);

  test("an update in place on Linux: the old host (its file replaced) reconnects to the restarted engine, is refused and ended; the current host is taken", async () => {
    if (os !== "linux") return; // Windows stops the host before it replaces the file (the installer's step), proven by the installer job
    const { exe, home, folder } = install();
    const oldHost = Bun.spawn([exe, "-e", 'console.log("up"); setTimeout(() => {}, 60000)'], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    kids.push(oldHost);
    expect(new TextDecoder().decode((await oldHost.stdout.getReader().read()).value)).toContain("up");
    // The engine had accepted it: its pid is on disk in the home, which an engine restart keeps.
    writeFileSync(join(home, "host.pid"), String(oldHost.pid));
    const next = join(folder, "next");
    copyFileSync(process.execPath, next);
    renameSync(next, exe); // the update: a new file at the path, the old program still running from the old one
    expect(recordedHostPid(home)).toBe(oldHost.pid);
    const supervisor = new EngineHostSupervisor({ clock: new FakeClock(), world: new FakeHostWorld() });
    const lines: string[] = [];
    const ask = async () => ({ ok: true });
    // The restarted engine: a new door, the real kill, the recorded pid as the holder.
    const door = hostDoor({
      supervisor, frames: new EngineTabFrames({ connections: () => [], ask, viewport: () => undefined, now: () => 1 }), ask, now: () => 1, lockPid: () => null,
      emit: () => {}, midWork: () => ({ turns: 0, agents: 0, routines: 0 }), openApp: async () => {}, quitEverything: () => {}, tab: () => undefined, log: (l) => lines.push(l),
      hostImage: hostImageCheck({ home, os, dist: true, env: {} }),
      heldHostPid: () => recordedHostPid(home), endHost: (pid) => { process.kill(pid); },
    });
    const conn = (pid: number): MossConn => ({
      connId: pid, role: "app", caller: { kind: "user", client: "app" } as MossConn["caller"], features: [], clientName: "host", surface: "host", program: "host",
      areas: new Set(), follows: new Map(), send: () => "1", notify: () => {}, peerPid: pid, peerImageId: peerImageIdentity(pid, os)!,
    });
    const ready = { release: "1.111.1", bundlePath: "/x", safeMode: false, parts: { surfaces: 1, background: 0, tabs: [] } };
    await expect(Promise.resolve().then(() => door.handlers["host.ready"]!(conn(oldHost.pid), ready))).rejects.toThrow("installed host program's alone");
    await oldHost.exited;
    expect(oldHost.killed || oldHost.exitCode !== 0).toBe(true);
    // The engine starts the current host (the new file); its ready is taken.
    const current = await run(exe);
    expect(await Promise.resolve().then(() => door.handlers["host.ready"]!(conn(current), ready))).toEqual({ ok: true });
  }, 30_000);

  test("a name that was queried is not a place it was moved to: a program whose image folder is now a link elsewhere has no identity (Windows: a junction)", async () => {
    if (os !== "win32") return;
    const { exe, folder, root } = install();
    const pid = await run(exe);
    const direct = peerImageIdentity(pid, os);
    expect(direct).toBe(fileIdentity(exe));
    // Swap the folder: the running program's name now leads, through a junction, to another file; the image NAME still reads the old path.
    const away = join(root, "away");
    const other = join(root, "other");
    mkdirSync(other, { recursive: true });
    copyFileSync(process.execPath, join(other, "MOSS Code.exe"));
    renameSync(folder, away);
    symlinkSync(other, folder, "junction");
    expect(peerImageIdentity(pid, os)).toBeNull();
  }, 30_000);

  test("the verdicts, with identities given (every OS runs this row): macOS is the signed program's, Linux and Windows the installed file's", () => {
    const ids: Record<string, string | null> = { "/opt/moss-code/moss-code": "1:100", "C:\\Apps\\MOSS Code\\MOSS Code.exe": "7:200", "/checkout/electron": "1:300" };
    const base = { home: "/h", env: {}, identityOf: (p: string) => ids[p] ?? null } as const;
    const linux = hostImageCheck({ ...base, os: "linux", dist: true, installed: () => ["/opt/moss-code/moss-code"] });
    expect(linux("1:100")).toEqual({ ok: true });
    // The same name at another place, a deleted-and-replaced file, a bind-mounted stand-in: another identity, refused.
    expect([linux("1:101").ok, linux("2:100").ok, linux(undefined).ok]).toEqual([false, false, false]);
    const win = hostImageCheck({ ...base, os: "win32", dist: true, installed: () => ["C:\\Apps\\MOSS Code\\MOSS Code.exe"] });
    expect(win("7:200")).toEqual({ ok: true });
    expect(win("7:201").ok).toBe(false);
    // A development build takes the checkout's host command too; a release build does not.
    const env = { MOSS_HOST_COMMAND: JSON.stringify(["/checkout/electron", "host.js"]) };
    expect(hostImageCheck({ ...base, env, os: "linux", dist: false, installed: () => ["/opt/moss-code/moss-code"] })("1:300")).toEqual({ ok: true });
    expect(hostImageCheck({ ...base, env, os: "linux", dist: true, installed: () => ["/opt/moss-code/moss-code"] })("1:300").ok).toBe(false);
    // The command's first word is a launcher (the acceptance harness: /bin/sh or a Bun client; the program that runs is a copy of Electron): a
    // development build takes the peer and says so once; a release build with the same command still refuses it.
    const via = { MOSS_HOST_COMMAND: JSON.stringify(["/bin/sh", "-c", "launch"]) };
    const said: string[] = [];
    const dev = hostImageCheck({ ...base, env: via, os: "linux", dist: false, installed: () => ["/opt/moss-code/moss-code"], log: (l) => said.push(l) });
    expect(dev("1:999")).toEqual({ ok: true });
    expect(dev(undefined)).toEqual({ ok: true });
    expect(said).toHaveLength(1);
    expect(hostImageCheck({ ...base, env: via, os: "linux", dist: true, installed: () => ["/opt/moss-code/moss-code"] })("1:999").ok).toBe(false);
    expect(hostImageCheck({ ...base, os: "darwin", dist: true })("anything")).toEqual({ ok: true });
  });
});
