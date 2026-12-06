// The hard limits of the two-Mac check (scripts/xc/two-mac-check.ts), on both Macs, as code: every ssh and scp argv,
// every command sent to the peer, every path the peer helper touches and every address an engine's link binds goes
// through one of these checks, and a refusal stops the run before anything is sent. Pure functions, so
// two-mac-limits.test.ts proves them with no Mac but this one and no network.
//
// The limits (the controller's brief for lane XC, 2026-11-30):
//  - never read, list, signal or write an installed MOSS (or the old product it was renamed from), ~/.moss or the old
//    product's home, /Applications, a launch agent, or the login keychain (`forbiddenProblem`, on every remote command
//    and every helper path). The old product's name comes from the one old-name helper (packages/core/src/old-names.ts).
//  - never kill a process by name: only a pid the check itself started, checked against its command (`pidIsOurs`);
//  - ssh and scp with BatchMode=yes only, so nothing ever asks for a password (`sshArgv`, `scpArgv`);
//  - a link bound to loopback or a Tailscale address only, never to every interface (`linkBindProblem`); by default
//    loopback, its datagrams over the ssh connection's loopback forwards (`LinkMode`, `forwardSpec`);
//  - everything on the peer inside ~/moss-xc-test, removed by that literal path (`peerRootFor`, `insideRoot`);
//  - no secret in an argv or a log line (`redact`): tokens travel only inside the helper's channel.

import { OLD_PROJECT_DIR } from "../../packages/core/src/old-names";

/** The one folder the check uses on the peer, in the peer user's home. */
export const PEER_ROOT_NAME = "moss-xc-test";

/** The old product's name (its home was `~/.<name>`), from the one old-name helper. */
export const OLD_PRODUCT = OLD_PROJECT_DIR.slice(1);
const OLD_APP = `${OLD_PRODUCT[0]!.toUpperCase()}${OLD_PRODUCT.slice(1)}`;

