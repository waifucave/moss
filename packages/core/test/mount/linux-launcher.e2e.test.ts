// THE LINUX LIVE FOLDER, END TO END ON THE REAL LAUNCHER (lane XC; CI's core · linux only): lane FS's `moss-mount`,
// installed root-owned by `native/mount/ci/install-for-tests.sh` (MOSS_TEST_MOUNT_LAUNCHER), started by the agent
// runtime's per-command launcher stage under real bubblewrap, for a bot session driven by MOSS's own driver on an
// embedded Worker, with the engine's pieces wired as the daemon wires them (`mountWiring`, the engine's manager, the
// person's drawn sandbox), the switch on for this process only. Another computer (Beta) holds the files, on the fake
// link in this process (two engines, temp homes). Rows:
//   1. the first command that brings a mount up reads through it, and writes per its grant, in that same command
//      (runtime 0.0.102+, `allowWriteWithin`; another scratch's home/ stays unwritable); below 0.0.102 its write is
//      refused and the bot is told why; a person's own deny over the scratch keeps it closed, the bot told;
//   2. the next command, which names no folder there (so no grant), can't write through it;
//   3. bot X's command, running from before bot Z's mount comes up until after, sees nothing under Z's home/<Computer>
//      (on Linux a mount lives only in its own command's namespace);
//   4. the link dies mid-command: the command stops promptly, nothing is mounted here, told once, the next mounts anew.
// Gated: they need the launcher (MOSS_TEST_MOUNT_LAUNCHER) AND an agent runtime that keeps the person's denies under a
// per-command answer (0.0.101+, `PER_COMMAND_RUNTIME_MIN`). When either is missing the file says which, in ONE line,
// and its rows skip (listed with why in platform-ci.json's linuxSkips).
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { MossFence } from "../../src/fence/fence";
import { personReadRules } from "../../src/fence/person-reads";
import { LiveMounts } from "../../src/fence/live-mounts";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { formALink, type FormALink } from "../../src/mount/form-a";
import { MOUNT_WRITES_RUNTIME_MIN, PER_COMMAND_RUNTIME_MIN, writeClosedLine } from "../../src/mount/command-sandbox";
import { ensureEntryHome } from "../../src/mount/scratch-entry";
import { engineMounts, launcherBwrapPaths, linuxLauncherPair, rootOwnedAlone, setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { mountSupportHere, mountWiring } from "../../src/mount/engine-wiring";
import { createEmbeddedSessionHost, embeddedVersionCheck, EMBEDDED_SHUTDOWN_BUDGET_MS } from "../../src/runtime-sdk/embedded";
import { BotSessionDriver } from "../../src/runtime-sdk/turn-loop/driver";
import { REQUIRED_WINTER_AGENT_SDK, versionAtLeast } from "../../src/runtime-sdk/versions";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

const LAUNCHER = process.env.MOSS_TEST_MOUNT_LAUNCHER ?? "";
const missing = LAUNCHER === ""
  ? "MOSS_TEST_MOUNT_LAUNCHER isn't set (lane FS's native/mount/ci/install-for-tests.sh didn't run on this runner)"
  : !versionAtLeast(REQUIRED_WINTER_AGENT_SDK, PER_COMMAND_RUNTIME_MIN)
    ? `the pinned agent runtime is ${REQUIRED_WINTER_AGENT_SDK}, which takes a per-command answer whole (the person's denies dropped); these rows need ${PER_COMMAND_RUNTIME_MIN} or later`
    : undefined;
const ready = process.platform === "linux" && missing === undefined;
if (process.platform === "linux" && missing !== undefined) console.log(`linux-launcher rows skip: ${missing}`);
const row = test.if(ready);
// Writes through a live folder need the runtime to re-open a write inside the drawn deny (`allowWriteWithin`, 0.0.102):
// below it a granted command's live folder is read-only and the bot is told; each half's rows say which runs.
const writesOn = versionAtLeast(REQUIRED_WINTER_AGENT_SDK, MOUNT_WRITES_RUNTIME_MIN);
if (ready) console.log(writesOn ? `linux-launcher: the read-only-below-${MOUNT_WRITES_RUNTIME_MIN} row skips: the pinned agent runtime is ${REQUIRED_WINTER_AGENT_SDK}` : `linux-launcher: the write rows skip: the pinned agent runtime is ${REQUIRED_WINTER_AGENT_SDK}, below ${MOUNT_WRITES_RUNTIME_MIN} (allowWriteWithin); the read-only row runs`);
const writeRow = test.if(ready && writesOn);
const readOnlyRow = test.if(ready && !writesOn);

const temps: string[] = [];
let cluster: Cluster | undefined;
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s().catch(() => {});
  cluster?.close(); cluster = undefined;
  setMountSwitchForTest(undefined);
});
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MARK = "LIVE-FOLDER-MARK";
const control = (): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} }) as unknown as TurnControl;
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];
const bashOut = (end: { text?: string }) => results(end).filter((r) => r.name === "Bash").map((r) => r.content).join("\n");

