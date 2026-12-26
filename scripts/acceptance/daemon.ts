// The source target's daemon for the acceptance run: `startDaemon` from this checkout, as `moss daemon run` starts it,
// with two differences a test daemon needs:
//   - the `app` role's caller check accepts the acceptance run itself and the processes it started directly (the
//     driver speaks as the app, and the headless app is unsigned): `MOSS_ACCEPTANCE_RUN_PID`. A daemon from source
//     has no signed app to check against; this predicate goes to `startDaemon` as the test seam it takes
//     (`appPeer`), never through the environment of a real daemon;
//   - the bots' `home/<this computer>` is the run's own user folder, not this user's home;
//   - its links run on an in-memory wire with a stand-in for public time (below), where a packaged daemon has its link
//     sidecar and SNTP.
// Never run it by hand: run.ts starts it on a temp home with a throwaway keychain file.
//
// The sync-call clock first (packages/core/src/sync-clock.ts), as a compiled core's preload installs it: Bun binds a named
// import of node:fs when a module graph is linked, so everything else here is imported after it, by `await import`, and
// every sync call of the engine is timed (its watch says "(complete)"; the acceptance verdict fails a "(late)" one).
import { preloadSyncClock } from "../../packages/core/src/sync-clock";
import type { PeerFacts } from "../../packages/core/src/platform/caller-probe";
preloadSyncClock();
const { slowFileDelay } = await import("../../packages/core/src/computers/node");
const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
const { join } = await import("node:path");
const { installDaemonLogFile } = await import("../../packages/core/src/daemon-log-file");
const { startDaemon, stopWithin } = await import("../../packages/core/src/daemon");
const { point } = await import("../../packages/core/src/loop-watch");
const { writeHarnessTokenFile } = await import("../../packages/core/src/platform/pair/run-files");
const { bunRunner } = await import("../../packages/core/src/platform/login/live");
const { MemoryNetwork } = await import("../../packages/core/src/links/memory-wire");
const { USAGE_INERT } = await import("../../packages/core/src/usage/wiring");
const { fakeExa, searchOnlySeam } = await import("./fake-exa");
const { hostLockPid } = await import("./host-step");
const { scaled } = await import("./time-scale");

const runPid = Number(process.env.MOSS_ACCEPTANCE_RUN_PID);
const userHome = process.env.MOSS_ACCEPTANCE_USER_HOME;
if (!Number.isInteger(runPid) || runPid <= 1 || userHome === undefined || userHome === "") {
  console.error("acceptance daemon: start it through scripts/acceptance/run.ts");
  process.exit(2);
}
if (!process.env.MOSS_HOME || !process.env.MOSS_TEST_KEYCHAIN) {
  console.error("acceptance daemon: refusing to start without a temp MOSS_HOME and a throwaway keychain file");
  process.exit(2);
}

// lane HS: and the background host this daemon's engine started from the checkout (MOSS_HOST_COMMAND, through Launch
// Services, so launchd's child and not the run's): the process holding the home's host lock (an OS lock, host-step.ts).
const hostRun = process.env.MOSS_HOST_COMMAND !== undefined;
const appPeer = (peer: PeerFacts): boolean => peer.pid !== null && (peer.pid === runPid || peer.ancestors[0] === runPid || (hostRun && peer.pid === hostLockPid(process.env.MOSS_HOME!)));

