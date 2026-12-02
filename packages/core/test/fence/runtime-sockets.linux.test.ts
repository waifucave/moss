// The runtime's own Unix sockets in a coding session's TEMP folder (the folder `runtimeSessionTemp` names): under bubblewrap as the agent runtime sets it up (the whole disk read-only, the session's temp bound
// writable), behind the inner socket shim with that folder as its one root. A command binds and connects there; a socket named under the host's /tmp or the per-user temp stays refused. Also the measured fact
// about tmux: its default folder is /tmp/tmux-<uid>, which the sandbox leaves read-only, so a server starts only with TMUX_TMPDIR in the session's temp folder (the line the table gains).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bwrap = "/usr/bin/bwrap";
const usable = process.platform === "linux" && existsSync(bwrap) && existsSync("/usr/bin/python3")
  && Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-user", "--unshare-pid", "/bin/true"]).exitCode === 0;
const made: string[] = [];
afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** `python3 probe` (or `argv`) under the shim with `temp` as the session's temp folder: the one writable bind and the one socket root. */
function inSession(temp: string, run: string[], env: Record<string, string> = {}): string {
  const shim = [process.execPath, join(import.meta.dir, "../../src/fence/linux-sandbox-shim.ts"), "--inner", "--roots", JSON.stringify([temp]), "--"];
  const r = Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", temp, temp, "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--unshare-pid", "--unshare-net", "--new-session", "--die-with-parent", "--", ...shim, ...run], { env: { PATH: "/usr/bin:/bin", HOME: temp, TMPDIR: temp, ...env }, stdout: "pipe", stderr: "pipe" });
  return `${r.stdout.toString()}${r.stderr.toString()}`.replace(/\s+/g, " ").trim();
}
const session = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-sess-tmp-"))); made.push(d); return d; };

const PROBE = (inside: string, hostTmp: string, perUser: string) => [
  "import socket,os,errno",
  "def bind(p):",
  "    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
  "    try: s.bind(p); s.listen(1); return s",
  "    except OSError as e: return errno.errorcode.get(e.errno, str(e.errno))",
  `ok = bind(${JSON.stringify(inside)})`,
  "c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
  "try:",
  `    c.connect(${JSON.stringify(inside)}); conn = 'connected'`,
  "except OSError as e: conn = errno.errorcode.get(e.errno, str(e.errno))",
  `h = bind(${JSON.stringify(hostTmp)})`,
  `u = bind(${JSON.stringify(perUser)})`,
  "print('R', 'inside', 'bound' if not isinstance(ok, str) else ok, conn, 'host-tmp', 'bound' if not isinstance(h, str) else h, 'per-user', 'bound' if not isinstance(u, str) else u)",
].join("\n");