/** Studio (this engine: the bots, their scratch folders) and Beta (the other computer, holding `proj/`). */
async function world(o: { personDeniesScratch?: boolean; linkedHome?: boolean; /** Beta's read rules as the person writes them, read at each request. */ readRules?: { deny: string[] }; /** The helper's cache lifetimes the hello names. */ cache?: NonNullable<Parameters<typeof formALink>[0]["cache"]>; /** Runs between the engine's check of a point and the launcher's start (a bot's swap in that window). */ beforeLink?: (a: { point: string }) => void } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "linux-launcher-")));
  temps.push(root);
  const phone = await makePhone();
  cluster = new Cluster();
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", {
    answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
    ...(o.readRules === undefined ? {} : { personReads: (_n: string, home: string) => () => personReadRules({ user: o.readRules!.deny, userHome: home, sdkHome: join(home, ".moss", "sdk") }) }),
    executor: (_name, home) => {
      const floor: PeerFolderOptions = { userHome: home, mossHome: join(home, ".moss"), os: "linux", pathFolders: [] };
      const e: ToolExecutor = { async run() { return { output: {}, isError: false }; }, peerFolder: (x) => peerFolderFor(x, floor) };
      return e;
    },
  });
  await cluster.get("Beta").node.registry.setLevel("Beta", "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(beta.home, "proj"), { recursive: true });
  writeFileSync(join(beta.home, "proj", "a.txt"), `${MARK} from Beta\n`);

  // This computer's engine, as the daemon wires it: the switch on (this process only), the real launcher pair.
  setMountSwitchForTest({ linux: true });
  const userHome = join(root, "person");
  // `linkedHome`: the MOSS home reached through a link (an atomic Linux's /home, a HOME put behind one), as the daemon holds it
  // (never resolved: every bot's scratch path is spelt through the link) while the fence draws it canonical.
  let mossHome = join(root, "moss");
  if (o.linkedHome === true) {
    mkdirSync(join(root, "real"), { recursive: true });
    symlinkSync(join(root, "real"), join(root, "link"));
    mossHome = join(root, "link", "moss");
  }
  mkdirSync(userHome, { recursive: true });
  mkdirSync(mossHome, { recursive: true });
  const pair = () => linuxLauncherPair({ mossMount: LAUNCHER, exists: (p) => existsSync(p), rootOwned: (p) => rootOwnedAlone(p), accepted: (m) => launcherBwrapPaths(m, { log: (l) => console.log(l) }) });
  const p = pair();
  console.log(`linux-launcher: the pair ${JSON.stringify(p)}; the runtime's bubblewrap ${launcherBwrapPath()}`);
  expect("why" in p ? p.why : p.bwrap).toBe(launcherBwrapPath()!);
  // As the daemon holds them: the live points are the agent runtime's walk stops (a write root that is one is served from the other
  // computer, so the runtime holds nothing in it), and a live mount's change pushes them to the live Worker at once.
  const live = new LiveMounts();
  const manager = engineMounts({
    os: "linux", mossHome, registry: studio.node.registry, live, support: mountSupportHere("linux", { pair }),
    ...(process.getuid ? { uid: process.getuid() } : {}), log: (l) => console.log(l),
  });
  stops.push(() => manager.stop());
  // What the bot is told about its live folders (the lines the driver adds after a command), seen as the driver takes them.
  const told: string[] = [];
  const notes = manager.manager.notes.bind(manager.manager);
  manager.manager.notes = (s: string) => { const r = notes(s); told.push(...r); return r; };
  const sessions = new Map<string, BotSessionContext>();
  const level: Level = "accept-edits";
  // Every Form A link the engine makes, as made (row 4 ends one mid-command).
  const links: FormALink[] = [];
  const link = (async (a: Parameters<typeof formALink>[0]) => { o.beforeLink?.(a); const l = await formALink(o.cache === undefined ? a : { ...a, cache: o.cache }); links.push(l); return l; }) as typeof formALink;
  const wiring = mountWiring({ os: "linux", mossHome, link, manager: manager.manager, tree: studio.node.tree, pair, callerOf: (s) => { const c = sessions.get(s); return c === undefined ? undefined : { as: c.caller, level }; }, log: (l) => console.log(l) });
  const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["xbot", "zbot"] });
  const host = createEmbeddedSessionHost({ home: mossHome, walkStops: () => live.points() });
  live.watch(() => { void host.refreshProtectedPaths?.()?.catch((err: unknown) => console.log(`[mounts] the walk stops weren't pushed: ${err instanceof Error ? err.message : String(err)}`)); });
  stops.push(() => host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS));

  const bot = (id: string) => {
    const b: EffectiveBot = { id, name: id, instructions: `You are ${id}.`, model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext = {
      botId: id, sessionId: `b_${id}`, kind: "bot", computer: "Studio", paths: botPaths(mossHome, id),
      caller: { kind: "session", sessionId: `b_${id}`, sessionKind: "bot", bot: id },
      current: () => b, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    ensureEntryHome(ctx.paths.scratch); // as the engine makes it with every scratch entry: its `home/` is there to be held
    sessions.set(ctx.sessionId, ctx);
    const driver = new BotSessionDriver(ctx, {
      home: mossHome, spawn: (o, perCommand) => host.spawn(o, perCommand),
      canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      // The person's drawn sandbox for this bot, as the daemon draws it (every scratch's home/ write-denied).
      // `personDeniesScratch`: a deny of the person's own over the bot's scratch folder reached the drawn settings.
      sandbox: () => {
        const s = botSandboxSettings(fence.forCaller(ctx.caller).policy(), { mossHome: fence.mossHome, userHome, level, ownFolders: [ctx.paths.scratch, ctx.paths.root], os: "linux" });
        return o.personDeniesScratch === true ? { ...s, filesystem: { ...s.filesystem, denyWrite: [...(s.filesystem?.denyWrite ?? []), ctx.paths.scratch] } } : s;
      },
      mounts: manager.manager, mountWrites: wiring.writes, commandSandbox: wiring.commandSandbox,
      stopGraceMs: 5_000, log: (l) => console.log(l),
    });
    stops.push(() => driver.stop());
    const bash = async (command: string) => bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command })}`), control()));
    return { ctx, driver, bash };
  };
  return { beta, bot, told, mossHome, links };
}

// (B) On Linux the mount lives in the command's own namespace, so the engine has nothing to unmount: this row proves
// the other half. The link dies under a running command (the engine's end ended mid-command, which takes the launcher's
// path for a dead far end: lane FS's moss-mount kills the command, a read in flight gets EIO, its namespace and the mount
// go with it): the command stops promptly (never a hang), nothing is mounted on this host, the bot is told ONCE, and
// the next command gets a fresh mount.
row("the link dies mid-command: the command stops promptly, nothing stays mounted here, the bot is told once, and the next command mounts anew", async () => {
  const w = await world();
  const x = w.bot("xbot");
  const started = Date.now();
  const run = x.bash(`cat home/Beta/proj/a.txt; echo "r1=$?"; for i in $(seq 1 60); do e=$(cat home/Beta/proj/a.txt 2>&1 >/dev/null) || echo "read-error: $e"; sleep 0.25; done; echo finished`);
  for (let i = 0; i < 300 && w.links.length === 0; i++) await Bun.sleep(50);
  const first = w.links[0]!;
  expect(await first.mounted).toBe(true);
  await Bun.sleep(1_500);
  first.end("the far end of the live folder's link went away (test)");
  const out = await run;
  const took = Date.now() - started;
  const mountinfo = readFileSync("/proc/self/mountinfo", "utf8").split("\n").filter((l) => l.includes("fuse.host-mount"));
  console.log(`linux-launcher row 4: took ${took} ms; ${JSON.stringify(out)}; host fuse.host-mount lines ${mountinfo.length}; told ${JSON.stringify(w.told)}`);
  expect(out).toContain(`${MARK} from Beta`);
  expect(out).not.toContain("finished");
  expect(took).toBeLessThan(15_000 + 10_000); // the loop alone is 15 s; a hang would run past the row's budget
  expect(mountinfo).toEqual([]);
  const dropped = w.told.filter((l) => l.includes("dropped while that command ran"));
  expect(dropped.length).toBe(1);
  // The next command: a fresh link and mount, reading again; the drop isn't told again.
  const next = await x.bash(`cat home/Beta/proj/a.txt; echo "r2=$?"`);
  console.log(`linux-launcher row 4 next: ${JSON.stringify(next)}; links ${w.links.length}`);
  expect(next).toContain(`${MARK} from Beta`);
  expect(w.links.length).toBeGreaterThanOrEqual(2);
  expect(w.told.filter((l) => l.includes("dropped while that command ran")).length).toBe(1);
}, 180_000);

readOnlyRow(`below ${MOUNT_WRITES_RUNTIME_MIN}: the first command reads through the mount; its granted write is refused, and the bot is TOLD why (never a bare EROFS)`, async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const w = await world();
  const x = w.bot("xbot");
  const first = await x.bash(`cat home/Beta/proj/a.txt; echo made > home/Beta/proj/made.txt; echo "w=$?"`);
  console.log(`linux-launcher read-only row: ${JSON.stringify(first)}; told ${JSON.stringify(w.told)}`);
  expect(first).toContain(`${MARK} from Beta`);
  expect(first).toMatch(/w=[1-9]/);
  expect(existsSync(join(w.beta.home, "proj", "made.txt"))).toBe(false);
  expect(w.told).toContain(writeClosedLine("Beta", "runtime"));
}, 180_000);

writeRow("a person's own deny over the bot's scratch keeps the live folder closed to a granted write, and the bot is told why", async () => {
  const w = await world({ personDeniesScratch: true });
  const x = w.bot("xbot");
  const out = await x.bash(`cat home/Beta/proj/a.txt; echo made > home/Beta/proj/made.txt; echo "w=$?"`);
  console.log(`linux-launcher person's-deny row: ${JSON.stringify(out)}; told ${JSON.stringify(w.told)}`);
  expect(out).toContain(`${MARK} from Beta`);
  expect(out).toMatch(/w=[1-9]/);
  expect(existsSync(join(w.beta.home, "proj", "made.txt"))).toBe(false);
  expect(w.told).toContain(writeClosedLine("Beta", "deny-around"));
}, 180_000);

