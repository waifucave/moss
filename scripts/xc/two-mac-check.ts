// Bots across computers over a real network: two Macs, one engine on each, paired over Tailscale, driven from this Mac
// over ssh (lane XC). The `computers` acceptance unit (scripts/acceptance/run.ts `computersRun`) proves the same rows with
// both engines on one machine; this runs the rows a real link changes, by the same step names and checks
// (scripts/acceptance/computers-step.ts `TWO_MAC_STEPS`), with Beta's engine on the second Mac.
//
//   scripts/pinned-bun scripts/xc/two-mac-check.ts --peer <ssh host> --look
//       (a) look only: the peer's CPU, macOS version, free disk and firewall, and this Mac's firewall; then stop.
//   scripts/pinned-bun scripts/xc/two-mac-check.ts --peer <ssh host> [--build] [--peer-bin <file>] [--link-bin <file>]
//       (a) the look, (b) the helper (scripts/xc/peer.ts, compiled here for this Mac's CPU) and the link sidecar copied into
//       ~/moss-xc-test on the peer with scp, (c) Alpha's engine here and Beta's there, each on its own temp home and a
//       throwaway keychain file, no app and no window, (d) paired over the Tailscale addresses, (e) the checks, (f) always,
//       also on a failure: Beta's engine ended by the pid its helper started, ~/moss-xc-test removed by that literal path,
//       and what was removed printed.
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
// The hard limits (two-mac-limits.ts), on both Macs, in code: no installed MOSS or Clover, ~/.moss, ~/.clover,
// /Applications, launch agent or login keychain is ever named in a command or a path; ssh and scp run with BatchMode=yes
// only; no process is ever ended by name; a link binds loopback or one Tailscale address; the run stops before starting
// anything when either Mac's firewall is on (an unsigned listener would raise a dialog); tokens travel only inside the
// helper's channel and every log line is redacted.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSocket } from "node:dgram";
import { DEFAULT_LEVEL, MOSS_PROTOCOL_VERSION, programAnswerKeyStatement, programCardAnswerSigningInput } from "../../packages/protocol/src/index";
import { HARNESS_TOKEN_FILE } from "../../packages/core/src/platform/pair/run-files";
import { USAGE_INERT_ENV } from "../../packages/core/src/usage/wiring";
import { hello, type MossClient } from "../acceptance/client";
import { BETA_NOTE, COMPUTERS_BASH_STEP, COMPUTERS_PAIR_STEP, TWO_MAC_BACK_STEP, TWO_MAC_FOLDER_STEP, TWO_MAC_FWD_LOST_STEP, TWO_MAC_LATENCY_STEP, TWO_MAC_LOST_STEP, TWO_MAC_STEPS, lostWrong, type Seen } from "../acceptance/computers-step";
import { startFakeAnthropic, type FakeProvider } from "../acceptance/fake-anthropic";
import { settingsWithFake } from "../acceptance/state";
import { ownTurnEvents } from "../acceptance/turn-end";
import { coreEndpoint } from "../acceptance/win";
import { LOOK_COMMAND, PEER_ROOT_NAME, forbiddenProblem, forwardSpec, insideRoot, linkBindProblem, lookStops, modeLine, parseLook, peerRootFor, pidIsOurs, redact, scpArgv, shq, sshArgv, sshControlArgv, sshMasterArgv, sshMuxArgv, type LinkMode, type Look } from "./two-mac-limits";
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
if (args.includes("--via") && arg("--via") !== "ssh") { console.error("two-mac-check: --via takes ssh (the default); --direct is the other mode"); process.exit(2); }
if (peer === undefined) { console.error("two-mac-check: --peer <ssh host> | localhost-sim"); process.exit(2); }

