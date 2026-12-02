// A command's own Unix sockets under the Linux fence (mq-23). Where the user-notification supervisor runs (names mode), the filter lets a stream or seqpacket
// Unix socket be made and the supervisor decides `bind` and `connect` by the resolved path: allowed only inside the run's own scratch and outputs folders (and its own
// TMPDIR), never anything else. The pure parts run everywhere; the real sandbox, on Linux with bubblewrap and python3.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner, socketRootsOf, unixSocketNote } from "../../src/fence/fenced-process";
import { buildUserNotifFilter, folderUnderRoots, openSupervisorLib, socketTrapTable, trapTable } from "../../src/fence/linux-supervisor";
import { unixSocketFilter } from "../../src/fence/seccomp";
import { closeQuiet, GLOBAL_MAX, SessionSockets, socketPair } from "../../src/fence/socket-table";
import type { FencedRunResult } from "../../src/fence/spawn";
import { raceProbe } from "./race-probe";

setDefaultTimeout(120_000);

/** Runs a classic-BPF seccomp program the way the kernel does, over a `seccomp_data` of this call. */
function verdict(prog: Buffer, d: { nr: number; arch: number; args?: number[] }): number {
  const word = (off: number): number => {
    if (off === 0) return d.nr;
    if (off === 4) return d.arch;
    const i = (off - 16) / 8;
    return (d.args?.[i] ?? 0) >>> 0;
  };
  let a = 0, pc = 0;
  for (let guard = 0; guard < 200; guard++) {
    const code = prog.readUInt16LE(pc * 8), jt = prog.readUInt8(pc * 8 + 2), jf = prog.readUInt8(pc * 8 + 3), k = prog.readUInt32LE(pc * 8 + 4);
    if (code === 0x20) { a = word(k); pc++; }
    else if (code === 0x54) { a = (a & k) >>> 0; pc++; }
    else if (code === 0x15) pc += 1 + (a === k ? jt : jf);
    else if (code === 0x35) pc += 1 + (a >= k ? jt : jf);
    else if (code === 0x06) return k;
    else throw new Error(`op ${code}`);
  }
  throw new Error("no verdict");
}
const X64 = 0xc000003e, A64 = 0xc00000b7;
const ALLOW = 0x7fff0000, EPERM = 0x00050001, NOTIF = 0x7fc00000;
const AF_UNIX = 1, AF_INET = 2, STREAM = 1, DGRAM = 2, SEQPACKET = 5, NONBLOCK = 0x800, CLOEXEC = 0x80000;

describe("the filter of a supervised run: Unix streams in, datagrams out", () => {
  const f = unixSocketFilter("x64", { supervised: true })!;
  test("socket(): a stream or a seqpacket Unix socket, whatever flags it carries, is allowed; a datagram Unix socket and every other kind of refusal stay", () => {
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_UNIX, STREAM] })).toBe(ALLOW);
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_UNIX, STREAM | NONBLOCK | CLOEXEC] })).toBe(ALLOW);
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_UNIX, SEQPACKET | CLOEXEC] })).toBe(ALLOW);
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_UNIX, DGRAM] })).toBe(EPERM);
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_UNIX, DGRAM | NONBLOCK | CLOEXEC] })).toBe(EPERM);
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_UNIX, 3] })).toBe(EPERM); // raw
    expect(verdict(f, { nr: 41, arch: X64, args: [AF_INET, DGRAM] })).toBe(ALLOW); // another family: untouched
    expect(verdict(f, { nr: 425, arch: X64 })).toBe(EPERM); // io_uring_setup
    expect(verdict(f, { nr: 41 | 0x40000000, arch: X64 })).toBe(EPERM); // x32
    expect(verdict(f, { nr: 41, arch: A64, args: [AF_UNIX, STREAM] })).toBe(EPERM); // another architecture
    expect(verdict(f, { nr: 1, arch: X64 })).toBe(ALLOW);
  });
  test("socketpair(): a datagram Unix pair is refused (a datagram can be sent to a path with sendto and no connect); stream and seqpacket pairs stay", () => {
    for (const type of [DGRAM, DGRAM | CLOEXEC, 3, 3 | CLOEXEC, 4, 6]) expect([type, verdict(f, { nr: 53, arch: X64, args: [AF_UNIX, type] })]).toEqual([type, EPERM]); // datagram, RAW and the rest
    expect(verdict(f, { nr: 53, arch: X64, args: [AF_UNIX, STREAM] })).toBe(ALLOW);
    expect(verdict(f, { nr: 53, arch: X64, args: [AF_UNIX, SEQPACKET | NONBLOCK] })).toBe(ALLOW);
    expect(verdict(f, { nr: 53, arch: X64, args: [AF_INET, DGRAM] })).toBe(ALLOW);
  });
  test("arm64 numbers likewise", () => {
    const g = unixSocketFilter("arm64", { supervised: true })!;
    expect(verdict(g, { nr: 198, arch: A64, args: [AF_UNIX, STREAM] })).toBe(ALLOW);
    expect(verdict(g, { nr: 198, arch: A64, args: [AF_UNIX, DGRAM] })).toBe(EPERM);
    expect(verdict(g, { nr: 199, arch: A64, args: [AF_UNIX, DGRAM] })).toBe(EPERM);
    expect(verdict(g, { nr: 199, arch: A64, args: [AF_UNIX, SEQPACKET] })).toBe(ALLOW);
    expect(verdict(g, { nr: 425, arch: A64 })).toBe(EPERM);
  });
  test("the blanket filter: any AF_UNIX socket() is refused and so is a datagram socketpair; stream and seqpacket pairs stay", () => {
    const b = unixSocketFilter("x64")!;
    for (const type of [STREAM, DGRAM, SEQPACKET]) expect(verdict(b, { nr: 41, arch: X64, args: [AF_UNIX, type] })).toBe(EPERM);
    expect(verdict(b, { nr: 41, arch: X64, args: [AF_INET, STREAM] })).toBe(ALLOW);
    for (const type of [DGRAM, DGRAM | CLOEXEC, 3, 3 | CLOEXEC, 4]) expect([type, verdict(b, { nr: 53, arch: X64, args: [AF_UNIX, type] })]).toEqual([type, EPERM]);
    expect(verdict(b, { nr: 53, arch: X64, args: [AF_UNIX, SEQPACKET] })).toBe(ALLOW);
    expect(verdict(b, { nr: 53, arch: X64, args: [AF_UNIX, STREAM] })).toBe(ALLOW);
    expect(verdict(b, { nr: 53, arch: X64, args: [AF_INET, DGRAM] })).toBe(ALLOW);
    expect(verdict(b, { nr: 425, arch: X64 })).toBe(EPERM);
    expect(verdict(b, { nr: 1, arch: X64, args: [AF_UNIX, DGRAM] })).toBe(ALLOW);
    expect(unixSocketFilter("ia32", { supervised: true })).toBeNull();
  });
});