writeRow("the first command that brings a mount up reads through it and writes per its grant, in that same command (another scratch's home/ stays unwritable); the next one, with no grant, can't write", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const w = await world();
  // Another bot's scratch there at X's draw: its home/ keeps its literal deny while X's own pattern is dropped.
  const z = w.bot("zbot");
  const zHome = join(z.ctx.paths.scratch, "home");
  const x = w.bot("xbot");
  // One command: the mount comes up for it; it names home/Beta/proj, so its grant covers that folder.
  const first = await x.bash(`cat home/Beta/proj/a.txt; echo made > home/Beta/proj/made.txt; echo "w=$?"; mkdir -p "${zHome}" 2>/dev/null; echo z > "${zHome}/probe" 2>&1; echo "z=$?"; grep fuse.host-mount /proc/self/mountinfo | wc -l`);
  console.log(`linux-launcher row 1: ${JSON.stringify(first)}; told ${JSON.stringify(w.told)}`);
  expect(first).toContain(`${MARK} from Beta`);
  expect(first).toContain("w=0");
  expect(readFileSync(join(w.beta.home, "proj", "made.txt"), "utf8")).toBe("made\n");
  // The runtime SERVED the point (0.0.103): it made nothing in the plain host folder under it (a root it did not serve would hold a project folder there).
  const underPoint = readdirSync(join(x.ctx.paths.scratch, "home", "Beta"));
  console.log(`linux-launcher row 1: the plain host folder under the point holds ${JSON.stringify(underPoint)} (served: nothing made there)`);
  expect(underPoint).toEqual([]);
  expect(first).toMatch(/z=[1-9]/);
  expect(existsSync(join(zHome, "probe"))).toBe(false);
  // The next command names no folder on Beta (the computer's name built in a variable, which `namedPaths` never reads):
  // no grant, so the write is refused (EROFS), and Beta's file is untouched; the read still works.
  const next = await x.bash(`b=Be; b="\${b}ta"; cat "home/$b/proj/a.txt"; echo again > "home/$b/proj/made.txt"; echo "w=$?"`);
  console.log(`linux-launcher row 2: ${JSON.stringify(next)}`);
  expect(next).toContain(`${MARK} from Beta`);
  expect(next).toMatch(/w=[1-9]/);
  expect(readFileSync(join(w.beta.home, "proj", "made.txt"), "utf8")).toBe("made\n");
}, 180_000);

