// The two-Mac check's helper on the peer (scripts/xc/two-mac-check.ts): the one program the check runs there, built on
// the controlling Mac for the peer's CPU and copied into ~/moss-xc-test (the peer downloads nothing). Two modes:
//
//   moss-xc-peer helper --root <dir> --run-id <hex> --name <computer> --bind <addr> --port <n> [--sim]
//                       [--fwd-exit <tcp>:<udp>] [--fwd-entry <udp>:<tcp>]
//       (the --fwd-* shims: the default mode's ends of the ssh forwards on this Mac, loopback only, udp-over-tcp.ts)
//       speaks JSON lines on stdin/stdout (over ssh, or a pipe in the dry run): starts and stops ONE test engine as its
//       child, carries the controller's connections to that engine's socket (so the engine's app-role check, which
//       takes its run's own process, sees this helper), and reads or writes files only inside <root>/user. It takes
//       <root> only when <root>/run-id holds this run's id (the controller writes it right after making the folder).
//       When stdin ends (the ssh session dropped, the controller died), or on SIGHUP or SIGTERM, it cleans up on its
//       own: the engine ended by its own pid, <root> removed by its literal path, still only on that id.
//   moss-xc-peer engine --root <dir>
//       the test engine itself: the acceptance daemon (scripts/acceptance/daemon.ts) on the environment the helper gives
//       it, a temp home, its named secrets in files there (no keychain at all), its link sidecar bound to <addr>:<port>,
//       no app and no window.
//
// The limits (two-mac-limits.ts) hold here too: <root> is exactly ~/moss-xc-test (or, with --sim, a folder of that name in
// the temp folder), every path is checked inside it and against the forbidden list, the only process ever signalled is
// the engine this helper started (its pid), no `security` command runs, and a token leaves only inside the channel.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { forbiddenProblem, insideRoot, linkBindProblem, PEER_ROOT_NAME } from "./two-mac-limits";

