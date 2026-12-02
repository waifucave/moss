// The INNER socket shim (`linux-sandbox-shim.ts --inner`), as the agent runtime's launcher runs it: inside bubblewrap, as the command's own user, in the command's pid namespace and
// WITHOUT the command's seccomp filter. A command that controls it runs code outside its filter, so these rows are the proof that it can't: from the command, a ptrace attach to the
// supervisor fails, its memory can't be opened or written, and a supervisor that is killed leaves every trapped call failing, none continued. They run on a runner with
// kernel.yama.ptrace_scope 0 (the CI job sets it: the weakest setting, where a same-uid process may attach to another).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RACE_MIN_ROUNDS, raceProbe, racerAttempts } from "./race-probe";

const bwrap = "/usr/bin/bwrap";
const usable = process.platform === "linux" && existsSync(bwrap) && existsSync("/usr/bin/python3")
  && Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-user", "--unshare-pid", "/bin/true"]).exitCode === 0;
const made: string[] = [];
afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Runs `python3 probe` as the command under the inner shim inside bubblewrap the way the runtime sets it up (user namespace, no user namespaces for the command, no capabilities, own pid and net namespace). */
function underShim(probe: string, o: { pidNs?: boolean } = {}): { out: string; scratch: string } {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "moss-inner-")));
  made.push(scratch);
  const script = join(scratch, "probe.py");
  writeFileSync(script, probe);
  const shim = [process.execPath, join(import.meta.dir, "../../src/fence/linux-sandbox-shim.ts"), "--inner", "--roots", JSON.stringify([scratch]), "--"];
  const r = Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", scratch, scratch, "--unshare-user", "--disable-userns", "--cap-drop", "ALL", ...(o.pidNs === false ? [] : ["--unshare-pid"]), "--unshare-net", "--new-session", "--die-with-parent", "--", ...shim, "python3", script], { env: { PATH: "/usr/bin:/bin", HOME: scratch, TMPDIR: scratch }, stdout: "pipe", stderr: "pipe" });
  return { out: `${r.stdout.toString()}${r.stderr.toString()}`.replace(/\s+/g, " ").trim(), scratch };
}

const PRELUDE = "import os,ctypes,errno,socket\nlibc=ctypes.CDLL(None,use_errno=True)\nsup=os.getppid()\n";

