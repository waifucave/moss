// The two-Mac check's hard limits (two-mac-limits.ts), proven with no peer and no network: what a remote command or a
// path may never name, the ssh and scp argv (BatchMode always), the peer root, the link's address, the look's parse and
// stops, the pid check before a kill, and the redaction of log lines.
import { describe, expect, test } from "bun:test";
import { OLD_PRODUCT, forbiddenProblem, forwardSpec, hostProblem, insideRoot, linkBindProblem, listenAddrs, listenerProblem, LOOK_COMMAND, lookStops, modeLine, parseFirewall, parseKeychainList, parseLook, peerCleanupPlan, peerRootFor, pidIsOurs, redact, scpArgv, shq, sshArgv, sshControlArgv, sshMasterArgv, sshMuxArgv, StopGate } from "./two-mac-limits";

describe("what no command and no path may name", () => {
  test("an installed app, a MOSS or old-product home, a launch agent, the login keychain, a kill by name, the screen, root", () => {
    // The old product's name only through the one old-name helper (OLD_PRODUCT), never spelled here.
    const oldApp = `${OLD_PRODUCT[0]!.toUpperCase()}${OLD_PRODUCT.slice(1)}.app`;
    for (const bad of [
      "ls /Applications/MOSS.app", "cat ~/.moss/settings.json", "rm -rf $HOME/.moss", `ls /Users/x/.${OLD_PRODUCT}/`, "du -sh .moss",
      `ls /tmp/${oldApp}`, "ls ~/Library/LaunchAgents", "launchctl list", "security find-generic-password -s x", "ls ~/Library/Keychains",
      "killall moss-link", "pkill -f moss", "osascript -e 'beep'", "open -a Safari", "open '/tmp/x.html'", "sudo true",
      "echo com.waifucave.moss.core", `echo com.waifucave.${OLD_PRODUCT}.core`,
    ]) expect([bad, forbiddenProblem(bad) !== undefined]).toEqual([bad, true]);
  });
  test("the check's own commands pass", () => {
    for (const ok of [LOOK_COMMAND, "mkdir -m 700 '/Users/x/moss-xc-test'", "rm -rf -- '/Users/x/moss-xc-test'", "ps -o comm= -p 4242", "kill -TERM 4242",
      "/usr/bin/security delete-keychain '/Users/x/moss-xc-test/kc/xc.keychain-db'", "echo com.waifucave.moss.core.test.xc-ab12", "/sbin/ifconfig"])
      expect([ok, forbiddenProblem(ok)]).toEqual([ok, undefined]);
  });
});

describe("ssh and scp", () => {
  test("every argv carries BatchMode=yes and no prompt, the host after --", () => {
    const a = sshArgv("beta", "uname -m");
    expect(a[0]).toBe("ssh");
    expect(a.join(" ")).toContain("-o BatchMode=yes");
    expect(a.join(" ")).toContain("-o StrictHostKeyChecking=yes");
    expect(a.slice(-3)).toEqual(["--", "beta", "uname -m"]);
    const s = scpArgv("beta", "/tmp/moss-link", "/Users/x/moss-xc-test/moss-link", "/Users/x/moss-xc-test");
    expect(s.join(" ")).toContain("-o BatchMode=yes");
    expect(s.at(-1)).toBe("beta:'/Users/x/moss-xc-test/moss-link'");
  });
  test("a host that is an option, a forbidden command, a copy outside the root: refused before anything runs", () => {
    expect(hostProblem("-oProxyCommand=x")).toBeDefined();
    expect(() => sshArgv("-oProxyCommand=sh", "true")).toThrow();
    expect(() => sshArgv("beta", "cat ~/.moss/x")).toThrow();
    expect(() => scpArgv("beta", "/tmp/a", "/Users/x/elsewhere/a", "/Users/x/moss-xc-test")).toThrow();
    expect(() => scpArgv("beta", "/tmp/a", "/Users/x/moss-xc-test", "/Users/x/moss-xc-test")).toThrow();
    expect(() => scpArgv("beta", "/tmp/a", "/Users/x/moss-xc-test/../.moss/a", "/Users/x/moss-xc-test")).toThrow();
  });
  test("shq quotes a word for the remote shell", () => {
    expect(shq("a b")).toBe("'a b'");
    expect(shq("it's")).toBe(`'it'\\''s'`);
  });
});

