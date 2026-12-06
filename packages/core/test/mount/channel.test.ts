// Form B, the listening channel (src/mount/channel.ts, lane XC's engine slice 2), on a real Unix socket in this test's
// own temp root (no mount, no helper: the "helper" is this test's own client, so the kernel names this process as the
// peer). The folder made 0700 and refused when it isn't a plain folder of ours; the socket 0600; a connection from
// another pid closed unanswered while the engine keeps listening; the first right one taken and the socket gone, so a
// later one is refused even after it closes; a lost connection ends the mount.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOUNT_PROTOCOL } from "@waifucave/moss-protocol";
import { mountSocketFolder, openChannel, type Channel } from "../../src/mount/channel";
import { MountLink } from "../../src/mount/link";

const POSIX = process.platform !== "win32";
const TOKEN = "c".repeat(64);
const dirs: string[] = [];
const channels: Channel[] = [];
afterEach(() => {
  for (const c of channels.splice(0)) c.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runDir(): string {
  // Not through realpath: macOS's `/private` would push the socket's path past the kernel's 104 bytes here.
  const d = mkdtempSync(join(tmpdir(), "m"));
  dirs.push(d);
  mkdirSync(join(d, "run"), { mode: 0o700 });
  return join(d, "run");
}

function open(run: string, expected: () => number | undefined) {
  const lost: string[] = [];
  const links: MountLink[] = [];
  const c = openChannel({
    runDir: run, mountId: "m_000001", expectedPid: expected, onLost: (why) => lost.push(why),
    ...(POSIX ? { uid: process.getuid!() } : {}),
    link: (io) => {
      const l = new MountLink({ token: TOKEN, expect: { os: "macos", mechanism: "nfs3" }, facts: () => ({ mountId: "m_000001", computer: "Studio", writable: false, watch: "mount" }), handle: async () => ({ ok: true }), ...io });
      links.push(l);
      return l;
    },
  });
  if ("why" in c) throw new Error(c.why);
  channels.push(c);
  return { c, lost, links };
}

/** A client: connects, says hello, and gives back every line it got and whether it was closed. */
async function client(path: string) {
  const got: string[] = [];
  let closed = false;
  const s = await Bun.connect({ unix: path, socket: { data(_s, b) { got.push(...new TextDecoder().decode(b).split("\n").filter((l) => l !== "")); }, close() { closed = true; } } });
  return {
    hello: () => s.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "mount.hello", params: { protocol: MOUNT_PROTOCOL, token: TOKEN, os: "macos", mechanism: "nfs3" } })}\n`),
    got, closed: () => closed, end: () => s.end(),
  };
}

const until = async (f: () => boolean, ms = 2000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await Bun.sleep(5); } };

describe("form B: the folder and the socket", () => {
  test("the folder made 0700, the socket 0600", () => {
    if (!POSIX) return;
    const run = runDir();
    const { c } = open(run, () => process.pid);
    expect(statSync(join(run, "mounts")).mode & 0o777).toBe(0o700);
    expect(statSync(c.path).mode & 0o777).toBe(0o600);
    expect(c.path).toBe(join(run, "mounts", "m_000001.sock"));
  });

  test("a link or a file where the folder goes: refused, never followed; a widened folder of ours made 0700 again", () => {
    if (!POSIX) return;
    const run = runDir();
    const elsewhere = join(run, "..", "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(run, "mounts"));
    expect(mountSocketFolder(run, process.getuid!())).toEqual({ why: "the mounts' socket folder is a link" });
    rmSync(join(run, "mounts"));
    writeFileSync(join(run, "mounts"), "x");
    expect(mountSocketFolder(run, process.getuid!())).toEqual({ why: "the mounts' socket folder isn't a folder" });
    rmSync(join(run, "mounts"));
    mkdirSync(join(run, "mounts"));
    chmodSync(join(run, "mounts"), 0o755);
    expect(mountSocketFolder(run, process.getuid!())).toEqual({ folder: join(run, "mounts") });
    expect(statSync(join(run, "mounts")).mode & 0o777).toBe(0o700);
    expect(mountSocketFolder(run, process.getuid!() + 1)).toEqual({ why: "MOSS's run folder isn't the person's own" });
  });

  test("a socket of the same id already there: refused, left as it is", () => {
    const run = runDir();
    mkdirSync(join(run, "mounts"), { mode: 0o700 });
    writeFileSync(join(run, "mounts", "m_000001.sock"), "");
    const c = openChannel({ runDir: run, mountId: "m_000001", expectedPid: () => process.pid, onLost: () => {}, link: () => { throw new Error("never"); } });
    expect(c).toEqual({ why: "a mount's socket of that id is already there" });
    expect(existsSync(join(run, "mounts", "m_000001.sock"))).toBe(true);
  });
});

describe("form B: who may connect", () => {
  test("the peer's pid from the kernel: another process is closed unanswered, and the engine keeps listening", async () => {
    if (!POSIX) return;
    const run = runDir();
    let want: number | undefined = process.pid + 1; // the helper the engine spawned isn't this process
    const { c, links } = open(run, () => want);
    const wrong = await client(c.path);
    wrong.hello();
    await until(() => wrong.closed());
    expect(wrong.got).toEqual([]);
    expect(links.length).toBe(0);
    expect(c.taken).toBe(false);
    want = process.pid;
    const right = await client(c.path);
    right.hello();
    await until(() => right.got.length === 1);
    expect(JSON.parse(right.got[0]!).result.mountId).toBe("m_000001");
    expect(c.taken).toBe(true);
  });

  test("a helper whose exit was seen counts for no pid: refused", async () => {
    if (!POSIX) return;
    const { c } = open(runDir(), () => undefined);
    const k = await client(c.path);
    k.hello();
    await until(() => k.closed());
    expect(k.got).toEqual([]);
  });

  test("one connection ever: once taken the socket is gone, so a later one is refused even after the first closes; the lost link ends the mount", async () => {
    if (!POSIX) return;
    const { c, lost } = open(runDir(), () => process.pid);
    const first = await client(c.path);
    first.hello();
    await until(() => first.got.length === 1);
    expect(existsSync(c.path)).toBe(false);
    first.end();
    await until(() => lost.length === 1);
    expect(lost[0]).toBe("the helper's link closed");
    await expect(client(c.path)).rejects.toThrow();
  });
});