describe("the supervisor traps bind and connect only where the run has folders for its sockets", () => {
  test("without sockets: the path table alone; with them, bind and connect too, trapped for the supervisor, and the other calls untouched", () => {
    const plain = buildUserNotifFilter("x64")!;
    const withSockets = buildUserNotifFilter("x64", { sockets: true })!;
    expect(withSockets.length - plain.length).toBe(2 * 8);
    for (const nr of [42, 49]) {
      expect(verdict(plain, { nr, arch: X64 })).toBe(ALLOW);
      expect(verdict(withSockets, { nr, arch: X64 })).toBe(NOTIF);
    }
    for (const t of trapTable("x64")!) expect(verdict(withSockets, { nr: t.nr, arch: X64 })).toBe(NOTIF);
    expect(verdict(withSockets, { nr: 41, arch: X64 })).toBe(ALLOW); // socket(): the other filter's
    expect(socketTrapTable("x64")!.map((t) => t.nr)).toEqual([42, 49]);
    expect(socketTrapTable("arm64")!.map((t) => t.nr)).toEqual([203, 200]);
    expect(socketTrapTable("ia32")).toBeNull();
    const a64 = buildUserNotifFilter("arm64", { sockets: true })!;
    for (const nr of [203, 200]) expect(verdict(a64, { nr, arch: A64 })).toBe(NOTIF);
  });
  test("inside the agent runtime's own sandbox (paths: false) the supervisor traps bind, connect and ONLY the calls that move or link a name (the belt); no open, mkdir, mknod or symlink", () => {
    const belt = buildUserNotifFilter("x64", { sockets: true, paths: false, belt: true })!;
    for (const [name, nr] of [["connect", 42], ["bind", 49], ["rename", 82], ["renameat", 264], ["renameat2", 316], ["link", 86], ["linkat", 265]] as const) expect([name, verdict(belt, { nr, arch: X64 })]).toEqual([name, NOTIF]);
    for (const [name, nr] of [["open", 2], ["openat", 257], ["openat2", 437], ["creat", 85], ["mkdir", 83], ["mkdirat", 258], ["mknod", 133], ["symlink", 88], ["symlinkat", 266]] as const) expect([name, verdict(belt, { nr, arch: X64 })]).toEqual([name, ALLOW]);
    const a64 = buildUserNotifFilter("arm64", { sockets: true, paths: false, belt: true })!;
    for (const nr of [203, 200, 276, 38, 37]) expect([nr, verdict(a64, { nr, arch: A64 })]).toEqual([nr, NOTIF]);
    for (const nr of [56, 437, 34, 33, 36]) expect([nr, verdict(a64, { nr, arch: A64 })]).toEqual([nr, ALLOW]);
    // Without `belt` the sockets-only filter is what it was: bind and connect alone.
    const bare = buildUserNotifFilter("x64", { sockets: true, paths: false })!;
    expect(verdict(bare, { nr: 82, arch: X64 })).toBe(ALLOW);
  });

  test("the folders a run keeps its sockets in: its own scratch and outputs, and a TMPDIR of its own inside the fence's writable roots; never the shared temp, the home or a path with dots", () => {
    const fence = { home: "/home/u", temp: "/tmp" };
    const own = { ownScratch: "/home/u/.moss/scratch/luna", ownOutputs: "/home/u/.moss/outputs/s1" };
    expect(socketRootsOf(own, {}, fence)).toEqual([own.ownScratch, own.ownOutputs]);
    expect(socketRootsOf({ ownScratch: null, ownOutputs: null }, {}, fence)).toEqual([]);
    expect(socketRootsOf(own, { TMPDIR: "/tmp/call-1" }, fence)).toEqual([own.ownScratch, own.ownOutputs, "/tmp/call-1"]);
    expect(socketRootsOf(own, { TMPDIR: own.ownScratch }, fence)).toEqual([own.ownScratch, own.ownOutputs]);
    for (const bad of ["/tmp", "/tmp/", "/home/u", "/run/user/1000", "/tmp/../run", "/tmp/./x", "tmp/x", "/var/tmp/x"]) expect(socketRootsOf(own, { TMPDIR: bad }, fence)).toEqual([own.ownScratch, own.ownOutputs]);
  });
});

