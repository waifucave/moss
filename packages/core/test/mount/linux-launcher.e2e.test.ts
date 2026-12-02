// THE LINUX LIVE FOLDER, END TO END ON THE REAL LAUNCHER (lane XC; CI's core · linux only): lane FS's `moss-mount`,
// installed root-owned by `native/mount/ci/install-for-tests.sh` (MOSS_TEST_MOUNT_LAUNCHER), started by the agent
// runtime's per-command launcher stage under real bubblewrap, for a bot session driven by MOSS's own driver on an
// embedded Worker, with the engine's pieces wired as the daemon wires them (`mountWiring`, the engine's manager, the
// person's drawn sandbox), the switch on for this process only. Another computer (Beta) holds the files, on the fake
// link in this process (two engines, temp homes). Rows:
//   1. the first command that brings a mount up reads through it, and writes per its grant, in that same command;
//   2. the next command, which names no folder there (so no grant), can't write through it;
//   3. bot X's command, running from before bot Z's mount comes up until after, sees nothing under Z's home/<Computer>
//      (on Linux a mount lives only in its own command's namespace).
// Gated: they need the launcher (MOSS_TEST_MOUNT_LAUNCHER) AND an agent runtime that keeps the person's denies under a
// per-command answer (0.0.101+, `PER_COMMAND_RUNTIME_MIN`). When either is missing the file says which, in ONE line,
// and its rows skip (listed with why in platform-ci.json's linuxSkips).
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { MossFence } from "../../src/fence/fence";
import { LiveMounts } from "../../src/fence/live-mounts";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { PER_COMMAND_RUNTIME_MIN } from "../../src/mount/command-sandbox";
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
async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "linux-launcher-")));
  temps.push(root);
  const phone = await makePhone();
  cluster = new Cluster();
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", {
    answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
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
  const userHome = join(root, "person"), mossHome = join(root, "moss");
  mkdirSync(userHome, { recursive: true });
  mkdirSync(mossHome, { recursive: true });
  const pair = () => linuxLauncherPair({ mossMount: LAUNCHER, exists: (p) => existsSync(p), rootOwned: (p) => rootOwnedAlone(p), accepted: (m) => launcherBwrapPaths(m, { log: (l) => console.log(l) }) });
  const p = pair();
  console.log(`linux-launcher: the pair ${JSON.stringify(p)}; the runtime's bubblewrap ${launcherBwrapPath()}`);
  expect("why" in p ? p.why : p.bwrap).toBe(launcherBwrapPath()!);
  const manager = engineMounts({
    os: "linux", mossHome, registry: studio.node.registry, live: new LiveMounts(), support: mountSupportHere("linux", { pair }),
    ...(process.getuid ? { uid: process.getuid() } : {}), log: (l) => console.log(l),
  });
  stops.push(() => manager.stop());
  const sessions = new Map<string, BotSessionContext>();
  const level: Level = "accept-edits";
  const wiring = mountWiring({ os: "linux", manager: manager.manager, tree: studio.node.tree, pair, callerOf: (s) => { const c = sessions.get(s); return c === undefined ? undefined : { as: c.caller, level }; }, log: (l) => console.log(l) });
  const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["xbot", "zbot"] });
  const host = createEmbeddedSessionHost({ home: mossHome });
  stops.push(() => host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS));

  const bot = (id: string) => {
    const b: EffectiveBot = { id, name: id, instructions: `You are ${id}.`, model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext = {
      botId: id, sessionId: `b_${id}`, kind: "bot", computer: "Studio", paths: botPaths(mossHome, id),
      caller: { kind: "session", sessionId: `b_${id}`, sessionKind: "bot", bot: id },
      current: () => b, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    sessions.set(ctx.sessionId, ctx);
    const driver = new BotSessionDriver(ctx, {
      home: mossHome, spawn: (o, perCommand) => host.spawn(o, perCommand),
      canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      // The person's drawn sandbox for this bot, as the daemon draws it (every scratch's home/ write-denied).
      sandbox: () => botSandboxSettings(fence.forCaller(ctx.caller).policy(), { mossHome, userHome, level, ownFolders: [ctx.paths.scratch, ctx.paths.root], os: "linux" }),
      mounts: manager.manager, mountWrites: wiring.writes, commandSandbox: wiring.commandSandbox,
      stopGraceMs: 5_000, log: (l) => console.log(l),
    });
    stops.push(() => driver.stop());
    const bash = async (command: string) => bashOut(await driver.turn(user(`CALL Bash ${JSON.stringify({ command })}`), control()));
    return { ctx, driver, bash };
  };
  return { beta, bot };
}

row("the first command that brings a mount up reads through it and writes per its grant, in that same command; the next one, with no grant, can't write", async () => {
  const unavailable = embeddedVersionCheck();
  if (unavailable !== undefined) throw new Error(`the embedded runtime is unavailable: ${unavailable.message}`);
  const w = await world();
  const x = w.bot("xbot");
  // One command: the mount comes up for it; it names home/Beta/proj, so its grant covers that folder.
  const first = await x.bash(`cat home/Beta/proj/a.txt; echo made > home/Beta/proj/made.txt; echo "w=$?"; grep fuse.host-mount /proc/self/mountinfo | wc -l`);
  console.log(`linux-launcher row 1: ${JSON.stringify(first)}`);
  expect(first).toContain(`${MARK} from Beta`);
  expect(first).toContain("w=0");
  expect(readFileSync(join(w.beta.home, "proj", "made.txt"), "utf8")).toBe("made\n");
  // The next command names no folder on Beta (the computer's name built in a variable, which `namedPaths` never reads):
  // no grant, so the write is refused (EROFS), and Beta's file is untouched; the read still works.
  const next = await x.bash(`b=Be; b="\${b}ta"; cat "home/$b/proj/a.txt"; echo again > "home/$b/proj/made.txt"; echo "w=$?"`);
  console.log(`linux-launcher row 2: ${JSON.stringify(next)}`);
  expect(next).toContain(`${MARK} from Beta`);
  expect(next).toMatch(/w=[1-9]/);
  expect(readFileSync(join(w.beta.home, "proj", "made.txt"), "utf8")).toBe("made\n");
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
  expect(xOut).not.toContain("a.txt");
  expect(xOut).not.toContain("proj");
  expect(xOut).toMatch(/x3=[1-9]/);
}, 180_000);
