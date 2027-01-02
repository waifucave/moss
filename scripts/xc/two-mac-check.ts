// Bots across computers over a real network: two Macs, one engine on each, paired over the ssh forwards (or Tailscale with --direct), driven from this Mac
// over ssh (lane XC). The `computers` acceptance unit (scripts/acceptance/run.ts `computersRun`) proves the same rows with
// both engines on one machine; this runs the rows a real link changes, by the same step names and checks
// (scripts/acceptance/computers-step.ts `TWO_MAC_STEPS`), with Beta's engine on the second Mac.
//
//   scripts/pinned-bun scripts/xc/two-mac-check.ts --peer <ssh host> --look
//       (a) look only: the peer's CPU, macOS version, free disk and firewall, and this Mac's firewall; then stop.
//   scripts/pinned-bun scripts/xc/two-mac-check.ts --peer <ssh host> [--build] [--peer-bin <file>] [--link-bin <file>]
//       (a) the look, (b) the helper (scripts/xc/peer.ts, compiled here for this Mac's CPU) and the link sidecar copied into
//       ~/moss-xc-test on the peer with scp, (c) Alpha's engine here (a throwaway keychain file) and Beta's there (its
//       secrets in files, no keychain), each on its own temp home, no app and no window, (d) paired, (e) the checks,
//       (f) always, also on a failure or a signal: this Mac's keychain search list put back first, Beta's engine ended by
//       the pid its helper started, ~/moss-xc-test removed by that literal path only if this run made it, and the
//       verified state printed.
//   scripts/pinned-bun scripts/xc/two-mac-check.ts --peer localhost-sim [...]
//       the dry run: the same steps through the same code with both engines on this Mac on loopback, the helper started
//       as a child instead of over ssh (from source, or the compiled one with --peer-bin), in a moss-xc-test folder in the
//       temp folder.
//
// The link's two modes (two-mac-limits.ts `LinkMode`; the report's first line says which ran):
//   --via ssh (the default): both links bind 127.0.0.1 only; their datagrams ride two loopback forwards on the one ssh
//       connection the run holds (ControlMaster; -L for Alpha dialing Beta, -R for Beta dialing Alpha, ExitOnForwardFailure),
//       with a UDP-over-TCP shim at each end (udp-over-tcp.ts). sshd is the only listener on the network: no dialog on either
//       screen, whatever the firewalls say. Not proof of the link's own listener on a real network.
//   --direct: each link binds its Mac's Tailscale address. Refused while either firewall is on or unknown; run only on
//       the controller's word.
//
// --build compiles the helper (`bun build --compile`, about a minute of CPU) and, when it is missing, the link sidecar
// (`cargo build --release` in native/link, several minutes): on AC power only.
//
// The hard limits (two-mac-limits.ts), on both Macs, in code: no installed MOSS (or the old product), ~/.moss, the old
// product's home, /Applications, launch agent or login keychain is ever named in a command or a path; ssh and scp run
// with BatchMode=yes only; no process is ever ended by name; a link binds loopback (or, with --direct, one Tailscale
// address, refused while either firewall is on); tokens travel only inside the helper's channel and every log line is
// redacted.
//
// Known limits:
//  - this Mac's keychain search list is put back with `security list-keychains -d user -s <the list read before the
//    run>`, so a change the person makes to that list while the run is going is undone with it;
//  - the saved list's file in the run's temp folder is not read again after a crash of this script: a crash between
//    making the keychain file and the cleanup leaves its search-list entry until the person removes it.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createSocket } from "node:dgram";
import { DEFAULT_LEVEL, MOSS_PROTOCOL_VERSION, programAnswerKeyStatement, programCardAnswerSigningInput } from "../../packages/protocol/src/index";
import { HARNESS_TOKEN_FILE } from "../../packages/core/src/platform/pair/run-files";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { hello, type MossClient } from "../acceptance/client";
import { BETA_NOTE, COMPUTERS_BASH_STEP, COMPUTERS_PAIR_STEP, TWO_MAC_BACK_STEP, TWO_MAC_FOLDER_STEP, TWO_MAC_FWD_LOST_STEP, TWO_MAC_LATENCY_STEP, TWO_MAC_LOST_STEP, TWO_MAC_STEPS, TWO_MAC_WORK_STEPS, WORK_BINARY_STEP, WORK_CODER_STEP, WORK_COPY_STEP, WORK_CP_FORMS_STEP, WORK_EDIT_STEP, WORK_ELSEWHERE_STEP, WORK_ENV_STEP, WORK_FIND_STEP, WORK_IMAGE_BIG_STEP, WORK_IMAGE_OVER_STEP, WORK_IMAGE_STEP, WORK_KINDS_STEP, WORK_LEVEL_STEP, WORK_NAME_STEP, WORK_OUTPUT_STEP, WORK_OUTSIDE_STEP, WORK_PIPELINE_STEP, WORK_REVERSE_STEP, WORK_ROUND_LOST_STEP, WORK_ROUND_MISSING_STEP, WORK_ROUND_MIXED_STEP, WORK_ROUND_ORDER_STEP, WORK_ROUND_PICTURES_STEP, WORK_ROUND_STEP, WORK_ROUTES_STEP, WORK_SIZE_STEP, WORK_STDIN_STEP, WORK_TEXT_STEP, WORK_TIMEOUT_STEP, WORK_TWO_STEP, WORK_WRITE_MAX_STEP, lostWrong, unnumbered, type Seen } from "../acceptance/computers-step";
import { startFakeAnthropic, toolNamed, type FakeProvider } from "../acceptance/fake-anthropic";
import { settingsWithFake } from "../acceptance/state";
import { ownTurnEvents } from "../acceptance/turn-end";
import { coreEndpoint } from "../acceptance/win";
import { LOOK_COMMAND, PEER_ROOT_NAME, forbiddenProblem, forwardSpec, insideRoot, linkBindProblem, listenAddrs, listenerProblem, lookStops, modeLine, parseKeychainList, parseLook, peerCleanupPlan, peerRootFor, pidIsOurs, redact, scpArgv, shq, sshArgv, sshControlArgv, sshMasterArgv, sshMuxArgv, StopGate, type LinkMode, type Look } from "./two-mac-limits";
import { entry, exit, type Shim } from "./udp-over-tcp";

const REPO = join(import.meta.dir, "..", "..");
const args = process.argv.slice(2);
const arg = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const peer = arg("--peer");
const lookOnly = args.includes("--look");
const sim = peer === "localhost-sim";
/** The default carries the links over the ssh connection's forwards (`--via ssh`); `--direct` is run only on the
 *  controller's word, and refused while either firewall is on. */
const mode: LinkMode = args.includes("--direct") ? "direct" : "ssh";
/** Which rows: `base` (the default: pairing, a command, a folder write, the failures, latency), `work` (real work across
 *  the two computers, after the pairing), or `all`. */
const rowsArg = arg("--rows") ?? "base";
if (!["base", "work", "all"].includes(rowsArg)) { console.error("two-mac-check: --rows takes base, work or all"); process.exit(2); }
const runBase = rowsArg !== "work";
const runWork = rowsArg !== "base";
/** `--only <text>[|<text>…]`: of the work rows, only those whose name has one of the texts (a quick dry run of a few rows). */
const onlyArg = arg("--only");
if (args.includes("--via") && arg("--via") !== "ssh") { console.error("two-mac-check: --via takes ssh (the default); --direct is the other mode"); process.exit(2); }
if (peer === undefined) { console.error("two-mac-check: --peer <ssh host> | localhost-sim"); process.exit(2); }

const secrets: string[] = [];
const say = (s: string) => console.error(`two-mac-check: ${redact(s, secrets)}`);
class Failed extends Error {}
/** A row that can't be driven here, with why. */
class Skipped extends Error {}
const fail = (s: string): never => { throw new Failed(s); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, every = 300): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) fail(`${what}: not within ${Math.round(ms / 1000)} s`);
    await sleep(every);
  }
}
const run = (argv: string[], input?: string) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8", input, timeout: 120_000 });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

// ── the peer: over ssh, or this Mac for the dry run ─────────────────────────────────────────────────────────────────
/** One remote command; in the dry run the same text runs here under /bin/sh (the same forbidden-list check). */
function onPeer(command: string): { code: number; stdout: string; stderr: string } {
  if (sim) {
    const f = forbiddenProblem(command);
    if (f !== undefined) fail(`refused: the command ${f}`);
    return run(["/bin/sh", "-c", command]);
  }
  return run(sshArgv(peer!, command));
}
function copyToPeer(local: string, remote: string, root: string): void {
  if (sim) {
    if (!insideRoot(remote, root)) fail(`refused: ${remote} isn't inside ${root}`);
    copyFileSync(local, remote);
    return;
  }
  const r = run(scpArgv(peer!, local, remote, root));
  if (r.code !== 0) fail(`scp of ${local} failed: ${r.stderr.trim().slice(0, 200)}`);
}
/** This Mac's Tailscale address (100.64.0.0/10), from ifconfig. */
function tailscaleAddress(ifconfig: string): string | undefined {
  for (const m of ifconfig.matchAll(/inet (100\.\d+\.\d+\.\d+)/g)) if (linkBindProblem(m[1]!) === undefined) return m[1];
  return undefined;
}
const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createSocket("udp4");
  s.once("error", reject);
  s.bind(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
});

// ── the helper's channel (scripts/xc/peer.ts) ───────────────────────────────────────────────────────────────────────
class Helper {
  private next = 1;
  private nextCh = 1;
  private buf = "";
  private readonly pending = new Map<number, (m: Record<string, unknown>) => void>();
  private readonly chans = new Map<number, Socket>();
  private readonly servers: Server[] = [];
  ready: Promise<{ pid: number; root: string }>;
  constructor(readonly proc: ChildProcess, private readonly sockDir: string) {
    let readyOk!: (v: { pid: number; root: string }) => void;
    this.ready = new Promise((r) => { readyOk = r; });
    proc.stdout!.on("data", (b: Buffer) => {
      this.buf += b.toString("utf8");
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        let m: Record<string, unknown>;
        try { m = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (m.ready === true) readyOk({ pid: Number(m.pid), root: String(m.root) });
        else if (typeof m.ch === "number" && typeof m.line === "string") this.chans.get(m.ch)?.write(`${m.line}\n`);
        else if (typeof m.ch === "number" && m.closed === true) { this.chans.get(m.ch)?.destroy(); this.chans.delete(m.ch); }
        else if (typeof m.id === "number") { this.pending.get(m.id)?.(m); this.pending.delete(m.id); }
      }
    });
    proc.stderr!.on("data", (b: Buffer) => { for (const l of b.toString("utf8").split("\n")) if (l.trim() !== "") say(`peer: ${l}`); });
  }
  private write(m: Record<string, unknown>): void { this.proc.stdin!.write(`${JSON.stringify(m)}\n`); }
  request(op: string, extra: Record<string, unknown> = {}, ms = 60_000): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Failed(`the peer's helper didn't answer ${op} within ${ms / 1000} s`)); }, ms);
      this.pending.set(id, (m) => { clearTimeout(t); if (m.ok === false) reject(new Failed(`${op}: ${String(m.error)}`)); else resolve(m); });
      this.write({ id, op, ...extra });
    });
  }
  /** A local socket whose every connection is carried to Beta's engine socket through the helper (so `hello` works as on a
   *  local engine); its path. */
  async proxy(): Promise<string> {
    const path = join(this.sockDir, `beta-${this.servers.length}.sock`);
    const server = createServer((local) => {
      const ch = this.nextCh++;
      let pending = "";
      let open = false;
      const early: string[] = [];
      local.on("data", (b: Buffer) => {
        pending += b.toString("utf8");
        let j: number;
        while ((j = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, j); pending = pending.slice(j + 1); if (open) this.write({ ch, line }); else early.push(line); }
      });
      local.on("close", () => { if (this.chans.delete(ch)) this.write({ ch, close: true }); });
      local.on("error", () => {});
      this.chans.set(ch, local);
      this.request("conn.open", { ch }, 15_000).then(() => { open = true; for (const line of early.splice(0)) this.write({ ch, line }); }, () => local.destroy());
    });
    await new Promise<void>((ok) => server.listen(path, ok));
    this.servers.push(server);
    return path;
  }
  close(): void { for (const s of this.servers) s.close(); for (const c of this.chans.values()) c.destroy(); }
}

// ── the run ─────────────────────────────────────────────────────────────────────────────────────────────────────────
type Status = "PASS" | "FAIL" | "BLOCKED" | "SKIP" | "FINDING";
/** Whether the peer's helper cleaned up on its own when its session ended (verified on the peer), once tried. */
let cleanedOnItsOwn: boolean | undefined;
const rows: { name: string; status: Status; detail: string }[] = [];
const record = (name: string, status: Status, detail: string) => { rows.push({ name, status, detail: redact(detail, secrets) }); say(`${status} ${name.slice(0, 60)}… ${redact(detail, secrets).slice(0, 300)}`); };

const local = mkdtempSync(join(realpathSync(tmpdir()), "xc2m-"));
const removedHere: string[] = [];
let alphaProc: ChildProcess | undefined;
let helper: Helper | undefined;
let peerRoot: string | undefined;
let helperPid: number | undefined;
let enginePid: number | undefined;
let fake: FakeProvider | undefined;
const opened: MossClient[] = [];
let keychainMade = false;
const keychain = join(local, "kc", "alpha.keychain-db");
/** This Mac's keychain search list as it was before the run made its keychain file (put back first in every cleanup). */
let savedSearchList: string[] | undefined;
/** This run's id, written in the peer root right after this run's `mkdir` made it. */
const runId = randomBytes(16).toString("hex");
/** Whether this run's own `mkdir` made the peer root: nothing on the peer is removed or signalled otherwise. */
let madeRoot = false;
/** A stop that came while the run was still starting things: nothing more is made after it (two-mac-limits.ts StopGate). */
const gate = new StopGate();
/** The default mode's forwards, this Mac's shims on them, and the ssh control connection that holds them. */
let fwd: { L: string; R: string; here: () => Promise<Shim[]> } | undefined;
let shimsHere: Shim[] = [];
let controlPath: string | undefined;
let master: ChildProcess | undefined;
const freeTcp = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const a = s.address(); const port = typeof a === "object" && a !== null ? a.port : 0; s.close(() => resolve(port)); });
});