describe("the peer root and paths in it", () => {
  test("only a plain /Users/<name> home, and the root is moss-xc-test in it", () => {
    expect(peerRootFor("/Users/sam\n")).toEqual({ root: "/Users/sam/moss-xc-test" });
    for (const bad of ["/", "/var/root", "/Users/sam/..", "/Users", "/Users/sam/x", "Users/sam"]) expect("why" in peerRootFor(bad)).toBe(true);
  });
  test("inside means at or under, with no dot segments", () => {
    expect(insideRoot("/Users/s/moss-xc-test/user/a", "/Users/s/moss-xc-test")).toBe(true);
    expect(insideRoot("/Users/s/moss-xc-test", "/Users/s/moss-xc-test")).toBe(true);
    expect(insideRoot("/Users/s/moss-xc-test2", "/Users/s/moss-xc-test")).toBe(false);
    expect(insideRoot("/Users/s/moss-xc-test/../.moss", "/Users/s/moss-xc-test")).toBe(false);
    expect(insideRoot("/Users/s/moss-xc-test//a", "/Users/s/moss-xc-test")).toBe(false);
  });
});

test("a link binds loopback or one Tailscale address, never every interface", () => {
  expect(linkBindProblem("127.0.0.1")).toBeUndefined();
  expect(linkBindProblem("100.99.186.78")).toBeUndefined();
  expect(linkBindProblem("100.64.0.1")).toBeUndefined();
  for (const bad of ["0.0.0.0", "192.168.1.5", "100.128.0.1", "100.63.255.255", "::", "beta", "100.99.186.300"]) expect(linkBindProblem(bad)).toBeDefined();
});

describe("the look", () => {
  test("the firewall's three answers", () => {
    expect(parseFirewall("Firewall is disabled. (State = 0)")).toBe("off");
    expect(parseFirewall("Firewall is enabled. (State = 1)")).toBe("on");
    expect(parseFirewall("Firewall is blocking all non-essential incoming connections. (State = 2)")).toBe("on");
    expect(parseFirewall("")).toBe("unknown");
  });
  test("parsed from the one command's lines, and the stops", () => {
    const out = "arch=arm64\nmacos=26.1\nhome=/Users/sam\nfree=52428800\nfirewall=Firewall is disabled. (State = 0)\n";
    const look = parseLook(out);
    expect(look).toEqual({ arch: "arm64", macos: "26.1", home: "/Users/sam", freeGiB: 50, firewall: "off" });
    expect("why" in parseLook("arch=arm64\n")).toBe(true);
    if ("why" in look) throw new Error("unreachable");
    expect(lookStops(look, { arch: "arm64", firewall: "off" })).toEqual([]);
    expect(lookStops({ ...look, arch: "x86_64" }, { arch: "arm64", firewall: "off" })[0]).toContain("CPU");
    // The default mode (links on loopback, over ssh) goes on whatever the firewalls say; --direct stops on either.
    expect(lookStops({ ...look, firewall: "on" }, { arch: "arm64", firewall: "on" })).toEqual([]);
    expect(lookStops({ ...look, firewall: "on" }, { arch: "arm64", firewall: "off" }, "direct")[0]).toContain("allow it himself");
    expect(lookStops(look, { arch: "arm64", firewall: "unknown" }, "direct")[0]).toContain("this Mac's firewall");
    expect(lookStops({ ...look, freeGiB: 1 }, { arch: "arm64", firewall: "off" })[0]).toContain("GiB");
  });
});