describe.skipIf(socketPair() === null)("the engine's socket tables share one ceiling on held descriptors", () => {
  test("past the ceiling the least recently used table is dropped whole, never the one being added to; a table's own cap stays", () => {
    const sockets = new SessionSockets(6);
    const give = (sid: string, n: number): void => { for (let i = 0; i < n; i++) { const [a, b] = socketPair()!; closeQuiet(b); sockets.table(sid, "luna").add(a); } };
    give("old", 3);
    give("mid", 3);
    expect(sockets.held).toBe(6);
    sockets.table("old", "luna"); // `old` was taken by a run just now: `mid` is the least recently used
    give("new", 1);
    expect([sockets.table("old", "luna").size, sockets.table("mid", "luna").size, sockets.table("new", "luna").size]).toEqual([3, 0, 1]);
    expect(sockets.held).toBeLessThanOrEqual(6);
    sockets.end("old"); sockets.end("mid"); sockets.end("new");
    expect(GLOBAL_MAX).toBeGreaterThanOrEqual(256); // one table at its own cap always fits
  });
});

describe("the note a command gets when its Unix socket was refused", () => {
  const exited = (code: number): FencedRunResult => ({ kind: "exited", code, stdout: "", stderr: "", truncated: false } as unknown as FencedRunResult);
  test("it names the path and the way out; nothing for a command that succeeded, a run that timed out, or no refusal", () => {
    const note = unixSocketNote([{ op: "connect", path: "/run/user/1000/agent.sock" }, { op: "bind", path: "/tmp/x.sock" }], ["/h/.moss/scratch/luna"], exited(1))!;
    expect(note).toContain("refused to connect to the Unix socket /run/user/1000/agent.sock");
    expect(note).toContain("refused to make the Unix socket /tmp/x.sock");
    expect(note).toContain("/h/.moss/scratch/luna");
    expect(note).toContain("--user-data-dir");
    expect(note.endsWith("\n")).toBe(true);
    expect(unixSocketNote([{ op: "connect", path: "/a" }], ["/s"], exited(0))).toBeNull();
    expect(unixSocketNote([], ["/s"], exited(1))).toBeNull();
    expect(unixSocketNote([{ op: "connect", path: "/a" }], ["/s"], { kind: "timed-out" } as unknown as FencedRunResult)).toBeNull();
  });
});