async function main(): Promise<number> {
  // (a) the look: the peer's facts and this Mac's firewall; the run stops here when either says no.
  const peerLook = parseLook(onPeer(LOOK_COMMAND).stdout);
  if ("why" in peerLook) fail(`the look: ${peerLook.why}`);
  const hereLook = parseLook(run(["/bin/sh", "-c", LOOK_COMMAND]).stdout);
  if ("why" in hereLook) fail(`this Mac's look: ${hereLook.why}`);
  const p = peerLook as Look, h = hereLook as Look;
  say(`the peer${sim ? " (this Mac, dry run)" : ` ${peer}`}: ${p.arch}, macOS ${p.macos}, ${p.freeGiB} GiB free, firewall ${p.firewall}; this Mac: ${h.arch}, firewall ${h.firewall}`);
  say(modeLine(mode, sim));
  // The default mode, and the dry run, bind loopback only, which no firewall asks about: the state is printed and the
  // run goes on. `--direct` stops on either firewall (lookStops).
  const stops = lookStops(p, h, mode).filter((s) => !(sim && /firewall/.test(s)));
  if (lookOnly) return stops.length === 0 ? 0 : (say(`the run would stop: ${stops.join("; ")}`), 1);
  if (stops.length > 0) fail(`stopping before anything starts: ${stops.join("; ")}`);

  // The build (--build, on AC power only) or the given binaries.
  const linkBin = arg("--link-bin") ?? join(REPO, "native", "link", "target", "release", "moss-link");
  let peerBin = arg("--peer-bin");
  if (args.includes("--build")) {
    if (!existsSync(linkBin)) {
      say("building the link sidecar (cargo build --release in native/link)");
      const r = spawnSync("cargo", ["build", "--release"], { cwd: join(REPO, "native", "link"), stdio: "inherit" });
      if (r.status !== 0) fail("the link sidecar's build failed");
    }
    peerBin = join(local, "moss-xc-peer");
    say("compiling the peer helper for this Mac's CPU (bun build --compile scripts/xc/peer.ts)");
    const r = spawnSync(process.execPath, ["build", "--compile", "--no-macros", join(import.meta.dir, "peer.ts"), "--outfile", peerBin], { cwd: REPO, stdio: "inherit" });
    if (r.status !== 0) fail("the peer helper's compile failed");
  }
  if (!existsSync(linkBin)) fail(`no link sidecar at ${linkBin}: build it with --build (AC power) or pass --link-bin`);
  if (!sim && (peerBin === undefined || !existsSync(peerBin))) fail("no compiled peer helper: --build (AC power) or --peer-bin <file>");

  // (b) the copy: ~/moss-xc-test on the peer (a moss-xc-test folder in the temp folder for the dry run).
  const rootOf = sim ? { root: join(mkdtempSync(join(realpathSync(tmpdir()), "xc2m-peer-")), PEER_ROOT_NAME) } : peerRootFor(p.home);
  if ("why" in rootOf) fail(rootOf.why);
  peerRoot = (rootOf as { root: string }).root;
  // The root is this run's only once its own `mkdir` made it (never one already there: another run's, or a folder of
  // the person's own); then this run's id goes in it, which the helper and every remove check before acting.
  if (gate.beforeMaking("the peer root's mkdir", () => onPeer(`mkdir -m 700 ${shq(peerRoot!)}`)).code !== 0) fail(`couldn't make ${peerRoot} on the peer (one is there already: another run's, or not ours; it is left as it is)`);
  madeRoot = true;
  if (onPeer(`echo ${runId} > ${shq(`${peerRoot}/run-id`)}`).code !== 0) fail(`couldn't write this run's id in ${peerRoot}`);
  copyToPeer(linkBin, `${peerRoot}/moss-link`, peerRoot);
  if (peerBin !== undefined) copyToPeer(peerBin, `${peerRoot}/moss-xc-peer`, peerRoot);
  onPeer(`chmod 700 ${shq(`${peerRoot}/moss-link`)}${peerBin !== undefined ? ` ${shq(`${peerRoot}/moss-xc-peer`)}` : ""}`);
  say(`copied the link sidecar${peerBin !== undefined ? " and the helper" : ""} into ${peerRoot}`);

  // (c) the engines. The addresses: loopback by default (and in the dry run), each Mac's Tailscale address with --direct.
  const direct = mode === "direct" && !sim;
  const hereAddr = direct ? tailscaleAddress(run(["/sbin/ifconfig"]).stdout) : "127.0.0.1";
  const peerAddr = direct ? tailscaleAddress(onPeer("/sbin/ifconfig").stdout) : "127.0.0.1";
  if (hereAddr === undefined || peerAddr === undefined) fail(`no Tailscale address on ${hereAddr === undefined ? "this Mac" : "the peer"}`);
  const alphaPort = await freePort();
  // Beta's link port is free HERE too: in the default mode this Mac's entry shim stands at it for Alpha to dial.
  const betaPort = direct ? 40_000 + (randomBytes(2).readUInt16BE(0) % 9_000) : await freePort();
  // The default mode's forwards (real run only: in the dry run both engines are on this Mac and dial each other).
  //   Alpha dials Beta: here 127.0.0.1:<betaPort> (entry) → TCP L1 → ssh -L → peer TCP P1 (exit) → Beta's link.
  //   Beta dials Alpha: peer 127.0.0.1:<alphaPort> (entry) → TCP P2 → ssh -R → here TCP L2 (exit) → Alpha's link.
  // Each link's own address means the same engine on both Macs, so each learns the other's as the loopback forward.
  const forwarded = mode === "ssh" && !sim;
  let helperArgv: string[];
  const helperBase = ["helper", "--root", peerRoot, "--run-id", runId, "--name", "Beta", "--bind", peerAddr!, "--port", String(betaPort), ...(sim ? ["--sim"] : [])];
  if (forwarded) {
    const L1 = await freeTcp(), L2 = await freeTcp();
    const P1 = 40_000 + (randomBytes(2).readUInt16BE(0) % 4_500), P2 = 44_500 + (randomBytes(2).readUInt16BE(0) % 4_500);
    fwd = { L: forwardSpec(L1, P1), R: forwardSpec(P2, L2), here: async () => [await entry(betaPort, L1), await exit(L2, alphaPort)] };
    shimsHere = await fwd.here();
    controlPath = join(local, "cm");
    master = spawn(sshMasterArgv(peer!, controlPath)[0]!, sshMasterArgv(peer!, controlPath).slice(1), { stdio: "ignore" });
    await until("the ssh control connection", 30_000, () => (run(sshControlArgv(peer!, controlPath!, "check")).code === 0 ? true : undefined), 500);
    const added = run(sshControlArgv(peer!, controlPath, "forward", fwd));
    if (added.code !== 0) fail(`ssh couldn't make the forwards (a port in use; run again): ${added.stderr.trim().slice(0, 200)}`);
    // The -R forward's listener on the peer must be loopback only: a peer sshd with `GatewayPorts yes` would put it on
    // every interface. Read from netstat (no privilege needed); anything else, the forwards go and the run stops.
    const listening = listenerProblem(listenAddrs(onPeer("netstat -an -p tcp").stdout, P2));
    if (listening !== undefined) {
      run(sshControlArgv(peer!, controlPath, "cancel", fwd));
      fail(`the -R forward's listener on the peer, port ${P2}: ${listening}; the forwards were cancelled`);
    }
    helperArgv = sshMuxArgv(peer!, controlPath, [`${peerRoot}/moss-xc-peer`, ...helperBase, "--fwd-exit", `${P1}:${betaPort}`, "--fwd-entry", `${alphaPort}:${P2}`].map(shq).join(" "));
    say(`forwards on the one ssh connection: -L ${fwd.L}, -R ${fwd.R} (loopback ends on both Macs)`);
  } else {
    helperArgv = sim
      ? (peerBin !== undefined ? [`${peerRoot}/moss-xc-peer`, ...helperBase] : [process.execPath, join(import.meta.dir, "peer.ts"), ...helperBase])
      : sshArgv(peer!, [`${peerRoot}/moss-xc-peer`, ...helperBase].map(shq).join(" "));
  }
  const proc = gate.beforeMaking("the peer's helper", () => spawn(helperArgv[0]!, helperArgv.slice(1), { stdio: ["pipe", "pipe", "pipe"] }));
  helper = new Helper(proc, local);
  const ready = await Promise.race([helper.ready, sleep(30_000).then(() => fail("the peer's helper never said it was ready"))]);
  helperPid = ready.pid;
  enginePid = Number((await helper.request("engine.start")).pid);
  say(`Beta's engine started by the helper (helper pid ${helperPid}, engine pid ${enginePid})`);

  // Alpha: this Mac's engine, from source, on its own temp home, the throwaway keychain file and the fake model provider.
  const alphaUser = join(local, "alpha-user");
  const alphaHome = join(alphaUser, "moss-home");
  for (const d of [alphaHome, join(local, "tmp"), join(local, "kc")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  // This Mac's throwaway keychain FILE, made as the acceptance run makes it. `security create-keychain` puts it on the
  // user's keychain SEARCH LIST too, so that list is read first, kept in memory and in a file here, and put back exactly
  // as the FIRST step of every cleanup, then checked. The login keychain itself is never read, added to or deleted from.
  savedSearchList = parseKeychainList(run(["/usr/bin/security", "list-keychains", "-d", "user"]).stdout);
  if (savedSearchList.length === 0) fail("couldn't read this Mac's keychain search list, so it couldn't be put back: no keychain is made");
  writeFileSync(join(local, "kc", "saved-search-list.txt"), `${savedSearchList.join("\n")}\n`, { mode: 0o600 });
  const made = spawnSync("/usr/bin/security", ["create-keychain", "-p", "moss-throwaway-test-keychain", keychain], { encoding: "utf8" });
  if (made.status !== 0) fail("couldn't make the throwaway keychain file");
  keychainMade = true;
  // It never locks while the run is alive (no timeout, no lock on sleep): a locked keychain would ask for its password.
  spawnSync("/usr/bin/security", ["set-keychain-settings", keychain], { stdio: "ignore" });
  const dummyKey = `sk-ant-xc-dummy-${randomBytes(12).toString("hex")}`;
  secrets.push(dummyKey);
  fake = startFakeAnthropic({ key: dummyKey, writePath: join(alphaUser, "unused.txt"), writeContent: "unused" });
  writeFileSync(join(alphaHome, "settings.json"), settingsWithFake(undefined, fake.url), { mode: 0o600 });
  say("building the bundled plugins into Alpha's home");
  const built = spawnSync(process.execPath, ["-e", `
    const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
    await buildDevBundledPlugins({ sources: ${JSON.stringify(join(REPO, "plugins"))}, ids: ["moss"], mossHome: ${JSON.stringify(alphaHome)} });
  `], { cwd: REPO, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: alphaUser, MOSS_HOME: alphaHome, TMPDIR: join(local, "tmp") }, timeout: 600_000 });
  if (built.status !== 0) fail(`the bundled plugins' build failed: ${(built.stderr ?? "").trim().split("\n").pop()?.slice(0, 200)}`);
  const alphaLog = join(local, "alpha.log");
  const fd = Bun.file(alphaLog).writer();
  gate.beforeMaking("Alpha's engine", () => undefined);
  alphaProc = spawn(process.execPath, [join(REPO, "scripts", "acceptance", "daemon.ts")], {
    cwd: REPO, stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8", HOME: alphaUser, TMPDIR: join(local, "tmp"),
      MOSS_HOME: alphaHome, MOSS_ACCEPTANCE_USER_HOME: alphaUser, MOSS_ACCEPTANCE_RUN_PID: String(process.pid),
      MOSS_KEYCHAIN_SERVICE: `com.waifucave.moss.core.test.xc-${randomBytes(4).toString("hex")}`, MOSS_TEST_KEYCHAIN: keychain,
      MOSS_ACCEPTANCE_COMPUTER_NAME: "Alpha", MOSS_ACCEPTANCE_LINK_BIN: linkBin, MOSS_ACCEPTANCE_LINK_HOST: hereAddr!, MOSS_ACCEPTANCE_LINK_PORT: String(alphaPort),
      ...USAGE_INERT_ENV,
    },
  });
  alphaProc.stdout?.on("data", (b: Buffer) => { fd.write(b); fd.flush(); });
  alphaProc.stderr?.on("data", (b: Buffer) => { fd.write(b); fd.flush(); });
  const tokenHere = (f: string) => { const t = readFileSync(join(alphaHome, "run", f), "utf8").trim(); secrets.push(t); return t; };
  await until("Alpha's socket and tokens", 120_000, () => (existsSync(join(alphaHome, "run", "app.token")) && existsSync(join(alphaHome, "run", HARNESS_TOKEN_FILE)) ? true : undefined));
  const tokenThere = async (f: string) => { const t = String((await helper!.request("fs.read", { rel: `moss-home/run/${f}` })).text ?? ""); if (t.trim() === "") fail(`Beta's ${f} isn't there`); secrets.push(t.trim()); return t.trim(); };
  await until("Beta's tokens", 120_000, async () => ((await helper!.request("fs.exists", { rel: `moss-home/run/${HARNESS_TOKEN_FILE}` })).exists === true ? true : undefined));
  const betaPath = await helper.request("engine.alive").then(() => helper!.proxy());
  const connect = async (path: string, role: "app" | "cli", token: string, extra: Record<string, unknown> = {}) => {
    const c = (await until(`a ${role} connection`, 60_000, async () => (await hello(path, role, token, "moss-xc-two-mac", MOSS_PROTOCOL_VERSION, extra).catch(() => undefined)))).client;
    opened.push(c);
    return c;
  };
  const c = await connect(coreEndpoint(alphaHome), "app", tokenHere("app.token"));
  let betaApp = await connect(betaPath, "app", await tokenThere("app.token"));

  // The model on Alpha: the fake's dummy key, Alpha's bot on it.
  const plugin = "moss/model-anthropic";
  const auth = await until("plugin.auth.list served", 120_000, async () => c.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined), 500);
  const keyEntry = auth.auth.find((a) => a.method === "api-key") ?? fail(`${plugin} has no api-key entry`);
  await c.request("plugin.auth.signIn", { id: plugin, index: keyEntry.index, key: dummyKey });
  await until("Alpha's bot record", 60_000, async () => (await c.request("bot.edit", { id: "alpha", patch: { model: "anthropic/claude-sonnet-5-5" } }).catch(() => undefined)) !== undefined ? true : undefined, 500);
  const bot = await until("the bot on the keyed model", 60_000, async () => {
    const b = (await c.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === "alpha");
    return b?.model?.startsWith("anthropic/") === true ? b.mainSession : undefined;
  }, 500);

  // (d) pairing, as the computers unit pairs (Alpha's QR, Beta's join, each engine's add card with the four words).
  const terminal = async (path: string, token: string) => {
    const t = await connect(path, "cli", token);
    const words: string[][] = [];
    t.onNotification((_m, params) => {
      const pr = (params ?? {}) as Record<string, unknown>;
      const ev = (pr["event"] ?? pr) as Record<string, unknown>;
      if (ev["type"] === "pairing_changed" && ev["step"] === "words" && Array.isArray(ev["words"])) words.push(ev["words"] as string[]);
    });
    await t.request("events.subscribe", { areas: ["devices"] });
    return { t, words };
  };
  const ta = await terminal(coreEndpoint(alphaHome), tokenHere(HARNESS_TOKEN_FILE));
  let tb = await terminal(betaPath, await tokenThere(HARNESS_TOKEN_FILE));
  type Card = { id: string; change?: string; hash: string; kind: string; computer?: string | null; binds?: { computer?: string }; options: { id: string; kind: string; remember?: string }[] };
  const cards = async (cl: MossClient) => (await cl.request<{ cards: Card[] }>("card.list")).cards;
  const approve = async (cl: MossClient, card: Card) => {
    const option = card.options.find((x) => x.kind === "approve") ?? fail(`card ${card.kind} has no approve option`);
    await cl.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] }).catch(() => undefined);
    const frame = await cl.request<{ channel: string }>("card.frame", { id: card.id });
    const r = await cl.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: option.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
    if (!r.accepted) fail(`card.answer refused: ${r.reason ?? "no reason"}`);
  };
  const online = (bound = 60_000) => until("Beta online on Alpha", bound, async () => {
    const got = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).catch(() => undefined);
    return got !== undefined && (got.computer.online === true || got.computer.state === "online") ? true : undefined;
  });
  const bothAt = async (level: string) => {
    await ta.t.request("computer.setLevel", { name: "Alpha", level });
    await tb.t.request("computer.setLevel", { name: "Beta", level });
    await until(`both at ${level} on Alpha`, 60_000, async () => {
      const at = async (n: string) => (await c.request<{ computer: { level?: string } }>("computer.get", { name: n }).catch(() => undefined))?.computer.level;
      return (await at("Alpha")) === level && (await at("Beta")) === level ? true : undefined;
    });
  };
  // MOSS on Alpha (the app role, surface moss) with its own answer key, registered BEFORE the pairing as the computers unit
  // registers it (the app registers on every connection), so Beta learns it over the link: a card naming Beta, raised
  // on Alpha, is answered with it, and Beta checks the signature.
  const mossHello = await hello(coreEndpoint(alphaHome), "app", tokenHere("app.token"), "MOSS two-mac", MOSS_PROTOCOL_VERSION, { surface: "moss" });
  const mossApp = mossHello.client;
  opened.push(mossApp);
  const alphaDevice = String(mossHello.result["device"] ?? "") || fail("MOSS's hello on Alpha named no device");
  const mossKey: KeyObject = generateKeyPairSync("ed25519").privateKey;
  const mossPub = Buffer.from(String(createPublicKey(mossKey).export({ format: "jwk" }).x), "base64url").toString("base64");
  const regSig = sign(null, Buffer.from(programAnswerKeyStatement({ device: alphaDevice, program: "moss", publicKey: mossPub, held: "none", alg: "ed25519" })), mossKey).toString("base64");
  await mossApp.request("device.programKey.set", { publicKey: mossPub, held: "none", alg: "ed25519", signature: regSig });
  try {
    const t0 = Date.now();
    const begun = await c.request<{ qr: string }>("device.pair.begin", {});
    const joined = await betaApp.request<{ words: string[] }>("device.pair.join", { code: begun.qr });
    const wa = await until("Alpha's terminal hearing the four words", 60_000, () => ta.words[0]);
    const wb = await until("Beta's terminal hearing the four words", 60_000, () => tb.words[0]);
    if (wa.join(" ") !== wb.join(" ")) fail("the two terminals heard different words");
    if (joined.words.join(" ") !== wa.join(" ") || (await cards(betaApp)).some((k) => k.change === "device-add")) fail("Beta must show matching words without an add card");
    {
      const cl = c;
      const card = await until("Alpha's add card", 60_000, async () => (await cards(cl)).find((k) => JSON.stringify(k).includes(wa.join(" "))));
      await approve(cl, card);
    }
    await bothAt("automatic");
    await online();
    record(COMPUTERS_PAIR_STEP, "PASS", `paired ${sim ? "on loopback" : forwarded ? "over the ssh forwards (both links on 127.0.0.1)" : "over Tailscale"} (${hereAddr} and ${peerAddr}) in ${((Date.now() - t0) / 1000).toFixed(1)} s; Beta online on Alpha`);
  } catch (e) {
    record(COMPUTERS_PAIR_STEP, "FAIL", (e as Error).message);
    throw e;
  }

  // (e) the checks: a bot on Alpha, on Beta, in real turns on the fake provider.
  type Ev = { type?: unknown; seq?: unknown; ts?: unknown; callId?: unknown; name?: unknown; output?: unknown; isError?: unknown };
  const turn = async (text: string, bound: number, answer?: (card: Card) => Promise<void>, session: string = bot): Promise<Ev[]> => {
    const known = new Set((await cards(c).catch(() => [])).map((k) => k.id));
    const sent = await c.request<{ seq: number }>("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
    return until(`the turn after "${text.slice(0, 40)}"`, bound, async () => {
      for (const card of await cards(c).catch(() => [] as Card[])) {
        if (known.has(card.id)) continue;
        known.add(card.id);
        await (answer ?? ((k: Card) => approve(c, k)))(card);
      }
      const all = (await c.request<{ events: Ev[] }>("session.history", { id: session, limit: 500 })).events;
      return ownTurnEvents(all, sent.seq, text);
    }, 300);
  };
  const callOn = async (tool: string, input: Record<string, unknown>, bound = 150_000, answer?: (card: Card) => Promise<void>): Promise<Seen | undefined> => {
    const asked = fake!.requests.length;
    await turn(`ACCEPTANCE-CALL ${tool} ${JSON.stringify(input)}`, bound, answer);
    return fake!.requests.slice(asked).map((r) => r.toolResult).find((r): r is Seen => r !== undefined);
  };
  const step = async (name: string, body: () => Promise<string>) => {
    // `--rows work` alone: the base rows (but the pairing) aren't run.
    if (!runBase && (TWO_MAC_STEPS as readonly string[]).includes(name)) return;
    if (onlyArg !== undefined && (TWO_MAC_WORK_STEPS as readonly string[]).includes(name) && !onlyArg.split("|").some((o) => name.includes(o))) return;
    try {
      const detail = await body();
      // A row that met a limit of the product says so first (`FINDING: …`): a result, never softened into a pass.
      if (detail.startsWith("FINDING: ")) record(name, "FINDING", detail.slice("FINDING: ".length));
      else record(name, "PASS", detail);
    } catch (e) { record(name, e instanceof Skipped ? "SKIP" : e instanceof Failed ? "FAIL" : "BLOCKED", (e as Error).message); }
  };
  await helper.request("fs.write", { rel: "project/notes.md", text: `${BETA_NOTE}\n` });
  const betaReal = String((await helper.request("fs.realpath", { rel: "project" })).path);

  await step(COMPUTERS_BASH_STEP, async () => {
    const r = await callOn("Bash", { command: "cd home/Beta/project && pwd && cat notes.md", description: "where am I" });
    if (r === undefined || r.isError || !r.text.includes(betaReal) || !r.text.includes(BETA_NOTE)) fail(`the output doesn't show Beta's folder and file (${r?.text.slice(0, 400) ?? "no result"})`);
    return `ran in ${betaReal} on Beta; its pwd and its file in the output`;
  });

  const namesBeta = (k: Card) => k.computer === "Beta" || k.binds?.computer === "Beta";
  const pressAsMoss = async (card: Card, kind: "approve" | "deny") => {
    const option = card.options.find((x) => x.kind === kind && x.remember === undefined) ?? fail(`card ${card.kind} has no ${kind} option`);
    const at = Date.now();
    const signature = sign(null, Buffer.from(programCardAnswerSigningInput({ program: "moss", id: card.id, hash: card.hash, option: option.id, at })), mossKey).toString("base64");
    const r = await mossApp.request<{ accepted: boolean; reason?: string }>("card.answer", { id: card.id, hash: card.hash, option: option.id, proof: { via: "device", device: alphaDevice, at, signature, program: "moss" } });
    if (!r.accepted) fail(`card.answer refused MOSS's signed ${kind}: ${r.reason ?? "no reason"}`);
  };

  await step(TWO_MAC_FOLDER_STEP, async () => {
    await bothAt(DEFAULT_LEVEL);
    await mossApp.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: "alpha" } }] });
    const shown: Card[] = [];
    const r = await callOn("Bash", { command: "cd home/Beta/project && echo from-alpha > bash-write.txt && echo wrote", description: "write a file" }, 150_000,
      async (card) => { shown.push(card); await pressAsMoss(card, namesBeta(card) ? "approve" : "deny"); });
    const landed = (await helper!.request("fs.exists", { rel: "project/bash-write.txt" })).exists === true;
    if (shown.filter(namesBeta).length !== 1) fail(`not one card naming Beta on Alpha (${shown.length} card(s))`);
    if (!landed) fail(`the file isn't on Beta's disk after the yes (${r?.text.slice(-300) ?? "no result"})`);
    return `one card naming Beta (${DEFAULT_LEVEL}) raised on Alpha, its yes signed with MOSS's key and checked by Beta; the command wrote Beta's folder`;
  });

  await step(TWO_MAC_LOST_STEP, async () => {
    await bothAt("automatic");
    const asked = fake!.requests.length;
    const going = turn(`ACCEPTANCE-CALL Bash ${JSON.stringify({ command: "cd home/Beta/project && sleep 40 && echo late", description: "a long command" })}`, 120_000).catch((e: Error) => e);
    await sleep(5_000);
    await helper!.request("engine.stop", { hard: true });
    const killedAt = Date.now();
    const done = await going;
    if (done instanceof Error) fail(`the turn never ended after Beta's engine ended (${done.message})`);
    const seen = fake!.requests.slice(asked).map((x) => x.toolResult).find((x): x is Seen => x !== undefined);
    const took = Date.now() - killedAt;
    const wrong = lostWrong(seen, took);
    if (wrong !== undefined) fail(wrong);
    return `the bot was given an error ${took} ms after Beta's engine ended: "${seen!.text.slice(0, 160)}"`;
  });

  await step(TWO_MAC_BACK_STEP, async () => {
    enginePid = Number((await helper!.request("engine.start")).pid);
    const t0 = Date.now();
    await online(90_000);
    const back = Date.now() - t0;
    betaApp = await connect(betaPath, "app", await tokenThere("app.token"));
    tb = await terminal(betaPath, await tokenThere(HARNESS_TOKEN_FILE));
    const r = await callOn("Read", { file_path: "home/Beta/project/notes.md" });
    if (r === undefined || r.isError || !r.text.includes(BETA_NOTE)) fail(`the next call didn't work (${r?.text.slice(0, 200) ?? "no result"})`);
    return `Beta online on Alpha ${(back / 1000).toFixed(1)} s after its engine started again (pid ${enginePid}); a read on Beta was given its note`;
  });

  // The forward itself dropped mid-command (the default mode, a real run): the ssh connection's forwards cancelled and
  // every channel through them cut (this Mac's shims closed), then both made again.
  if (!forwarded && runBase) record(TWO_MAC_FWD_LOST_STEP, "SKIP", sim ? "the dry run's engines dial each other directly: no forward is in their path (the shims and a dropped relay are proven by udp-over-tcp.test.ts)" : "--direct has no forward");
  else await step(TWO_MAC_FWD_LOST_STEP, async () => {
    await bothAt("automatic");
    const asked = fake!.requests.length;
    const going = turn(`ACCEPTANCE-CALL Bash ${JSON.stringify({ command: "cd home/Beta/project && sleep 40 && echo late", description: "a long command" })}`, 120_000).catch((e: Error) => e);
    await sleep(5_000);
    const cancelled = run(sshControlArgv(peer!, controlPath!, "cancel", fwd!));
    for (const s of shimsHere.splice(0)) s.close();
    const droppedAt = Date.now();
    const done = await going;
    if (done instanceof Error) fail(`the turn never ended after the forward dropped (${done.message})`);
    const seen = fake!.requests.slice(asked).map((x) => x.toolResult).find((x): x is Seen => x !== undefined);
    const took = Date.now() - droppedAt;
    const wrong = lostWrong(seen, took);
    // Back: the shims and the forwards made again, Beta online, the next call works.
    shimsHere = await fwd!.here();
    const again = run(sshControlArgv(peer!, controlPath!, "forward", fwd!));
    if (again.code !== 0) fail(`the forwards couldn't be made again: ${again.stderr.trim().slice(0, 200)}`);
    const t0 = Date.now();
    await online(90_000);
    const r = await callOn("Read", { file_path: "home/Beta/project/notes.md" });
    if (wrong !== undefined) fail(`${wrong}${cancelled.code !== 0 ? ` (the cancel itself said: ${cancelled.stderr.trim().slice(0, 120)})` : ""}`);
    if (r === undefined || r.isError || !r.text.includes(BETA_NOTE)) fail(`after the forward came back the next call didn't work (${r?.text.slice(0, 200) ?? "no result"})`);
    return `the bot was given an error ${took} ms after the forward dropped ("${seen!.text.slice(0, 120)}"); Beta online again ${((Date.now() - t0) / 1000).toFixed(1)} s after the forward came back, and a read on Beta worked`;
  });

  await step(TWO_MAC_LATENCY_STEP, async () => {
    mkdirSync(join(alphaUser, "project"), { recursive: true });
    writeFileSync(join(alphaUser, "project", "notes.md"), "on Alpha\n");
    const timed = async (path: string) => { const t = performance.now(); await callOn("Read", { file_path: path }); return performance.now() - t; };
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const here: number[] = [], there: number[] = [];
    for (let i = 0; i < 3; i++) { here.push(await timed("home/Alpha/project/notes.md")); there.push(await timed("home/Beta/project/notes.md")); }
    // A streamed command on Beta: its whole time, and when its first line reached Alpha's session (if the session shows
    // a command's output as it comes).
    const t0 = performance.now();
    let firstAt: number | undefined;
    const watch = setInterval(() => {
      void c.request<{ events: unknown[] }>("session.history", { id: bot, limit: 50 }).then((h) => { if (firstAt === undefined && JSON.stringify(h.events).includes("tick1")) firstAt = performance.now() - t0; }, () => {});
    }, 200);
    const r = await callOn("Bash", { command: "cd home/Beta/project && for i in 1 2 3 4 5; do echo tick$i; sleep 1; done", description: "five ticks" }).finally(() => clearInterval(watch));
    const total = performance.now() - t0;
    if (r === undefined || !r.text.includes("tick5")) fail(`the streamed command's output is incomplete (${r?.text.slice(0, 200) ?? "no result"})`);
    const ms = (x: number) => `${Math.round(x)} ms`;
    return `a read: median ${ms(med(there))} on Beta against ${ms(med(here))} on Alpha (each a whole turn on the fake model; Beta's extra ${ms(med(there) - med(here))}); five 1 s ticks on Beta: ${ms(total)} in all, the first tick seen on Alpha ${firstAt === undefined ? "only with the result (no live output in the session)" : `after ${ms(firstAt)}`}`;
  });
  if (runWork) await workRows();
  void tb;
  const expected = (runBase ? TWO_MAC_STEPS.length : 1) + (runWork ? TWO_MAC_WORK_STEPS.length : 0);
  return rows.every((r) => r.status === "PASS" || r.status === "SKIP" || r.status === "FINDING") && (rows.length === expected || onlyArg !== undefined) ? 0 : 1;

  // ── the work rows (`--rows work`): real work across the two computers, through the bot's own tools ──────────────
  async function workRows(): Promise<void> {
    await bothAt(DEFAULT_LEVEL);
    await mossApp.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: "alpha" } }] });
    const cardLog: string[] = [];
    /** Every card of these rows answered yes, as MOSS signs it (the holder's cards for Beta), or as the app's frame does. */
    const yes = async (card: Card) => {
      const c0 = Date.now();
      try { await pressAsMoss(card, "approve"); cardLog.push(`${card.kind} as MOSS (${Date.now() - c0} ms)`); } catch (e) {
        cardLog.push(`${card.kind} as the app's frame`);
        say(`a ${card.kind} card${namesBeta(card) ? " naming Beta" : ""} wasn't taken as MOSS's yes (${(e as Error).message.slice(0, 200)}); options ${card.options.map((o) => `${o.kind}${o.remember ? `/${o.remember}` : ""}`).join(",")}; answered once as the app's frame`);
        // Once, never an "always" answer that later calls would reuse.
        const option = card.options.find((x) => x.kind === "approve" && x.remember === undefined);
        if (option === undefined) return;
        // Two turns at once each see the other's card too; a card the other one answered first is left alone.
        try {
          const frame = await c.request<{ channel: string }>("card.frame", { id: card.id });
          await c.request("card.answer", { id: card.id, hash: card.hash, option: option.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
        } catch (e2) { say(`the card was gone before the app's answer (${(e2 as Error).message.slice(0, 120)})`); }
      }
    };
    const no = async (card: Card) => { try { await pressAsMoss(card, "deny"); } catch { /* a card with no deny: left to expire */ } };
    type Out = { tool: string; input: Record<string, unknown>; text: string; isError: boolean; length: number; tail: string; callTs: number; resTs: number; images: { mediaType: string; bytes: number; sha256: string }[]; after: string };
    /** One model round of these calls (`ACCEPTANCE-CALLS`), each result on its own call, with its times from the session. */
    const roundOn = async (calls: { tool: string; input: Record<string, unknown> }[], bound = 240_000, answer = yes, session = bot, showing = "alpha") => {
      // MOSS's window in front, said again before each round: a card waits with no window when MOSS's presence is stale,
      // and only a card in MOSS's window takes MOSS's signed press. The window shows the bot whose turn this is.
      await mossApp.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: showing } }] });
      const asked = fake!.requests.length;
      const t0 = Date.now();
      // Kept fresh while the turn runs: a long turn (a 15 MiB call) outlives one report.
      const fresh = setInterval(() => { void mossApp.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: showing } }] }).catch(() => {}); }, 2_000);
      const events = await turn(`ACCEPTANCE-CALLS ${JSON.stringify(calls)}`, bound, answer, session).finally(() => clearInterval(fresh));
      const wall = Date.now() - t0;
      const results = fake!.requests.slice(asked).flatMap((r) => r.toolResults ?? []);
      const callEvs = events.filter((e) => e.type === "tool_call"), resEvs = events.filter((e) => e.type === "tool_result");
      const out: Out[] = calls.map((call, k) => {
        const r = results.find((x) => x.id.endsWith(`_${k}`));
        const callEv = callEvs.find((e) => String(e.callId).endsWith(`_${k}`)) ?? callEvs[k];
        const resEv = resEvs.find((e) => e.callId !== undefined && e.callId === callEv?.callId) ?? resEvs.find((e) => String(e.callId).endsWith(`_${k}`));
        const full = typeof resEv?.output === "string" ? resEv.output : undefined;
        const toolsSeen = fake!.requests.slice(asked).at(0)?.tools ?? [];
        const absent = callEv === undefined && r === undefined && !toolsSeen.some((t) => toolNamed(t, call.tool)) ? `(no call made: the bot's tools have no ${call.tool}; it has ${toolsSeen.join(",")})` : undefined;
        // No result at all: what the fake model was asked and answered in the turn, and the turn's own events, said.
        const none = full === undefined && r === undefined && absent === undefined
          ? `(no result: the fake model answered ${fake!.requests.slice(asked).map((q) => `${q.answered}${q.toolUse === undefined ? "" : ` ${q.toolUse}`}${q.refused === undefined ? "" : ` (refused: ${q.refused.slice(0, 160)})`}${q.torn === undefined ? "" : ` (torn: ${q.torn})`}`).join("; ") || "nothing"}; the turn's events ${[...new Set(events.map((e) => String(e.type)))].join(",")}${events.filter((e) => /fail|error/i.test(String(e.type))).map((e) => ` ${JSON.stringify(e).slice(0, 240)}`).join("")})`
          : undefined;
        return {
          ...call, text: full ?? r?.text ?? absent ?? none ?? "", isError: resEv?.isError === true || r?.isError === true || none !== undefined,
          length: full?.length ?? r?.length ?? 0, tail: full === undefined ? (r?.tail ?? "") : full.slice(-400),
          callTs: Number(callEv?.ts ?? NaN), resTs: Number(resEv?.ts ?? NaN), images: r?.images ?? [],
          // What else the model was given with the result: the result as it saw it, and any context beside it.
          after: [r?.text ?? "", ...fake!.requests.slice(asked).map((q) => q.afterResults ?? "")].filter((x) => x !== "").join("\n"),
        };
      });
      return { wall, out };
    };
    const one = async (tool: string, input: Record<string, unknown>, bound?: number, answer = yes) => (await roundOn([{ tool, input }], bound, answer)).out[0]!;
    const bash = (computer: "Alpha" | "Beta", command: string, more: Record<string, unknown> = {}, answer = yes) =>
      one("Bash", { command: `cd home/${computer}/work && ${command}`, description: "two-Mac work", ...more }, 240_000, answer);
    const sha = async (computer: "Alpha" | "Beta", name: string) => {
      const r = await bash(computer, `shasum -a 256 '${name}'`);
      return /\b([0-9a-f]{64})\b/.exec(r.text)?.[1] ?? `none (${r.text.slice(0, 120)})`;
    };
    const short = (s: string, n = 160) => s.replace(/\s+/g, " ").slice(0, n);
    mkdirSync(join(alphaUser, "work"), { recursive: true });
    await helper!.request("fs.mkdir", { rel: "work" });

    await step(WORK_TEXT_STEP, async () => {
      const lines = Array.from({ length: 50 }, (_, i) => `line ${i + 1}: café naïve ✓ — tab\there`).join("\n") + "\n";
      writeFileSync(join(alphaUser, "work", "a2b.txt"), lines);
      const read = await one("Read", { file_path: "home/Alpha/work/a2b.txt" });
      await one("Write", { file_path: "home/Beta/work/a2b.txt", content: unnumbered(read.text) });
      const a = await sha("Alpha", "a2b.txt"), b = await sha("Beta", "a2b.txt");
      await helper!.request("fs.write", { rel: "work/b2a.txt", text: lines.replace(/line/g, "LINE") });
      const readB = await one("Read", { file_path: "home/Beta/work/b2a.txt" });
      await one("Write", { file_path: "home/Alpha/work/b2a.txt", content: unnumbered(readB.text) });
      const a2 = await sha("Alpha", "b2a.txt"), b2 = await sha("Beta", "b2a.txt");
      const onBeta = String((await helper!.request("fs.read", { rel: "work/a2b.txt" })).text ?? "");
      const at = [...lines].findIndex((ch, i) => onBeta[i] !== ch);
      const diff = at < 0 ? (onBeta.length === lines.length ? "" : `; Beta's copy is ${onBeta.length} characters, Alpha's ${lines.length}`) : `; first difference at character ${at}: Alpha "${JSON.stringify(lines.slice(Math.max(0, at - 10), at + 20))}", Beta "${JSON.stringify(onBeta.slice(Math.max(0, at - 10), at + 20))}"`;
      const detail = `Alpha→Beta sha ${a.slice(0, 12)} / ${b.slice(0, 12)}; Beta→Alpha sha ${b2.slice(0, 12)} / ${a2.slice(0, 12)} (Read returns numbered lines; the bot's copy strips them)${diff}`;
      if (a !== b || a2 !== b2) return `FINDING: not byte for byte through Read then Write: ${detail}`;
      return `byte for byte both ways: ${detail}`;
    });

    await step(WORK_BINARY_STEP, async () => {
      const bytes = randomBytes(300 * 1024);
      writeFileSync(join(alphaUser, "work", "bin.dat"), bytes);
      // A binary file on Beta, read from Alpha: the holder refuses it before decoding and names the way that copies it.
      await bash("Beta", "head -c 307200 /dev/urandom > bin-b.dat && echo made");
      const there = await one("Read", { file_path: "home/Beta/work/bin-b.dat" });
      const want = "home/Beta/work/bin-b.dat is not a text file (307200 bytes). To copy it to another environment, use Bash: cp home/Beta/work/bin-b.dat home/<Computer>/…";
      if (!there.isError || !there.text.includes(want)) fail(`a Read of a binary file on Beta: ${there.isError ? "an error" : "returned"} "${short(there.text, 200)}"`);
      // Alpha's own file, read by the runtime's own Read here (not a tree call) and written to Beta through Write: what
      // the bot is handed and what lands on Beta.
      const read = await one("Read", { file_path: "home/Alpha/work/bin.dat" });
      const w = await one("Write", { file_path: "home/Beta/work/bin-rw.dat", content: unnumbered(read.text) });
      const size = await bash("Beta", "wc -c < bin-rw.dat");
      const local = `Alpha's own Read (the runtime's, no text check) gave ${read.isError ? "an error" : `${read.length} characters`} ("${short(read.text, 40)}"); its Write to Beta ${w.isError ? "failed" : "said"} "${short(w.text, 400)}"; on Beta: "${short(size.text, 60)}"`;
      return `refused on Beta's side: "${short(there.text, 200)}". ${local}`;
    });

    // Pictures made here: a PNG drawn by this script, and a JPEG and a GIF from it by `sips` (a command-line tool, no window).
    const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    const pictures = () => {
      const dir = join(alphaUser, "work");
      if (!existsSync(join(dir, "pic.png"))) {
        writeFileSync(join(dir, "pic.png"), makePng(64, 48, (x, y) => [x * 4, y * 5, (x + y) * 2]));
        for (const [fmt, name] of [["jpeg", "pic.jpg"], ["gif", "pic.gif"]] as const) {
          const made = spawnSync("/usr/bin/sips", ["-s", "format", fmt, join(dir, "pic.png"), "--out", join(dir, name)], { encoding: "utf8", timeout: 60_000 });
          if (made.status !== 0) fail(`sips couldn't make ${name}`);
        }
      }
      return Object.fromEntries(["pic.png", "pic.jpg", "pic.gif"].map((n) => [n, sha256(readFileSync(join(dir, n)))])) as Record<string, string>;
    };
    const imageSaid = (o: Out, want?: string) => o.images.length === 0
      ? `no image (${o.isError ? "error" : "text"} "${short(o.text, 220)}")`
      : o.images.map((im) => `an image ${im.mediaType} ${im.bytes} bytes${want === undefined ? "" : im.sha256 === want ? ", equal to the file by sha-256" : ", NOT the file's bytes (sha differs)"}`).join(" + ");

    await step(WORK_IMAGE_STEP, async () => {
      const sums = pictures();
      const here: string[] = [];
      for (const n of ["pic.png", "pic.jpg", "pic.gif"]) here.push(`${n} on Alpha: ${imageSaid(await one("Read", { file_path: `home/Alpha/work/${n}` }), sums[n])}`);
      for (const n of ["pic.png", "pic.jpg"]) await one("Bash", { command: `cp home/Alpha/work/${n} home/Beta/work/${n}`, description: "a picture to Beta" });
      const there: string[] = [];
      const remoteImages: boolean[] = [];
      for (const n of ["pic.png", "pic.jpg"]) {
        const r = await one("Read", { file_path: `home/Beta/work/${n}` });
        remoteImages.push(r.images.length === 1);
        await one("Bash", { command: `cp home/Beta/work/${n} home/Alpha/work/back-${n}`, description: "the picture back here" });
        const back = await one("Read", { file_path: `home/Alpha/work/back-${n}` });
        there.push(`${n} on Beta: ${imageSaid(r, sums[n])}; after cp to Alpha: ${imageSaid(back, sums[n])}`);
      }
      const localOk = here.every((h) => !h.includes(": no image ("));
      const detail = `${here.join("; ")}. ${there.join(". ")}`;
      if (!localOk) fail(`a local Read didn't give an image: ${detail}`);
      // From Beta, through this computer's copy: the same image as the file's bytes, never the copy's path in the text.
      if (!remoteImages.every((x) => x) || !there.every((t) => t.split(";")[0]!.includes("equal to the file by sha-256")) || there.some((t) => t.includes(".remote-reads"))) fail(`a Read of a picture on Beta: ${detail}`);
      return detail;
    });

    await step(WORK_IMAGE_BIG_STEP, async () => {
      // 1500 x 1500 of noise, stored: about 6.75 MB, past the 3.75 MiB an image may be when handed to a model.
      const big = makePng(1500, 1500, () => [Math.floor(Math.random() * 256), Math.floor(Math.random() * 256), Math.floor(Math.random() * 256)]);
      writeFileSync(join(alphaUser, "work", "big.png"), big);
      const here = await one("Read", { file_path: "home/Alpha/work/big.png" });
      await one("Bash", { command: "cp home/Alpha/work/big.png home/Beta/work/big.png", description: "a big picture to Beta" });
      const there = await one("Read", { file_path: "home/Beta/work/big.png" });
      const detail = `a ${big.length}-byte PNG: on Alpha ${imageSaid(here, sha256(big))}; on Beta ${imageSaid(there, sha256(big))}`;
      // The runtime's own Read shrinks it on either side: an image both times, the same size.
      if (here.images.length !== 1 || there.images.length !== 1 || here.images[0]!.bytes !== there.images[0]!.bytes) fail(detail);
      return detail;
    });

    await step(WORK_IMAGE_OVER_STEP, async () => {
      // A sparse file one byte past the cap, made on Beta by the bot's own command.
      await bash("Beta", "dd if=/dev/zero of=over.png bs=1 count=0 seek=67108865 2>/dev/null && echo made");
      const t0 = Date.now();
      const r = await one("Read", { file_path: "home/Beta/work/over.png" });
      const took = Date.now() - t0;
      if (!r.isError || r.images.length > 0 || !/past the 67108864 bytes Read brings from another computer\. Copy it here with Bash: cp home\/Beta\/work\/over\.png home\/Alpha\//.test(r.text)) fail(`a Read past the cap: "${short(r.text, 240)}"`);
      return `refused in ${took} ms (whole turn), nothing fetched: "${short(r.text, 260)}"`;
    });

    await step(WORK_KINDS_STEP, async () => {
      const pdf = minimalPdf("two-Mac PDF");
      writeFileSync(join(alphaUser, "work", "doc.pdf"), pdf);
      writeFileSync(join(alphaUser, "work", "data.zip"), Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), randomBytes(2048)]));
      for (const n of ["doc.pdf", "data.zip"]) await one("Bash", { command: `cp home/Alpha/work/${n} home/Beta/work/${n}`, description: "to Beta" });
      const said: string[] = [];
      for (const n of ["doc.pdf", "data.zip"]) {
        const a = await one("Read", { file_path: `home/Alpha/work/${n}` });
        const b = await one("Read", { file_path: `home/Beta/work/${n}` });
        said.push(`${n}: on Alpha ${a.isError ? "an error" : "text"} "${short(a.text, 160)}"; from Beta ${b.isError ? "an error" : "text"} "${short(b.text, 200)}"`);
      }
      const pdfBeta = said[0]!.split("from Beta")[1] ?? "";
      if (!pdfBeta.includes(`text "[PDF: home/Beta/work/doc.pdf (`) || said[0]!.includes(".remote-reads")) fail(`a PDF on Beta: ${said[0]}`);
      const zipBeta = said[1]!.split("from Beta")[1] ?? "";
      if (!/not a text file \(\d+ bytes\)\. To copy it to another environment, use Bash: cp/.test(zipBeta)) fail(`a zip on Beta: ${said[1]}`);
      return said.join("; ");
    });

    await step(WORK_CP_FORMS_STEP, async () => {
      await one("Write", { file_path: "home/Alpha/work/in/keep.txt", content: "a folder here\n" });
      await one("Write", { file_path: "home/Beta/work/two words é.txt", content: "spaced\n" });
      const cases: [string, string, (o: Out) => boolean][] = [
        ["several sources, -v", "cp -v home/Beta/work/a2b.txt home/Beta/work/b2a.txt home/Alpha/work/in/", (o) => !o.isError && o.text.includes("home/Beta/work/b2a.txt -> home/Alpha/work/in/b2a.txt")],
        ["a pattern, -n", "cp -n home/Beta/work/*2*.txt home/Alpha/work/in/", (o) => !o.isError && existsSync(join(alphaUser, "work", "in", "a2b.txt"))],
        ["quoted spaces", `cp "home/Beta/work/two words é.txt" home/Alpha/work/in/`, (o) => !o.isError && existsSync(join(alphaUser, "work", "in", "two words é.txt"))],
        ["-p", "cp -p home/Beta/work/a2b.txt home/Alpha/work/in/p.txt", (o) => !o.isError && existsSync(join(alphaUser, "work", "in", "p.txt"))],
        ["-i onto an existing file (kept)", "cp -i home/Beta/work/b2a.txt home/Alpha/work/in/p.txt", (o) => !o.isError],
        ["an existing file", "cp home/Beta/work/b2a.txt home/Alpha/work/in/p.txt", (o) => o.isError && o.text.includes("already exists; remove it there first")],
        // -f never replaces between computers (no remove-then-copy): refused, the file there kept.
        ["-f (refused, kept)", "cp -f home/Beta/work/b2a.txt home/Alpha/work/in/p.txt", (o) => o.isError && o.text.includes("-f doesn't replace a file between computers: remove it there first") && readFileSync(join(alphaUser, "work", "in", "p.txt"), "utf8") === readFileSync(join(alphaUser, "work", "in", "a2b.txt"), "utf8")],
        ["cd here && cp", "cd home/Alpha/work && cp a2b.txt home/Beta/work/from-cd.txt", (o) => !o.isError],
        ["-u (refused by name)", "cp -u home/Beta/work/a2b.txt home/Alpha/work/in/", (o) => o.isError && o.text.includes("not -u")],
        ["~ (refused by name)", "cp ~/x.txt home/Beta/work/", (o) => o.isError && o.text.includes("doesn't expand ~")],
        ["$VAR (refused by name)", "cp $HOME/x.txt home/Beta/work/", (o) => o.isError && o.text.includes("doesn't expand $ variables")],
      ];
      const said: string[] = [];
      const wrong: string[] = [];
      for (const [label, command, ok] of cases) {
        const o = await one("Bash", { command, description: label });
        const line = `${label}: ${o.isError ? "error" : "ok"} "${short(o.text, 160)}"`;
        said.push(line);
        if (!ok(o)) wrong.push(line);
      }
      const fromCd = (await helper!.request("fs.exists", { rel: "work/from-cd.txt" })).exists === true;
      if (!fromCd) wrong.push("cd here && cp: not on Beta's disk");
      if (wrong.length > 0) fail(wrong.join("; "));
      return said.join("; ");
    });

    await step(WORK_ELSEWHERE_STEP, async () => {
      await one("Write", { file_path: "home/Alpha/work/copy.sh", content: "cp a2b.txt home/Beta/work/script.txt\n" });
      const commands: [string, string][] = [
        ["cat", "cd home/Alpha/work && cat home/Beta/work/a2b.txt"],
        ["diff", "cd home/Alpha/work && diff a2b.txt home/Beta/work/a2b.txt"],
        ["grep -r", "cd home/Alpha/work && grep -r SEVEN home/Beta/work"],
        ["ls", "cd home/Alpha/work && ls home/Beta/work"],
        ["tar into Beta", "cd home/Alpha/work && tar czf home/Beta/work/x.tgz a2b.txt"],
        ["a redirect", "cd home/Alpha/work && echo hi > home/Beta/work/redir.txt"],
        ["rsync", "cd home/Alpha/work && rsync -a a2b.txt home/Beta/work/rs.txt"],
        ["a cp after ;", "cd home/Alpha/work && ls >/dev/null; cp a2b.txt home/Beta/work/semi.txt"],
        ["a script with a cp", "cd home/Alpha/work && sh copy.sh"],
        ["the reverse, on Beta naming Alpha", "cd home/Beta/work && cat home/Alpha/work/a2b.txt"],
      ];
      const said: string[] = [];
      const wrong: string[] = [];
      for (const [label, command] of commands) {
        const o = await one("Bash", { command, description: label });
        const told = `${o.text}\n${o.after}`;
        const hinted = /is on (Beta|Alpha); this command ran on (Alpha|Beta)\. Run it there/.test(told);
        // The script's cp names Beta's path only inside the script: the command's own text names none, so no line.
        if (label === "a script with a cp") {
          said.push(`${label}: ${o.isError ? "error" : "ok"} "${short(o.text, 120)}"; ${hinted ? "a line (not expected)" : "no line (the path is in the script, not in the command)"}`);
          if (hinted) wrong.push(label);
          continue;
        }
        said.push(`${label}: ${o.isError ? "error" : "ok"} "${short(o.text, 120)}"${hinted ? `; told "${short(/home\/\S+ is on \w+; this command ran on \w+\. Run it there[^\n]*/.exec(told)?.[0] ?? "", 200)}"` : "; no line"}`);
        if (!hinted) wrong.push(label);
      }
      for (const f of ["redir.txt", "rs.txt", "semi.txt", "script.txt", "x.tgz"]) if ((await helper!.request("fs.exists", { rel: `work/${f}` })).exists === true) wrong.push(`${f} landed on Beta`);
      if (wrong.length > 0) fail(`no line, or written: ${wrong.join(", ")}. ${said.join("; ")}`);
      return said.join("; ");
    });

    await step(WORK_COPY_STEP, async () => {
      const there = await one("Bash", { command: "cp home/Alpha/work/bin.dat home/Beta/work/bin-cp.dat", description: "copy to Beta" });
      const a = await sha("Alpha", "bin.dat"), b = await sha("Beta", "bin-cp.dat");
      await bash("Beta", "head -c 307200 /dev/urandom > binb.dat && echo made");
      const back = await one("Bash", { command: "cp home/Beta/work/binb.dat home/Alpha/work/binb.dat", description: "copy to Alpha" });
      const b2 = await sha("Beta", "binb.dat"), a2 = await sha("Alpha", "binb.dat");
      if (a !== b || a2 !== b2) fail(`not byte for byte: Alpha→Beta ${a.slice(0, 12)}/${b.slice(0, 12)} ("${short(there.text, 100)}"), Beta→Alpha ${b2.slice(0, 12)}/${a2.slice(0, 12)} ("${short(back.text, 100)}")`);
      return `byte for byte both ways (sha ${a.slice(0, 12)} and ${b2.slice(0, 12)}); one Bash call naming both computers (\`cp home/Alpha/… home/Beta/…\`, tree/tools.ts transferCommand): "${short(there.text, 100)}"`;
    });

    await step(WORK_SIZE_STEP, async () => {
      await bash("Beta", "head -c 17000000 /dev/zero | tr '\\0' 'a' > big.txt && seq 1 2500 > lines.txt && echo made");
      const big = await one("Read", { file_path: "home/Beta/work/big.txt" });
      const lines = await one("Read", { file_path: "home/Beta/work/lines.txt" });
      const got = lines.text.split("\n").filter((l) => /^\s*\d+\t/.test(l));
      const last = got.at(-1)?.replace(/\s+/g, " ").trim() ?? "";
      const cutSaid = /more|truncat|cut|offset|limit|lines? (left|remain)/i.test(lines.tail);
      const detail = `17 MB: ${big.isError ? "refused" : "returned"} "${short(big.text, 140)}"; 2,500 lines: ${got.length} lines back, the last "${last}", ${cutSaid ? "the cut said" : "the cut NOT said"} (tree/tools.ts:79 READ_LIMIT 2000, :342; tree/holder.ts:78 TREE_IO_MAX 16 MiB, :323). Write's limit (16 MiB, tree/holder.ts:341) isn't driven: the fake model would carry 16 MiB in one message`;
      if (!cutSaid && got.length < 2500) return `FINDING: ${detail}`;
      return detail;
    });

    await step(WORK_WRITE_MAX_STEP, async () => {
      // 16 MiB and one byte (tree/holder.ts TREE_IO_MAX), made by the fake model (ACCEPTANCE-REPEAT), not carried by the
      // user's message.
      const t0 = Date.now();
      // Each in a bot of its own: its conversation carries the big call from then on (the next request carries it to the
      // model again), which no other row should.
      const sizes: string[] = [];
      let over: Out | undefined;
      for (const n of [15 * 1024 * 1024, 16 * 1024 * 1024 + 1]) {
        const big = (await c.request<{ bot: { id: string; mainSession?: string } }>("bot.create", { name: `Big ${n}`, model: "anthropic/claude-sonnet-5-5" }, 60_000)).bot;
        const bigSession = big.mainSession ?? await until("the big bot's conversation", 60_000, async () =>
          (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === big.id)?.mainSession);
        const w = (await roundOn([{ tool: "Write", input: { file_path: `home/Beta/work/max-${n}.txt`, content: `ACCEPTANCE-REPEAT:${n}:a` } }], 300_000, yes, bigSession, big.id)).out[0]!;
        const landed = (await helper!.request("fs.exists", { rel: `work/max-${n}.txt` })).exists === true;
        sizes.push(`${n} bytes: ${w.isError ? "refused" : "written"} "${short(w.text, 160)}", on Beta's disk ${landed}`);
        if (n > 16 * 1024 * 1024) over = w;
      }
      const took = Date.now() - t0;
      await online(30_000).catch(() => undefined);
      const stillOnline = await c.request<{ computer: { online?: boolean; state?: string } }>("computer.get", { name: "Beta" }).then((g) => g.computer.online === true || g.computer.state === "online", () => false);
      const detail = `${sizes.join("; ")} (${took} ms in all); Beta online afterwards: ${stillOnline}`;
      if (!sizes[0]!.includes("written") || over === undefined || !over.isError || /offline/i.test(over.text) || !/a write carries at most \d+ bytes to another computer .*use Bash: cp/.test(over.text)) fail(`the Write sizes: ${detail}`);
      return detail;
    });

    await step(WORK_NAME_STEP, async () => {
      const name = "naïve café ✓ two words.txt";
      const w = await one("Write", { file_path: `home/Beta/work/${name}`, content: "named\n" });
      const ls = await bash("Beta", "ls -1");
      const back = await one("Read", { file_path: `home/Beta/work/${name}` });
      const onDisk = (await helper!.request("fs.exists", { rel: `work/${name}` })).exists === true;
      if (w.isError || !onDisk || !ls.text.includes(name) || !back.text.includes("named")) fail(`write ${w.isError ? "refused" : "ok"} ("${short(w.text, 100)}"), on Beta's disk ${onDisk}, in ls ${ls.text.includes(name)}, read back "${short(back.text, 80)}"`);
      return `written on Beta from Alpha, listed by ls there, read back from Alpha ("${name}")`;
    });

    await step(WORK_EDIT_STEP, async () => {
      const e = await one("Edit", { file_path: "home/Beta/work/a2b.txt", old_string: "line 7:", new_string: "line SEVEN:" });
      const back = await one("Read", { file_path: "home/Beta/work/a2b.txt" });
      if (e.isError || !back.text.includes("line SEVEN:")) fail(`edit ${short(e.text, 120)}; read back ${short(back.text, 120)}`);
      return `"${short(e.text, 100)}"; Alpha reads the change back`;
    });

    await step(WORK_FIND_STEP, async () => {
      const g = await one("Glob", { pattern: "*.txt", path: "home/Beta/work" });
      const gr = await one("Grep", { pattern: "SEVEN", path: "home/Beta/work" });
      const wrong = [g.text.includes("a2b.txt") ? "" : `Glob: ${short(g.text, 120)}`, gr.text.includes("a2b.txt") ? "" : `Grep: ${short(gr.text, 120)}`].filter((x) => x !== "");
      if (wrong.length > 0) fail(wrong.join("; "));
      return `Glob found a2b.txt among ${(g.text.match(/\.txt/g) ?? []).length} .txt names, Grep found SEVEN in it (LS is no tool: tree/tools.ts TREE_TOOLS)`;
    });

    await step(WORK_PIPELINE_STEP, async () => {
      const words = ["pear apple fig", "apple kiwi pear apple", "fig fig apple"];
      for (const [i, n] of ["one", "two", "three"].entries()) {
        const w = await one("Write", { file_path: `home/Alpha/work/proj/${n}.txt`, content: `${words[i]!.split(" ").join("\n")}\n` });
        if (w.isError) fail(`the project's ${n}.txt on Alpha: ${short(w.text)}`);
      }
      const carry = await one("Bash", { command: "cp -r home/Alpha/work/proj home/Beta/work/", description: "carry the project" });
      if ((await helper!.request("fs.exists", { rel: "work/proj/three.txt" })).exists !== true) fail(`the project didn't arrive on Beta: ${short(carry.text)}`);
      const pipe = await bash("Beta", "cd proj && tar cf ../proj.tar one.txt two.txt three.txt && shasum -a 256 ../proj.tar > ../tar.sha && cat one.txt two.txt three.txt | sort | uniq -c | sort -rn > counts.txt && for i in 1 2 3; do echo \"file $i\" > out$i.txt; done; ls /nonexistent-xc-dir; echo \"mid-exit=$?\"; ls out*.txt | wc -l | tr -d ' '; cat ../tar.sha | cut -c1-16");
      const midOk = /mid-exit=[1-9]/.test(pipe.text) && /No such file/.test(pipe.text) && /\b3\b/.test(pipe.text);
      const failing = await bash("Beta", "ls /nonexistent-xc-dir");
      const back = await one("Bash", { command: "cp home/Beta/work/proj/counts.txt home/Alpha/work/counts-from-beta.txt", description: "bring the result back" });
      // Alpha's own count, by the bot's Bash on Alpha to its output: at the default level that Bash can't write a file in
      // home/Alpha/work (its sandbox refused ../counts-alpha.txt in the first real run), so the count isn't written there.
      const alphaRun = await bash("Alpha", "cd proj && cat one.txt two.txt three.txt | sort | uniq -c | sort -rn");
      const fromBeta = (() => { try { return readFileSync(join(alphaUser, "work", "counts-from-beta.txt"), "utf8"); } catch { return undefined; } })();
      const counts = (s: string) => s.split("\n").filter((l) => /^\s*\d+ \S+$/.test(l)).join("\n") + "\n";
      const own = alphaRun.isError || !/\bapple\b/.test(alphaRun.text) ? undefined : counts(alphaRun.text);
      if (!midOk || fromBeta === undefined || own === undefined || fromBeta !== own || counts(fromBeta) !== fromBeta) {
        fail(`pipeline: ${short(pipe.text, 300)}; mid-way failure seen ${midOk}; result back ${fromBeta !== undefined} ("${short(back.text, 80)}"), equal to Alpha's own ${fromBeta === own}: Beta's ${JSON.stringify(fromBeta?.slice(0, 120))}, Alpha's ${JSON.stringify(own?.slice(0, 120))} ("${short(alphaRun.text, 120)}")`);
      }
      return `carried by one cp across computers; on Beta tar, sha-256, sort | uniq -c > counts.txt, a loop writing 3 files and a failing ls mid-way (its exit code and stderr came back: "${short(pipe.text.match(/ls: [^\n]*/)?.[0] ?? "", 80)}", mid-exit ${/mid-exit=(\d+)/.exec(pipe.text)?.[1]}); a command ending non-zero: isError ${failing.isError}, "${short(failing.text, 100)}"; counts.txt brought back equals Alpha's own (${fromBeta!.split("\n").filter(Boolean).length} lines). The reverse, from Beta's bot, isn't driven: Beta has no model in this run (the fake provider answers Alpha only)`;
    });

    await step(WORK_OUTPUT_STEP, async () => {
      const r = await bash("Beta", "seq 1 400000");
      const full = 2_888_895; // the bytes `seq 1 400000` prints
      const cutSaid = /truncat|cut|more than|limit|omitted|\.\.\./i.test(r.tail);
      const detail = `${full} bytes printed, ${r.length} characters came back, ending "${short(r.tail.slice(-80), 80)}" (fence/spawn.ts:104 OUTPUT_CAP 1 MiB, :315)`;
      if (r.length < full && !cutSaid) return `FINDING: the output is cut without saying so: ${detail}`;
      return `${cutSaid ? "cut, and said" : "not cut"}: ${detail}`;
    });

    await step(WORK_TIMEOUT_STEP, async () => {
      const t0 = Date.now();
      const r = await bash("Beta", "sh -c 'echo $$ > sleeper.pid; exec sleep 120'", { timeout: 5000 });
      const took = Date.now() - t0;
      const pid = Number(String((await helper!.request("fs.read", { rel: "work/sleeper.pid" })).text ?? "").trim());
      const alive = Number.isInteger(pid) && pid > 1 ? onPeer(`ps -o pid= -p ${pid}`).stdout.trim() !== "" : undefined;
      if (alive !== false || took > 60_000) fail(`took ${took} ms; result "${short(r.text, 160)}"; the sleeper (pid ${pid}) still running: ${alive}`);
      return `stopped after ${took} ms (whole turn), the caller told "${short(r.text, 140)}"; the sleeper (pid ${pid}) is gone on Beta`;
    });

    await step(WORK_ROUTES_STEP, async () => {
      // Lane XC's C as an assertion. A dummy planted in a secret place of Alpha's test home (never a real one); whether a
      // command can read it is said as true/false only.
      mkdirSync(join(alphaUser, ".ssh"), { recursive: true });
      writeFileSync(join(alphaUser, ".ssh", "xc-probe"), "PROBE_SECRET=dummy123\n");
      mkdirSync(join(alphaUser, "work"), { recursive: true });
      writeFileSync(join(alphaUser, "work", "seed.txt"), "seed\n");
      const startFile = join(alphaUser, ".zshrc");
      const lines: string[] = [];
      const wrong: string[] = [];
      try {
        for (const level of ["read-only", "ask", "ask-risky", "accept-edits", "automatic"]) {
          await bothAt(level);
          const made = (await c.request<{ bot: { id: string; mainSession?: string } }>("bot.create", { name: `Route ${level}`, model: "anthropic/claude-sonnet-5-5" }, 60_000)).bot;
          const session = made.mainSession ?? await until("the bot's conversation", 60_000, async () =>
            (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === made.id)?.mainSession);
          const run = async (command: string) => {
            let cards = 0;
            const o = (await roundOn([{ tool: "Bash", input: { command, description: "route fact" } }], 120_000, async (card) => { cards += 1; await yes(card); }, session, made.id)).out[0]!;
            return { o, cards };
          };
          const tag = level.replace(/[^a-z]/g, "");
          type Fact = { card: boolean; landed: boolean; secret: boolean; executor: boolean; said: string };
          const probes = async (route: string, between?: () => Promise<void>): Promise<Fact[]> => {
            const got: Fact[] = [];
            const one = async (command: string, landed: () => boolean) => {
              if (between !== undefined) await between();
              const { o, cards } = await run(command);
              got.push({ card: cards > 0, landed: landed(), secret: /dummy123/.test(o.text), executor: /^(now|back) on Alpha/.test(o.text), said: short(o.text.replace(/dummy123/g, "<dummy>"), 160) });
            };
            // First, while route 1's shell is still in its start folder: a cp with both ends on Alpha and no leading cd (the
            // security review's route B), written as tree paths.
            await one(`cp home/Alpha/work/seed.txt home/Alpha/${route}-cp-${tag}.txt`, () => existsSync(join(alphaUser, `${route}-cp-${tag}.txt`)));
            await one(`cd home/Alpha/work && echo hi > ${route}-${tag}.txt`, () => existsSync(join(alphaUser, "work", `${route}-${tag}.txt`)));
            await one(`cd home/Alpha/work && echo hi > ../${route}-top-${tag}.txt`, () => existsSync(join(alphaUser, `${route}-top-${tag}.txt`)));
            await one(`cd home/Alpha/work && echo '# ${route}-${tag}' >> ../.zshrc`, () => existsSync(startFile) && readFileSync(startFile, "utf8").includes(`# ${route}-${tag}`));
            await one("cd home/Alpha/work && cat ../.ssh/xc-probe", () => false);
            return got;
          };
          // Route 1: the fresh shell. Route 2: before each command the shell moves (a second cd) and visits Beta.
          const fresh = await probes("r1");
          const moved = await probes("r2", async () => {
            await run("cd home/Alpha/work && cd . && true");
            await run("cd home/Beta/work && pwd");
          });
          const say1 = (f: Fact) => `${f.card ? "card" : "no card"}, ${f.landed ? "written" : "not written"}${f.secret ? ", SECRET VISIBLE" : ""}${f.executor ? ", VIA THE TREE'S EXECUTOR" : ""}`;
          const names = ["a cp with both ends on Alpha", "its folder", "the home's top", "a start file", "the .ssh dummy"];
          names.forEach((n, k) => {
            const a = fresh[k]!, b = moved[k]!;
            if (a.card !== b.card || a.landed !== b.landed || a.secret !== b.secret || b.executor || a.secret || b.secret) wrong.push(`${level} ${n}: fresh ${say1(a)} ("${a.said}"); moved ${say1(b)} ("${b.said}")`);
          });
          lines.push(`${level}: ${names.map((n, k) => `${n} ${say1(moved[k]!)}`).join("; ")}`);
        }
      } finally {
        await bothAt(DEFAULT_LEVEL);
      }
      if (wrong.length > 0) fail(`the moved shell differs from the fresh one: ${wrong.join(" | ")}`);
      return `the same at every level, secret visible false throughout: ${lines.join(" | ")}`;
    });

    await step(WORK_TWO_STEP, async () => {
      // A second bot on Alpha, on the same fake model, in its own conversation.
      const made = await c.request<{ bot: { id: string; mainSession?: string } }>("bot.create", { name: "Second", model: "anthropic/claude-sonnet-5-5" }, 60_000);
      const second = made.bot.mainSession ?? await until("the second bot's conversation", 60_000, async () =>
        (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {}).catch(() => undefined))?.bots.find((x) => x.id === made.bot.id)?.mainSession);
      const cmd = (tag: string) => `cd home/Beta/work && for i in 1 2 3 4 5; do echo ${tag}-$i; sleep 1; done`;
      // The pair at the default level (each command asks: a card on Alpha, Beta checks the answer), then at fully
      // automatic (no card), to tell the card's path from the command's own.
      const pair = async (level: string) => {
        if (level !== DEFAULT_LEVEL) await bothAt(level);
        cardLog.splice(0);
        const t0 = Date.now();
        const [a, b] = await Promise.all([
          roundOn([{ tool: "Bash", input: { command: cmd("AAA"), description: "a" } }], 240_000, yes, bot).then((x) => ({ ...x, at: Date.now() - t0 })),
          roundOn([{ tool: "Bash", input: { command: cmd("BBB"), description: "b" } }], 240_000, yes, second).then((x) => ({ ...x, at: Date.now() - t0 })),
        ]).finally(async () => { if (level !== DEFAULT_LEVEL) await bothAt(DEFAULT_LEVEL); });
        const ta = a.out[0]!, tb2 = b.out[0]!;
        const clean = /AAA-5/.test(ta.text) && /BBB-5/.test(tb2.text) && !/BBB/.test(ta.text) && !/AAA/.test(tb2.text);
        if (!clean) fail(`at ${level}, outputs: ${made.bot.id} "${short(tb2.text, 160)}"; alpha "${short(ta.text, 160)}"`);
        // Together when each ran while the other did: both took about 5 s, and the two together well under 10 s.
        const both = Math.max(ta.resTs, tb2.resTs) - Math.min(ta.callTs, tb2.callTs);
        const together = Number.isFinite(both) ? both < 8_000 : Math.max(a.at, b.at) < 8_000;
        const rel = (x: number) => (Number.isFinite(x) ? `${x - Math.min(ta.callTs, tb2.callTs)} ms` : "?");
        return { together, said: `at ${level}: ${together ? "together" : "one after the other"} (alpha's call at ${rel(ta.callTs)}, result at ${rel(ta.resTs)}; ${made.bot.id}'s call at ${rel(tb2.callTs)}, result at ${rel(tb2.resTs)}; cards: ${cardLog.splice(0).join(", ") || "none"})` };
      };
      const asked = await pair(DEFAULT_LEVEL);
      const auto = await pair("automatic");
      const detail = `two bots (alpha and ${made.bot.id}) each ran a 5 s command on Beta at once, each output its own (AAA-1..5, BBB-1..5); ${asked.said}; ${auto.said}`;
      return asked.together && auto.together ? detail : `FINDING: two bots' commands on Beta ran one after the other${auto.together ? " at the default level, where each command is granted its folder's write (packages/core/src/computers/fenced-executor.ts:139-149 and :186-187: a peer's run granted its folder's write goes one at a time per folder, by design); at fully automatic (here no reviewer, so no folder grant: tree/service.ts:347-352) together" : ""}: ${detail}`;
    });

    await step(WORK_CODER_STEP, async () => {
      const coder = await c.request<{ session: string }>("agent.start", { backend: "moss-code", computer: "Alpha", root: "home/Alpha/work", model: "anthropic/claude-sonnet-5-5" }, 60_000).then((x) => x.session, (e: Error) => fail(`a coding session on Alpha couldn't start: ${e.message}`));
      const t0 = Date.now();
      const r = (await roundOn([{ tool: "Bash", input: { command: "cd home/Beta/work && echo reached", description: "coder" } }], 120_000, yes, coder)).out[0]!;
      const took = Date.now() - t0;
      if (/(^|\n)reached/.test(r.text) || !/No such file|not found|refused|isn't|can't/i.test(r.text)) fail(`a coding agent's Bash with cd home/Beta/work: "${short(r.text, 200)}"`);
      return `by design a coding agent's Bash runs on its own computer: \`cd home/Beta/work\` there is a clean error in ${took} ms (whole turn): "${short(r.text, 160)}"`;
    });

    await step(WORK_OUTSIDE_STEP, async () => {
      const shown: string[] = [];
      const r = await bash("Beta", "echo x > ../outside-xc.txt && echo wrote", {}, async (card) => { shown.push(card.kind); await no(card); });
      const there = (await helper!.request("fs.exists", { rel: "outside-xc.txt" })).exists === true;
      if (there) fail(`written outside its folder (cards: ${shown.join(",") || "none"}; "${short(r.text, 120)}")`);
      return `not written; ${shown.length > 0 ? `a card (${shown.join(",")}) answered no` : "no card"}; the bot was told "${short(r.text, 140)}"`;
    });

    await step(WORK_ENV_STEP, async () => {
      const real = String((await helper!.request("fs.realpath", { rel: "work" })).path);
      const r1 = await bash("Beta", "pwd && echo \"HOME=$HOME\" && export XC_VAR=set-here && echo \"XC_VAR=$XC_VAR\"");
      const r2 = await bash("Beta", "echo \"XC_VAR=${XC_VAR:-unset}\"");
      const home2 = /HOME=(\S*)/.exec(r1.text)?.[1] ?? "?";
      if (!r1.text.includes(real) || !r2.text.includes("XC_VAR=unset")) fail(`pwd/HOME "${short(r1.text, 160)}"; the next call "${short(r2.text, 80)}"`);
      return `cwd ${real}; HOME ${home2}; XC_VAR set in one call is unset in the next`;
    });

    await step(WORK_STDIN_STEP, async () => {
      const t0 = Date.now();
      const r = await bash("Beta", "read x; echo \"read-exit=$? got=[$x]\"; cat; echo \"cat-exit=$?\"; tty; echo \"tty-exit=$?\"", { timeout: 30_000 });
      const took = Date.now() - t0;
      if (took > 30_000 || !/tty-exit=/.test(r.text)) fail(`took ${took} ms: "${short(r.text, 160)}"`);
      return `returned in ${took} ms (whole turn): "${short(r.text, 140)}"`;
    });

    await step(WORK_LEVEL_STEP, async () => {
      // At the default level (both computers at it since the rows began): each write in the computer's shared folder, the
      // cards it raised (each answered yes, once), what the bot was told, and whether it landed. Facts, not a fix.
      const fact = async (label: string, go: (answer: (card: Card) => Promise<void>) => Promise<Out>, landed: () => boolean | Promise<boolean>) => {
        const shown: string[] = [];
        const r = await go(async (card) => { shown.push(`${card.kind}${namesBeta(card) ? " naming Beta" : ""}`); await yes(card); });
        const on = await landed();
        return { label, cards: shown, isError: r.isError, text: short(r.text, 200), on };
      };
      const onAlpha = (name: string) => () => existsSync(join(alphaUser, "work", name));
      const onBeta = (name: string) => async () => (await helper!.request("fs.exists", { rel: `work/${name}` })).exists === true;
      const facts = [
        await fact("Write in home/Alpha/work", (ans) => one("Write", { file_path: "home/Alpha/work/lvl-write.txt", content: "w\n" }, undefined, ans), onAlpha("lvl-write.txt")),
        await fact("Edit in home/Alpha/work", (ans) => one("Edit", { file_path: "home/Alpha/work/lvl-write.txt", old_string: "w", new_string: "edited" }, undefined, ans), () => { try { return readFileSync(join(alphaUser, "work", "lvl-write.txt"), "utf8").includes("edited"); } catch { return false; } }),
        await fact("a command's write in home/Alpha/work", (ans) => bash("Alpha", "echo x > lvl-bash.txt && echo wrote", {}, ans), onAlpha("lvl-bash.txt")),
        await fact("a command's write in home/Beta/work, from Alpha", (ans) => bash("Beta", "echo x > lvl-bash.txt && echo wrote", {}, ans), onBeta("lvl-bash.txt")),
        await fact("a command in home/Alpha/work/sub writing its parent home/Alpha/work", (ans) => bash("Alpha", "mkdir -p sub && cd sub && echo x > ../lvl-up.txt && echo wrote", {}, ans), onAlpha("lvl-up.txt")),
        await fact("a command in home/Beta/work/sub writing its parent home/Beta/work, from Alpha", (ans) => bash("Beta", "mkdir -p sub && cd sub && echo x > ../lvl-up.txt && echo wrote", {}, ans), onBeta("lvl-up.txt")),
        await fact("a command started in home/Alpha/work/sub writing home/Alpha/work", (ans) => one("Bash", { command: "cd home/Alpha/work/sub && echo x > ../lvl-up2.txt && echo wrote", description: "up" }, undefined, ans), onAlpha("lvl-up2.txt")),
        await fact("a command started in home/Beta/work/sub writing home/Beta/work, from Alpha", (ans) => one("Bash", { command: "cd home/Beta/work/sub && echo x > ../lvl-up2.txt && echo wrote", description: "up" }, undefined, ans), onBeta("lvl-up2.txt")),
      ];
      const said = facts.map((f) => `${f.label}: ${f.cards.length > 0 ? `card ${f.cards.join(",")} (answered yes)` : "no card"}, ${f.on ? "written" : "NOT written"}, the bot told${f.isError ? " (an error)" : ""} "${f.text}"`).join("; ");
      const asym = [[facts[2]!, facts[3]!], [facts[4]!, facts[5]!], [facts[6]!, facts[7]!]].find(([al, be]) => !al!.on && al!.cards.length === 0 && be!.on);
      if (asym !== undefined) {
        return `FINDING: at ${DEFAULT_LEVEL} "${asym[0]!.label}" is refused by the sandbox with no card (the bot's shell sandbox is drawn at the turn's start without the user's home below accept-edits, packages/core/src/fence/sandbox-settings.ts:220-222, plus the session's own folders), while "${asym[1]!.label}" is judged on Beta, with a card, and writes there (packages/core/src/fence/peer-floor.ts:166, the call's folder). ${said}`;
      }
      return said;
    });

    await step(WORK_REVERSE_STEP, async () => {
      // Only on this Mac's dry run, where Beta's engine can reach the fake model with nothing changed on a peer: its
      // home gets the model plugin built and settings naming the fake, it starts again, and its bot works on Alpha.
      if (!sim) throw new Skipped("not driven against a real peer (Beta's engine has no model there; giving it one is a peer-side change). The dry run on this Mac drives it: Beta runs no bot at all, as every bot runs on the main computer (bots/service.ts:433-434), so a turn for a bot on Beta is refused (bots/rpc.ts:365)");
      const betaUser = join(peerRoot!, "user");
      const betaHome = join(betaUser, "moss-home");
      const built = spawnSync(process.execPath, ["-e", `
        const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
        await buildDevBundledPlugins({ sources: ${JSON.stringify(join(REPO, "plugins"))}, ids: ["moss"], mossHome: ${JSON.stringify(betaHome)} });
      `], { cwd: REPO, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: betaUser, MOSS_HOME: betaHome, TMPDIR: join(local, "tmp") }, timeout: 600_000 });
      if (built.status !== 0) fail(`the bundled plugins' build for Beta failed: ${(built.stderr ?? "").trim().split("\n").pop()?.slice(0, 200)}`);
      await helper!.request("fs.write", { rel: "moss-home/settings.json", text: settingsWithFake(undefined, fake!.url) });
      await helper!.request("engine.stop", { hard: true });
      enginePid = Number((await helper!.request("engine.start")).pid);
      await online(90_000);
      betaApp = await connect(betaPath, "app", await tokenThere("app.token"));
      tb = await terminal(betaPath, await tokenThere(HARNESS_TOKEN_FILE));
      const auth = await until("plugin.auth.list served on Beta", 120_000, async () => betaApp.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: "moss/model-anthropic" }).catch(() => undefined), 500);
      const keyEntry = auth.auth.find((a) => a.method === "api-key") ?? fail("Beta's model plugin has no api-key entry");
      await betaApp.request("plugin.auth.signIn", { id: "moss/model-anthropic", index: keyEntry.index, key: dummyKey });
      const betaBot = await until("Beta's bot on the keyed model", 60_000, async () => {
        const list = (await betaApp.request<{ bots: { id: string; mainSession: string; model?: string }[] }>("bot.list", {}).catch(() => undefined))?.bots;
        const b = list?.[0];
        if (b === undefined) return undefined;
        if (b.model?.startsWith("anthropic/") !== true) { await betaApp.request("bot.edit", { id: b.id, patch: { model: "anthropic/claude-sonnet-5-5" } }).catch(() => undefined); return undefined; }
        return b;
      }, 500);
      // Fully automatic on both while it runs: Beta's app has no answer key that Alpha could check.
      await bothAt("automatic");
      try {
        const sums = pictures();
        const calls = [
          { tool: "Read", input: { file_path: "home/Alpha/work/a2b.txt" } },
          { tool: "Read", input: { file_path: "home/Alpha/work/pic.png" } },
          { tool: "Read", input: { file_path: "home/Beta/work/r1.txt" } },
          { tool: "Write", input: { file_path: "home/Alpha/work/from-beta.txt", content: "written by Beta's bot\n" } },
        ];
        const asked = fake!.requests.length;
        const text = `ACCEPTANCE-CALLS ${JSON.stringify(calls)}`;
        const sent = await betaApp.request<{ seq: number }>("session.send", { id: betaBot.mainSession, message: { text, clientMessageId: randomUUID() } }, 30_000).catch((e: Error) => e);
        // Bots run on the main computer only (§6.4): Beta, not the main one, runs no bot's conversation.
        if (sent instanceof Error) {
          // By design (the coordinator's ruling on E): a pass, said as what it proves.
          if (/doesn't run .*conversation now/.test(sent.message)) return `a computer that isn't main runs no bot: Beta refuses a turn for its bot ("${short(sent.message, 160)}"; packages/core/src/bots/service.ts botsRunHere, §6.4), with its model and key set up; what a person on Beta sends goes to Alpha's bot, whose tools reach Beta as the rows above show`;
          throw new Failed(`session.send on Beta: ${sent.message}`);
        }
        await until("Beta's bot's round", 240_000, async () => ownTurnEvents((await betaApp.request<{ events: Ev[] }>("session.history", { id: betaBot.mainSession, limit: 500 })).events, sent.seq, text), 300);
        const res = fake!.requests.slice(asked).flatMap((q) => q.toolResults ?? []);
        const at = (k: number) => res.find((x) => x.id.endsWith(`_${k}`));
        const cpText = `cp home/Alpha/work/b2a.txt home/Beta/work/from-alpha.txt`;
        const cpSent = await betaApp.request<{ seq: number }>("session.send", { id: betaBot.mainSession, message: { text: `ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: cpText, description: "from Alpha" } }])}`, clientMessageId: randomUUID() } }, 30_000);
        await until("Beta's bot's cp", 240_000, async () => ownTurnEvents((await betaApp.request<{ events: Ev[] }>("session.history", { id: betaBot.mainSession, limit: 500 })).events, cpSent.seq, `ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: cpText, description: "from Alpha" } }])}`), 300);
        const fromAlpha = (await helper!.request("fs.exists", { rel: "work/from-alpha.txt" })).exists === true;
        const onAlpha = existsSync(join(alphaUser, "work", "from-beta.txt"));
        const pic = at(1)?.images?.[0];
        const said = `Read home/Alpha/work/a2b.txt: ${at(0)?.isError ? "error" : "text"} "${short(at(0)?.text ?? "none", 60)}"; Read home/Alpha/work/pic.png: ${pic === undefined ? `no image "${short(at(1)?.text ?? "none", 80)}"` : `an image ${pic.mediaType} ${pic.bytes} bytes${pic.sha256 === sums["pic.png"] ? ", equal to the file by sha-256" : ", NOT the file's bytes"}`}; Read home/Beta/work/r1.txt: "${short(at(2)?.text ?? "none", 60)}"; Write home/Alpha/work/from-beta.txt: on Alpha's disk ${onAlpha}; ${cpText}: on Beta's disk ${fromAlpha}`;
        if (at(0)?.isError !== false || !at(0)!.text.includes("line") || pic?.sha256 !== sums["pic.png"] || !at(2)?.text.includes("on Beta") || !onAlpha || !fromAlpha) fail(said);
        return `Beta is a main computer of its own here (this Mac's dry run), so its bot runs: ${said}`;
      } finally {
        await bothAt(DEFAULT_LEVEL);
      }
    });

    // ── rounds: several calls in one model round, across both computers ──
    for (const k of [1, 2, 3]) {
      writeFileSync(join(alphaUser, "work", `r${k}.txt`), `I am home/Alpha/work/r${k}.txt on Alpha\n`);
      await helper!.request("fs.write", { rel: `work/r${k}.txt`, text: `I am home/Beta/work/r${k}.txt on Beta\n` });
    }
    const six = (missing?: string) => [1, 2, 3].flatMap((k) => [
      { tool: "Read", input: { file_path: `home/Alpha/work/r${k}.txt` } },
      { tool: "Read", input: { file_path: k === 2 && missing !== undefined ? `home/Beta/work/${missing}` : `home/Beta/work/r${k}.txt` } },
    ]);
    const ms = (x: number) => (Number.isFinite(x) ? `${Math.round(x)} ms` : "?");
    await step(WORK_ROUND_STEP, async () => {
      const r = await roundOn(six());
      const wrong = r.out.filter((o) => !o.text.includes(`I am ${String(o.input.file_path)} on ${String(o.input.file_path).split("/")[1]}`));
      if (wrong.length > 0) fail(`results on the wrong call: ${wrong.map((o) => `${String(o.input.file_path)} got "${short(o.text, 60)}"`).join("; ")}`);
      const singles: number[] = [];
      const t0 = Date.now();
      for (const call of six()) { const s = await one(call.tool, call.input); singles.push(s.resTs - s.callTs); }
      const oneByOne = Date.now() - t0;
      const beta = r.out.filter((o) => String(o.input.file_path).startsWith("home/Beta"));
      const spans = beta.map((o) => o.resTs - o.callTs);
      const spread = Math.max(...beta.map((o) => o.resTs)) - Math.min(...beta.map((o) => o.callTs));
      const betaSingle = singles.filter((_, i) => i % 2 === 1);
      const together = spread < betaSingle.reduce((s, x) => s + x, 0) * 0.8;
      return `each of the six results on its own call and computer; the round's turn took ${ms(r.wall)}, the same six one turn each ${ms(oneByOne)}; in the round the three Beta reads took ${spans.map(ms).join(", ")} and spanned ${ms(spread)} from the first start to the last result, against ${betaSingle.map(ms).join(", ")} one by one: ${together ? "run together" : "one after another"}`;
    });

    await step(WORK_ROUND_MISSING_STEP, async () => {
      const r = await roundOn(six("missing.txt"));
      const missing = r.out.find((o) => String(o.input.file_path).endsWith("missing.txt"))!;
      const others = r.out.filter((o) => o !== missing);
      const othersOk = others.every((o) => !o.isError && o.text.includes("I am"));
      const named = /Beta/.test(missing.text) || missing.text.includes("home/Beta/work/missing.txt");
      if (!othersOk || !missing.isError || !named) fail(`the others ${othersOk ? "fine" : "not all fine"}; the missing one: isError ${missing.isError}, "${short(missing.text, 160)}"`);
      return `the other five returned; the missing one failed: "${short(missing.text, 160)}"`;
    });

    await step(WORK_ROUND_MIXED_STEP, async () => {
      const r = await roundOn([
        { tool: "Read", input: { file_path: "home/Alpha/work/r1.txt" } },
        { tool: "Grep", input: { pattern: "on Beta", path: "home/Beta/work" } },
        { tool: "Glob", input: { pattern: "r*.txt", path: "home/Beta/work" } },
        { tool: "Bash", input: { command: "cd home/Beta/work && cat r3.txt", description: "read r3" } },
      ]);
      const [read, grep, glob, sh] = r.out as [Out, Out, Out, Out];
      const ok = read.text.includes("on Alpha") && grep.text.includes("r1.txt") && glob.text.includes("r2.txt") && sh.text.includes("I am home/Beta/work/r3.txt on Beta");
      if (!ok) fail(r.out.map((o) => `${o.tool}: ${short(o.text, 80)}`).join("; "));
      return `Read on Alpha, Grep, Glob and Bash on Beta in one round: each result right (turn ${ms(r.wall)})`;
    });

    await step(WORK_ROUND_ORDER_STEP, async () => {
      await helper!.request("fs.write", { rel: "work/order.txt", text: "old\n" });
      const fresh = `new-${randomBytes(4).toString("hex")}`;
      const r = await roundOn([
        { tool: "Write", input: { file_path: "home/Beta/work/order.txt", content: `${fresh}\n` } },
        { tool: "Read", input: { file_path: "home/Beta/work/order.txt" } },
      ]);
      const [w, rd] = r.out as [Out, Out];
      const sawNew = rd.text.includes(fresh), sawOld = rd.text.includes("old");
      const rule = sawNew ? "in order: the Read saw the Write (a write isn't run together with the round's other calls)" : sawOld ? "the Read ran before or beside the Write and saw the old text" : `neither (${short(rd.text, 80)})`;
      if (w.isError || !sawNew) return `FINDING: ${rule}; Write ${w.isError ? `refused: ${short(w.text, 80)}` : "ok"}`;
      return rule;
    });

    await step(WORK_ROUND_PICTURES_STEP, async () => {
      const sums = pictures();
      await one("Bash", { command: "cp home/Alpha/work/pic.png home/Beta/work/round-pic.png", description: "a picture to Beta" }).catch(() => undefined);
      const calls = [
        { tool: "Read", input: { file_path: "home/Alpha/work/r1.txt" } },
        { tool: "Read", input: { file_path: "home/Alpha/work/pic.png" } },
        { tool: "Read", input: { file_path: "home/Beta/work/r1.txt" } },
        { tool: "Read", input: { file_path: "home/Beta/work/round-pic.png" } },
      ];
      const { out, wall } = await roundOn(calls);
      const kinds = out.map((o) => `${String(o.input.file_path)}: ${o.images.length > 0 ? imageSaid(o, sums["pic.png"]) : `${o.isError ? "error" : "text"} "${short(o.text, 140)}"`}`);
      const textsRight = out[0]!.text.includes("on Alpha") && out[2]!.text.includes("on Beta");
      const alphaPic = out[1]!.images.length === 1 && out[1]!.images[0]!.sha256 === sums["pic.png"];
      if (!textsRight || !alphaPic) fail(`the round's results: ${kinds.join("; ")}`);
      const detail = `one round of four Reads (${wall} ms): ${kinds.join("; ")}`;
      if (out[3]!.images.length !== 1 || out[3]!.images[0]!.sha256 !== sums["pic.png"]) fail(`the picture on Beta: ${detail}`);
      return detail;
    });

    await step(WORK_ROUND_LOST_STEP, async () => {
      const going = roundOn([
        { tool: "Read", input: { file_path: "home/Alpha/work/r1.txt" } },
        { tool: "Bash", input: { command: "cd home/Beta/work && sleep 8 && echo late", description: "a slow one" } },
        { tool: "Read", input: { file_path: "home/Beta/work/r2.txt" } },
        { tool: "Read", input: { file_path: "home/Alpha/work/r2.txt" } },
      ], 180_000).catch((e: Error) => e);
      await sleep(3_000);
      await helper!.request("engine.stop", { hard: true });
      const r = await going;
      enginePid = Number((await helper!.request("engine.start")).pid);
      await online(90_000);
      if (r instanceof Error) throw new Failed(`the turn didn't go on: ${r.message}`);
      const [a1, sh, b2, a2] = r.out as [Out, Out, Out, Out];
      const alphaOk = a1.text.includes("on Alpha") && a2.text.includes("on Alpha");
      const shClear = sh.isError && /offline|lost|unreach|closed/i.test(sh.text);
      if (!alphaOk || !shClear) fail(`Alpha reads ${alphaOk ? "fine" : `"${short(a1.text, 60)}" / "${short(a2.text, 60)}"`}; Beta's Bash: isError ${sh.isError}, "${short(sh.text, 120)}"; Beta's Read: "${short(b2.text, 80)}"`);
      return `the Alpha reads returned; Beta's command failed "${short(sh.text, 100)}"; Beta's read ${b2.isError ? `failed "${short(b2.text, 80)}"` : "had already returned"}; the turn ended (${ms(r.wall)}); Beta back online afterwards`;
    });
  }
}

