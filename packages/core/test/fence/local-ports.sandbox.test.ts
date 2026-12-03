// A bot's shell under the REAL sandbox of the agent runtime, with the settings MOSS draws for it (`botSandboxSettings`) and the session's
// network namespace (`SessionNetworks`), on Linux: a server started by one command is reached by the NEXT command of the same
// session, two sessions don't collide on a port, and nothing beyond loopback opens. No approval card is involved: there is none to draw,
// the launcher is what a session's runtime is given at its start.
//
// THESE ROWS NEED AN AGENT RUNTIME WITH `launcher.networkNamespace` (`NETWORK_NAMESPACE_RUNTIME_MIN`: the rows build the session's namespace themselves, so they run on the 0.0.104 pin although local ports are OFF in production until `LOCAL_PORTS_RUNTIME_MIN`); on an older one (the pinned 0.0.102 or 0.0.103) they
// SKIP and prove nothing, and the log says so. `MOSS_FORCE_LOCAL_PORTS_ROWS=1` runs them against a runtime linked in by hand (a build of
// the runtime's branch).
import { afterAll, describe, expect, test } from "bun:test";
import { createServer } from "node:net";
import { chmodSync, existsSync, fstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherBwrapPath, linuxSandboxReady, runCommand, type RunCommandOptions } from "@waifucave/clover-agent-runtime/sandbox";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { SessionNetworks } from "../../src/fence/session-network";
import { commandSandboxFor } from "../../src/mount/command-sandbox";
import { LOCAL_PORTS_RUNTIME_MIN, NETWORK_NAMESPACE_RUNTIME_MIN, runtimeAtLeast } from "../../src/runtime-sdk/versions";

const supported = runtimeAtLeast(RUNTIME_VERSION, NETWORK_NAMESPACE_RUNTIME_MIN) || process.env.MOSS_FORCE_LOCAL_PORTS_ROWS === "1";
const python = existsSync("/usr/bin/python3");
const onLinux = process.platform === "linux";
const here = onLinux && linuxSandboxReady() && python && supported;
const nsenter = ["/usr/bin/nsenter", "/bin/nsenter"].find((p) => existsSync(p));
const note = (line: string): void => console.log(`[local-ports] ${line}`);
if (!supported) note(`SKIPPED: the pinned agent runtime is ${RUNTIME_VERSION}; the rows need ${NETWORK_NAMESPACE_RUNTIME_MIN} or later`);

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
    print("ERR", str(errno.errorcode.get(e.errno, e.errno)))
`;
/** The Gradle shape: a client that starts its own daemon (forked, detached, output closed) when none answers, then talks to it. */
const DAEMON_CLIENT = `import os, socket, sys, time
pf = sys.argv[1]
def ask():
    try:
        c = socket.create_connection(("127.0.0.1", int(open(pf).read())), timeout=2)
        return c.makefile().readline().strip()
    except Exception:
        return None
r = ask(); spawned = "no"
if r is None:
    spawned = "yes"
    try: os.remove(pf)
    except OSError: pass
    if os.fork() == 0:
        os.setsid()
        if os.fork() != 0: os._exit(0)
        fd = os.open("/dev/null", os.O_RDWR)
        for n in (0, 1, 2): os.dup2(fd, n)
        s = socket.socket(); s.settimeout(60); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", 0)); s.listen(8)
        open(pf + ".tmp", "w").write(str(s.getsockname()[1])); os.rename(pf + ".tmp", pf)
        while True:
            c, _ = s.accept(); c.sendall(b"pong daemon\\n"); c.close()
    for _ in range(100):
        time.sleep(0.05)
        r = ask()
        if r: break
