// Local ports on a person's STOCK Ubuntu 24.04: AppArmor's restriction on unprivileged user namespaces ON (the sysctl at its default, read here and
// asserted to be 1), and ONLY what MOSS's deb installs for AppArmor loaded (`/etc/apparmor.d/moss-bwrap`, the profile for /usr/bin/bwrap, put there by the
// package's own script). The deb's other entries (the Electron app, its host, `moss-mount`) cover those executables only: nothing covers the engine's own
// binary, so the engine here is UNCONFINED, like `moss-core` is, and a test process is faithful to it. Every other real-sandbox row runs with the
// restriction lifted by sysctl; this one does not lift it.
//
// It runs the way the engine does and PRINTS what happens, then asserts: the holder (bubblewrap with `--unshare-user --unshare-net`) is made or not (with the
// holder's own error), the session's stage joins the holder's namespaces, the runtime's bubblewrap starts a command inside them, and the command's user id; then the
// 0.0.105 shape by hand (bubblewrap's `--unshare-user --uid --gid` nested in the joined namespace). Only with MOSS_APPARMOR_ROW=1, which
// `.github/workflows/local-ports-apparmor.yml` sets after installing the profile; in the ordinary jobs it skips (platform-ci.json says so).
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherBwrapPath, runCommand, type RunCommandOptions } from "@waifucave/clover-agent-runtime/sandbox";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { LOCAL_PORTS_RUNTIME_MIN, runtimeAtLeast } from "../../src/runtime-sdk/versions";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { SessionNetworks } from "../../src/fence/session-network";

const on = process.platform === "linux" && process.env.MOSS_APPARMOR_ROW === "1";
const note = (line: string): void => console.log(`[apparmor] ${line}`);
const base = on ? realpathSync(mkdtempSync(join(tmpdir(), "moss-apparmor-"))) : "";
if (on) chmodSync(base, 0o755);
afterAll(() => { if (on) rmSync(base, { recursive: true, force: true }); });