// Links up and public time, as a packaged daemon has them (its link sidecar), so the source run sees what they change
// (a fractional SNTP offset once kept every card from the app, and only the packaged run showed it). Nothing leaves the
// machine: an in-memory wire with no other device on it, no account or handshake, no directories' driver or network
// watch, and a public time source that answers a fractional offset, as SNTP's is, without asking any server.
// The `computers` unit (lane XC, across computers) alone sets MOSS_ACCEPTANCE_LINK_BIN: this daemon's links run on the
// real link sidecar (the built `moss-link`) bound to loopback, with no relay and no lookup, so two acceptance daemons
// pair and call each other over the real link and nothing leaves the machine. Read here only: the product's own
// startup reads no such variable.
const linkBin = process.env.MOSS_ACCEPTANCE_LINK_BIN;
// The two-Mac check (scripts/xc/two-mac-check.ts) alone sets MOSS_ACCEPTANCE_LINK_HOST: its two engines are on two Macs, so
// each link binds this Mac's Tailscale address. Loopback or one Tailscale address only (two-mac-limits.ts), never every
// interface; anything else and this daemon doesn't start.
const linkHost = process.env.MOSS_ACCEPTANCE_LINK_HOST ?? "127.0.0.1";
if (linkHost !== "127.0.0.1") {
  const { linkBindProblem } = await import("../xc/two-mac-limits");
  const problem = linkBindProblem(linkHost);
  if (problem !== undefined) {
    console.error(`acceptance daemon: refusing MOSS_ACCEPTANCE_LINK_HOST: ${problem}`);
    process.exit(2);
  }
}
// The joined screen test's second run (screen-joined.ts --relay) alone sets MOSS_ACCEPTANCE_LINK_RELAY: its links have the product's own default relay
// and, by the link's own test switch in the wrapper it names as the link, no other way.
const linkRelay = process.env.MOSS_ACCEPTANCE_LINK_RELAY === "1" ? "default" : "disabled";
const publicTime = { sample: async () => ({ offsetMs: 37.5 + Math.random(), rttMs: 1.25 }) };
const links = linkBin !== undefined && linkBin !== ""
  ? {
    // A port the run picked (MOSS_ACCEPTANCE_LINK_PORT), so an engine the run starts again on the same home comes back on
    // the same loopback address: with no relay and no lookup, a peer reaches it only where it was. Otherwise any port.
    binary: linkBin, sidecar: { relay: linkRelay, n0Lookup: false, bind: `${linkHost}:${/^\d{1,5}$/.test(process.env.MOSS_ACCEPTANCE_LINK_PORT ?? "") ? process.env.MOSS_ACCEPTANCE_LINK_PORT : "0"}` },
    // Two daemons on one machine: each its own computer name (Alpha, Beta), never the machine's one for both.
    self: { name: process.env.MOSS_ACCEPTANCE_COMPUTER_NAME || "Alpha", kind: "desktop" as const, os: process.platform === "darwin" ? "macos" as const : "linux" as const },
    handshake: null, account: null, driver: false as const, watch: () => () => {}, publicTime,
  }
  : {
    wire: (k: { publicKey: Uint8Array }) => new MemoryNetwork().endpoint(k.publicKey),
    handshake: null, account: null, driver: false as const, watch: () => () => {}, publicTime,
  };