describe.skipIf(!usable)("the inner socket shim can't be controlled by the command it supervises", () => {
  test("ptrace attach, its memory, its environment and its descriptors are out of the command's reach", () => {
    const scope = existsSync("/proc/sys/kernel/yama/ptrace_scope") ? readFileSync("/proc/sys/kernel/yama/ptrace_scope", "utf8").trim() : "none";
    const { out } = underShim(PRELUDE + [
      "def tag(f):",
      "    try: f(); return 'OK'",
      "    except OSError as e: return errno.errorcode.get(e.errno, str(e.errno))",
      "def attach():",
      "    r = libc.ptrace(16, sup, 0, 0)",
      "    if r != 0: raise OSError(ctypes.get_errno(), 'ptrace')",
      "def seize():",
      "    r = libc.ptrace(0x4206, sup, 0, 0)",
      "    if r != 0: raise OSError(ctypes.get_errno(), 'seize')",
      "def memw(): open(f'/proc/{sup}/mem', 'r+b').close()",
      "def memr(): open(f'/proc/{sup}/mem', 'rb').read(1)",
      "def env(): open(f'/proc/{sup}/environ', 'rb').read(1)",
      "def fds(): os.listdir(f'/proc/{sup}/fd')",
      "def vmw():",
      "    buf = ctypes.create_string_buffer(8)",
      "    class IOV(ctypes.Structure): _fields_ = [('b', ctypes.c_void_p), ('l', ctypes.c_size_t)]",
      "    l = IOV(ctypes.addressof(buf), 8); r = IOV(0x1000, 8)",
      "    n = libc.process_vm_writev(sup, ctypes.byref(l), 1, ctypes.byref(r), 1, 0)",
      "    if n < 0: raise OSError(ctypes.get_errno(), 'vmw')",
      "print('R', 'attach', tag(attach), 'seize', tag(seize), 'memw', tag(memw), 'memr', tag(memr), 'environ', tag(env), 'fds', tag(fds), 'vmw', tag(vmw))",
    ].join("\n"));
    console.log(`sockets: inner shim controlled by the command? ptrace_scope=${scope}: ${out.slice(0, 300)}`);
    expect(out).toContain("R ");
    for (const what of ["attach", "seize", "memw", "memr", "environ", "fds", "vmw"]) expect(out).not.toMatch(new RegExp(`${what} OK`));
  });

  test("a killed supervisor leaves every trapped call failing: none is continued (bind, connect and the belt's rename and link too)", () => {
    // The supervisor is a thread of the shim, which is the sandbox's process 2: killing it ends a sandbox that has its own pid namespace (the namespace dies with its init), so this row runs the
    // sandbox without one (`pidNs: false`): the command outlives the shim, its filter has no listener, and every trapped call must fail (ENOSYS), never be let through.
    const { out, scratch } = underShim(PRELUDE + [
      "import time, signal",
      "S = os.environ['TMPDIR']",
      "open(S + '/f1', 'w').close()",
      "os.kill(sup, signal.SIGKILL)",
      "time.sleep(0.5)",
      "def t(f):",
      "    try: f(); return 'OK'",
      "    except OSError as e: return errno.errorcode.get(e.errno, str(e.errno))",
      "def mk():",
      "    a = socket.socket(socket.AF_UNIX); a.bind(S + '/after-kill.sock')",
      "def cn():",
      "    c = socket.socket(socket.AF_UNIX); c.connect('/run/docker.sock')",
      "print('R', 'bind', t(mk), 'connect', t(cn), 'rename', t(lambda: os.rename(S + '/f1', S + '/f2')), 'link', t(lambda: os.link(S + '/f1', S + '/f3')))",
    ].join("\n"), { pidNs: false });
    console.log(`sockets: after the supervisor is killed: ${out.slice(0, 200)}`);
    expect(out).toMatch(/R bind \S+ connect \S+ rename \S+ link \S+/);
    expect(out).not.toMatch(/bind OK/);
    expect(out).not.toMatch(/connect OK/);
    expect(out).not.toMatch(/rename OK/);
    expect(out).not.toMatch(/link OK/);
    expect(existsSync(join(scratch, "after-kill.sock"))).toBe(false);
    expect(existsSync(join(scratch, "f2"))).toBe(false);
    expect(existsSync(join(scratch, "f3"))).toBe(false);
  });

  test("racing a rename of the person's listener (and of its folder) over a name the command is binding, thousands of rounds: nothing is moved and no connect reaches the listener", async () => {
    const tree = realpathSync(mkdtempSync(join(tmpdir(), "moss-inner-race-")));
    made.push(tree);
    const F = join(tree, "stranger"), S = join(F, "s.sock"), socks = join(tree, "socks");
    mkdirSync(F); mkdirSync(socks);
    let heard = 0;
    const listener = Bun.listen({ unix: S, socket: { open(sock) { heard++; sock.end("REACHED"); }, data() {}, close() {} } });
    try {
      writeFileSync(join(socks, "probe.py"), raceProbe(S, F, socks, 3000));
      const shim = [process.execPath, join(import.meta.dir, "../../src/fence/linux-sandbox-shim.ts"), "--inner", "--roots", JSON.stringify([socks]), "--"];
      const r = Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", tree, tree, "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--unshare-pid", "--unshare-net", "--new-session", "--die-with-parent", "--", ...shim, "python3", join(socks, "probe.py")], { env: { PATH: "/usr/bin:/bin", HOME: socks, TMPDIR: socks }, stdout: "pipe", stderr: "pipe", timeout: 100_000 });
      const out = `${r.stdout.toString()}${r.stderr.toString()}`.replace(/\s+/g, " ").trim();
      console.log(`sockets: race, inner shim: ${out.slice(0, 400)}`);
      const m = /RACE (\{.*\})/.exec(out);
      expect(m).not.toBeNull();
      const res = JSON.parse(m![1]!) as Record<string, number>;
      expect(res["rounds"] ?? 0).toBeGreaterThanOrEqual(RACE_MIN_ROUNDS);
      expect(racerAttempts(res)).toBeGreaterThanOrEqual(Math.floor((res["rounds"] ?? 0) * 0.9)); // the racer really ran: about one rename attempt per round (CI: 2994 for 3000 rounds, the racer's last pass ends with the probe)
      expect(res["rename-socket-OK"] ?? 0).toBe(0);
      expect(res["reached"] ?? 0).toBe(0);
      expect(heard).toBe(0);
      expect(res["bind-OK"] ?? 0).toBeGreaterThan(0);
      expect(existsSync(S)).toBe(true);
    } finally { listener.stop(true); }
  });

  test("a rename or link through a symlinked folder (pnpm's node_modules) still works under the shim's belt: the link is resolved on handles, and lands where it leads", () => {
    const { out, scratch } = underShim(`${PRELUDE}
S=os.getcwd() if False else os.environ['HOME']
os.makedirs(S+'/store/pkg'); os.makedirs(S+'/node_modules')
os.symlink('../store/pkg', S+'/node_modules/pkg')
open(S+'/node_modules/pkg/a','w').close()
def t(label, f):
    try: f(); print(label,'OK')
    except OSError as e: print(label, errno.errorcode.get(e.errno,e.errno))
t('mvrel', lambda: os.rename(S+'/node_modules/pkg/a', S+'/node_modules/pkg/b'))
t('mvabs', lambda: os.rename(S+'/node_modules/pkg/b', S+'/node_modules/pkg/a'))
t('ln', lambda: os.link(S+'/node_modules/pkg/a', S+'/node_modules/pkg/c'))
os.chdir(S+'/node_modules/pkg')
t('mvcwd', lambda: os.rename('c','d'))
`);
    for (const k of ["mvrel", "mvabs", "ln", "mvcwd"]) expect(out).toContain(`${k} OK`);
    expect(existsSync(join(scratch, "store", "pkg", "d"))).toBe(true);
    expect(existsSync(join(scratch, "store", "pkg", "a"))).toBe(true);
  });
});