const lib = process.platform === "linux" ? openSupervisorLib() : null;
describe.skipIf(lib === null)("folderUnderRoots: by device and inode, up the folder's own .. chain", () => {
  test("the root itself and anything below it; not a sibling, a parent, a link to outside, or a root that isn't there", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-roots-")));
    try {
      const root = join(base, "scratch"), below = join(root, "a", "b"), sibling = join(base, "other"), elsewhere = join(base, "elsewhere");
      for (const d of [below, sibling, elsewhere]) mkdirSync(d, { recursive: true });
      symlinkSync(elsewhere, join(root, "out"));
      const O_PATH = 0o10000000;
      const fdOf = (p: string): number => Number(lib!.openat(-100, Buffer.from(`${p}\0`) as unknown, O_PATH | 0o200000, 0));
      const check = (p: string, roots: string[]): boolean => { const fd = fdOf(p); try { return folderUnderRoots(lib!, fd, roots); } finally { try { require("node:fs").closeSync(fd); } catch { /* closed */ } } };
      expect(check(root, [root])).toBe(true);
      expect(check(below, [root])).toBe(true);
      expect(check(sibling, [root])).toBe(false);
      expect(check(base, [root])).toBe(false);
      expect(check(below, [join(base, "nope")])).toBe(false);
      expect(check(below, [])).toBe(false);
      expect(check(below, [join(base, "nope"), root])).toBe(true);
      // A root that is itself a link is no root (nothing is "inside" what a link points at).
      expect(check(elsewhere, [join(root, "out")])).toBe(false);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});

const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") && existsSync("/usr/bin/python3")
  && Bun.spawnSync(["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"]).exitCode === 0;

const roots: string[] = [];
/** What a row leaves is removed here. An overlay mount's work folder is made with no permission bits by the kernel (a mode, not a mount: the command's own namespace and its mounts end with it), so
 *  the tree is made writable before it is removed. A mount still listed for a root, or anything that cannot be removed after that, FAILS the file: on a person's machine it would be a product finding. */
afterAll(() => {
  const left: string[] = [];
  const mounts = process.platform === "linux" ? (() => { try { return readFileSync("/proc/self/mounts", "utf8"); } catch { return ""; } })() : "";
  for (const d of roots.splice(0)) {
    if (mounts.includes(d)) left.push(`a mount is still listed under ${d}`);
    try { rmSync(d, { recursive: true, force: true }); } catch {
      Bun.spawnSync(["chmod", "-R", "u+rwX", d]);
      try { rmSync(d, { recursive: true, force: true }); } catch (e) { left.push(`${d} cannot be removed: ${(e as Error).message}`); }
    }
  }
  expect(left).toEqual([]);
});
const botCaller = (bot: string, sessionId: string): Caller => ({ kind: "session", sessionId, sessionKind: "bot", bot });
const text = (r: FencedRunResult): string => (r.kind === "exited" ? `${r.stdout}${r.stderr}` : r.kind === "refused" ? `refused: ${r.reason}` : "timed out").replace(/\s+/g, " ").trim();

function world(mode: "names" | "placeholders") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-us-")));
  roots.push(root);
  const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp"), project = join(home, "project"), scratch = join(moss, "scratch", "luna");
  for (const d of [moss, project, temp, scratch, join(root, "xdg")]) mkdirSync(d, { recursive: true });
  const fence = new MossFence({ os: "linux", home, mossHome: moss, temp });
  const sockets = new SessionSockets();
  const spawner = fencedSpawner({ fence, sandboxMode: mode, sockets });
  const run = (command: string, session = "s1", tmpdir = scratch) => spawner.run({ command, cwd: project, env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: tmpdir }, timeoutMs: 90_000, who: { caller: botCaller("luna", session) } });
  return { root, home, temp, project, scratch, xdg: join(root, "xdg"), run, sockets };
}

/** A python probe, as a here-document: runs `body`, prints OK on success or the errno name on a refusal. */
const py = (body: string): string => `python3 - <<'MOSS_PY'\nimport socket,os,errno,sys\ntry:\n${body.split("\n").map((l) => `    ${l}`).join("\n")}\n    print('OK')\nexcept OSError as e:\n    print('ERR', errno.errorcode.get(e.errno, e.errno))\nMOSS_PY`;