// Usage-inert (packages/core/src/usage/wiring.ts): it never reads or runs the user's own Codex, Claude Code, Antigravity or
// OpenCode, nor the plan beat, temp home or not.
// A wait before the plugin registry opens (the cold-start step widens the window the app can connect into).
const opening = Number(process.env.MOSS_ACCEPTANCE_REGISTRY_DELAY_MS);
const answering = Number(process.env.MOSS_ACCEPTANCE_REGISTRY_ANSWER_DELAY_MS);
// The plugins' keyed net.fetch reaches nothing outside this machine: the bundled web plugin's search host is answered
// here by the run's fake search backend (fake-exa.ts), and any other host is refused and logged (the run fails on it).
const exa = fakeExa();
let pluginFetch = searchOnlySeam({
  calls: exa.calls,
  handle: async (req) => {
    const res = await exa.handle(req);
    console.error(`acceptance daemon: the fake search backend answered ${req.method} ${new URL(req.url).pathname}`);
    return res;
  },
}, (host) => console.error(`acceptance daemon: net.fetch to ${host} refused: the run reaches no network`),
// The run's fake plugin index and npm registry (fake-exa.ts pluginWorldResponse): files the run writes to publish.
process.env.MOSS_ACCEPTANCE_PLUGIN_WORLD);
// A real-agents PREVIEW only (scripts/preview/run.ts sets the switch; no acceptance run does): the public npm registry is
// reached for what the run's own fake registry lacks (scripts/preview/real-npm.ts), loaded ONLY under the switch. An earlier
// form of this change built the wrapper here, with two more imports at the top of this file (`node:dns/promises` and the
// seam's type): with it window-2's row 26 failed on GitHub four runs out of four (the 3D renderer never drew the VRM model)
// and the same tip without it passed; why is not established (2026-11-23). So this file stays as it was but for these lines.
if (process.env.MOSS_PREVIEW_REAL_NPM === "1") pluginFetch = (await import("../preview/real-npm")).withRealNpm(pluginFetch);
// The one-time copy of an old home staged: stop with the app kept, and exit 76 (start me again now), as `moss daemon run`
// does; the run starts the next daemon, which swaps the copy in.
const requestRestart = (): void => {
  console.error("acceptance daemon: restarting to swap the old home's copy in");
  void (async () => { try { await stopWithin(daemon, undefined, { keepApp: true }); } finally { process.exit(76); } })();
};
// `app.openIn` to a program that isn't running: this engine starts nothing; it leaves a marker in MOSS_ACCEPTANCE_LAUNCH_DIR
// (`open-moss`, `open-code`), and the run starts its own app from source (the canvas unit).
const launchDir = process.env.MOSS_ACCEPTANCE_LAUNCH_DIR;
const launchProgram = async (program: "moss" | "code"): Promise<void> => {
  console.error(`acceptance daemon: asked to start ${program}`);
  if (launchDir === undefined || launchDir === "") return;
  mkdirSync(launchDir, { recursive: true });
  writeFileSync(join(launchDir, `open-${program}`), String(Date.now()));
};
// The two-Mac check's peer (scripts/xc/peer.ts) alone sets MOSS_ACCEPTANCE_SECRETS_DIR: this engine's named secrets
// go to plain files in a folder inside its temp MOSS home (startDaemon's `secrets` seam, auth/secret-store.ts
// FileSecretStore), so no keychain is made or opened on the person's second Mac, and no `security` command runs there.
// Anywhere but inside MOSS_HOME, and this daemon doesn't start.
const secretsDir = process.env.MOSS_ACCEPTANCE_SECRETS_DIR;
if (secretsDir !== undefined && (!secretsDir.startsWith(`${process.env.MOSS_HOME}/`) || secretsDir.split("/").includes(".."))) {
  console.error("acceptance daemon: refusing MOSS_ACCEPTANCE_SECRETS_DIR outside MOSS_HOME");
  process.exit(2);
}
// Both of the engine's stores go to files there: its named secrets (`secrets`) and its contract store (`contractSecrets`,
// which holds the device key; with only `secrets` given a daemon keeps that one in memory, so a restart would be a new
// device and the peer wouldn't know it again). Plain files, readable by this user only, in a temp home removed after the run.
const fileSecrets = secretsDir === undefined ? {} : await (async () => {
  const { FileSecretStore } = await import("../../packages/core/src/auth/secret-store");
  const { MossSecretStore, KeychainValues } = await import("../../packages/core/src/secrets/moss-secret-store");
  const { readFileSync: read, writeFileSync: write, rmSync: rm, existsSync: exists } = await import("node:fs");
  const vaultDir = join(secretsDir, "contract");
  mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
  const at = (name: string) => join(vaultDir, Buffer.from(name).toString("hex"));
  const vault = {
    get: async (n: string) => (exists(at(n)) ? read(at(n), "utf8") : null),
    set: async (n: string, v: string) => { write(at(n), v, { mode: 0o600 }); },
    delete: async (n: string) => { const had = exists(at(n)); rm(at(n), { force: true }); return had; },
  };
  return {
    secrets: new FileSecretStore(secretsDir),
    contractSecrets: new MossSecretStore({ home: process.env.MOSS_HOME!, values: new KeychainValues(vault), status: { backend: "memory", plaintext: true, state: "unlocked" } }),
  };
})();
// The joined screen run (scripts/acceptance/screen-joined.ts) alone names the built screen helper: an engine from source has none beside it.
// Started directly, so on a runner the helper's grants are the runner's own; a product's Mac starts it through the trampoline only.
// The `stop` job of screen-joined.yml names the whole app, put beside this engine's Bun, where the engine looks: OpenSky's part of it is started directly too.
const screenApp = process.env.MOSS_ACCEPTANCE_SCREEN_APP;
const screenHelper = process.env.MOSS_ACCEPTANCE_SCREEN_HELPER ?? (screenApp ? join(screenApp, "Contents", "MacOS", "moss-screen") : undefined);
const partLauncher = !screenApp ? {} : { helperLauncher: { open: async (app: string, args: readonly string[]) => { Bun.spawn([join(app, "Contents", "MacOS", "moss-screen"), ...args], { stdin: "ignore", stdout: "ignore", stderr: "inherit" }).unref(); } } };
const screen = screenHelper === undefined || screenHelper === "" ? {} : await (async () => {
  const { spawnProcess } = await import("../../packages/core/src/screen/process");
  const { copyHere } = await import("../../packages/core/src/screen/binary");
  return { screen: { helper: { spawn: (io: Parameters<typeof spawnProcess>[1]) => spawnProcess([screenHelper], io), copy: (clip: Parameters<typeof copyHere>[1]) => copyHere(screenHelper, clip) } } };
})();
// The engine's lines with their times, in <home>/logs/daemon.log as a person's engine keeps them; run.ts keeps the file (engine-times.log).
installDaemonLogFile(process.env.MOSS_HOME!);
const daemon = await startDaemon({ appPeer, launchProgram, ...partLauncher, openInStartMs: scaled(60_000), heartbeatTimeoutMs: scaled(15_000), parts: { userHome, ...screen, ...(process.env.MOSS_TEST_TREE_SLOW_FILE ? { node: { treeAnswerDelay: () => slowFileDelay() } } : {}) }, links, usage: USAGE_INERT, pluginFetch, requestRestart, ...fileSecrets, ...(Number.isFinite(opening) && opening > 0 ? { pluginsOpenDelayMs: opening } : {}), ...(Number.isFinite(answering) && answering > 0 ? { pluginsOpenAnswerDelayMs: answering } : {}) });
point("acceptance: daemon listening");
console.error(`acceptance daemon: listening on ${daemon.socketPath}`);
// The `computers` unit pairs two daemons through the product's own path: the four words reach only the user's terminal
// (the CLI role, the harness token), so this daemon puts its harness token beside app.token for the run, as a test
// build does (run-files.ts `writeHarnessTokenFile`); only under that unit's switch.
if (linkBin !== undefined && linkBin !== "") {
  point("acceptance: writing the harness file");
  await writeHarnessTokenFile(join(process.env.MOSS_HOME!, "run"), daemon.tokens.harness, { os: process.platform === "darwin" ? "darwin" : "linux", run: bunRunner });
  point("acceptance: harness file ready");
}
// A CI runner (run.ts sets MOSS_ACCEPT_DIAGNOSE): a tick every 500 ms; one that comes more than a second late says this daemon's loop was
// held up (or the machine was), with the time, which the daemon's own lines do not carry. See stall-watch.ts.
if (process.env.MOSS_ACCEPT_DIAGNOSE === "1") {
  let last = Date.now();
  const beat = setInterval(() => {
    const t = Date.now();
    if (t - last > 1_500) console.error(`${new Date(t).toISOString()} acceptance daemon: its loop ran ${t - last - 500} ms late (a tick every 500 ms)`);
    last = t;
  }, 500);
  beat.unref();
}
let stopping = false;
// A stop cut off at its bound (MOSS_TEST_STOP_BUDGET_MS, the capped reopen step's): the bound a slow stop hits
// (try 9's took about 20 s against the 5 s one), made short, so the process ends while the stop's tail still runs.
const budget = Number(process.env.MOSS_TEST_STOP_BUDGET_MS);
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  await (Number.isFinite(budget) && budget > 0 ? stopWithin(daemon, budget) : stopWithin(daemon));
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
// A daemon slow to go (MOSS_TEST_STOP_HOLD_FILE, the reopen step's, as a test-marked core takes it in
// packages/cli/src/main.ts): once the pair stopped (the listener already closed by the core), it holds the process, its
// lock and its runtime until the run writes that file (once the reopened app has dialled), at most 30 s, as a daemon
// finishing a turn's teardown does.
const holdFile = process.env.MOSS_TEST_STOP_HOLD_FILE;
void daemon.pairStopped.then(async (why) => {
  console.error(`acceptance daemon: the pair stopped (${why})`);
  if (holdFile !== undefined && holdFile !== "") {
    console.error("acceptance daemon: holding until the run lets it go (a daemon slow to go)");
    const until = Date.now() + 30_000;
    while (Date.now() < until && !existsSync(holdFile)) await new Promise((r) => setTimeout(r, 100));
  }
  void stop();
});