const secrets: string[] = [];
const say = (s: string) => console.error(`two-mac-check: ${redact(s, secrets)}`);
class Failed extends Error {}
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
type Status = "PASS" | "FAIL" | "BLOCKED" | "SKIP";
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
    const r = spawnSync(process.execPath, ["build", "--compile", join(import.meta.dir, "peer.ts"), "--outfile", peerBin], { cwd: REPO, stdio: "inherit" });
    if (r.status !== 0) fail("the peer helper's compile failed");
  }
  if (!existsSync(linkBin)) fail(`no link sidecar at ${linkBin}: build it with --build (AC power) or pass --link-bin`);
  if (!sim && (peerBin === undefined || !existsSync(peerBin))) fail("no compiled peer helper: --build (AC power) or --peer-bin <file>");

  // (b) the copy: ~/moss-xc-test on the peer (a moss-xc-test folder in the temp folder for the dry run).
  const rootOf = sim ? { root: join(mkdtempSync(join(realpathSync(tmpdir()), "xc2m-peer-")), PEER_ROOT_NAME) } : peerRootFor(p.home);
  if ("why" in rootOf) fail(rootOf.why);
  peerRoot = (rootOf as { root: string }).root;
  if (onPeer(`mkdir -m 700 ${shq(peerRoot)}`).code !== 0) fail(`couldn't make ${peerRoot} on the peer (is one there from an earlier run? remove it first)`);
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
  const helperBase = ["helper", "--root", peerRoot, "--name", "Beta", "--bind", peerAddr!, "--port", String(betaPort), ...(sim ? ["--sim"] : [])];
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
    helperArgv = sshMuxArgv(peer!, controlPath, [`${peerRoot}/moss-xc-peer`, ...helperBase, "--fwd-exit", `${P1}:${betaPort}`, "--fwd-entry", `${alphaPort}:${P2}`].map(shq).join(" "));
    say(`forwards on the one ssh connection: -L ${fwd.L}, -R ${fwd.R} (loopback ends on both Macs)`);
  } else {
    helperArgv = sim
      ? (peerBin !== undefined ? [`${peerRoot}/moss-xc-peer`, ...helperBase] : [process.execPath, join(import.meta.dir, "peer.ts"), ...helperBase])
      : sshArgv(peer!, [`${peerRoot}/moss-xc-peer`, ...helperBase].map(shq).join(" "));
  }
  const proc = spawn(helperArgv[0]!, helperArgv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
  helper = new Helper(proc, local);
  const ready = await Promise.race([helper.ready, sleep(30_000).then(() => fail("the peer's helper never said it was ready"))]);
  helperPid = ready.pid;
  enginePid = Number((await helper.request("engine.start")).pid);
  say(`Beta's engine started by the helper (helper pid ${helperPid}, engine pid ${enginePid})`);

  // Alpha: this Mac's engine, from source, on its own temp home, the throwaway keychain file and the fake model provider.
  const alphaUser = join(local, "alpha-user");
  const alphaHome = join(alphaUser, "moss-home");
  for (const d of [alphaHome, join(local, "tmp"), join(local, "kc")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  const made = spawnSync("/usr/bin/security", ["create-keychain", "-p", "moss-throwaway-test-keychain", keychain], { encoding: "utf8" });
  if (made.status !== 0) fail("couldn't make the throwaway keychain file");
  keychainMade = true;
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
  type Card = { id: string; hash: string; kind: string; computer?: string | null; binds?: { computer?: string }; options: { id: string; kind: string; remember?: string }[] };
  const cards = async (cl: MossClient) => (await cl.request<{ cards: Card[] }>("card.list")).cards;
  const approve = async (cl: MossClient, card: Card) => {
    const option = card.options.find((x) => x.kind === "approve") ?? fail(`card ${card.kind} has no approve option`);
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
  try {
    const t0 = Date.now();
    const begun = await c.request<{ qr: string }>("device.pair.begin", {});
    await betaApp.request("device.pair.join", { code: begun.qr });
    const wa = await until("Alpha's terminal hearing the four words", 60_000, () => ta.words[0]);
    const wb = await until("Beta's terminal hearing the four words", 60_000, () => tb.words[0]);
    if (wa.join(" ") !== wb.join(" ")) fail("the two terminals heard different words");
    for (const [cl, who] of [[c, "Alpha"], [betaApp, "Beta"]] as const) {
      const card = await until(`${who}'s add card`, 60_000, async () => (await cards(cl)).find((k) => JSON.stringify(k).includes(wa.join(" "))));
      await approve(cl, card);
    }
    await bothAt("automatic");
    await online();
    record(COMPUTERS_PAIR_STEP, "PASS", `paired over ${sim ? "loopback" : "Tailscale"} (${hereAddr} and ${peerAddr}) in ${((Date.now() - t0) / 1000).toFixed(1)} s; Beta online on Alpha`);
  } catch (e) {
    record(COMPUTERS_PAIR_STEP, "FAIL", (e as Error).message);
    throw e;
  }

  // (e) the checks: a bot on Alpha, on Beta, in real turns on the fake provider.
  const turn = async (text: string, bound: number, answer?: (card: Card) => Promise<void>) => {
    const known = new Set((await cards(c).catch(() => [])).map((k) => k.id));
    const sent = await c.request<{ seq: number }>("session.send", { id: bot, message: { text, clientMessageId: randomUUID() } }, 30_000);
    return until(`the turn after "${text.slice(0, 40)}"`, bound, async () => {
      for (const card of await cards(c).catch(() => [] as Card[])) {
        if (known.has(card.id)) continue;
        known.add(card.id);
        await (answer ?? ((k: Card) => approve(c, k)))(card);
      }
      const all = (await c.request<{ events: { type?: unknown; seq?: unknown }[] }>("session.history", { id: bot, limit: 500 })).events;
      return ownTurnEvents(all, sent.seq, text);
    }, 300);
  };
  const callOn = async (tool: string, input: Record<string, unknown>, bound = 150_000, answer?: (card: Card) => Promise<void>): Promise<Seen | undefined> => {
    const asked = fake!.requests.length;
    await turn(`ACCEPTANCE-CALL ${tool} ${JSON.stringify(input)}`, bound, answer);
    return fake!.requests.slice(asked).map((r) => r.toolResult).find((r): r is Seen => r !== undefined);
  };
  const step = async (name: string, body: () => Promise<string>) => {
    try { record(name, "PASS", await body()); } catch (e) { record(name, e instanceof Failed ? "FAIL" : "BLOCKED", (e as Error).message); }
  };
  await helper.request("fs.write", { rel: "project/notes.md", text: `${BETA_NOTE}\n` });
  const betaReal = String((await helper.request("fs.realpath", { rel: "project" })).path);

  await step(COMPUTERS_BASH_STEP, async () => {
    const r = await callOn("Bash", { command: "cd home/Beta/project && pwd && cat notes.md", description: "where am I" });
    if (r === undefined || r.isError || !r.text.includes(betaReal) || !r.text.includes(BETA_NOTE)) fail(`the output doesn't show Beta's folder and file (${r?.text.slice(0, 400) ?? "no result"})`);
    return `ran in ${betaReal} on Beta; its pwd and its file in the output`;
  });

  // MOSS on Alpha (the app role, surface moss) with its own answer key, as the computers unit registers it: a card naming
  // Beta, raised on Alpha, is answered with it, and Beta checks the signature.
  const mossHello = await hello(coreEndpoint(alphaHome), "app", tokenHere("app.token"), "MOSS two-mac", MOSS_PROTOCOL_VERSION, { surface: "moss" });
  const mossApp = mossHello.client;
  opened.push(mossApp);
  const alphaDevice = String(mossHello.result["device"] ?? "") || fail("MOSS's hello on Alpha named no device");
  const mossKey: KeyObject = generateKeyPairSync("ed25519").privateKey;
  const mossPub = Buffer.from(String(createPublicKey(mossKey).export({ format: "jwk" }).x), "base64url").toString("base64");
  const regSig = sign(null, Buffer.from(programAnswerKeyStatement({ device: alphaDevice, program: "moss", publicKey: mossPub, held: "none", alg: "ed25519" })), mossKey).toString("base64");
  await mossApp.request("device.programKey.set", { publicKey: mossPub, held: "none", alg: "ed25519", signature: regSig });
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
  if (!forwarded) record(TWO_MAC_FWD_LOST_STEP, "SKIP", sim ? "the dry run's engines dial each other directly: no forward is in their path (the shims and a dropped relay are proven by udp-over-tcp.test.ts)" : "--direct has no forward");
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
  void tb;
  return rows.every((r) => r.status === "PASS" || r.status === "SKIP") && rows.length === TWO_MAC_STEPS.length ? 0 : 1;
}

/** (f) always: everything this run started or made, on both Macs, ended and removed, each named. */
async function cleanup(): Promise<void> {
  for (const cl of opened) cl.close();
  const removedThere: string[] = [];
  // The helper's session ends as a dropped ssh connection ends it (the control connection closed, its stdin ended): the
  // helper cleans up on its own (its stdin-end path). Then a fresh look on the peer verifies it: the root gone, and no
  // process of ours left there.
  if (helper !== undefined) {
    helper.close();
    if (master !== undefined && controlPath !== undefined) run(sshControlArgv(peer!, controlPath, "exit"));
    helper.proc.stdin?.end();
    const h = helper.proc;
    for (let i = 0; i < 300 && h.exitCode === null && h.signalCode === null; i++) await sleep(100);
    await sleep(2_000);
    if (peerRoot !== undefined) {
      const rootLeft = onPeer(`test -e ${shq(peerRoot)}`).code === 0;
      const pids = [enginePid, helperPid].filter((x): x is number => x !== undefined && Number.isInteger(x) && x > 1);
      const left = pids.length === 0 ? "" : onPeer(`ps -o pid= -p ${pids.join(",")}`).stdout.trim();
      cleanedOnItsOwn = !rootLeft && left === "";
      say(cleanedOnItsOwn
        ? `the peer cleaned up on its own when its ssh session ended: ${peerRoot} is gone, and no process of ours is left (pids ${pids.join(", ")})`
        : `the peer did NOT clean up on its own when its ssh session ended: ${rootLeft ? `${peerRoot} is still there` : "the root is gone"}${left !== "" ? `, pid(s) ${left.split(/\s+/).join(", ")} still running` : ""}; cleaning up from here`);
      if (cleanedOnItsOwn) removedThere.push(`${peerRoot} and the engine (by the helper, when its session ended)`);
    }
  }
  for (const s of shimsHere.splice(0)) s.close();
  if (master !== undefined && master.exitCode === null && master.signalCode === null) master.kill("SIGTERM");
  // The helper gone without cleaning up: ssh ends ITS processes by their pids, each checked against its program first,
  // and removes the root by its literal path.
  if (peerRoot !== undefined && onPeer(`test -e ${shq(peerRoot)}`).code === 0) {
    for (const pid of [enginePid, helperPid]) {
      if (pid === undefined || !Number.isInteger(pid) || pid <= 1) continue;
      const comm = onPeer(`ps -o comm= -p ${pid}`).stdout;
      if (pidIsOurs(comm, `${peerRoot}/moss-xc-peer`) || (sim && /bun|peer\.ts/.test(comm) && pid !== process.pid)) {
        onPeer(`kill -TERM ${pid}`);
        removedThere.push(`pid ${pid}`);
      }
    }
    onPeer(`/usr/bin/security delete-keychain ${shq(`${peerRoot}/kc/xc.keychain-db`)} 2>/dev/null; rm -rf -- ${shq(peerRoot)}`);
    removedThere.push(peerRoot);
  }
  if (alphaProc?.pid !== undefined && alphaProc.exitCode === null) {
    alphaProc.kill("SIGTERM");
    for (let i = 0; i < 100 && alphaProc.exitCode === null && alphaProc.signalCode === null; i++) await sleep(100);
    if (alphaProc.exitCode === null && alphaProc.signalCode === null) alphaProc.kill("SIGKILL");
    removedHere.push(`Alpha's engine (pid ${alphaProc.pid})`);
  }
  fake?.close();
  if (keychainMade) { spawnSync("/usr/bin/security", ["delete-keychain", keychain], { stdio: "ignore" }); removedHere.push(keychain); }
  if (sim && peerRoot !== undefined) rmSync(join(peerRoot, ".."), { recursive: true, force: true });
  rmSync(local, { recursive: true, force: true });
  removedHere.push(local);
  say(`removed on the peer: ${removedThere.join(", ") || "nothing"}`);
  say(`removed here: ${removedHere.join(", ")}`);
}

let code = 1;
process.on("SIGINT", () => { void cleanup().finally(() => process.exit(130)); });
try {
  code = await main();
} catch (e) {
  say(`stopped: ${(e as Error).message}`);
} finally {
  await cleanup();
}
console.log(modeLine(mode, sim));
for (const r of rows) console.log(`| ${r.status} | ${r.name} | ${r.detail} |`);
console.log(cleanedOnItsOwn === undefined ? "cleanup: no helper was started" : cleanedOnItsOwn ? "cleanup: the peer cleaned up on its own when its ssh session ended (verified: root gone, no process of ours)" : "cleanup: the peer did NOT clean up on its own; cleaned from here");
if (cleanedOnItsOwn === false) code = 1;
process.exit(code);
