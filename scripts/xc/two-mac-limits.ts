// The hard limits of the two-Mac check (scripts/xc/two-mac-check.ts), on both Macs, as code: every ssh and scp argv,
// every command sent to the peer, every path the peer helper touches and every address an engine's link binds goes
// through one of these checks, and a refusal stops the run before anything is sent. Pure functions, so
// two-mac-limits.test.ts proves them with no Mac but this one and no network.
//
// The limits (the controller's brief for lane XC, 2026-11-30):
//  - never read, list, signal or write an installed MOSS or Clover, ~/.moss, ~/.clover, /Applications, a launch agent,
//    or the login keychain (`forbiddenProblem`, on every remote command and every helper path);
//  - never kill a process by name: only a pid the check itself started, checked against its command (`pidIsOurs`);
//  - ssh and scp with BatchMode=yes only, so nothing ever asks for a password (`sshArgv`, `scpArgv`);
//  - a link bound to loopback or a Tailscale address only, never to every interface (`linkBindProblem`);
//  - everything on the peer inside ~/moss-xc-test, removed by that literal path (`peerRootFor`, `insideRoot`);
//  - no secret in an argv or a log line (`redact`): tokens travel only inside the helper's channel.

/** The one folder the check uses on the peer, in the peer user's home. */
export const PEER_ROOT_NAME = "moss-xc-test";

/** What no remote command and no helper path may name, with why. */
const FORBIDDEN: readonly { re: RegExp; why: string }[] = [
  { re: /\/Applications(\/|\b|$)/, why: "an installed app" },
  { re: /(^|[\s/"'=:])\.moss(\/|$|[\s"';])/, why: "a MOSS home (~/.moss)" },
  { re: /(^|[\s/"'=:])\.clover(\/|$|[\s"';])/, why: "a Clover home (~/.clover)" },
  { re: /MOSS\.app|MOSS Code\.app|Clover\.app/i, why: "an installed MOSS or Clover" },
  { re: /com\.waifucave\.(moss|clover)\.core(?!\.test\.)/, why: "a real MOSS or Clover keychain service" },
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

/** Why the run stops after the look, or undefined. Same CPU as this Mac (the engine is built here for it; no Intel
 *  build of the engine exists), the firewall off on both (an unsigned listener on a non-loopback address would raise the
 *  "accept incoming connections" dialog), and room for the copy. */
export function lookStops(peer: Look, here: { arch: string; firewall: "on" | "off" | "unknown" }): string[] {
  const out: string[] = [];
  if (peer.arch !== here.arch) out.push(`the peer is ${peer.arch} and this Mac ${here.arch}: the test engine is built for this Mac's CPU only`);
  if (peer.firewall !== "off") out.push(`the peer's firewall is ${peer.firewall}: its engine's listener would raise a dialog on its screen`);
  if (here.firewall !== "off") out.push(`this Mac's firewall is ${here.firewall}: its engine's listener would raise a dialog here`);
  if (peer.freeGiB < 2) out.push(`the peer has ${peer.freeGiB} GiB free, under 2 GiB`);
  return out;
}

/** Whether `ps -o comm= -p <pid>` output names the program the check started there (pid reuse never kills another). */
export function pidIsOurs(psComm: string, program: string): boolean {
  const c = psComm.trim();
  return c !== "" && (c === program || c.endsWith(`/${program.split("/").pop()}`));
}

/** A log line with every secret replaced. */
export function redact(line: string, secrets: readonly string[]): string {
  let out = line;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[redacted]");
  return out;
}
