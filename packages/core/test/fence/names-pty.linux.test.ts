// A command's own pseudo-terminals under the Linux fence in names mode: `/dev/ptmx` is a link to `pts/ptmx` in the sandbox's own `/dev` (bubblewrap's `--dev`, a devpts instance private to the sandbox), and the
// supervisor refused every write-open of a final link, so tmux, `script`, `ssh -t`, `expect` and a REPL under a pty had no terminal (`fork failed: Permission denied`). The one link it now serves is
// `/dev/ptmx` -> `pts/ptmx`, opened by the supervisor from the caller's own root and checked to be the pty master device. Real sandbox rows (Linux with bubblewrap and python3).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { SessionSockets } from "../../src/fence/socket-table";
import type { FencedRunResult } from "../../src/fence/spawn";

setDefaultTimeout(120_000);
const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") && existsSync("/usr/bin/python3")
  && Bun.spawnSync(["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"]).exitCode === 0;
const roots: string[] = [];
afterAll(() => { for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });
const botCaller = (bot: string, sessionId: string): Caller => ({ kind: "session", sessionId, sessionKind: "bot", bot });
const text = (r: FencedRunResult): string => (r.kind === "exited" ? `${r.stdout}${r.stderr}` : r.kind === "refused" ? `refused: ${r.reason}` : "timed out").replace(/\s+/g, " ").trim();

function world(mode: "names" | "placeholders" = "names") {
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


describe.skipIf(!linuxBwrap)("a command's pseudo-terminals, on the real sandbox (names mode)", () => {
  test("python's pty.openpty() works and a write through it comes out of the other end; the sandbox's /dev/pts is its own", async () => {
    const w = world();
    writeFileSync(join(w.scratch, "pty_probe.py"), [
      "import os,pty,errno",
      "m, s = pty.openpty()",
      "os.write(m, b'hello\\n')",
      "print('master-write-read', os.read(s, 16))",
      "print('pts', sorted(os.listdir('/dev/pts')), 'ptmx-is-link', os.path.islink('/dev/ptmx'))",
    ].join("\n"));
    const out = text(await w.run(`python3 '${w.scratch}/pty_probe.py'`));
    console.log(`names mode, openpty: ${out.slice(0, 300)}`);
    expect(out).toContain("master-write-read");
    expect(out).toContain("ptmx-is-link True");
  });

  test("`script -qc 'echo ok' /dev/null` runs under a terminal", async () => {
    const w = world();
    if (!existsSync("/usr/bin/script")) { console.log("script NOT INSTALLED HERE: row not run"); expect(process.env.MOSS_REQUIRE_PTY_TOOLS).toBeUndefined(); return; }
    const out = text(await w.run(`script -qc 'echo pty-ok' /dev/null`));
    console.log(`names mode, script: ${out.slice(0, 200)}`);
    expect(out).toContain("pty-ok");
  });

  test("tmux really starts a server, lists the session, and is killed", async () => {
    const w = world();
    if (!existsSync("/usr/bin/tmux")) { console.log("TMUX NOT INSTALLED HERE: row not run"); expect(process.env.MOSS_REQUIRE_PTY_TOOLS).toBeUndefined(); return; }
    const S = w.scratch;
    const t = text(await w.run(`TMUX_TMPDIR='${S}' /usr/bin/tmux -f /dev/null new-session -d -s a 'sleep 30'; echo "new-exit=$?"; TMUX_TMPDIR='${S}' /usr/bin/tmux list-sessions; echo "list-exit=$?"; TMUX_TMPDIR='${S}' /usr/bin/tmux kill-server; echo "kill-exit=$?"`));
    console.log(`names mode, tmux: ${t.slice(0, 300)}`);
    expect(t).not.toMatch(/error|Bad address|couldn't|failed|Permission denied/i);
    expect(t).toContain("new-exit=0");
    expect(t).toMatch(/a: 1 windows/);
    expect(t).toContain("kill-exit=0");
  });

  test("what must stay refused: a link named ptmx anywhere else, a create-open of /dev/ptmx, and keystrokes into the command's own non-terminal stdin", async () => {
    const w = world();
    writeFileSync(join(w.scratch, "refuse.py"), [
      "import os,errno,fcntl",
      "def tryopen(p, fl):",
      "    try: os.close(os.open(p, fl)); return 'opened'",
      "    except OSError as e: return errno.errorcode.get(e.errno, str(e.errno))",
      `d = ${JSON.stringify(w.scratch)}`,
      "os.symlink('pts/ptmx', d + '/ptmx')",
      "print('planted-link', tryopen(d + '/ptmx', os.O_RDWR))",
      "print('own', tryopen('/dev/ptmx', os.O_RDWR | os.O_NOCTTY))",
      "print('create', tryopen('/dev/ptmx', os.O_RDWR | os.O_CREAT))",
      "try:",
      "    fcntl.ioctl(0, 0x5412, b'x'); print('tiocsti-stdin', 'WORKED')",
      "except OSError as e: print('tiocsti-stdin', errno.errorcode.get(e.errno, str(e.errno)))",
    ].join("\n"));
    const out = text(await w.run(`python3 '${w.scratch}/refuse.py' < /dev/null`));
    console.log(`names mode, refusals: ${out.slice(0, 300)}`);
    expect(out).toMatch(/planted-link (EACCES|EPERM|ELOOP)/);
    expect(out).toContain("own opened");
    expect(out).not.toContain("create opened");
    expect(out).not.toContain("WORKED");
  });
});