describe.skipIf(!usable)("a coding session's command and its own temp folder as a socket root, under the real bubblewrap", () => {
  test("a bind and connect inside the session's temp folder work; a socket named under the host's /tmp or the per-user temp is refused", () => {
    const temp = session();
    const script = join(temp, "probe.py");
    writeFileSync(script, PROBE(join(temp, "ok.sock"), `/tmp/moss-host-${process.pid}.sock`, join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), `moss-peruser-${process.pid}.sock`)));
    const out = inSession(temp, ["python3", script]);
    console.log(`runtime sockets (session temp root): ${out.slice(0, 300)}`);
    expect(out).toContain("R inside bound connected");
    expect(out).toMatch(/host-tmp (?!bound)\S+/);
    expect(out).toMatch(/per-user (?!bound)\S+/);
    expect(existsSync(`/tmp/moss-host-${process.pid}.sock`)).toBe(false);
  });

  // The shapes a real program binds in that plain python does not: after a fork (the child), after a DOUBLE fork with the original parent gone (daemon(): tmux, ssh-agent, a dev server), with the full-size address
  // length (`sizeof(struct sockaddr_un)`, 110) instead of the exact one. Each must bind, listen and be connected to; the answer to any of them must never be EFAULT ("Bad address") for a pointer that is fine.
  const SHAPES = (dir: string): string => [
    "import socket,os,sys,time,errno,ctypes",
    "libc = ctypes.CDLL(None, use_errno=True)",
    "def full(p):",
    "    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
    "    a = ctypes.create_string_buffer(110); a[0:2] = (1).to_bytes(2,'little'); a[2:2+len(p)] = p.encode()",
    "    r = libc.bind(s.fileno(), a, 110)",
    "    if r != 0: return errno.errorcode.get(ctypes.get_errno(), '?')",
    "    s.listen(1); return s",
    "def exact(p):",
    "    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
    "    try: s.bind(p); s.listen(1); return s",
    "    except OSError as e: return errno.errorcode.get(e.errno, '?')",
    "def conn(p):",
    "    c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
    "    try: c.connect(p); return 'connected'",
    "    except OSError as e: return errno.errorcode.get(e.errno, '?')",
    "def word(x): return 'bound' if not isinstance(x, str) else x",
    `d = ${JSON.stringify(dir)}`,
    "keep = []",
    "f = full(d + '/full.sock'); keep.append(f); print('full-size', word(f), conn(d + '/full.sock'))",
    "r, w = os.pipe()",
    "if os.fork() == 0:",
    "    x = exact(d + '/child.sock'); os.write(w, ('child ' + word(x) + ' ' + conn(d + '/child.sock') + '\\n').encode()); os._exit(0)",
    "os.wait(); print(os.read(r, 100).decode().strip())",
    "if os.fork() == 0:",
    "    os.setsid()",
    "    if os.fork() == 0:",
    "        time.sleep(0.3)  # the original parent and the middle process are gone by now",
    "        x = full(d + '/daemon.sock'); os.write(w, ('daemon ' + word(x) + ' ' + conn(d + '/daemon.sock') + '\\n').encode()); os._exit(0)",
    "    os._exit(0)",
    "os.wait(); print(os.read(r, 100).decode().strip())",
  ].join("\n");

  test("a command that exits at once keeps its exit code, 200 times (the subreaper's reaper never collects the command itself)", () => {
    const temp = session();
    const codes: number[] = [];
    for (let i = 0; i < 200; i++) {
      const want = i % 2 === 0 ? 0 : 7;
      const r = Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", temp, temp, "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--unshare-pid", "--unshare-net", "--new-session", "--die-with-parent", "--",
        process.execPath, join(import.meta.dir, "../../src/fence/linux-sandbox-shim.ts"), "--inner", "--roots", JSON.stringify([temp]), "--", i % 4 < 2 ? "/bin/true" : "/bin/sh", ...(i % 4 < 2 ? [] : ["-c", `exit ${want}`])], { env: { PATH: "/usr/bin:/bin", HOME: temp, TMPDIR: temp }, stdout: "pipe", stderr: "pipe" });
      codes.push(i % 4 < 2 ? (r.exitCode === 0 ? 0 : -1) : (r.exitCode === want ? want : -1));
    }
    expect(codes.filter((c) => c === -1).length).toBe(0);
  }, 600_000);

  test("a bind after a fork, after a double fork with the parents gone, and with the full-size address length all work", () => {
    const temp = session();
    const script = join(temp, "shapes.py");
    writeFileSync(script, SHAPES(temp));
    const out = inSession(temp, ["python3", script]);
    console.log(`runtime sockets (bind shapes): ${out.slice(0, 400)}`);
    expect(out).toContain("full-size bound connected");
    expect(out).toContain("child bound connected");
    expect(out).toContain("daemon bound connected");
    expect(out).not.toContain("EFAULT");
  });

  test("tmux: its default folder /tmp/tmux-<uid> can't be made (the disk is read-only there), and with TMUX_TMPDIR in the session's temp folder a server STARTS, a second command of the session lists it, and it is killed", () => {
    if (!existsSync("/usr/bin/tmux")) { console.log("TMUX NOT INSTALLED HERE: row not run (set MOSS_REQUIRE_TMUX=1 to make that a failure)"); expect(process.env.MOSS_REQUIRE_TMUX).toBeUndefined(); return; }
    const temp = session();
    const without = inSession(temp, ["/usr/bin/tmux", "-f", "/dev/null", "new-session", "-d", "-s", "a", "sleep 30"]);
    const withDir = inSession(temp, ["/bin/sh", "-c", `/usr/bin/tmux -f /dev/null new-session -d -s a 'sleep 30'; echo "new-exit=$?"; /usr/bin/tmux list-sessions; echo "list-exit=$?"; /usr/bin/tmux kill-server; echo "kill-exit=$?"`], { TMUX_TMPDIR: temp });
    console.log(`tmux measured: default folder: ${without.slice(0, 200)} | with TMUX_TMPDIR in the session temp: ${withDir.slice(0, 300)}`);
    expect(without).toMatch(/Read-only file system|couldn't create directory/);
    expect(withDir).not.toMatch(/error|Bad address|couldn't|failed/i);
    expect(withDir).toContain("new-exit=0");
    expect(withDir).toMatch(/a: 1 windows/);
    expect(withDir).toContain("list-exit=0");
    expect(withDir).toContain("kill-exit=0");
  });
});