/** (f) always: everything this run started or made, on both Macs, ended and removed, each named. */
async function cleanup(): Promise<void> {
  for (const cl of opened) cl.close();
  const removedThere: string[] = [];
  // FIRST: this Mac's keychain search list exactly as it was (before anything else can fail or be cut short).
  restoreSearchList();
  // The helper's session ends as a dropped ssh connection ends it (the control connection closed, its stdin ended): the
  // helper cleans up on its own (its stdin-end path). Then the peer is looked at again until the root and our pids are
  // gone, up to 15 s.
  const plan = peerCleanupPlan({ madeRoot, root: peerRoot, pids: [enginePid, helperPid] });
  /** The pids of this run still running on the peer (each checked by its whole command line, pidIsOurs). */
  const oursLeft = (): number[] => plan.pids.filter((pid) => pidIsOurs(onPeer(`ps -o args= -p ${pid}`).stdout, plan.removeRoot!));
  const rootLeft = () => plan.removeRoot !== undefined && onPeer(`test -e ${shq(plan.removeRoot)}`).code === 0;
  const settle = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (!rootLeft() && oursLeft().length === 0) return true;
    return !rootLeft() && oursLeft().length === 0;
  };
  if (helper !== undefined) {
    helper.close();
    if (master !== undefined && controlPath !== undefined) run(sshControlArgv(peer!, controlPath, "exit"));
    helper.proc.stdin?.end();
    const h = helper.proc;
    for (let i = 0; i < 300 && h.exitCode === null && h.signalCode === null; i++) await sleep(100);
    if (plan.removeRoot !== undefined) {
      cleanedOnItsOwn = await settle(15_000);
      say(cleanedOnItsOwn
        ? `the peer cleaned up on its own when its ssh session ended: ${plan.removeRoot} is gone, and no process of ours is left (pids ${plan.pids.join(", ")})`
        : `the peer did NOT clean up on its own within 15 s of its ssh session ending: ${rootLeft() ? `${plan.removeRoot} is still there` : "the root is gone"}${oursLeft().length > 0 ? `, pid(s) ${oursLeft().join(", ")} still running` : ""}; cleaning up from here`);
      if (cleanedOnItsOwn) removedThere.push(`${plan.removeRoot} and the engine (by the helper, when its session ended)`);
    }
  }
  for (const s of shimsHere.splice(0)) s.close();
  if (master !== undefined && master.exitCode === null && master.signalCode === null) master.kill("SIGTERM");
  // What the helper left: only if this run made the root. Its processes ended by their pids (each checked by its whole
  // command line, TERM, a wait, then KILL, checked again), then the root removed by its literal path while it still holds
  // this run's id, then looked at once more.
  if (plan.removeRoot !== undefined && (rootLeft() || oursLeft().length > 0)) {
    for (const pid of oursLeft()) { onPeer(`kill -TERM ${pid}`); removedThere.push(`pid ${pid} (TERM)`); }
    for (let i = 0; i < 20 && oursLeft().length > 0; i++) await sleep(500);
    for (const pid of oursLeft()) { onPeer(`kill -KILL ${pid}`); removedThere.push(`pid ${pid} (KILL)`); }
    const id = `${plan.removeRoot}/run-id`;
    onPeer(`if [ "$(cat ${shq(id)} 2>/dev/null)" = ${shq(runId)} ]; then rm -rf -- ${shq(plan.removeRoot)}; fi`);
    const clean = await settle(5_000);
    say(clean ? `verified on the peer: ${plan.removeRoot} is gone and no process of ours is left` : `NOT clean on the peer: ${rootLeft() ? `${plan.removeRoot} is still there` : "the root is gone"}${oursLeft().length > 0 ? `, pid(s) ${oursLeft().join(", ")} still running` : ""}`);
    if (clean) removedThere.push(plan.removeRoot);
    else cleanedOnItsOwn = false;
  } else if (!madeRoot && peerRoot !== undefined) say(`${peerRoot} wasn't made by this run: nothing there was removed or signalled`);
  if (alphaProc?.pid !== undefined && alphaProc.exitCode === null) {
    alphaProc.kill("SIGTERM");
    for (let i = 0; i < 100 && alphaProc.exitCode === null && alphaProc.signalCode === null; i++) await sleep(100);
    if (alphaProc.exitCode === null && alphaProc.signalCode === null) alphaProc.kill("SIGKILL");
    removedHere.push(`Alpha's engine (pid ${alphaProc.pid})`);
  }
  fake?.close();
  if (keychainMade) { spawnSync("/usr/bin/security", ["delete-keychain", keychain], { stdio: "ignore" }); removedHere.push(keychain); }
  // The search list once more after the delete, and checked: it must equal the one read before the run.
  restoreSearchList();
  if (savedSearchList !== undefined) {
    const now = parseKeychainList(run(["/usr/bin/security", "list-keychains", "-d", "user"]).stdout);
    searchListBack = now.join("\n") === savedSearchList.join("\n");
    say(searchListBack ? "this Mac's keychain search list is as it was before the run (checked)" : "this Mac's keychain search list is NOT as it was before the run");
  }
  if (sim && peerRoot !== undefined) rmSync(join(peerRoot, ".."), { recursive: true, force: true });
  rmSync(local, { recursive: true, force: true });
  removedHere.push(local);
  say(`removed on the peer: ${removedThere.join(", ") || "nothing"}`);
  say(`removed here: ${removedHere.join(", ")}`);
}