/** What no remote command and no helper path may name, with why. */
const FORBIDDEN: readonly { re: RegExp; why: string }[] = [
  { re: /\/Applications(\/|\b|$)/, why: "an installed app" },
  { re: /(^|[\s/"'=:])\.moss(\/|$|[\s"';])/, why: "a MOSS home (~/.moss)" },
  { re: new RegExp(`(^|[\\s/"'=:])\\.${OLD_PRODUCT}(\\/|$|[\\s"';])`), why: "the old product's home" },
  { re: new RegExp(`MOSS\\.app|MOSS Code\\.app|${OLD_APP}\\.app`, "i"), why: "an installed MOSS or the old product" },
  { re: new RegExp(`com\\.waifucave\\.(moss|${OLD_PRODUCT})\\.core(?!\\.test\\.)`), why: "a real MOSS or old-product keychain service" },
  { re: /LaunchAgents|LaunchDaemons|\blaunchctl\b/, why: "a launch agent" },
  { re: /Library\/Keychains|login\.keychain|\bsecurity\s+(find|dump|unlock|default|login|list)/, why: "the login keychain" },
  { re: /\b(killall|pkill)\b/, why: "a process kill by name" },
  { re: /\bosascript\b|\bopen\s+-|\bopen\s+["'/]/, why: "something that could draw on the peer's screen" },
  { re: /\bsudo\b/, why: "root" },
];

/** Why `text` (a remote command or a path) is refused, or undefined. */
export function forbiddenProblem(text: string): string | undefined {
  for (const f of FORBIDDEN) if (f.re.test(text)) return `it names ${f.why}`;
  return undefined;
}

/** A host name ssh may be given: a plain name or an address, never an option. */
export function hostProblem(host: string): string | undefined {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(host)) return `"${host}" isn't a plain host name`;
  return undefined;
}

/** One word quoted for a POSIX shell. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The options every ssh and scp call carries: never a prompt, a short connect, a dead link noticed in 15 s, and an
 *  unknown host key refused (the owner accepts it himself first). */
export const SSH_OPTIONS: readonly string[] = [
  "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3",
  "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes",
];

/** The argv that runs `command` on `host`; throws when the host or the command is refused. */
export function sshArgv(host: string, command: string): string[] {
  const h = hostProblem(host);
  if (h !== undefined) throw new Error(`ssh refused: ${h}`);
  const f = forbiddenProblem(command);
  if (f !== undefined) throw new Error(`ssh refused: the command ${f}`);
  return ["ssh", ...SSH_OPTIONS, "-T", "--", host, command];
}

/** The argv that copies a local file to `remotePath` on `host`, which must lie inside the peer root. */
export function scpArgv(host: string, local: string, remotePath: string, root: string): string[] {
  const h = hostProblem(host);
  if (h !== undefined) throw new Error(`scp refused: ${h}`);
  if (!insideRoot(remotePath, root) || remotePath === root) throw new Error(`scp refused: ${remotePath} isn't inside ${root}`);
  const f = forbiddenProblem(remotePath);
  if (f !== undefined) throw new Error(`scp refused: the path ${f}`);
  // `-O`: the classic protocol, which takes the path as it is (no remote glob); the path is quoted for the remote shell.
  return ["scp", ...SSH_OPTIONS, "-q", "-O", "--", local, `${host}:${shq(remotePath)}`];
}

/** The peer root in a user's home, or why the home isn't one the check will use (a plain /Users/<name> only). */
export function peerRootFor(home: string): { root: string } | { why: string } {
  const h = home.trim();
  if (!/^\/Users\/[A-Za-z0-9._-]+$/.test(h) || h.endsWith("/.") || h.endsWith("/..")) return { why: `the peer's home "${h}" isn't a plain /Users/<name>` };
  return { root: `${h}/${PEER_ROOT_NAME}` };
}

/** Whether `path` is `root` or lies inside it, as plain absolute POSIX paths (no `..`, `.` or doubled slash anywhere). */
export function insideRoot(path: string, root: string): boolean {
  const plain = (p: string) => p.startsWith("/") && !p.split("/").slice(1).some((x) => x === "" || x === "." || x === "..");
  if (!plain(path) || !plain(root)) return false;
  return path === root || path.startsWith(`${root}/`);
}

/** Why an engine's link may not bind `addr`, or undefined: loopback (the dry run) or one Tailscale address
 *  (100.64.0.0/10), never every interface. */
export function linkBindProblem(addr: string): string | undefined {
  if (addr === "127.0.0.1") return undefined;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (m === null) return `"${addr}" isn't an IPv4 address`;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((x) => x > 255)) return `"${addr}" isn't an IPv4 address`;
  if (a === 100 && b >= 64 && b <= 127) return undefined;
  return `"${addr}" is neither loopback nor a Tailscale address (100.64.0.0/10)`;
}

/** The firewall's state from `socketfilterfw --getglobalstate`: on, off, or unknown (treated as on). */
export function parseFirewall(stdout: string): "on" | "off" | "unknown" {
  if (/State = 0\b|is disabled/i.test(stdout)) return "off";
  if (/State = [12]\b|is enabled|block all/i.test(stdout)) return "on";
  return "unknown";
}

/** What the look step reads, from the one remote command `LOOK_COMMAND` prints. */
export interface Look { arch: string; macos: string; freeGiB: number; firewall: "on" | "off" | "unknown"; home: string }

/** One remote command that prints the look's facts, one per line, each tagged: nothing it runs writes anything. */
export const LOOK_COMMAND = [
  "echo arch=$(uname -m)",
  "echo macos=$(sw_vers -productVersion)",
  "echo home=$HOME",
  "echo free=$(df -k \"$HOME\" | awk 'NR==2{print $4}')",
  "echo firewall=$(/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>&1 | tr -d '\\n')",
].join("; ");

/** The look's facts from `LOOK_COMMAND`'s output, or why they can't be read. */
export function parseLook(stdout: string): Look | { why: string } {
  const kv = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) kv.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const arch = kv.get("arch") ?? "", macos = kv.get("macos") ?? "", home = kv.get("home") ?? "", free = Number(kv.get("free"));
  if (arch === "" || macos === "" || home === "" || !Number.isFinite(free)) return { why: `the look's output is incomplete (${[...kv.keys()].join(", ") || "nothing"})` };
  return { arch, macos, home, freeGiB: Math.floor((free / 1024 / 1024) * 10) / 10, firewall: parseFirewall(kv.get("firewall") ?? "") };
}

/** How the two engines' links reach each other:
 *  - `ssh` (the default): both links bind 127.0.0.1 only, and their datagrams ride the ssh connection's forwards (sshd is
 *    the only listener on the network, and the firewall already allows it), so no dialog on either screen;
 *  - `direct`: each link binds its Mac's Tailscale address, the link's own listener on the network, refused while either
 *    firewall is on or unknown (the owner would have to allow it himself). */
export type LinkMode = "ssh" | "direct";

/** Why the run stops after the look, or undefined. Same CPU as this Mac (the engine is built here for it; no Intel
 *  build of the engine exists) and room for the copy; in `direct` mode, also the firewall off on both (an unsigned
 *  listener on a non-loopback address would raise the "accept incoming connections" dialog). */
export function lookStops(peer: Look, here: { arch: string; firewall: "on" | "off" | "unknown" }, mode: LinkMode = "ssh"): string[] {
  const out: string[] = [];
  if (peer.arch !== here.arch) out.push(`the peer is ${peer.arch} and this Mac ${here.arch}: the test engine is built for this Mac's CPU only`);
  if (mode === "direct") {
    const allow = "--direct needs it off; the owner would have to allow it himself (the default mode carries the link over ssh instead)";
    if (peer.firewall !== "off") out.push(`the peer's firewall is ${peer.firewall}: its engine's listener would raise a dialog on its screen; ${allow}`);
    if (here.firewall !== "off") out.push(`this Mac's firewall is ${here.firewall}: its engine's listener would raise a dialog here; ${allow}`);
  }
  if (peer.freeGiB < 2) out.push(`the peer has ${peer.freeGiB} GiB free, under 2 GiB`);
  return out;
}

/** The one line the report starts with: which mode ran, so a forwarded run is never read as proof of the link's own
 *  listener on a real network. */
export function modeLine(mode: LinkMode, sim: boolean): string {
  if (sim) return mode === "direct"
    ? "mode: dry run, --direct on loopback (both engines on this Mac; nothing crossed a network)"
    : "mode: dry run, both engines on this Mac on loopback; they dial each other directly, so the ssh forwards and their shims are NOT in the path (proven only by udp-over-tcp.test.ts); nothing crossed a network";
  return mode === "direct"
    ? "mode: --direct, each link's own listener on its Mac's Tailscale address"
    : "mode: --via ssh, both links on loopback, their datagrams over the ssh connection's forwards (NOT proof of the link's own listener on a real network)";
}

/** One forward's spec for ssh, loopback on both ends: `127.0.0.1:<listen>:127.0.0.1:<to>`. */
export function forwardSpec(listen: number, to: number): string {
  for (const p of [listen, to]) if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error(`forward refused: port ${p}`);
  return `127.0.0.1:${listen}:127.0.0.1:${to}`;
}

/** The control connection's options: every ssh option above, ClearAllForwardings included, so a LocalForward or
 *  RemoteForward in the person's ssh config for that host is never opened; the run's own two forwards are added
 *  afterwards with `-O forward`. */
const MASTER_OPTIONS = SSH_OPTIONS;

/** The control connection: one ssh to `host` that holds the forwards and carries the helper's session (ControlMaster),
 *  its socket at `controlPath`, nothing run (-N), a forward that can't be made a failure (ExitOnForwardFailure). */
export function sshMasterArgv(host: string, controlPath: string): string[] {
  const h = hostProblem(host);
  if (h !== undefined) throw new Error(`ssh refused: ${h}`);
  return ["ssh", ...MASTER_OPTIONS, "-o", "ExitOnForwardFailure=yes", "-o", "ControlMaster=yes", "-o", `ControlPath=${controlPath}`, "-o", "ControlPersist=no", "-N", "--", host];
}

/** A request to the control connection: `forward` or `cancel` the two forwards (`-L` for Alpha dialing Beta, `-R` for
 *  Beta dialing Alpha), `check` it, or `exit` it. */
export function sshControlArgv(host: string, controlPath: string, op: "forward" | "cancel" | "check" | "exit", fwd?: { L: string; R: string }): string[] {
  const h = hostProblem(host);
  if (h !== undefined) throw new Error(`ssh refused: ${h}`);
  if ((op === "forward" || op === "cancel") && fwd === undefined) throw new Error(`ssh -O ${op}: no forwards`);
  const f = fwd !== undefined && (op === "forward" || op === "cancel") ? ["-L", fwd.L, "-R", fwd.R] : [];
  return ["ssh", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", `ControlPath=${controlPath}`, "-O", op, ...f, "--", host];
}

/** A command over the control connection (the helper's session). */
export function sshMuxArgv(host: string, controlPath: string, command: string): string[] {
  const a = sshArgv(host, command);
  return [a[0]!, "-o", `ControlPath=${controlPath}`, "-o", "ControlMaster=no", ...a.slice(1)];
}

/** Whether `ps -o args= -p <pid>` output is a process of THIS run (pid reuse never kills another): the helper's program
 *  (its compiled copy in the root, or scripts/xc/peer.ts from source) AND this run's root in its command line (the helper
 *  and its engine both carry `--root <root>`). Never a match on a program's name alone. */
export function pidIsOurs(psArgs: string, root: string): boolean {
  const a = psArgs.trim();
  if (a === "" || root.length < 8) return false;
  const program = a.includes(`${root}/moss-xc-peer`) || /\/scripts\/xc\/peer\.ts(\s|$)/.test(a);
  return program && a.includes(`--root ${root}`);
}

/** The addresses `netstat -an -p tcp` shows listening on `port` (macOS's spelling: `127.0.0.1.45001`, `*.45001`,
 *  `::1.45001`). */
export function listenAddrs(netstat: string, port: number): string[] {
  const out: string[] = [];
  for (const line of netstat.split("\n")) {
    if (!/\bLISTEN\b/.test(line)) continue;
    const local = line.trim().split(/\s+/)[3] ?? "";
    const i = local.lastIndexOf(".");
    if (i > 0 && local.slice(i + 1) === String(port)) out.push(local.slice(0, i));
  }
  return out;
}

/** Why a forward's listener isn't loopback only, or undefined (a peer sshd with `GatewayPorts yes` binds every interface). */
export function listenerProblem(addrs: readonly string[]): string | undefined {
  if (addrs.length === 0) return "nothing is listening there";
  const off = addrs.filter((a) => a !== "127.0.0.1" && a !== "::1");
  return off.length === 0 ? undefined : `it listens on ${off.join(", ")}, not loopback only (the peer's sshd has GatewayPorts on?)`;
}

/** What one cleanup on the peer may do, from what this run knows it made: nothing is removed or signalled unless this
 *  run made the root (`madeRoot`), and only pids it recorded. */
export function peerCleanupPlan(s: { madeRoot: boolean; root: string | undefined; pids: readonly (number | undefined)[] }): { removeRoot: string | undefined; pids: number[] } {
  if (!s.madeRoot || s.root === undefined) return { removeRoot: undefined, pids: [] };
  return { removeRoot: s.root, pids: s.pids.filter((p): p is number => p !== undefined && Number.isInteger(p) && p > 1) };
}

/** A stop asked for (SIGTERM, SIGHUP, SIGINT) while the run is still starting things: each step that makes something on
 *  either Mac (the peer root's mkdir, the helper, Alpha's engine) goes through `beforeMaking`, which refuses it once a
 *  stop came, so a cleanup that already ran never finds something made after it. */
export class StopGate {
  stopped = false;
  stop(): void { this.stopped = true; }
  /** `make()` unless a stop came first; then throws, and `make` is never called. */
  beforeMaking<T>(what: string, make: () => T): T {
    if (this.stopped) throw new Error(`stopped before ${what}: it was not done`);
    return make();
  }
}

/** The keychain search list as `security list-keychains -d user` prints it: one quoted path a line. */
export function parseKeychainList(stdout: string): string[] {
  return stdout.split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter((l) => l !== "");
}

/** A log line with every secret replaced. */
export function redact(line: string, secrets: readonly string[]): string {
  let out = line;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[redacted]");
  return out;
}