// THE LINKED HOME (the launcher refuses a scratch path with a link in it, ELOOP, exit 125): the bot's scratch path is spelt
// through the link, the drawn settings are canonical; the launcher is given the canonical path and the bot reaches the mount
// by its usual spelling, reads and (granted) writes.
writeRow("a MOSS home reached through a link: the launcher is given the canonical path; a read and a granted write through the bot's usual spelling work", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const w = await world({ linkedHome: true });
  const x = w.bot("xbot");
  expect(w.mossHome).toContain("/link/");
  expect(realpathSync(w.mossHome)).not.toBe(w.mossHome);
  const out = await x.bash(`cat home/Beta/proj/a.txt; echo made > home/Beta/proj/made.txt; echo "w=$?"`);
  const argv = w.links.map((l) => l.stage.argv);
  const mountArgs = argv.map((a) => a[a.indexOf("--mount") + 1]!);
  console.log(`linux-launcher linked-home row: ${JSON.stringify(out)}; --mount ${JSON.stringify(mountArgs)}; told ${JSON.stringify(w.told)}`);
  expect(mountArgs.length).toBeGreaterThan(0);
  for (const m of mountArgs) { expect(m).not.toContain("/link/"); expect(realpathSync(dirname(m))).toBe(dirname(m)); }
  expect(out).toContain(`${MARK} from Beta`);
  expect(out).toContain("w=0");
  expect(readFileSync(join(w.beta.home, "proj", "made.txt"), "utf8")).toBe("made\n");
  expect(readdirSync(mountArgs[0]!)).toEqual([]); // served: nothing made in the plain host folder under the point
}, 180_000);

