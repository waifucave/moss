// A bot's shell under the REAL sandbox of the agent runtime, with the settings MOSS draws for it (`botSandboxSettings` with
// `localPorts`, plus the session's network namespace on Linux): a server started by one command is reached by the NEXT command of
// the same session, a background daemon's client reaches it, two sessions don't collide on a port (Linux), nothing beyond loopback
// opens, and no approval card is involved (there is none to draw: the settings are what a session is given at its start).
//
// THESE ROWS NEED AN AGENT RUNTIME WITH `network.allowLocalBinding` (`LOCAL_PORTS_RUNTIME_MIN`); on the pinned 0.0.102 they SKIP and
// prove nothing. `MOSS_FORCE_LOCAL_PORTS_ROWS=1` runs them against a runtime linked in by hand (a local build of the runtime's branch).
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherBwrapPath, linuxSandboxReady, runCommand, type RunCommandOptions } from "@waifucave/clover-agent-runtime/sandbox";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { SessionNetworks } from "../../src/fence/session-network";
import { LOCAL_PORTS_RUNTIME_MIN, runtimeAtLeast } from "../../src/runtime-sdk/versions";

const supported = runtimeAtLeast(RUNTIME_VERSION, LOCAL_PORTS_RUNTIME_MIN) || process.env.MOSS_FORCE_LOCAL_PORTS_ROWS === "1";
const python = existsSync("/usr/bin/python3");
const onLinux = process.platform === "linux";
const os = onLinux ? "linux" : "macos";
// macOS and Linux only (Windows has its own filters, not yet opened): Seatbelt on a Mac, bubblewrap where it works.
const here = process.platform !== "win32" && (!onLinux || linuxSandboxReady()) && python && supported;
const nsenter = ["/usr/bin/nsenter", "/bin/nsenter"].find((p) => existsSync(p));
const note = (line: string): void => console.log(`[local-ports] ${line}`);
if (!supported) note(`SKIPPED: the pinned agent runtime is ${RUNTIME_VERSION}; the rows need ${LOCAL_PORTS_RUNTIME_MIN} or later`);

const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-ports-")));
chmodSync(base, 0o755);
const nets = new SessionNetworks({ bwrap: onLinux ? launcherBwrapPath() : undefined, log: (l) => note(l) });
afterAll(() => { nets.closeAll(); rmSync(base, { recursive: true, force: true }); });

const SERVER = `import socket, sys, os
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(8)
open("up", "w").write("1")
while True:
    c, _ = s.accept(); c.sendall(("pong " + os.environ.get("TAG", "") + "\\n").encode()); c.close()
`;
const CLIENT = `import socket, sys, errno
try:
    c = socket.create_connection((sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1", int(sys.argv[1])), timeout=3); print(c.makefile().readline().strip())
except OSError as e:
    print("ERR", errno.errorcode.get(e.errno, e.errno))
`;

/** One bot session: its folders, the settings MOSS draws for it, and (Linux) its namespace. */
async function session(id: string) {
  const work = join(base, id);
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "srv.py"), SERVER);
  writeFileSync(join(work, "cli.py"), CLIENT);
  const policy = { allowWrite: [work], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } as never;
  const drawn = botSandboxSettings(policy, { mossHome: join(base, "moss-home"), userHome: base, level: "ask-risky", os, ownFolders: [work], pathFolders: [], localPorts: true } as never);
  const net = onLinux ? await nets.open(id) : undefined;
  const settings = { ...drawn, ...(net === undefined ? {} : { launcher: net.launcher }) } as RunCommandOptions["settings"];
  const opts = (command: string, extra: Record<string, string> = {}) => ({ command, cwd: work, env: { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work, ...extra }, timeoutMs: 60_000, settings, writableRoots: [work] });
  return {
    work, net,
    async run(command: string, extra: Record<string, string> = {}): Promise<string> {
      let out = "";
      await runCommand({ ...opts(command, extra), onStdout: (c) => { out += c.toString("utf8"); }, onStderr: (c) => { out += c.toString("utf8"); } });
      return out.trim();
    },
    background(command: string, extra: Record<string, string> = {}): { stop: () => Promise<void> } {
      const ac = new AbortController();
      const done = runCommand({ ...opts(command, extra), timeoutMs: 120_000, signal: ac.signal, onStdout: () => {}, onStderr: () => {} }).catch(() => undefined);
      return { stop: async () => { ac.abort(); await done; } };
    },
    async up(): Promise<void> {
      const t0 = Date.now();
      while (Date.now() - t0 < 20_000) { if (existsSync(join(work, "up"))) return; await new Promise((r) => setTimeout(r, 50)); }
      throw new Error("the server never came up");
    },
  };
}

describe.skipIf(!here || (onLinux && nsenter === undefined))("a bot's shell commands and localhost ports, under the real sandbox with MOSS's settings", () => {
  test("a server started in one command is reached by the NEXT command of the same session; no card is asked for it", async () => {
    const s = await session("one");
    const server = s.background("python3 srv.py 38811", { TAG: "one" });
    try {
      await s.up();
      const reply = await s.run("python3 cli.py 38811");
      note(`${os}: server started in one command, client in the next: "${reply}"`);
      expect(reply).toBe("pong one");
      // The settings carry the one network key and no other way out; there is no card to draw (a session is given them at its start).
      expect(s.net === undefined && onLinux).toBe(false);
    } finally { await server.stop(); }
  }, 120_000);

  test("a non-loopback address is still refused", async () => {
    const s = await session("two");
    const r = await s.run("python3 cli.py 53 1.1.1.1; python3 cli.py 80 192.0.2.1; python3 cli.py 80 10.255.255.1");
    note(`${os}: other addresses: ${r.replace(/\n/g, " | ")}`);
    for (const line of r.split("\n")) expect(line).toMatch(/^ERR (EPERM|ENETUNREACH|EACCES)$/);
  }, 120_000);

  test.skipIf(!onLinux)("two sessions bind the same port and each reaches its own server", async () => {
    const a = await session("sa"), b = await session("sb");
    const sa = a.background("python3 srv.py 38812", { TAG: "A" }), sb = b.background("python3 srv.py 38812", { TAG: "B" });
    try {
      await a.up(); await b.up();
      const ra = await a.run("python3 cli.py 38812"), rb = await b.run("python3 cli.py 38812");
      note(`linux: two sessions, one port: a says "${ra}", b says "${rb}"; namespaces ${a.net?.namespace} and ${b.net?.namespace}`);
      expect(ra).toBe("pong A");
      expect(rb).toBe("pong B");
    } finally { await sa.stop(); await sb.stop(); }
  }, 120_000);
});