const text = (f: string): string => { try { return readFileSync(f, "utf8").trim(); } catch (e) { return `unreadable: ${e instanceof Error ? e.message : String(e)}`; } };
const sh = (cmd: string): { code: number | null; out: string } => { const r = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8", timeout: 30_000 }); return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() }; };

describe.skipIf(!on)("local ports on a stock Ubuntu 24.04 with only MOSS's own AppArmor entry", () => {
  test("1. the machine: the restriction is ON, MOSS's entry for bubblewrap is loaded, the engine is unconfined", () => {
    const sysctl = text("/proc/sys/kernel/apparmor_restrict_unprivileged_userns");
    const status = sh("sudo -n aa-status 2>&1 | grep -E 'moss|bwrap' || true").out;
    const label = text("/proc/self/attr/current");
    note(`sysctl kernel.apparmor_restrict_unprivileged_userns = ${sysctl}; the engine's own label: ${label}; loaded profiles that name moss or bwrap: ${status.replace(/\n/g, " | ")}; agent runtime ${RUNTIME_VERSION}`);
    expect(sysctl).toBe("1");
    expect(status).toContain("moss-bwrap");
    expect(label).toContain("unconfined");   // the engine is started through the OS (a `systemd --user` unit), never as the app's child: it has no profile of the app's
  });

  test("2. which binary the entry covers: the unconfined engine's own unshare gets a user namespace WITHOUT capabilities (AppArmor moves it to `unprivileged_userns`); bubblewrap, under MOSS's entry, gets a full one", () => {
    const own = sh("unshare --user --net true");
    const viaBwrap = sh(`${launcherBwrapPath()} --unshare-user --unshare-net --ro-bind / / --dev /dev --proc /proc true`);
    note(`the engine's own \`unshare --user --net\`: exit ${String(own.code)} ${own.out.split("\n")[0] ?? ""}; \`bwrap --unshare-user --unshare-net\`: exit ${String(viaBwrap.code)} ${viaBwrap.out.split("\n")[0] ?? ""}`);
    expect(viaBwrap.code).toBe(0);   // the holder is made by bubblewrap, never by the engine's own unshare, so the entry for bubblewrap is the one that matters
  });

  test("3. the holder is made, the stage joins it, bubblewrap runs a command in it, the command's user id; then the 0.0.105 shape (--uid/--gid nested)", async () => {
    const logs: string[] = [], told: string[] = [];
    const nets = new SessionNetworks({ bwrap: launcherBwrapPath(), log: (l) => logs.push(l), tell: (_s, t) => told.push(t) });
    const net = await nets.open("apparmor");
    note(`holder made: ${net === undefined ? "NO" : "yes"}${net === undefined ? `; the engine's words: ${logs.join(" | ")}; what the person is told: ${told.join(" | ")}` : `; namespace ${net.namespace}`}`);
    try {
      expect(net).toBeDefined();
      const stage = net!.launcher.outer[0];
      const argv = stage.argv.map((a) => a.replace(/\{fd:0\}/g, "3").replace(/\{fd:1\}/g, "4"));
      const viaStage = (inner: string[]) => Bun.spawnSync([...argv, "--", ...inner], { stdio: ["ignore", "pipe", "pipe", stage.fds[0]!, stage.fds[1]!], timeout: 30_000 });
      // The stage alone (the runtime's bubblewrap not yet involved): it joined if the namespace it shows is the holder's.
      const joined = viaStage(["/bin/sh", "-c", "readlink /proc/self/ns/net; tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' '"]);
      const joinedOut = `${joined.stdout.toString()}${joined.stderr.toString()}`.trim();
      note(`the stage joined: ${joined.exitCode === 0 && joinedOut.split("\n")[0] === net!.namespace ? "yes" : "NO"} (exit ${String(joined.exitCode)}: ${joinedOut.replace(/\n/g, " | ")})`);
      expect(joined.exitCode).toBe(0);
      expect(joinedOut.split("\n")[0]).toBe(net!.namespace);
      // The labels AppArmor gave each piece (`/proc/<pid>/attr/current`): the engine (this process), the holder's shell (bubblewrap's child, under MOSS's entry), a shell the stage's
      // `nsenter` ran (it keeps the label of the process that exec'd it), and, below, the command inside the runtime's bubblewrap.
      const holderLabel = sh(`${launcherBwrapPath()} --die-with-parent --unshare-user --unshare-net --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c 'cat /proc/self/attr/current'`).out;
      const stageLabel = `${viaStage(["/bin/sh", "-c", "cat /proc/self/attr/current"]).stdout.toString().trim()}`;
      note(`labels: the engine ${text("/proc/self/attr/current")} | the holder's shell ${holderLabel} | a shell run by the stage's nsenter ${stageLabel}`);
      // The runtime's own bubblewrap, as the engine runs a bot's command: the session's settings and its launcher.
      const work = join(base, "work"); mkdirSync(work, { recursive: true });
      const policy = { allowWrite: [work], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } as never;
      const drawn = botSandboxSettings(policy, { mossHome: join(base, "moss-home"), userHome: base, level: "ask-risky", os: "linux", ownFolders: [work], pathFolders: [] } as never);
      const settings = { ...drawn, launcher: net!.launcher } as unknown as RunCommandOptions["settings"];
      let out = "";
      const r = await runCommand({ command: "readlink /proc/self/ns/net; echo uid=$(id -u) gid=$(id -g); grep '^CapEff' /proc/self/status | tr '\\t' ' '", cwd: work, env: { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work }, timeoutMs: 60_000, settings, writableRoots: [work], onStdout: (c) => { out += c.toString("utf8"); }, onStderr: (c) => { out += c.toString("utf8"); } });
      note(`bubblewrap (the runtime's) ran the command: ${r.exitCode === 0 ? "yes" : "NO"} (exit ${String(r.exitCode)}); inside: ${out.trim().replace(/\n/g, " | ")}; the engine is uid=${process.getuid!()} gid=${process.getgid!()}`);
      expect(r.exitCode).toBe(0);
      expect(out.split("\n")[0]).toBe(net!.namespace);
      // From agent runtime 0.0.105 the runtime itself tells bubblewrap the person's ids in a joined run: the command is the person's own, as it is in the nested shape below.
      if (runtimeAtLeast(RUNTIME_VERSION, LOCAL_PORTS_RUNTIME_MIN)) expect(out).toContain(`uid=${process.getuid!()} gid=${process.getgid!()}`);
      else note(`the person's own ids from the runtime itself need runtime ${LOCAL_PORTS_RUNTIME_MIN} (this one is ${RUNTIME_VERSION}): to re-run at the pin`);
      // The pair a person's bot runs: a listener in one command, a client in the next, in the one session, under the settings the runtime received.
      writeFileSync(join(work, "srv.py"), 'import socket\ns = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", 38940)); s.listen(4)\nopen("up", "w").write("1")\nwhile True:\n    c, _ = s.accept(); c.sendall(b"pong\\n"); c.close()\n');
      writeFileSync(join(work, "cli.py"), 'import socket, errno\ntry:\n    c = socket.create_connection(("127.0.0.1", 38940), timeout=3); print(c.makefile().readline().strip())\nexcept OSError as e:\n    print("ERR", str(errno.errorcode.get(e.errno, e.errno)))\n');
      const ac = new AbortController();
      const server = runCommand({ command: "python3 srv.py", cwd: work, env: { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work }, timeoutMs: 60_000, settings, writableRoots: [work], signal: ac.signal, onStdout: () => {}, onStderr: () => {} }).catch(() => undefined);
      try {
        const t0 = Date.now(); while (!existsSync(join(work, "up")) && Date.now() - t0 < 20_000) await Bun.sleep(50);
        let reached = "";
        await runCommand({ command: "python3 cli.py", cwd: work, env: { PATH: "/usr/bin:/bin", HOME: work, TMPDIR: work }, timeoutMs: 60_000, settings, writableRoots: [work], onStdout: (c) => { reached += c.toString("utf8"); }, onStderr: (c) => { reached += c.toString("utf8"); } });
        note(`the pair (a listener in one command, a client in the next, one session): reached: ${reached.trim() === "pong" ? "yes" : "NO"} (${reached.trim()})`);
        expect(reached.trim()).toBe("pong");
      } finally { ac.abort(); await server; }
      // The 0.0.105 shape by hand: bubblewrap told the person's own ids, nested in the namespace the stage joined (the runtime does this itself from 0.0.105).
      const nested = viaStage([launcherBwrapPath()!, "--die-with-parent", "--unshare-user", "--uid", String(process.getuid!()), "--gid", String(process.getgid!()), "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/sh", "-c", "echo uid=$(id -u) gid=$(id -g); grep '^CapEff' /proc/self/status | tr '\\t' ' '"]);
      const nestedOut = `${nested.stdout.toString()}${nested.stderr.toString()}`.trim();
      note(`bubblewrap with --unshare-user --uid ${process.getuid!()} --gid ${process.getgid!()} nested in the joined namespace: ${nested.exitCode === 0 ? "ran" : "FAILED"} (exit ${String(nested.exitCode)}): ${nestedOut.replace(/\n/g, " | ")}`);
      expect(nested.exitCode).toBe(0);
      expect(nestedOut).toContain(`uid=${process.getuid!()} gid=${process.getgid!()}`);
    } finally { await nets.closeAll(); }
  }, 120_000);
});