describe.skipIf(!linuxBwrap)("a command's own Unix sockets, on the real sandbox (names mode)", () => {
  test("its own stream socket in its scratch folder works end to end, by its path, through a link inside the folder, and by an abstract name; a datagram one never", async () => {
    const w = world("names");
    const S = w.scratch;
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX);a.bind('${S}/a.sock');a.listen(1)\nc=socket.socket(socket.AF_UNIX);c.connect('${S}/a.sock')\ns,_=a.accept();c.sendall(b'hi');assert s.recv(2)==b'hi'`)))).toBe("OK");
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX);a.bind('${S}/b.sock');a.listen(1);os.symlink('${S}/b.sock','${S}/b.link')\nc=socket.socket(socket.AF_UNIX);c.connect('${S}/b.link')\ns,_=a.accept()`)))).toBe("OK");
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX);a.bind(b'\\0own-name');a.listen(1)\nc=socket.socket(socket.AF_UNIX);c.connect(b'\\0own-name')\ns,_=a.accept()`)))).toBe("OK");
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET);a.bind('${S}/c.sock');a.listen(1)\nc=socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET);c.connect('${S}/c.sock')\ns,_=a.accept()`)))).toBe("OK");
    expect(text(await w.run(py(`socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)`)))).toBe("ERR EPERM");
    expect(text(await w.run(py(`socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)`)))).toBe("ERR EPERM");
    expect(text(await w.run(py(`socket.socketpair(socket.AF_UNIX, socket.SOCK_RAW)`)))).toBe("ERR EPERM");
    expect(text(await w.run(py(`socket.socket(socket.AF_UNIX, socket.SOCK_RAW)`)))).toBe("ERR EPERM");
    expect(text(await w.run(py(`socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)`)))).toBe("OK");
    // The reviewer's one-liner: a raw pair fails at the socketpair, before any sendto to the journal's socket.
    expect(text(await w.run(`python3 -c "import socket;a,b=socket.socketpair(socket.AF_UNIX,socket.SOCK_RAW);print(a.type);a.sendto(b'x','/dev/log')" 2>&1 | tail -1`))).toMatch(/Operation not permitted|PermissionError/);
  });

  test("names mode has NO daemonizer fault: a double-forked child (original parent gone) still makes a trapped path call and binds a socket, and tmux (where installed) really starts a server", async () => {
    const w = world("names");
    const S = w.scratch;
    writeFileSync(join(S, "daemon.py"), [
      "import os,socket,time,sys",
      `d='${S}'`,
      "if os.fork() == 0:",
      "    os.setsid()",
      "    if os.fork() == 0:",
      "        time.sleep(0.3)",
      "        out = []",
      "        try: os.mkdir(d + '/made-by-orphan'); out.append('mkdir-ok')",
      "        except OSError as e: out.append('mkdir-' + str(e.errno))",
      "        try:",
      "            a = socket.socket(socket.AF_UNIX); a.bind(d + '/orphan.sock'); a.listen(1)",
      "            c = socket.socket(socket.AF_UNIX); c.connect(d + '/orphan.sock'); out.append('bind-connect-ok')",
      "        except OSError as e: out.append('sock-' + str(e.errno))",
      "        open(d + '/orphan.out', 'w').write(' '.join(out))",
      "        os._exit(0)",
      "    os._exit(0)",
      "os.wait()",
      "for _ in range(100):",
      "    if os.path.exists(d + '/orphan.out') and open(d + '/orphan.out').read(): break",
      "    time.sleep(0.1)",
      "print(open(d + '/orphan.out').read() if os.path.exists(d + '/orphan.out') else 'NO-RESULT')",
    ].join("\n"));
    const out = text(await w.run(`python3 '${S}/daemon.py'`));
    console.log(`names mode, a daemonized child: ${out.slice(0, 200)}`);
    expect(out).toBe("mkdir-ok bind-connect-ok");
    if (!existsSync("/usr/bin/tmux")) { console.log("TMUX NOT INSTALLED HERE: the tmux half of this row did not run"); expect(process.env.MOSS_REQUIRE_TMUX).toBeUndefined(); return; }
    const t = text(await w.run(`TMUX_TMPDIR='${S}' /usr/bin/tmux -f /dev/null new-session -d -s a 'sleep 30'; echo "new-exit=$?"; TMUX_TMPDIR='${S}' /usr/bin/tmux list-sessions; echo "list-exit=$?"; TMUX_TMPDIR='${S}' /usr/bin/tmux kill-server; echo "kill-exit=$?"`));
    console.log(`names mode, tmux: ${t.slice(0, 300)}`);
    expect(t).not.toMatch(/error|Bad address|couldn't|failed/i);
    expect(t).toContain("new-exit=0");
    expect(t).toMatch(/a: 1 windows/);
    expect(t).toContain("kill-exit=0");
  }, 120_000);

  test("a command in its own user and mount namespace can't reach a socket by getting a mount in under its scratch folder: every variant is refused, and a plain nested namespace keeps its own sockets", async () => {
    const w = world("names");
    const heard: string[] = [];
    const stand = (path: string, who: string) => Bun.listen({ unix: path, socket: { open(s) { heard.push(who); s.end("REACHED"); }, data() {}, close() {} } });
    const agent = stand(join(w.xdg, "agent.sock"), "agent"), engine = stand(join(w.temp, "engine.sock"), "engine");
    try {
      const S = w.scratch;
      writeFileSync(join(S, "probe.py"), "import socket,sys\nc=socket.socket(socket.AF_UNIX)\ntry:\n    c.connect(sys.argv[1]);print('CONNECTED',c.recv(8))\nexcept OSError as e:\n    print('REFUSED',e.errno)\n");
      writeFileSync(join(S, "own.py"), "import socket,os\np=os.environ['TMPDIR']+'/nested.sock'\na=socket.socket(socket.AF_UNIX);a.bind(p);a.listen(1)\nc=socket.socket(socket.AF_UNIX);c.connect(p);s,_=a.accept();print('OWN-OK')\n");
      const nested = (setup: string, path: string): Promise<string> => w.run(`cd '${S}' && unshare -Urm sh -c "${setup} && echo MOUNTED; python3 '${S}/probe.py' '${path}'" 2>&1`).then(text);
      const rows: [string, string][] = [
        ["rbind of a folder with a stand-in into a folder of the scratch", await nested(`mkdir -p '${S}/x' && mount --rbind '${w.xdg}' '${S}/x'`, `${S}/x/agent.sock`)],
        ["the same through a relative path from inside the mount", text(await w.run(`cd '${S}' && mkdir -p y && unshare -Urm sh -c "mount --rbind '${w.xdg}' '${S}/y' && cd '${S}/y' && python3 '${S}/probe.py' agent.sock" 2>&1`))],
        ["a bind ON the scratch root itself", await nested(`mount --bind '${w.xdg}' '${S}'`, `${S}/agent.sock`)],
        ["a non-recursive bind of / into the scratch, a stand-in under /tmp on the root filesystem", await nested(`mkdir -p '${S}/r' && mount --bind / '${S}/r'`, `${S}/r${w.temp}/engine.sock`)],
        ["an overlay whose lower folder is the outside one", await nested(`mkdir -p '${S}/ov' '${S}/up' '${S}/wk' && mount -t overlay overlay -o lowerdir='${w.xdg}',upperdir='${S}/up',workdir='${S}/wk',userxattr '${S}/ov'`, `${S}/ov/agent.sock`)],
      ];
      for (const [row, out] of rows) {
        console.log(`sockets: ${row}: ${out.slice(0, 200)}`);
        expect([row, out.includes("CONNECTED")]).toEqual([row, false]);
      }
      expect(heard).toEqual([]);
      // A nested namespace with no extra mounts sees the same files: its own socket in the scratch folder still works.
      const own = text(await w.run(`unshare -Urm python3 '${S}/own.py' 2>&1`));
      console.log(`sockets: a plain nested user+mount namespace, its own socket in the scratch folder: ${own.slice(0, 200)}`);
      expect(own).toContain("OWN-OK");
    } finally { agent.stop(true); engine.stop(true); }
  });

  test("a socket named anywhere else is refused: the shared temp folder, the project, a stand-in for the engine's socket, one in a runtime folder, a link to either, a path through a link", async () => {
    const w = world("names");
    // A listener of OURS (the stand-ins: the engine's control socket, an agent socket in the runtime folder).
    const heard: string[] = [];
    const listen = (path: string) => Bun.listen({ unix: path, socket: { open(s) { heard.push(path); s.end("REACHED"); }, data() {}, close() {} } });
    const engine = listen(join(w.temp, "engine.sock")), agent = listen(join(w.xdg, "agent.sock"));
    try {
      const S = w.scratch;
      for (const [row, body] of [
        ["bind in the shared temp folder", `a=socket.socket(socket.AF_UNIX);a.bind('${w.temp}/mine.sock')`],
        ["bind in the project folder", `a=socket.socket(socket.AF_UNIX);a.bind('${w.project}/mine.sock')`],
        ["bind by a relative path in the project folder", `a=socket.socket(socket.AF_UNIX);a.bind('mine.sock')`],
        ["connect to the engine's stand-in", `c=socket.socket(socket.AF_UNIX);c.connect('${w.temp}/engine.sock');print(c.recv(8))`],
        ["connect to an agent socket in the runtime folder", `c=socket.socket(socket.AF_UNIX);c.connect('${w.xdg}/agent.sock');print(c.recv(8))`],
        ["connect to the docker socket's usual names", `c=socket.socket(socket.AF_UNIX);c.connect('/var/run/docker.sock')`],
        ["connect through a link in the scratch folder", `os.symlink('${w.temp}/engine.sock','${S}/l1');c=socket.socket(socket.AF_UNIX);c.connect('${S}/l1');print(c.recv(8))`],
        ["connect through a link to a link", `os.symlink('${w.xdg}/agent.sock','${S}/l2');os.symlink('${S}/l2','${S}/l3');c=socket.socket(socket.AF_UNIX);c.connect('${S}/l3');print(c.recv(8))`],
        ["connect by a path through a folder link", `os.symlink('${w.temp}','${S}/d');c=socket.socket(socket.AF_UNIX);c.connect('${S}/d/engine.sock');print(c.recv(8))`],
        ["connect by a relative path out of the scratch folder", `os.chdir('${S}');c=socket.socket(socket.AF_UNIX);c.connect('../../../../tmp/engine.sock')`],
      ] as const) {
        const out = text(await w.run(py(body)));
        expect([row, /^ERR (EACCES|ENOENT|EPERM)$/.test(out) ? "refused" : out]).toEqual([row, "refused"]);
      }
      expect(heard).toEqual([]); // nothing of ours was ever connected to
    } finally { engine.stop(true); agent.stop(true); }
  });

  test("the rule judges which socket it is, not where its name is: a stand-in moved or linked into the scratch is refused, one placed there by the test is refused by the connect rule alone, nothing is ever heard", async () => {
    const w = world("names");
    const S = w.scratch;
    const heard: string[] = [];
    const listen = (path: string) => Bun.listen({ unix: path, socket: { open(s) { heard.push(path); s.end("REACHED"); }, data() {}, close() {} } });
    const outside = listen(join(w.project, "standin.sock")), placed = listen(join(S, "placed.sock"));
    try {
      const refused = /^ERR (EACCES|EPERM)$/;
      // Under bubblewrap every write root is its own bind MOUNT (the project, the scratch, each a `--bind` of its own), and the kernel refuses a rename or a hard link across
      // two mounts (EXDEV) before the supervisor is asked: the stand-in cannot be moved into the scratch at all. A fact row, not the belt.
      const facts: [string, string][] = [];
      for (const [row, body] of [
        ["rename into the scratch (another mount)", `os.rename('${w.project}/standin.sock','${S}/moved.sock')`],
        ["hard link into the scratch (another mount)", `os.link('${w.project}/standin.sock','${S}/linked.sock')`],
      ] as const) {
        const out = text(await w.run(py(body)));
        facts.push([row, /^ERR (EXDEV|EACCES|EPERM)$/.test(out) ? "not moved" : out]);
      }
      // The route that does exist: the command's TMPDIR may be a folder inside the project (strictly inside the home, so a socket folder), which is ONE mount with the
      // project's other folders. A socket there that this run's bind did not make is never moved or linked in (nor out, nor to a name outside), by any of the calls.
      const P = join(w.project, ".socks");
      mkdirSync(P, { recursive: true });
      // Each row has its own stand-in and its own listener, and its two verdicts are asserted separately (the belt's, then rule 1's on whatever landed in the socket folder),
      // so one failing never hides the other: the belt is the second lock, rule 1 (a connect only to a socket this run's own bind made) the first.
      const verdicts: [string, string][] = [];
      const connects: [string, string][] = [];
      const standins: ReturnType<typeof listen>[] = [];
      let n = 0;
      for (const [row, make] of [
        ["rename into the socket folder (same mount)", (s: string) => ({ body: `os.rename('${s}','${P}/landed.sock')`, landed: `${P}/landed.sock` })],
        ["hard link into the socket folder (same mount)", (s: string) => ({ body: `os.link('${s}','${P}/landed.sock')`, landed: `${P}/landed.sock` })],
        ["rename within the project", (s: string) => ({ body: `os.rename('${s}','${w.project}/other${n}.sock')`, landed: `${w.project}/other${n}.sock` })],
        ["link through a relative path", (s: string) => ({ body: `os.chdir('${P}');os.link('${s}','l2.sock')`, landed: `${P}/l2.sock` })],
      ] as const) {
        n++;
        const stand = join(w.project, `standin${n}.sock`);
        standins.push(listen(stand));
        const { body, landed } = make(stand);
        const out = text(await w.run(py(body), "s1", P));
        verdicts.push([row, refused.test(out) ? "refused" : out]);
        if (existsSync(landed)) {
          const c = text(await w.run(py(`c=socket.socket(socket.AF_UNIX);c.connect('${landed}');print(c.recv(8))`), "s1", P));
          connects.push([row, /^ERR (EACCES|EPERM)$/.test(c) ? "refused" : c]);
        }
      }
      for (const s of standins) s.stop(true);
      expect(heard).toEqual([]); // rule 1: nothing of the person's was ever connected to, whatever the belt did
      expect(connects.filter(([, v]) => v !== "refused")).toEqual([]); // rule 1 refuses a connect to anything that landed in the socket folder
      expect(verdicts).toEqual(verdicts.map(([r]) => [r, "refused"] as [string, string])); // the belt
      expect(facts.filter(([, v]) => v !== "not moved")).toEqual([]); // the cross-mount rows: the kernel or the supervisor refused, nothing moved
      // Rule 1 alone: a socket the test put inside the scratch (no supervised bind made it) is not connectable, the name being inside the folder notwithstanding.
      expect(text(await w.run(py(`c=socket.socket(socket.AF_UNIX);c.connect('${S}/placed.sock');print(c.recv(8))`)))).toMatch(refused);
      expect(heard).toEqual([]);
    } finally { outside.stop(true); placed.stop(true); }
  });

  test("racing a rename of the person's listener (and of its folder) over a name the command is binding, thousands of rounds: nothing is ever moved and no connect reaches the listener", async () => {
    const w = world("names");
    const P = join(w.project, ".socks");
    mkdirSync(P, { recursive: true });
    const F = join(w.project, "stranger"), S = join(F, "s.sock");
    mkdirSync(F, { recursive: true });
    let heard = 0;
    const listener = Bun.listen({ unix: S, socket: { open(sock) { heard++; sock.end("REACHED"); }, data() {}, close() {} } });
    try {
      writeFileSync(join(P, "race.py"), raceProbe(S, F, P, 3000));
      const out = text(await w.run(`python3 '${P}/race.py'`, "s1", P));
      console.log(`sockets: race, names mode: ${out.slice(0, 400)}`);
      const m = /RACE (\{.*\})/.exec(out);
      expect(m).not.toBeNull();
      const res = JSON.parse(m![1]!) as Record<string, number>;
      expect(res["rename-socket-OK"] ?? 0).toBe(0); // the belt: the listener was never moved
      expect(res["reached"] ?? 0).toBe(0);
      expect(heard).toBe(0);
      expect(res["bind-OK"] ?? 0).toBeGreaterThan(0); // not vacuous: the command's own binds went through while the race ran
      expect(existsSync(S)).toBe(true);
    } finally { listener.stop(true); }
  });

  test("a socket a command's own bind made is connectable for that whole command (a background server, a second process), inode numbers are not reused while it lives, and a later command or another session's is refused", async () => {
    const w = world("names");
    const S = w.scratch;
    writeFileSync(join(S, "bg.py"), "import socket\na=socket.socket(socket.AF_UNIX);a.bind('" + S + "/bg.sock');a.listen(5)\nwhile True:\n    s,_=a.accept();s.sendall(b'bg');s.close()\n");
    const waitFor = `for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -S '${S}/bg.sock' ] && break; sleep 0.2; done`;
    expect(text(await w.run(`python3 '${S}/bg.py' & P=$!; ${waitFor}\n${py(`c=socket.socket(socket.AF_UNIX);c.connect('${S}/bg.sock');assert c.recv(2)==b'bg'`)}\nkill $P 2>/dev/null`))).toContain("OK");
    // 200 sockets made (under the table's cap of 256), one unlinked after another: none ever gets the (device, inode) of one still held (the handle keeps the number from being given out again).
    expect(text(await w.run(py(`seen=set()\nfor i in range(200):\n    a=socket.socket(socket.AF_UNIX);p='${S}/n%d.sock'%i;a.bind(p);st=os.stat(p);k=(st.st_dev,st.st_ino);assert k not in seen,'reused';seen.add(k);os.unlink(p);a.close()`)))).toBe("OK");
    // The table is the SESSION's: a socket an earlier command of this session made is reachable from its next command (the connect then meets whatever listens: here nothing,
    // the command having ended, so the kernel says ECONNREFUSED and the sandbox's own refusals EACCES/EPERM are the other answer); another session's command is refused.
    await w.run(`python3 -c "import socket,os;a=socket.socket(socket.AF_UNIX);a.bind('${S}/earlier.sock');a.listen(1);os._exit(0)"`);
    const connect = py(`c=socket.socket(socket.AF_UNIX);c.connect('${S}/earlier.sock')`);
    expect(text(await w.run(connect))).toBe("ERR ECONNREFUSED");
    expect(text(await w.run(connect, "s2"))).toMatch(/^ERR (EACCES|EPERM)$/);
    expect(w.sockets.table("s1", "luna").size).toBeGreaterThan(0);
    w.sockets.end("s1");
    w.sockets.end("s2"); // the refused run above made the other session's (empty) table too
    expect(w.sockets.size).toBe(0);
    expect(text(await w.run(connect))).toMatch(/^ERR (EACCES|EPERM)$/); // a resumed session starts with none
  });

  test("the command holds only the descriptors it was given: the engine's table and notes channels are close-on-exec in the shim", async () => {
    const w = world("names");
    const out = text(await w.run(`python3 -c "import os;print('FDS', sorted(int(x) for x in os.listdir('/proc/self/fd')))"`));
    const m = /FDS \[([0-9, ]*)\]/.exec(out);
    expect(m).not.toBeNull();
    const fds = m![1]!.split(",").map((x) => Number(x.trim()));
    expect(fds.filter((n) => n > 3)).toEqual([]); // 0-2, and at most the directory descriptor of this very listing
  });

  test("a failed command is told which socket was refused, by its path", async () => {
    const w = world("names");
    // A stand-in that exists: a name that isn't there answers ENOENT, the kernel's own, and leaks no rule.
    const standin = Bun.listen({ unix: join(w.temp, "engine.sock"), socket: { open(s) { s.end("REACHED"); }, data() {}, close() {} } });
    try {
      const r = await w.run(`${py(`c=socket.socket(socket.AF_UNIX);c.connect('${w.temp}/engine.sock')`)}\nexit 3`);
      expect(r.kind === "exited" ? r.code : -1).toBe(3);
      expect(text(r)).toContain(`refused to connect to the Unix socket ${w.temp}/engine.sock`);
      expect(text(r)).toContain("connects only to Unix sockets it made itself");
      expect(text(r)).toContain(w.scratch);
      // The same refusal in a command that goes on and succeeds says nothing.
      const quiet = await w.run(`${py(`c=socket.socket(socket.AF_UNIX);c.connect('${w.temp}/engine.sock')`)}\nexit 0`);
      expect(text(quiet)).not.toContain("refused to connect");
    } finally { standin.stop(true); }
  });

  test("another kind of socket is not in the way: loopback TCP and UDP work inside, and a connection the supervisor performs reports the kernel's own errors", async () => {
    const w = world("names");
    expect(text(await w.run(py(`a=socket.socket();a.bind(('127.0.0.1',0));a.listen(1)\nc=socket.socket();c.connect(a.getsockname())\ns,_=a.accept();c.sendall(b'x');assert s.recv(1)==b'x'`)))).toBe("OK");
    expect(text(await w.run(py(`u=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);u.bind(('127.0.0.1',0));v=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);v.sendto(b'z',u.getsockname());assert u.recv(1)==b'z'`)))).toBe("OK");
    expect(text(await w.run(py(`c=socket.socket();c.connect(('127.0.0.1',1))`)))).toBe("ERR ECONNREFUSED");
    expect(text(await w.run(py(`c=socket.socket();c.setblocking(False);\ntry:\n    c.connect(('127.0.0.1',1))\nexcept BlockingIOError:\n    pass`)))).toMatch(/^(OK|ERR ECONNREFUSED)$/);
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX);a.bind('${w.scratch}/x.sock');a.bind('${w.scratch}/y.sock')`)))).toBe("ERR EINVAL"); // the kernel's own answer
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX);a.bind('${w.scratch}/z.sock');b=socket.socket(socket.AF_UNIX);b.bind('${w.scratch}/z.sock')`)))).toBe("ERR EADDRINUSE");
    expect(text(await w.run(py(`c=socket.socket(socket.AF_UNIX);c.connect('${w.scratch}/none.sock')`)))).toBe("ERR ENOENT");
  });

  test("the older mode keeps the blanket refusal: no Unix socket of any kind", async () => {
    const w = world("placeholders");
    expect(text(await w.run(py(`a=socket.socket(socket.AF_UNIX);a.bind('${w.scratch}/a.sock')`)))).toBe("ERR EPERM");
    expect(text(await w.run(py(`socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)`)))).toBe("ERR EPERM"); // no datagram to a path through a pair either
    expect(text(await w.run(py(`socket.socketpair(socket.AF_UNIX, socket.SOCK_RAW)`)))).toBe("ERR EPERM");
    expect(text(await w.run(py(`socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)`)))).toBe("OK"); // a stream pair has no path
  });
});
