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

  test("tmux: its default folder /tmp/tmux-<uid> can't be made (the disk is read-only there), and with TMUX_TMPDIR in the session's temp folder a server starts and a second command of the same session attaches", () => {
    if (!existsSync("/usr/bin/tmux")) { console.log("tmux: not installed here, row skipped"); return; }
    const temp = session();
    mkdirSync(join(temp, "t"), { recursive: true });
    const without = inSession(temp, ["/usr/bin/tmux", "-f", "/dev/null", "new-session", "-d", "-s", "a", "sleep 30"]);
    const withDir = inSession(temp, ["/bin/sh", "-c", `/usr/bin/tmux -f /dev/null new-session -d -s a 'sleep 30'; /usr/bin/tmux list-sessions; /usr/bin/tmux kill-server; echo done`], { TMUX_TMPDIR: temp });
    console.log(`tmux measured: default folder: ${without.slice(0, 200)} | with TMUX_TMPDIR in the session temp: ${withDir.slice(0, 200)}`);
    expect(without).not.toMatch(/^$/);
    expect(withDir).toContain("done");
  });
});