row("bot X's command, running from before bot Z's mount comes up until after it, sees nothing under Z's home/Beta (a mount lives only in its own command's namespace)", async () => {
  const w = await world();
  const x = w.bot("xbot"), z = w.bot("zbot");
  const zHome = join(z.ctx.paths.scratch, "home", "Beta");
  // X looks at Z's point, waits while Z's command brings its mount up and holds it, and looks again.
  const xRun = x.bash(`ls -A "${zHome}" 2>&1; echo "x1=$?"; sleep 6; ls -A "${zHome}" 2>&1; echo "x2=$?"; cat "${zHome}/proj/a.txt" 2>&1; echo "x3=$?"`);
  await Bun.sleep(2_000);
  const zOut = await z.bash(`cat home/Beta/proj/a.txt; sleep 5; echo z-done`);
  const xOut = await xRun;
  console.log(`linux-launcher row 3: z ${JSON.stringify(zOut)} x ${JSON.stringify(xOut)}`);
  expect(zOut).toContain(`${MARK} from Beta`); // Z's own command read through its mount
  expect(xOut).not.toContain(MARK);
  // Nothing of Beta's is listed or read there (the error lines name the path asked for, so the listing is judged by its own lines).
  expect(xOut.split("\n").filter((l) => l === "proj" || l === "a.txt")).toEqual([]);
  expect(xOut).toMatch(/x3=[1-9]/);
}, 180_000);

