// A bot session's private network namespace on a real Linux: the holder, and the launcher's own argv (nsenter with the two
// descriptors) run for real, with no agent runtime in between: the namespace has `lo` and no other interface, a server one
// process starts there is reached by the next process that joins, a second session's namespace is another one, and what the
// engine itself listens on is not there. Each row prints its evidence line (`[local-ports] ...`).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readlinkSync } from "node:fs";
import { createServer } from "node:net";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import { SessionNetworks, type SessionNetwork } from "../../src/fence/session-network";

const bwrap = process.platform === "linux" ? launcherBwrapPath() : undefined;
const nsenter = ["/usr/bin/nsenter", "/bin/nsenter"].find((p) => existsSync(p));
const python = existsSync("/usr/bin/python3");
const usable = bwrap !== undefined && nsenter !== undefined && python
  && Bun.spawnSync([bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-user", "--unshare-net", "/bin/true"]).exitCode === 0;

const nets = new SessionNetworks({ bwrap, log: (l) => console.log(l) });
afterAll(() => nets.closeAll());

/** Runs `argv` in the session's namespaces exactly as the launcher's outer stage says: its descriptors are the child's 3 and 4. */
function inside(net: SessionNetwork, argv: string[], opts: { timeoutMs?: number } = {}): { out: string; code: number | null } {
  const stage = net.launcher.outer[0];
  const args = stage.argv.map((a) => a.replace("{fd:0}", "3").replace("{fd:1}", "4"));
  const r = Bun.spawnSync([...args, "--", ...argv], { stdio: ["ignore", "pipe", "pipe", stage.fds[0]!, stage.fds[1]!], timeout: opts.timeoutMs ?? 20_000 });
  return { out: `${r.stdout.toString()}${r.stderr.toString()}`.trim(), code: r.exitCode };
}

describe.skipIf(!usable)("a session's private network namespace, with the real bubblewrap and nsenter", () => {
  test("its namespace is not the engine's and holds loopback only; a second session has another one", async () => {
    const a = await nets.open("session-a"), b = await nets.open("session-b");
    expect(a).toBeDefined(); expect(b).toBeDefined();
    const own = readlinkSync("/proc/self/ns/net");
    console.log(`[local-ports] engine ${own}, session a ${a!.namespace}, session b ${b!.namespace}`);
    expect(a!.namespace).not.toBe(own);
    expect(a!.namespace).not.toBe(b!.namespace);
    for (const [name, net] of [["a", a!], ["b", b!]] as const) {
      const dev = inside(net, ["/bin/sh", "-c", "readlink /proc/self/ns/net; tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ' | tr '\\n' ' '"]);
      console.log(`[local-ports] session ${name}: ${dev.out.replace(/\n/g, " | ")}`);
      expect(dev.code).toBe(0);
      expect(dev.out.split("\n")[0]).toBe(net.namespace);
      expect(dev.out.split("\n")[1]!.trim()).toBe("lo");
    }
  }, 60_000);

  test("a server one process starts in the namespace is reached by the next process that joins it; the other session and the engine's own listener do not see it", async () => {
    const a = (await nets.open("session-a"))!, b = (await nets.open("session-b"))!;
    const PORT = 38911;
    const host = createServer((c) => c.end("engine-listener\n"));
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", () => r()));
    const hostPort = (host.address() as { port: number }).port;
    try {
      const serve = (tag: string) => ["/usr/bin/python3", "-c", `import socket,os,sys\nif os.fork()==0:\n    os.setsid()\n    s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(("127.0.0.1",${PORT})); s.listen(4)\n    for _ in range(5):\n        c,_=s.accept(); c.sendall(b"pong ${tag}\\n"); c.close()\n    os._exit(0)\nimport time; time.sleep(0.5)`];
      const client = (port: number) => ["/usr/bin/python3", "-c", `import socket\ntry:\n    c=socket.create_connection(("127.0.0.1",${port}),timeout=3); print(c.makefile().readline().strip())\nexcept OSError as e:\n    import errno; print("ERR", errno.errorcode.get(e.errno, e.errno))`];
      expect(inside(a, serve("a")).code).toBe(0);
      expect(inside(b, serve("b")).code).toBe(0);
      const fromA = inside(a, client(PORT)).out, fromB = inside(b, client(PORT)).out;
      console.log(`[local-ports] next process, same port ${PORT}: session a says "${fromA}", session b says "${fromB}"`);
      expect(fromA).toBe("pong a");
      expect(fromB).toBe("pong b");
      const toEngine = inside(a, client(hostPort)).out;
      console.log(`[local-ports] the engine's own listener 127.0.0.1:${hostPort} from session a: "${toEngine}"`);
      expect(toEngine).toBe("ERR ECONNREFUSED");
    } finally { host.close(); }
  }, 90_000);
});
