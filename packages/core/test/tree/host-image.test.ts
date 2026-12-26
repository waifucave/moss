// `host.ready` comes from the installed host's own program (Windows and Linux; macOS names the signed program at the hello). Real
// processes: the installed host (a copy of this runtime placed where the apps' records say the host is) is accepted, and a stand-in
// (the runtime under its own name) that holds the token and says hello as the host is refused without touching the real host's start.
// It runs in the tree job on Windows and Linux (Windows through OpenProcess + QueryFullProcessImageNameW), and is a no-op on macOS.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppInstallRecord } from "@waifucave/moss-protocol";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeHostWorld } from "../../src/contracts/fakes/host-supervisor";
import { hostDoor } from "../../src/host/door";
import { EngineHostSupervisor } from "../../src/host/supervisor";
import { EngineTabFrames } from "../../src/host/tab-frames";
import { hostImageCheck } from "../../src/host/host-image";
import { appImageOfPeer, environOfAsync, fileIdentity, imageIdParts, MOUNT_MARK, parseMountinfo, peerImage, peerImageIdentity, UNCONFIRMED } from "../../src/platform/image-identity";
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
    expect(check(hostId!, peerImage(hostPid, os).name)).toEqual({ ok: true });
    expect(check(standInId!, peerImage(standInPid, os).name).ok).toBe(false);
    expect(check(undefined).ok).toBe(false);
    // A pid that is gone names no program.
    expect(peerImageIdentity(2 ** 22 - 3, os)).toBeNull();
  }, 30_000);

  for (const [what, place] of [["one file under two names, as the deb and the rpm install them", linkSync], ["two files, as an older install has them", copyFileSync]] as const) {
    test(`Linux, MOSS's window program and the host it carries, ${what}: the host is accepted, the window program under its own name is refused`, async () => {
      if (os !== "linux") return;
      const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-host-image-")));
      temps.push(root);
      const folder = join(root, "moss"), home = join(root, "home");
      const app = join(folder, "moss-app"), host = join(folder, "resources", "host", "moss-host");
      mkdirSync(join(folder, "resources", "host"), { recursive: true });
      mkdirSync(join(home, "apps"), { recursive: true });
      copyFileSync(process.execPath, app);
      place(app, host);
      const rec: AppInstallRecord = { record: 1, program: "moss", bundlePath: folder, release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1 };
      writeFileSync(join(home, "apps", "moss.json"), JSON.stringify(rec));
      expect(fileIdentity(app) === fileIdentity(host)).toBe(place === linkSync);
      const check = hostImageCheck({ home, os, dist: true, env: {} });
      const [asHost, asApp] = [peerImage(await run(host), os), peerImage(await run(app), os)];
      expect([asHost.name, asApp.name]).toEqual([host, app]);
      expect(check(asHost.id!, asHost.name)).toEqual({ ok: true });
      expect(check(asApp.id!, asApp.name)).toMatchObject({ ok: false, kind: "other" });
      expect(check(asHost.id!, undefined)).toMatchObject({ ok: false, kind: "unknown" });
    }, 30_000);
  }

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
    expect(hostImageCheck({ home, os, dist: true, env: {} })(before!, exe).ok).toBe(false);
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
    const installedHost = peerImage(await run(exe), os);
    expect(hostImageCheck({ home, os, dist: false, env: {} })(installedHost.id!, installedHost.name).ok).toBe(true);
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
    const unconfirmed: string[] = [];
    let held: number | null = null;
    const door = hostDoor({
      supervisor, frames: new EngineTabFrames({ connections: () => conns, ask, viewport: () => undefined, now: () => 1 }), ask, now: () => 1, lockPid: () => null,
      emit: () => {}, midWork: () => ({ turns: 0, agents: 0, routines: 0 }), openApp: async () => {}, quitEverything: () => {}, tab: () => undefined, log: (l) => lines.push(l),
      hostImage: hostImageCheck({ home, os, dist: true, env: {} }),
      heldHostPid: () => held, endHost: (pid) => { ended.push(pid); }, hostUnconfirmed: (w) => unconfirmed.push(w),
    });
    let id = 1;
    // What the server keeps at the hello: the pid off the socket and the identity of the program it ran then.
    const conn = (peerPid: number | undefined): MossConn => {
      const image = peerImage(peerPid, os);
      const peerImageId = image.id;
      return {
        connId: id++, role: "app", caller: { kind: "user", client: "app" } as MossConn["caller"], features: [], clientName: "host", surface: "host", program: "host",
        areas: new Set(), follows: new Map(), send: () => "1", notify: () => {}, ...(peerPid !== undefined ? { peerPid } : {}), ...(peerImageId !== null ? { peerImageId } : {}), ...(image.name !== undefined ? { peerImageName: image.name } : {}),
      };
    };
    const ready = { release: "1.111.1", bundlePath: "/x", safeMode: false, parts: { surfaces: 1, background: 0, tabs: [] } };
    const call = (c: MossConn) => Promise.resolve().then(() => door.handlers["host.ready"]!(c, ready));
    await supervisor.boot();
    const before = supervisor.status().state;
    // The stand-in: refused, nothing recorded, nothing ended (it holds no place).
    await expect(call(conn(standInPid))).rejects.toThrow("installed host program's alone");
    expect(supervisor.status().state).toBe(before);
    // An identity the engine could not read says nothing about the program: not refused as "another program" (the host would leave), but not
    // confirmed either: the person is told, nothing is recorded, nothing is ended.
    await expect(call(conn(undefined))).rejects.toThrow("could not confirm");
    expect(unconfirmed).toHaveLength(1);
    expect(door.hostConn()).toBeUndefined();
    expect(supervisor.status()).toMatchObject({ state: "absent", gaveUp: true }); // no more starts in this run
    expect(lines.filter((l) => l.includes("was refused"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("could not be confirmed"))).toHaveLength(1);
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

  test("a release build with no installed host known (a record that was never written): the real host's ready is not confirmed, the person is told, nothing is recorded or ended", async () => {
    if (os === "darwin") return;
    const { exe, home } = install();
    const hostPid = await run(exe);
    const clock = new FakeClock(), world = new FakeHostWorld();
    world.app = { record: 1, program: "code", bundlePath: "/x", release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1 };
    const supervisor = new EngineHostSupervisor({ clock, world });
    await supervisor.boot(); // a start is under way: the host that comes up says ready
    const startsBefore = world.starts.length;
    const ask = async () => ({ ok: true });
    const told: string[] = [], ended: number[] = [];
    const door = hostDoor({
      supervisor, frames: new EngineTabFrames({ connections: () => [], ask, viewport: () => undefined, now: () => 1 }), ask, now: () => 1, lockPid: () => null,
      emit: () => {}, midWork: () => ({ turns: 0, agents: 0, routines: 0 }), openApp: async () => {}, quitEverything: () => {}, tab: () => undefined, log: () => {},
      hostImage: hostImageCheck({ home: join(home, "no-records"), os, dist: true, env: {} }),
      hostUnconfirmed: (w) => told.push(w), heldHostPid: () => hostPid, endHost: (pid) => { ended.push(pid); },
    });
    const image = peerImage(hostPid, os);
    const conn = { connId: 1, role: "app", caller: { kind: "user", client: "app" }, features: [], clientName: "host", surface: "host", program: "host", areas: new Set(), follows: new Map(), send: () => "1", notify: () => {}, peerPid: hostPid, peerImageId: image.id!, ...(image.name !== undefined ? { peerImageName: image.name } : {}) } as unknown as MossConn;
    const ready = { release: "1.111.1", bundlePath: "/x", safeMode: false, parts: { surfaces: 1, background: 0, tabs: [] } };
    await expect(Promise.resolve().then(() => door.handlers["host.ready"]!(conn, ready))).rejects.toThrow("could not confirm");
    expect(told).toEqual(["no installed host is known to compare with"]);
    // The supervisor stops trying at once for this run: no further start, however long it waits, and nothing counted as a crash.
    expect(supervisor.status()).toMatchObject({ state: "absent", gaveUp: true });
    clock.advance(10 * 60_000);
    expect(world.starts).toHaveLength(startsBefore);
    expect(supervisor.status().crashes).toBe(0);
    expect(ended).toEqual([]);
    expect(door.hostConn()).toBeUndefined();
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
      areas: new Set(), follows: new Map(), send: () => "1", notify: () => {}, peerPid: pid, peerImageId: peerImageIdentity(pid, os)!, peerImageName: peerImage(pid, os).name!,
    });
    const ready = { release: "1.111.1", bundlePath: "/x", safeMode: false, parts: { surfaces: 1, background: 0, tabs: [] } };
    await expect(Promise.resolve().then(() => door.handlers["host.ready"]!(conn(oldHost.pid), ready))).rejects.toThrow("installed host program's alone");
    await oldHost.exited;
    expect(oldHost.killed || oldHost.exitCode !== 0).toBe(true);
    // The engine starts the current host (the new file); its ready is taken.
    const current = await run(exe);
    expect(await Promise.resolve().then(() => door.handlers["host.ready"]!(conn(current), ready))).toEqual({ ok: true });
  }, 30_000);

  test("Windows, a junction in the profile path: the installed host under it is accepted (its name is the recorded path); a stand-in whose own folder is swapped for a junction to the install folder after its start is refused", async () => {
    if (os !== "win32") return;
    const root = mkdtempSync(join(tmpdir(), "moss-host-junction-"));
    temps.push(root);
    const real = join(root, "real"), link = join(root, "profile-link");
    mkdirSync(join(real, "install"), { recursive: true });
    copyFileSync(process.execPath, join(real, "install", "MOSS Code.exe"));
    symlinkSync(real, link, "junction"); // a profile folder moved to another place, a junction where it was
    const installedPath = join(link, "install", "MOSS Code.exe");
    const home = join(root, "home");
    mkdirSync(join(home, "apps"), { recursive: true });
    const rec: AppInstallRecord = { record: 1, program: "code", bundlePath: join(link, "install"), release: "1.111.1", carries: { engine: true, host: true }, seenAt: 1 };
    writeFileSync(join(home, "apps", "code.json"), JSON.stringify(rec));
    const check = hostImageCheck({ home, os, dist: true, env: {} });
    // The host started through the junction, as the task starts it from the record.
    const hostPid = await run(installedPath);
    const host = peerImage(hostPid, os);
    expect(host.id).toBe(fileIdentity(installedPath));
    expect(check(host.id!, host.name)).toEqual({ ok: true });
    // A stand-in that started from its own folder, whose name is then swapped for a junction to the install folder (Windows will not rename a
    // folder with a running image in it, so the swap is modelled: the identity read through the swapped name is the installed file's, the name
    // the stand-in was created under is still its own): refused.
    const standInFolder = join(root, "stand-in");
    mkdirSync(standInFolder);
    copyFileSync(process.execPath, join(standInFolder, "MOSS Code.exe"));
    const standIn = peerImage(await run(join(standInFolder, "MOSS Code.exe")), os);
    standIn.id = host.id; // what the swapped name now yields
    const verdict = check(standIn.id!, standIn.name);
    expect(verdict.ok).toBe(false);
    expect(!verdict.ok && verdict.kind).toBe("other");
  }, 30_000);

  test("the verdicts, with identities given (every OS runs this row): macOS is the signed program's, Linux and Windows the installed file's", () => {
    const ids: Record<string, string | null> = { "/opt/moss-code/moss-code": "1:100", "C:\\Apps\\MOSS Code\\MOSS Code.exe": "7:200", "/checkout/electron": "1:300" };
    const base = { home: "/h", env: {}, identityOf: (p: string) => ids[p] ?? null } as const;
    const linux = hostImageCheck({ ...base, os: "linux", dist: true, installed: () => ["/opt/moss-code/moss-code"] });
    const bin = "/opt/moss-code/moss-code";
    expect(linux("1:100", bin)).toEqual({ ok: true });
    // The same name at another place, a deleted-and-replaced file, a bind-mounted stand-in: another identity, refused.
    expect([linux("1:101", bin).ok, linux("2:100", bin).ok, linux(undefined).ok]).toEqual([false, false, false]);
    // The host's own file started under another name, and a name that could not be read: not the host.
    expect([linux("1:100", "/opt/moss-code/other").ok, linux("1:100").ok]).toEqual([false, false]);
    // An install folder reached through a link: the system names a running program by its real path.
    expect(hostImageCheck({ ...base, os: "linux", dist: true, installed: () => [bin], finalName: () => "/data/moss-code/moss-code" })("1:100", "/data/moss-code/moss-code")).toEqual({ ok: true });
    // A DEFINITE different program is "other" (the host leaves); what the engine cannot tell is "unknown" (the person is told, the host stays).
    const kind = (v: { ok: boolean; kind?: string }) => (v.ok ? "ok" : v.kind);
    expect([kind(linux("1:101", bin)), kind(linux("2:100", bin)), kind(linux("1:100", "/opt/moss-code/other")), kind(linux(undefined)), kind(linux("1:100"))]).toEqual(["other", "other", "other", "unknown", "unknown"]);
    expect(kind(hostImageCheck({ ...base, os: "linux", dist: true, installed: () => [] })("1:100"))).toBe("unknown");
    const win = hostImageCheck({ ...base, os: "win32", dist: true, installed: () => ["C:\\Apps\\MOSS Code\\MOSS Code.exe"], longName: (p) => p });
    expect(win("7:200", "C:\\Apps\\MOSS Code\\MOSS Code.exe")).toEqual({ ok: true });
    expect(win("7:200", "c:/apps/moss code/moss code.exe")).toEqual({ ok: true }); // spelling: case and slashes
    // The same file under another name (a junction to the install folder), no name at all, another file: refused as another program.
    expect(win("7:200", "C:\\Users\\x\\elsewhere\\MOSS Code.exe").ok).toBe(false);
    expect(win("7:200").ok).toBe(false);
    expect(win("7:201", "C:\\Apps\\MOSS Code\\MOSS Code.exe").ok).toBe(false);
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

describe("an AppImage's host runs from a mount of its own file", () => {
  test("mountinfo lines are parsed (escapes, optional fields, fuse source)", () => {
    const m = parseMountinfo("101 99 0:55 / /tmp/.mount_MOSS\\040Code rw,nosuid shared:5 - fuse.MOSS-Code.AppImage /home/me/Apps/MOSS-Code.AppImage ro,user_id=1000\n");
    expect(m).toEqual([{ dev: "0:55", point: "/tmp/.mount_MOSS Code", fstype: "fuse.MOSS-Code.AppImage", source: "/home/me/Apps/MOSS-Code.AppImage" }]);
  });
  test("the id parts, and the check accepts the mounted-from file but not another", () => {
    expect(imageIdParts(`1:2${MOUNT_MARK}3:4`)).toEqual({ exe: "1:2", mountedFrom: "3:4" });
    expect(imageIdParts("1:2")).toEqual({ exe: "1:2", mountedFrom: null });
    const base = { home: "/h", env: {}, log: () => {} };
    const ids: Record<string, string> = { "/a/App.AppImage": "3:4", "/opt/other": "9:9" };
    const check = (installed: string) => hostImageCheck({ ...base, os: "linux", dist: true, installed: () => [installed], identityOf: (p) => ids[p] ?? null });
    const inside = "/tmp/.mount_App/resources/host/moss-host";
    expect(check("/a/App.AppImage")(`1:2${MOUNT_MARK}3:4`, inside)).toEqual({ ok: true });
    expect(check("/a/App.AppImage")(`1:2${MOUNT_MARK}5:6`, inside).ok).toBe(false);
    expect(check("/a/App.AppImage")("1:2", inside).ok).toBe(false);
    expect(check("/opt/other")(`1:2${MOUNT_MARK}3:4`, inside).ok).toBe(false);
  });
  test("a plain process is no AppImage peer, and another mount namespace is never one", async () => {
    if (os !== "linux") return;
    expect(await appImageOfPeer(process.pid)).toBeNull();
    // A mount named by basename only (as the AppImage runtime makes it): without the peer's own APPIMAGE naming a file of that name, nothing is named.
    const line = "1 1 0:1 / / rw - fuse.App.AppImage App.AppImage ro,user_id=1\n";
    expect(await appImageOfPeer(process.pid, () => line, async () => new Map())).toBeNull();
    expect(await appImageOfPeer(process.pid, () => line, async () => new Map([["APPIMAGE", "relative/App.AppImage"]]))).toBeNull();
  });
  test("a FUSE mount naming a deb install's file by path is no AppImage peer (no APPIMAGE needed to refuse it), and the mounted-from part never matches a non-AppImage entry", async () => {
    if (os !== "linux") return;
    const here = fileIdentity(`/proc/${process.pid}/exe`);
    // This very process, claimed to run from a FUSE mount whose source is the deb's file: the dev is its own (the line's dev is built from it).
    const st = statSync(`/proc/${process.pid}/exe`, { bigint: true });
    const dev = `${Number(((st.dev >> 8n) & 0xfffn) | ((st.dev >> 32n) & ~0xfffn))}:${Number((st.dev & 0xffn) | ((st.dev >> 12n) & ~0xffn))}`;
    const point = "/";
    const line = `1 1 ${dev} / ${point} rw - fuse.moss-code /opt/moss-code/moss-code ro\n`;
    expect(await appImageOfPeer(process.pid, () => line, async () => new Map([["APPIMAGE", "/opt/moss-code/moss-code"]]))).toBeNull();
    const ids: Record<string, string> = { "/opt/moss-code/moss-code": "7:7", "/a/App.AppImage": "7:7" };
    const check = (installed: string) => hostImageCheck({ home: "/h", env: {}, log: () => {}, os: "linux", dist: true, installed: () => [installed], identityOf: (p) => ids[p] ?? null });
    expect(check("/opt/moss-code/moss-code")(`${here}${MOUNT_MARK}7:7`, "/opt/moss-code/moss-code").ok).toBe(false);
    expect(check("/a/App.AppImage")(`${here}${MOUNT_MARK}7:7`, "/tmp/.mount_App/moss-code").ok).toBe(true);
  });
  test("a peer whose environment can't be read in time is 'could not confirm' (id null), not a refusal and not a stall", async () => {
    if (os !== "linux") return;
    const never = () => new Promise<never>(() => {});
    const t0 = Date.now();
    const r = await Promise.race([environOfAsync(process.pid, 50), Bun.sleep(2000).then(() => "stalled" as const)]);
    expect(r).not.toBe("stalled"); expect(Date.now() - t0).toBeLessThan(1500);
    expect(r instanceof Map).toBe(true); // a readable one comes back as it is
    const line = "1 1 0:1 / / rw - fuse.App.AppImage App.AppImage ro,user_id=1\n";
    const st = statSync(`/proc/${process.pid}/exe`, { bigint: true });
    const dev = `${Number(((st.dev >> 8n) & 0xfffn) | ((st.dev >> 32n) & ~0xfffn))}:${Number((st.dev & 0xffn) | ((st.dev >> 12n) & ~0xffn))}`;
    const lineHere = line.replace("0:1", dev);
    expect(await appImageOfPeer(process.pid, () => lineHere, async () => UNCONFIRMED)).toBe(UNCONFIRMED);
    void never;
  });
});