// THE LAUNCHER STAGE NEVER RUNS THE COMMAND WITHOUT THE MOUNT (the runtime's reviewer's condition on a write root served from
// elsewhere: inside it the runtime holds nothing, so a command must never start in the plain empty host folder under it).
// The REAL launcher refuses before its ready byte when a check fails (`moss-mount`'s `run`: the command is spawned only after
// the hello, the namespace, the point opened by handle, the identities, the FUSE mount, the mount table's word and the engine's
// `mount.mounted`; every failure before that is exit 125 and nothing is exec'd), and the runtime then refuses the command.
// (A) Before the ready byte: the point is swapped for another folder between the engine's check and the launcher's start (the
// identities no longer match): the command never runs, nothing is written under the point or by the command, and the place says why.
row("a mount the launcher refuses before its ready byte (the point replaced between the engine's check and the start): the command never runs, nothing is made under the point", async () => {
  const swapped: string[] = [];
  const w = await world({ beforeLink: ({ point }) => {
    // Another folder at the point, the old one still there (so the new one's identity differs, an inode freed is not handed out again).
    renameSync(point, `${point}.swapped`);
    mkdirSync(point);
    swapped.push(point);
  } });
  const x = w.bot("xbot");
  const ran = join(x.ctx.paths.scratch, "ran.txt");
  const out = await x.bash(`echo ran > "${ran}"; cat home/Beta/proj/a.txt; echo RAN-THROUGH`);
  const point = swapped[0]!;
  console.log(`linux-launcher row A (refused before ready): swapped ${swapped.length}; ${JSON.stringify(out)}; ran.txt ${existsSync(ran)}; under the point ${JSON.stringify(readdirSync(point))}; told ${JSON.stringify(w.told)}`);
  expect(swapped.length).toBeGreaterThan(0);
  expect(out).not.toContain("RAN-THROUGH");
  expect(out).not.toContain(MARK);
  expect(existsSync(ran)).toBe(false);
  expect(readdirSync(point)).toEqual([]);
  expect(readFileSync("/proc/self/mountinfo", "utf8").split("\n").filter((l) => l.includes("fuse.host-mount"))).toEqual([]);
}, 180_000);

