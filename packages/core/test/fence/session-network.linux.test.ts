// A bot session's private network namespace on a real Linux: the holder, and the launcher's own argv (nsenter with the two
// descriptors) run for real, with no agent runtime in between: the namespace has `lo` and no other interface, a server one
// process starts there is reached by the next process that joins, a second session's namespace is another one, and what the
// engine itself listens on is not there. Each row prints its evidence line (`[local-ports] ...`).
import { afterAll, describe, expect, test } from "bun:test";
import { closeSync, existsSync, fstatSync, readdirSync, readlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import { SessionNetworks, type HolderProcess, type SessionNetwork } from "../../src/fence/session-network";
import { dupDescriptor, networkStageFor } from "../../src/mount/command-sandbox";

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
  const args = stage.argv.map((a) => a.replace(/\{fd:0\}/g, "3").replace(/\{fd:1\}/g, "4"));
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

  test("a session's network stopped: nothing of its holder is left running (its shell's sleep included)", async () => {
    const net = await nets.open("session-stop");
    expect(net).toBeDefined();
    /** The processes whose network namespace is the session's. */
    const holders = () => readdirSync("/proc").filter((d) => /^\d+$/.test(d)).filter((d) => { try { return readlinkSync(`/proc/${d}/ns/net`) === net!.namespace; } catch { return false; } });
    expect(holders().length).toBeGreaterThan(0);
    net!.stop();
    const deadline = Date.now() + 5_000;
    while (holders().length > 0 && Date.now() < deadline) await Bun.sleep(50);
    console.log(`[local-ports] after the stop, processes in ${net!.namespace}: ${holders().length}`);
    expect(holders()).toEqual([]);
  }, 30_000);

  test("a server one process starts in the namespace is reached by the next process that joins it; the other session and the engine's own listener do not see it", async () => {
    const a = (await nets.open("session-a"))!, b = (await nets.open("session-b"))!;
    const PORT = 38911;
    const host = createServer((c) => c.end("engine-listener\n"));
    await new Promise<void>((r) => host.listen(0, "127.0.0.1", () => r()));
    const hostPort = (host.address() as { port: number }).port;
    try {
      const serve = (tag: string) => ["/usr/bin/python3", "-c", `import socket,os,sys\nif os.fork()==0:\n    os.setsid()\n    fd=os.open(\"/dev/null\",os.O_RDWR)\n    for n in (0,1,2): os.dup2(fd,n)\n    s=socket.socket(); s.settimeout(60); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(("127.0.0.1",${PORT})); s.listen(4)\n    for _ in range(5):\n        c,_=s.accept(); c.sendall(b"pong ${tag}\\n"); c.close()\n    os._exit(0)\nimport time; time.sleep(0.5)`];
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
  test("a planted pid: another session's process named as a new holder's pid is refused, the session gets a namespace of its own or none, and the engine leaves no folder for a command to write into", async () => {
    const a = (await nets.open("session-a"))!;
    // A real process inside session a's namespaces (what a command of bot A could point at): started through a's own launcher.
    const stage = a.launcher.outer[0];
    const args = stage.argv.map((x) => x.replace(/\{fd:0\}/g, "3").replace(/\{fd:1\}/g, "4"));
    const planted = Bun.spawn([...args, "--", "/bin/sleep", "60"], { stdio: ["ignore", "ignore", "ignore", stage.fds[0]!, stage.fds[1]!] });
    const before = new Set(readdirSync(tmpdir()));
    // Session b's "holder" prints that pid on its stdout pipe instead of its own (a same-user command can write to the pipe through /proc/<pid>/fd/1).
    const fakeHolder = (b: string): HolderProcess => {
      const child = spawn(b, ["--die-with-parent", "--unshare-user", "--unshare-net", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/sh", "-c", `echo ${planted.pid}; exec /bin/sleep 60`], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      const line = new Promise<number>((resolve, reject) => { child.stdout!.on("data", (d: Buffer) => { out += d.toString("utf8"); if (out.includes("\n")) resolve(Number(out.trim())); }); child.on("exit", () => reject(new Error("ended"))); });
      return { pid: child.pid, ready: () => line, kill: () => { try { child.kill("SIGKILL"); } catch { /* ended */ } } };
    };
    const logs: string[] = [];
    const victim = new SessionNetworks({ bwrap, log: (l) => logs.push(l), startHolder: (b) => fakeHolder(b!) });
    try {
      const got = await victim.open("session-b");
      console.log(`[local-ports] a planted pid (a process in session a's namespace, ${planted.pid}) named as session b's holder: b got ${got === undefined ? "no namespace" : got.namespace} (a's is ${a.namespace}); said: "${logs[0] ?? ""}"`);
      expect(got === undefined || got.namespace !== a.namespace).toBe(true);
      expect(got).toBeUndefined();
      expect(logs[0]).toContain("not its own descendant");
      // The attack that needed a folder: nothing of the engine's is a folder in the temp folder now.
      const made = readdirSync(tmpdir()).filter((n) => !before.has(n) && n.startsWith("moss-netns"));
      console.log(`[local-ports] folders the engine made in ${tmpdir()} for a session's namespace: ${JSON.stringify(made)}`);
      expect(made).toEqual([]);
      expect(readdirSync(tmpdir()).filter((n) => n.startsWith("moss-netns"))).toEqual([]);
    } finally { victim.closeAll(); planted.kill(); }
  }, 90_000);

  test("two live sessions never share a network namespace inode, whatever order they open in", async () => {
    const ids = ["s1", "s2", "s3"];
    const made = await Promise.all(ids.map((i) => nets.open(`share-${i}`)));
    const inodes = made.map((n) => n?.namespace);
    console.log(`[local-ports] three sessions opened together: ${inodes.join(" ")}`);
    expect(new Set(inodes).size).toBe(3);
    expect(inodes).not.toContain(undefined);
    for (const i of ids) nets.close(`share-${i}`);
  }, 60_000);
  test("a command's own copies of the session's descriptors join the same namespace, and closing them (the runtime does, after the spawn) leaves the session's own working", async () => {
    const a = (await nets.open("session-copies"))!;
    const stages = networkStageFor(a.launcher as never, a.launcher.bwrap, dupDescriptor, { identities: a.identities })!;
    const copy = { launcher: { ...a.launcher, outer: [stages[0]!] } } as unknown as SessionNetwork;
    const own = (n: SessionNetwork) => inside(n, ["/bin/sh", "-c", "readlink /proc/self/ns/net"]).out;
    const viaCopy = own(copy);
    for (const fd of stages[0]!.fds ?? []) closeSync(fd);
    const viaOriginal = own(a);
    console.log(`[local-ports] the command's copies of the descriptors: ${stages[0]!.fds!.join(",")} (the session's ${a.launcher.outer[0].fds.join(",")}); namespace via the copies ${viaCopy}, via the originals after the copies closed ${viaOriginal}; the session's ${a.namespace}`);
    expect(stages[0]!.fds).not.toEqual([...a.launcher.outer[0].fds]);
    expect(viaCopy).toBe(a.namespace);
    expect(viaOriginal).toBe(a.namespace);
    nets.close("session-copies");
  }, 60_000);
  test("a stage handed ANOTHER session's descriptors under the session's numbers refuses (exit 125) and runs nothing; the normal case is unchanged", async () => {
    const a = (await nets.open("stage-a"))!, b = (await nets.open("stage-b"))!;
    const mark = `/tmp/moss-stage-ran-${process.pid}`;
    const swapped = { ...a, launcher: { ...a.launcher, outer: [{ argv: a.launcher.outer[0].argv, fds: [...b.launcher.outer[0].fds] }] } } as unknown as SessionNetwork;
    const wrong = inside(swapped, ["/bin/sh", "-c", `echo ran > ${mark}`]);
    const half = { ...a, launcher: { ...a.launcher, outer: [{ argv: a.launcher.outer[0].argv, fds: [a.launcher.outer[0].fds[0]!, b.launcher.outer[0].fds[1]!] }] } } as unknown as SessionNetwork;
    const wrongHalf = inside(half, ["/bin/sh", "-c", `echo ran > ${mark}`]);
    const fine = inside(a, ["/bin/sh", "-c", "readlink /proc/self/ns/net"]);
    console.log(`[local-ports] a stage handed session b's descriptors under session a's numbers: exit ${wrong.code}, marker written ${existsSync(mark)}; one of the two swapped: exit ${wrongHalf.code}; the normal case: exit ${fine.code}, ${fine.out}`);
    expect(wrong.code).toBe(125);
    expect(wrongHalf.code).toBe(125);
    expect(existsSync(mark)).toBe(false);
    expect(fine.code).toBe(0);
    expect(fine.out).toBe(a.namespace);
    nets.close("stage-a"); nets.close("stage-b");
  }, 60_000);

  test("MEASURED: do namespace inode numbers come back? a namespace is made and destroyed, and others are made after it; the numbers are printed", async () => {
    const seen: string[] = [];
    let repeats = 0;
    for (let i = 0; i < 12; i++) {
      const n = (await nets.open(`reuse-${i}`))!;
      if (seen.includes(n.namespace)) repeats++;
      seen.push(n.namespace);
      nets.close(`reuse-${i}`);
      await new Promise((r) => setTimeout(r, 30));
    }
    console.log(`[local-ports] MEASURED namespace inode numbers over 12 make-and-destroy rounds: ${seen.join(" ")}; a destroyed namespace's number WAS ${repeats > 0 ? "GIVEN AGAIN" : "NOT given again"} (${repeats} repeats in 12 rounds)`);
    expect(seen.length).toBe(12);
  }, 120_000);
  test("QUARANTINE, real: a stage handed the numbers of a namespace whose last hold has gone back reads /dev/null, exits 125 and runs nothing", async () => {
    const q = (await nets.open("quarantined", "holder"))!;
    const stale = JSON.parse(JSON.stringify(q)) as SessionNetwork;   // what a stale runtime still carries: the stage and its numbers
    const mark = `/tmp/moss-quarantine-ran-${process.pid}`;
    const [u, n] = q.launcher.outer[0].fds;
    nets.close("quarantined", "holder");
    await new Promise((r) => setTimeout(r, 200));                      // the namespace's stop runs after the last hold is back
    const st = [fstatSync(u!), fstatSync(n!)];
    const stage = stale.launcher.outer[0];
    const args = stage.argv.map((x) => x.replace(/\{fd:0\}/g, "3").replace(/\{fd:1\}/g, "4"));
    const r = Bun.spawnSync([...args, "--", "/bin/sh", "-c", `echo ran > ${mark}`], { stdio: ["ignore", "pipe", "pipe", u!, n!], timeout: 20_000 });
    console.log(`[local-ports] a stage handed the numbers ${u},${n} after the last hold went back (they are /dev/null: ${st.every((x) => (x.mode & 0o170000) === 0o020000)}): exit ${r.exitCode}, marker written ${existsSync(mark)}`);
    expect(st.every((x) => (x.mode & 0o170000) === 0o020000)).toBe(true);   // character devices: /dev/null, not a namespace
    expect(r.exitCode).toBe(125);
    expect(existsSync(mark)).toBe(false);
  }, 60_000);
});