describe("the default mode's ssh connection and its forwards", () => {
  test("the control connection: BatchMode, ExitOnForwardFailure, ControlMaster, no command, the config's forwards cleared", () => {
    const a = sshMasterArgv("beta", "/tmp/x/cm").join(" ");
    for (const want of ["-o BatchMode=yes", "-o ExitOnForwardFailure=yes", "-o ControlMaster=yes", "-o ControlPath=/tmp/x/cm", "-N -- beta", "-o ClearAllForwardings=yes"]) expect(a).toContain(want);
    expect(() => sshMasterArgv("-oProxyCommand=x", "/tmp/x/cm")).toThrow();
  });
  test("forwards are loopback on both ends; -L and -R ride the control connection", () => {
    const fwd = { L: forwardSpec(50_001, 41_000), R: forwardSpec(45_000, 50_002) };
    expect(fwd.L).toBe("127.0.0.1:50001:127.0.0.1:41000");
    expect(sshControlArgv("beta", "/tmp/x/cm", "forward", fwd)).toEqual(["ssh", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ControlPath=/tmp/x/cm", "-O", "forward", "-L", fwd.L, "-R", fwd.R, "--", "beta"]);
    expect(sshControlArgv("beta", "/tmp/x/cm", "exit")).toContain("exit");
    expect(() => sshControlArgv("beta", "/tmp/x/cm", "cancel")).toThrow();
    for (const bad of [0, 80, 70_000, 1.5]) expect(() => forwardSpec(bad, 41_000)).toThrow();
  });
  test("the helper's session goes over the control connection, with the same command checks", () => {
    const a = sshMuxArgv("beta", "/tmp/x/cm", "true");
    expect(a.join(" ")).toContain("-o ControlPath=/tmp/x/cm -o ControlMaster=no");
    expect(a.join(" ")).toContain("-o BatchMode=yes");
    expect(() => sshMuxArgv("beta", "/tmp/x/cm", "ls /Applications")).toThrow();
  });
  test("the report's mode line never reads a forwarded run as the link's own listener", () => {
    expect(modeLine("ssh", false)).toContain("NOT proof of the link's own listener");
    expect(modeLine("direct", false)).toContain("own listener on its Mac's Tailscale address");
    expect(modeLine("ssh", true)).toContain("NOT in the path");
  });
});

test("a pid is ended only when its whole command line is this run's helper or engine, with this run's root", () => {
  const root = "/Users/s/moss-xc-test";
  expect(pidIsOurs(`${root}/moss-xc-peer helper --root ${root} --run-id ab --name Beta\n`, root)).toBe(true);
  expect(pidIsOurs(`${root}/moss-xc-peer engine --root ${root}`, root)).toBe(true);
  expect(pidIsOurs(`/opt/bun /repo/scripts/xc/peer.ts engine --root ${root}`, root)).toBe(true);
  // A program's name alone, another run's root, any other bun, an installed app: never.
  expect(pidIsOurs("moss-xc-peer", root)).toBe(false);
  expect(pidIsOurs(`${root}/moss-xc-peer helper --root /Users/s/other/moss-xc-test`, root)).toBe(false);
  expect(pidIsOurs(`/opt/bun /repo/scripts/xc/peer.ts engine --root /tmp/x/moss-xc-test`, root)).toBe(false);
  expect(pidIsOurs(`/opt/bun run dev --root ${root}`, root)).toBe(false);
  expect(pidIsOurs("/Applications/MOSS.app/Contents/MacOS/MOSS", root)).toBe(false);
  expect(pidIsOurs("", root)).toBe(false);
});

test("the -R forward's listener: read from netstat, loopback only", () => {
  const out = [
    "Active Internet connections (including servers)",
    "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)",
    "tcp4       0      0  127.0.0.1.45001        *.*                    LISTEN",
    "tcp6       0      0  ::1.45001              *.*                    LISTEN",
    "tcp4       0      0  *.45002                *.*                    LISTEN",
    "tcp4       0      0  127.0.0.1.45001        127.0.0.1.50000        ESTABLISHED",
  ].join("\n");
  expect(listenAddrs(out, 45001)).toEqual(["127.0.0.1", "::1"]);
  expect(listenerProblem(listenAddrs(out, 45001))).toBeUndefined();
  expect(listenerProblem(listenAddrs(out, 45002))).toContain("GatewayPorts");
  expect(listenerProblem(listenAddrs(out, 45003))).toContain("nothing is listening");
});

test("the mkdir failed (the root was there already): the cleanup removes nothing and signals nothing", () => {
  expect(peerCleanupPlan({ madeRoot: false, root: "/Users/s/moss-xc-test", pids: [4242, 4343] })).toEqual({ removeRoot: undefined, pids: [] });
  expect(peerCleanupPlan({ madeRoot: true, root: undefined, pids: [4242] })).toEqual({ removeRoot: undefined, pids: [] });
  expect(peerCleanupPlan({ madeRoot: true, root: "/Users/s/moss-xc-test", pids: [4242, undefined, 1, 0] })).toEqual({ removeRoot: "/Users/s/moss-xc-test", pids: [4242] });
});

test("stopped before the mkdir: no mkdir is sent, nor anything made after it", () => {
  const sent: string[] = [];
  const onPeer = (cmd: string) => { sent.push(cmd); return { code: 0 }; };
  const gate = new StopGate();
  // Not stopped: the mkdir goes.
  expect(gate.beforeMaking("the peer root's mkdir", () => onPeer("mkdir -m 700 '/Users/s/moss-xc-test'")).code).toBe(0);
  expect(sent).toEqual(["mkdir -m 700 '/Users/s/moss-xc-test'"]);
  // A SIGTERM or SIGHUP (gate.stop) before the next run's mkdir: it throws, and nothing is sent.
  const next = new StopGate();
  next.stop();
  expect(() => next.beforeMaking("the peer root's mkdir", () => onPeer("mkdir -m 700 '/Users/s/moss-xc-test'"))).toThrow("stopped before the peer root's mkdir");
  expect(() => next.beforeMaking("the peer's helper", () => onPeer("helper"))).toThrow();
  expect(sent).toEqual(["mkdir -m 700 '/Users/s/moss-xc-test'"]);
});

test("the keychain search list, as security prints it", () => {
  expect(parseKeychainList(`    "/Users/s/Library/Keychains/login.keychain-db"\n    "/tmp/x/kc/alpha.keychain-db"\n`)).toEqual(["/Users/s/Library/Keychains/login.keychain-db", "/tmp/x/kc/alpha.keychain-db"]);
  expect(parseKeychainList("")).toEqual([]);
});

test("a log line never carries a secret", () => {
  expect(redact("token abcdef0123456789 sent", ["abcdef0123456789"])).toBe("token [redacted] sent");
  expect(redact("short", ["ab"])).toBe("short");
});