const mode = process.argv.find((a) => a === "helper" || a === "engine");
if (mode === "engine") {
  // The acceptance daemon reads its whole setup from the environment the helper built; nothing else runs here.
  await import("../acceptance/daemon");
} else if (mode === "helper") {
  await helper();
} else {
  console.error("moss-xc-peer: helper or engine");
  process.exit(2);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** The root this helper may use, or exits: exactly ~/moss-xc-test, or with --sim a moss-xc-test folder in the temp folder. */
function checkedRoot(): string {
  const root = arg("--root") ?? "";
  const sim = process.argv.includes("--sim");
  const want = sim ? undefined : join(homedir(), PEER_ROOT_NAME);
  const tmp = realpathSync(tmpdir());
  const ok = sim ? insideRoot(root, tmp) && root.endsWith(`/${PEER_ROOT_NAME}`) : root === want;
  if (!ok || forbiddenProblem(root) !== undefined) {
    console.error(`moss-xc-peer: refusing the root ${root}`);
    process.exit(2);
  }
  return root;
}

async function helper(): Promise<void> {
  const root = checkedRoot();
  const name = arg("--name") ?? "";
  const bind = arg("--bind") ?? "";
  const port = arg("--port") ?? "";
  if (!/^[A-Za-z][A-Za-z0-9 -]{0,31}$/.test(name) || linkBindProblem(bind) !== undefined || !/^\d{4,5}$/.test(port)) {
    console.error(`moss-xc-peer: refusing --name/--bind/--port (${linkBindProblem(bind) ?? "a bad name or port"})`);
    process.exit(2);
  }
  // The default mode's shims on this end of the ssh forwards (udp-over-tcp.ts), all on loopback: the exit takes the
  // `-L` forward's TCP on <tcp> and gives its datagrams to this engine's link on <udp>; the entry is the other engine's
  // link port here (<udp>), framed onto the `-R` forward's TCP on <tcp>.
  const shims: { close(): void }[] = [];
  const pair = (v: string | undefined): [number, number] | undefined => {
    const m = /^(\d{4,5}):(\d{4,5})$/.exec(v ?? "");
    return m === null ? undefined : [Number(m[1]), Number(m[2])];
  };
  const fwdExit = pair(arg("--fwd-exit")), fwdEntry = pair(arg("--fwd-entry"));
  if ((arg("--fwd-exit") !== undefined && fwdExit === undefined) || (arg("--fwd-entry") !== undefined && fwdEntry === undefined) || (bind !== "127.0.0.1" && (fwdExit !== undefined || fwdEntry !== undefined))) {
    console.error("moss-xc-peer: refusing --fwd-exit/--fwd-entry (two ports each, loopback links only)");
    process.exit(2);
  }
  try {
    const { entry, exit } = await import("./udp-over-tcp");
    if (fwdExit !== undefined) shims.push(await exit(fwdExit[0], fwdExit[1]));
    if (fwdEntry !== undefined) shims.push(await entry(fwdEntry[0], fwdEntry[1]));
  } catch (e) {
    console.error(`moss-xc-peer: a forward's shim couldn't bind (a port in use here; run again): ${(e as Error).message}`);
    process.exit(3);
  }
  // The root is this run's only when the controller made it and wrote this run's id in it (`run-id`, its first act
  // after `mkdir`): a root without that id (another run's, or a folder of the person's own) is refused and never
  // removed, and this helper removes the root only on that same proof.
  const runId = arg("--run-id") ?? "";
  let marked = "";
  try { marked = readFileSync(join(root, "run-id"), "utf8").trim(); } catch { /* none */ }
  if (!/^[0-9a-f]{16,64}$/.test(runId) || marked !== runId) {
    console.error(`moss-xc-peer: ${root} isn't this run's (no run-id matching --run-id): refusing it, and touching nothing`);
    for (const s of shims.splice(0)) s.close();
    process.exit(2);
  }
  const user = join(root, "user");
  const mossHome = join(user, "moss-home");
  for (const d of [user, join(root, "tmp")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  // No keychain on this Mac at all: the engine keeps its named secrets in plain files in its temp MOSS home
  // (MOSS_ACCEPTANCE_SECRETS_DIR, startDaemon's `secrets` seam), and MOSS_TEST_KEYCHAIN names a file that is never
  // made, so any other way to a keychain throws before it opens one (auth/login-keychain.ts `resolveKeychain`). No
  // `security` command ever runs here, so the person's keychain search list is never touched.
  const noKeychain = join(root, "no-keychain", "never-made.keychain-db");
  const service = `com.waifucave.moss.core.test.xc-${randomBytes(4).toString("hex")}`;
  const self = import.meta.path.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, import.meta.path];
  let engine: ChildProcess | undefined;
  const conns = new Map<number, Socket>();
  // Once stdin ended (the ssh session dropped) nothing more is sent: stdout may be closed under us, and a write to it
  // must never stop the cleanup.
  let sending = true;
  process.stdout.on("error", () => { sending = false; });
  const send = (m: Record<string, unknown>) => {
    if (!sending) return;
    try { process.stdout.write(`${JSON.stringify(m)}\n`); } catch { sending = false; }
  };
  /** A path inside <root>/user from a relative one, or undefined. */
  const inUser = (rel: unknown): string | undefined => {
    if (typeof rel !== "string" || rel.startsWith("/") || rel.split("/").includes("..")) return undefined;
    const p = normalize(join(user, rel));
    return insideRoot(p, user) && forbiddenProblem(p) === undefined ? p : undefined;
  };

  const startEngine = (): number => {
    if (engine !== undefined && engine.exitCode === null && engine.signalCode === null) throw new Error("the engine is already running");
    const env: Record<string, string> = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8", HOME: user, TMPDIR: join(root, "tmp"),
      MOSS_HOME: mossHome, MOSS_ACCEPTANCE_USER_HOME: user, MOSS_ACCEPTANCE_RUN_PID: String(process.pid),
      MOSS_KEYCHAIN_SERVICE: service, MOSS_TEST_KEYCHAIN: noKeychain, MOSS_ACCEPTANCE_SECRETS_DIR: join(mossHome, "secret-files"),
      MOSS_ACCEPTANCE_COMPUTER_NAME: name, MOSS_ACCEPTANCE_LINK_BIN: join(root, "moss-link"),
      MOSS_ACCEPTANCE_LINK_HOST: bind, MOSS_ACCEPTANCE_LINK_PORT: port,
      // Usage-inert (packages/core/src/usage/wiring.ts USAGE_INERT_ENV): it never reads the peer user's own agents' usage.
      MOSS_USAGE_SOURCES: "off", MOSS_USAGE_BACKGROUND: "off", MOSS_USAGE_CATCH_UP: "off",
    };
    const log = join(root, "engine.log");
    const out = Bun.file(log).writer();
    // `--root <root>` on the engine's command line too, so the controller's pid check (pidIsOurs) can tell it is this run's.
    const child = spawn(self[0]!, [...self.slice(1), "engine", "--root", root], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (b: Buffer) => { out.write(b); out.flush(); });
    child.stderr?.on("data", (b: Buffer) => { out.write(b); out.flush(); });
    engine = child;
    return child.pid!;
  };
  /** Ends the engine this helper started, by its pid (never by name): `hard` is SIGKILL at once (the link lost mid-call). */
  const stopEngine = async (hard: boolean): Promise<boolean> => {
    const e = engine;
    if (e === undefined || e.pid === undefined || e.exitCode !== null || e.signalCode !== null) return false;
    e.kill(hard ? "SIGKILL" : "SIGTERM");
    for (let i = 0; i < 100 && e.exitCode === null && e.signalCode === null; i++) await Bun.sleep(100);
    if (e.exitCode === null && e.signalCode === null) e.kill("SIGKILL");
    for (const s of conns.values()) s.destroy();
    conns.clear();
    return true;
  };
  let cleaning: Promise<string[]> | undefined;
  /** Everything this helper made, gone (once, whoever asks first: the cleanup request, stdin's end, SIGHUP, SIGTERM):
   *  what it removed, each by its literal path. The root goes only while it still carries this run's id. */
  const cleanup = (): Promise<string[]> => cleaning ??= (async () => {
    const removed: string[] = [];
    if (await stopEngine(false)) removed.push(`the engine (pid ${engine?.pid})`);
    for (const s of shims.splice(0)) s.close();
    let still = "";
    try { still = readFileSync(join(root, "run-id"), "utf8").trim(); } catch { /* gone */ }
    if (checkedRoot() === root && still === runId) { rmSync(root, { recursive: true, force: true }); removed.push(root); }
    return removed;
  })();
  const endNow = () => { sending = false; void cleanup().finally(() => process.exit(0)); };
  process.on("SIGHUP", endNow);
  process.on("SIGTERM", endNow);

  let buf = "";
  process.stdin.on("data", (b: Buffer) => {
    buf += b.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim() !== "") void handle(line);
    }
  });
  process.stdin.on("end", endNow);
  process.stdin.on("error", endNow);
  send({ ready: true, pid: process.pid, root, socket: join(mossHome, "run") });

  async function handle(line: string): Promise<void> {
    let m: Record<string, unknown>;
    try { m = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    // A connection's bytes: one JSON-RPC line to the engine.
    if (typeof m.ch === "number" && typeof m.line === "string") { conns.get(m.ch)?.write(`${m.line}\n`); return; }
    if (typeof m.ch === "number" && m.close === true) { conns.get(m.ch)?.end(); conns.delete(m.ch); return; }
    const id = m.id;
    const reply = (r: Record<string, unknown>) => send({ id, ...r });
    try {
      switch (m.op) {
        case "engine.start": return reply({ ok: true, pid: startEngine() });
        case "engine.stop": return reply({ ok: await stopEngine(m.hard === true) });
        case "engine.alive": return reply({ ok: engine !== undefined && engine.exitCode === null && engine.signalCode === null });
        case "conn.open": {
          const ch = Number(m.ch);
          const { coreEndpoint } = await import("../acceptance/win");
          const s = connect(coreEndpoint(mossHome));
          let pending = "";
          s.on("data", (b: Buffer) => {
            pending += b.toString("utf8");
            let j: number;
            while ((j = pending.indexOf("\n")) >= 0) { send({ ch, line: pending.slice(0, j) }); pending = pending.slice(j + 1); }
          });
          s.on("close", () => { conns.delete(ch); send({ ch, closed: true }); });
          s.on("error", () => { /* the close follows */ });
          await new Promise<void>((ok, bad) => { s.once("connect", () => ok()); s.once("error", bad); });
          conns.set(ch, s);
          return reply({ ok: true });
        }
        case "fs.read": { const p = inUser(m.rel); if (p === undefined) throw new Error("path refused"); return reply({ ok: true, text: existsSync(p) ? readFileSync(p, "utf8") : null }); }
        case "fs.write": { const p = inUser(m.rel); if (p === undefined || typeof m.text !== "string") throw new Error("path refused"); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, m.text); return reply({ ok: true }); }
        case "fs.mkdir": { const p = inUser(m.rel); if (p === undefined) throw new Error("path refused"); mkdirSync(p, { recursive: true }); return reply({ ok: true }); }
        case "fs.exists": { const p = inUser(m.rel); if (p === undefined) throw new Error("path refused"); return reply({ ok: true, exists: existsSync(p) }); }
        case "fs.realpath": { const p = inUser(m.rel); if (p === undefined) throw new Error("path refused"); return reply({ ok: true, path: realpathSync.native(p) }); }
        case "cleanup": { const removed = await cleanup(); reply({ ok: true, removed }); setTimeout(() => process.exit(0), 100); return; }
        default: return reply({ ok: false, error: `unknown op ${String(m.op)}` });
      }
    } catch (e) {
      reply({ ok: false, error: (e as Error).message.slice(0, 300) });
    }
  }
}
