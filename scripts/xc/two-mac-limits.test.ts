// The two-Mac check's hard limits (two-mac-limits.ts), proven with no peer and no network: what a remote command or a
// path may never name, the ssh and scp argv (BatchMode always), the peer root, the link's address, the look's parse and
// stops, the pid check before a kill, and the redaction of log lines.
import { describe, expect, test } from "bun:test";
import { forbiddenProblem, hostProblem, insideRoot, linkBindProblem, LOOK_COMMAND, lookStops, parseFirewall, parseLook, peerRootFor, pidIsOurs, redact, scpArgv, shq, sshArgv } from "./two-mac-limits";

describe("what no command and no path may name", () => {
  test("an installed app, a MOSS or Clover home, a launch agent, the login keychain, a kill by name, the screen, root", () => {
    for (const bad of [
      "ls /Applications/MOSS.app", "cat ~/.moss/settings.json", "rm -rf $HOME/.moss", "ls /Users/x/.clover/", "du -sh .moss",
      "ls ~/Library/LaunchAgents", "launchctl list", "security find-generic-password -s x", "ls ~/Library/Keychains",
      "killall moss-core", "pkill -f moss", "osascript -e 'beep'", "open -a Safari", "open '/tmp/x.html'", "sudo true",
      "echo com.waifucave.moss.core", "echo com.waifucave.clover.core",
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
    expect(lookStops({ ...look, firewall: "on" }, { arch: "arm64", firewall: "off" })[0]).toContain("dialog");
    expect(lookStops(look, { arch: "arm64", firewall: "unknown" })[0]).toContain("this Mac's firewall");
    expect(lookStops({ ...look, freeGiB: 1 }, { arch: "arm64", firewall: "off" })[0]).toContain("GiB");
  });
});

test("a pid is ended only when ps names the program the check started there", () => {
  expect(pidIsOurs("/Users/s/moss-xc-test/moss-xc-peer\n", "/Users/s/moss-xc-test/moss-xc-peer")).toBe(true);
  expect(pidIsOurs("moss-xc-peer", "/Users/s/moss-xc-test/moss-xc-peer")).toBe(false);
  expect(pidIsOurs("/Applications/MOSS.app/Contents/MacOS/MOSS", "/Users/s/moss-xc-test/moss-xc-peer")).toBe(false);
  expect(pidIsOurs("", "/Users/s/moss-xc-test/moss-xc-peer")).toBe(false);
});

test("a log line never carries a secret", () => {
  expect(redact("token abcdef0123456789 sent", ["abcdef0123456789"])).toBe("token [redacted] sent");
  expect(redact("short", ["ab"])).toBe("short");
});