print("spawned=" + spawned, r)
`;

/** One bot session: its folders, the settings MOSS draws for it, and (Linux) its namespace. */
async function session(id: string) {
  const work = join(base, id);
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "srv.py"), SERVER);
  writeFileSync(join(work, "cli.py"), CLIENT);
  writeFileSync(join(work, "daemon_client.py"), DAEMON_CLIENT);
  const policy = { allowWrite: [work], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } as never;
  const drawn = botSandboxSettings(policy, { mossHome: join(base, "moss-home"), userHome: base, level: "ask-risky", os: "linux", ownFolders: [work], pathFolders: [] } as never);
  const net = await nets.open(id);
  const settings = { ...drawn, ...(net === undefined ? {} : { launcher: net.launcher }) } as RunCommandOptions["settings"];
  const opts = (command: string, extra: Record<string, string> = {}) => ({ command, cwd: work, env: { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work, ...extra }, timeoutMs: 60_000, settings, writableRoots: [work] });
  return {
    work, net, drawn, opts,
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

describe.skipIf(!here || nsenter === undefined)("a bot's shell commands and localhost ports, under the real sandbox with MOSS's settings", () => {
  test("a server started in one command is reached by the NEXT command of the same session; no card is asked for it", async () => {
    const s = await session("one");
    const server = s.background("python3 srv.py 38811", { TAG: "one" });
    try {
      await s.up();
      const reply = await s.run("python3 cli.py 38811");
      note(`linux: server started in one command, client in the next: "${reply}"`);
      expect(reply).toBe("pong one");
      // The session had a namespace of its own (the launcher), and no card was drawn: the settings are given at its start.
      expect(s.net).toBeDefined();
    } finally { await server.stop(); }
  }, 120_000);

  test("MEASURED, side by side: a command's user id, group id and capabilities with the session's launcher and with none; no capabilities in both; the ids are the person's own from the runtime that sets them (0.0.105); no namespace descriptor is open inside a command", async () => {
    const s = await session("caps");
    const cmd = "echo uid=$(id -u) gid=$(id -g) groups=$(id -G); grep -E '^Cap(Eff|Prm|Bnd)' /proc/self/status | tr '\\t' ' '";
    const joined = (await s.run(cmd)).split("\n");
    // The control: the same command under the same drawn settings with NO launcher (an ordinary sandboxed command).
    let plain = "";
    await runCommand({ ...s.opts(cmd), settings: s.drawn as never, onStdout: (c) => { plain += c.toString("utf8"); }, onStderr: (c) => { plain += c.toString("utf8"); } });
    const control = plain.trim().split("\n");
    const own = `uid=${process.getuid!()} gid=${process.getgid!()}`;
    const live = runtimeAtLeast(RUNTIME_VERSION, LOCAL_PORTS_RUNTIME_MIN);
    note(`linux: the engine is ${own}; with the launcher: ${joined.join(" | ")}; with none: ${control.join(" | ")}${live ? "" : `; the person's own ids in a joined run need runtime ${LOCAL_PORTS_RUNTIME_MIN} (this one is ${RUNTIME_VERSION}): measured, not asserted`}`);
    for (const lines of [joined, control]) {
      expect(lines).toContain("CapEff: 0000000000000000");
      expect(lines).toContain("CapPrm: 0000000000000000");
      expect(lines).toContain("CapBnd: 0000000000000000");
    }
    if (live) {
      expect(joined[0]!.startsWith(own)).toBe(true);     // the person's own user and group id, with local ports ...
      expect(control[0]!.startsWith(own)).toBe(true);    // ... and without
    }
    // The launcher's descriptors (the two namespaces, the ready pipes) are closed by the runtime's shell before the command's first word: from inside the command,
    // `/proc/self/fd` holds no namespace descriptor.
    const open = (await s.run("for f in /proc/self/fd/*; do echo \"$(basename $f) $(readlink $f)\"; done")).split("\n");
    note(`linux: descriptors open inside a command: ${open.join(" | ")}`);
    expect(open.filter((l) => /\s(net|user|mnt|pid|ipc|uts|cgroup):\[/.test(l))).toEqual([]);
  }, 120_000);

  test("descriptors: many commands that carry copies of the session's namespace (a stand-in for the mount stage beside the network stage), one the runtime refuses, one aborted, one that comes back late: the engine's open-descriptor count returns to where it started, and the session's own descriptors still work", async () => {
    const s = await session("fdcount");
    // A stand-in mount stage that just execs what follows its `--` (the real `moss-mount` is the mount lane's; the switch is not needed to draw an answer).
    const standIn = join(base, "stand-in-stage.sh");
    writeFileSync(standIn, `#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift\nexec "$@"\n`);
    chmodSync(standIn, 0o755);
    const point = { computer: "Studio", point: join(s.work, "home-Studio"), expect: "1:2,1:3,1:4" };
    const link = (async (a: { computer: string; point: string }) => ({
      mountId: "m", computer: a.computer, point: a.point, stage: { argv: [standIn, "--mount", a.point], fds: [] },
      mounted: Promise.resolve(true), closed: new Promise(() => {}), failure: () => undefined, end: () => {},
    })) as never;
    const c = commandSandboxFor({
      os: "linux", mounts: { attach: () => {}, prepare: async () => [point], commandFailed: () => {}, tell: () => {} } as never,
      linux: { mossMount: standIn, bwrap: launcherBwrapPath()! }, requests: () => (async () => ({})) as never, writable: () => false,
      fds: { socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }, link, log: (l) => note(l),
    }, { id: "fdcount", scratch: s.work }, () => structuredClone({ ...s.drawn, ...(s.net === undefined ? {} : { launcher: s.net.launcher }) }) as never, s.net === undefined ? undefined : { identities: s.net.identities });
    // The count that cannot hide a leak behind something else closing late: the descriptors whose identity (device and inode) IS the session's
    // namespace pair (its user namespace and its network namespace), of any number. The session's own two are all there may be.
    const ids = s.net!.identities;
    const ownCount = (): number => {
      let n = 0;
      for (const name of readdirSync("/proc/self/fd")) {
        try { const st = fstatSync(Number(name)); if (ids.some((i) => i.dev === st.dev && i.ino === st.ino)) n++; } catch { /* the directory's own descriptor, or one that just closed */ }
      }
      return n;
    };
    const call = { command: "true", cwd: s.work, background: false, attempt: 0 };
    const go = async (command: string, tweak?: (a: Awaited<ReturnType<typeof c.sandboxFor>>) => object, signal?: AbortSignal): Promise<string> => {
      const answer = await c.sandboxFor({ ...call, command });
      let out = "";
      try {
        await runCommand({ ...s.opts(command), settings: (tweak === undefined ? answer : tweak(answer)) as never, ...(signal === undefined ? {} : { signal }), onStdout: (d) => { out += d.toString("utf8"); }, onStderr: (d) => { out += d.toString("utf8"); } });
      } catch (e) { out += `REFUSED ${e instanceof Error ? e.constructor.name : "error"}`; } finally { c.ended(answer); }
      return out.trim();
    };
    const first = await go("readlink /proc/self/ns/net");   // warm-up
    expect(first).toBe(s.net!.namespace);                    // the command is in the SESSION's namespace, through the copies
    const before = ownCount();
    for (let i = 0; i < 30; i++) expect(await go(`echo ${i}`)).toBe(String(i));
    const refused = await go("echo never", (a) => ({ ...a, launcher: { ...a.launcher, outer: [...a.launcher!.outer!.slice(0, 1), { argv: ["relative-stage"], fds: [] }] } }));
    const ac = new AbortController(); setTimeout(() => ac.abort(), 300);
    await go("sleep 20", undefined, ac.signal);
    const late = await c.sandboxFor({ ...call, command: "echo late" });  // the answer is drawn, and used much later
    await new Promise((r) => setTimeout(r, 500));
    let lateOut = "";
    await runCommand({ ...s.opts("echo late"), settings: late as never, onStdout: (d) => { lateOut += d.toString("utf8"); }, onStderr: () => {} });
    c.ended(late);
    await new Promise((r) => setTimeout(r, 300));
    const after = ownCount();
    note(`linux: descriptors that are the session's namespaces before ${before}, after ${after} (30 commands with copies, one refused: "${refused}", one aborted, one late: "${lateOut.trim()}"); session namespace still ${await s.run("readlink /proc/self/ns/net")}`);
    expect(refused).toContain("REFUSED");
    expect(lateOut.trim()).toBe("late");
    expect(before).toBe(2);   // the session's own pair
    expect(after).toBe(2);    // and no copy of it left behind
    expect(await s.run("readlink /proc/self/ns/net")).toBe(s.net!.namespace); // the session's own descriptors were never closed by the runtime
    c.end("over");
  }, 240_000);

  test("a non-loopback address is still refused", async () => {
    const s = await session("two");
    const r = await s.run("python3 cli.py 53 1.1.1.1; python3 cli.py 80 192.0.2.1; python3 cli.py 80 10.255.255.1");
    note(`linux: other addresses: ${r.replace(/\n/g, " | ")}`);
    for (const line of r.split("\n")) expect(line).toMatch(/^ERR (EPERM|ENETUNREACH|EACCES)$/);
  }, 120_000);

  test("a daemon a client starts for itself (the Gradle shape) answers within the command; the command's end takes it, and the next client starts another", async () => {
    const s = await session("daemon");
    const first = await s.run("python3 daemon_client.py dpf");
    const second = await s.run("python3 daemon_client.py dpf");
    note(`linux: daemon shape: first="${first}" second="${second}"`);
    expect(first).toBe("spawned=yes pong daemon");
    expect(second).toBe("spawned=yes pong daemon");
  }, 120_000);

  test("what the person's own programs listen on is not reachable: the engine's listeners, on loopback and on every address", async () => {
    const s = await session("host");
    const lo = createServer((c) => c.end("host-lo\n")), any = createServer((c) => c.end("host-any\n"));
    await new Promise<void>((r) => lo.listen(0, "127.0.0.1", () => r())); await new Promise<void>((r) => any.listen(0, "0.0.0.0", () => r()));
    const pLo = (lo.address() as { port: number }).port, pAny = (any.address() as { port: number }).port;
    try {
      const dev = await s.run("tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ' | tr '\\n' ' '");
      const r = await s.run(`python3 cli.py ${pLo}; python3 cli.py ${pAny}`);
      note(`linux: interfaces "${dev}"; the engine's listeners from the session: ${r.replace(/\n/g, " | ")}`);
      expect(dev).toBe("lo");
      expect(r).not.toContain("host-");
      for (const line of r.split("\n")) expect(line).toBe("ERR ECONNREFUSED");
    } finally { lo.close(); any.close(); }
  }, 120_000);

  test("two sessions bind the same port and each reaches its own server", async () => {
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