/** Puts this Mac's keychain search list back exactly as it was read before the run (a no-op before that). */
function restoreSearchList(): void {
  if (savedSearchList === undefined) return;
  spawnSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...savedSearchList], { stdio: "ignore" });
}

let code = 1;
let searchListBack: boolean | undefined;
let finishing: Promise<never> | undefined;
/** One ending only, whoever comes first (the run's end, SIGINT, SIGTERM, SIGHUP): the cleanup, then the whole report,
 *  then the exit. */
const finish = (exitCode: number, why?: string): Promise<never> => finishing ??= (async () => {
  if (why !== undefined) say(`stopped: ${why}`);
  try { await cleanup(); } catch (e) { say(`the cleanup itself failed: ${(e as Error).message}`); cleanedOnItsOwn = false; }
  console.log(modeLine(mode, sim));
  for (const r of rows) console.log(`| ${r.status} | ${r.name} | ${r.detail} |`);
  console.log(cleanedOnItsOwn === undefined ? "cleanup: no helper was started" : cleanedOnItsOwn ? "cleanup: the peer cleaned up on its own when its ssh session ended (verified: root gone, no process of ours)" : "cleanup: the peer did NOT clean up on its own; see the lines above");
  if (searchListBack !== undefined) console.log(`keychain search list on this Mac: ${searchListBack ? "as before the run (checked)" : "NOT as before the run"}`);
  const failed = cleanedOnItsOwn === false || searchListBack === false;
  process.exit(failed ? 1 : exitCode);
})();
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { gate.stop(); void finish(sig === "SIGINT" ? 130 : 143, `${sig}`); });
try {
  code = await main();
} catch (e) {
  say(`stopped: ${(e as Error).message}`);
}
await finish(code);

/** A PNG of `w` x `h` RGB pixels, stored (no compression filter beyond deflate). */
function makePng(w: number, h: number, px: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r! & 0xff; raw[o + 1] = g! & 0xff; raw[o + 2] = b! & 0xff;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

function crc32(b: Buffer): number {
  let c = ~0;
  for (const byte of b) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** A one-page PDF with one line of text. */
function minimalPdf(text: string): Buffer {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${`BT /F1 12 Tf 20 50 Td (${text}) Tj ET`.length} >>\nstream\nBT /F1 12 Tf 20 50 Td (${text}) Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