// (B) After the ready byte: the link dies under a WRITE-granted command (the point is a writable root there, so a command
// that kept running on a plain folder would write into the host disk): the command is killed with its mount, and nothing it
// wrote lands in the host folder under the point, which stays empty.
writeRow("the link dies mid-command under a write grant: the command is stopped, and nothing it wrote lands in the plain host folder under the point", async () => {
  const w = await world();
  const x = w.bot("xbot");
  const run = x.bash(`for i in $(seq 1 300); do echo "$i" >> home/Beta/proj/leak.txt || echo "write-failed $i"; sleep 0.1; done; echo finished`);
  for (let i = 0; i < 300 && w.links.length === 0; i++) await Bun.sleep(50);
  const first = w.links[0]!;
  expect(await first.mounted).toBe(true);
  await Bun.sleep(1_500);
  first.end("the far end of the live folder's link went away (test)");
  const out = await run;
  const point = join(x.ctx.paths.scratch, "home", "Beta");
  const onBeta = existsSync(join(w.beta.home, "proj", "leak.txt")) ? readFileSync(join(w.beta.home, "proj", "leak.txt"), "utf8").split("\n").filter((l) => l !== "").length : 0;
  console.log(`linux-launcher row B (dropped after ready): ${JSON.stringify(out)}; lines that reached Beta ${onBeta}; under the host point ${JSON.stringify(readdirSync(point))}`);
  expect(out).not.toContain("finished");
  expect(onBeta).toBeGreaterThan(0);
  expect(readdirSync(point)).toEqual([]);
  expect(readFileSync("/proc/self/mountinfo", "utf8").split("\n").filter((l) => l.includes("fuse.host-mount"))).toEqual([]);
}, 180_000);

// A READ RULE ADDED ON THE SERVING COMPUTER WHILE A MOUNT OF IT IS LIVE, THE NOTICE NEVER DELIVERED (`mount/invalidators.ts`): what the
// helper kept is good for its lifetimes only (here shortened to 4 s through the hello). A reopen before them reads the kept bytes (the
// stated bound); one after them asks the serving computer, whose judge refuses it; a descriptor kept open across the change is
// printed, not asserted (bytes a process already holds, or has mapped, cannot be recalled).
row("a read rule added on Beta with the notice never delivered: a reopen before the helper's lifetimes read the kept bytes, a reopen after them is refused", async () => {
  const rules = { deny: [] as string[] };
  const w = await world({ readRules: rules, cache: { attrTtlMs: 4000, entryTtlMs: 4000, negativeTtlMs: 0, watchedMaxMs: 4000 } });
  const x = w.bot("xbot");
  const ready = join(x.ctx.paths.scratch, "ready"), go = join(x.ctx.paths.scratch, "go");
  const run = x.bash(`cd home/Beta/proj; cat a.txt > /dev/null; exec 3< a.txt; : > "${ready}"; for i in $(seq 1 200); do [ -e "${go}" ] && break; sleep 0.1; done; echo r2:; cat a.txt; echo "r2=$?"; sleep 5; echo r3:; cat a.txt; echo "r3=$?"; echo fd:; cat <&3; echo "fd=$?"`);
  for (let i = 0; i < 400 && !existsSync(ready); i++) await Bun.sleep(50);
  expect(existsSync(ready)).toBe(true);
  rules.deny = ["Read(~/proj/a.txt)"]; // the person's rule on Beta; no `tree.readRules` notice is sent
  writeFileSync(go, "go");
  const out = await run;
  const part = (from: string, to: string) => out.slice(out.indexOf(from), to === "" ? undefined : out.indexOf(to));
  console.log(`linux-launcher read-rule row: ${JSON.stringify(out)}`);
  expect(part("r2:", "r3:")).toContain(MARK);
  expect(part("r2:", "r3:")).toContain("r2=0");
  expect(part("r3:", "fd:")).not.toContain(MARK);
  expect(part("r3:", "fd:")).toMatch(/r3=[1-9]/);
}, 180_000);

