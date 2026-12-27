// MOSS for real, in Electron, against the fake engine: it starts headless (no window shown, no Dock icon, no focus, no
// sound), connects with `surface: "moss"`, registers its own answer key, reports its presence, and draws the three
// columns from the engine's data: the bots with their living faces and their moods in words, the selected bot's
// conversation with its attachment and the card the router placed in it, another bot's card (in the strip, on a Mac behind the bell), and the
// side panel with the live picture and the routines. Its own page has the bridge and no Node; no plugin part is in it.
//
// CI runs it (CI=true and MOSS_UI_TESTS=1). Locally it runs only when MOSS_UI_LOCAL_ELECTRON names an Electron that can
// never come to the front (a copy with LSBackgroundOnly on macOS: `bun run scripts/background-electron.ts <dir>`).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startFakeEngine, type FakeEngine } from "./fake-engine/engine";
import { BOTS, botId } from "./fake-engine/fixtures";
import { pagePng } from "./picture";
import { IDLE_WORK_FILE } from "../src/main/render-marker";

const root = join(import.meta.dir, "..");
const ci = process.env.CI === "true" && process.env.MOSS_UI_TESTS === "1";
const localElectron = process.env.MOSS_UI_LOCAL_ELECTRON;
const enabled = ci || (localElectron !== undefined && localElectron !== "");

function electron(): string {
  return localElectron !== undefined && localElectron !== "" ? localElectron : (createRequire(join(root, "package.json"))("electron") as string);
}

function refuseForegroundElectron(): void {
  if (ci || process.platform !== "darwin") return;
  const plist = join(dirname(dirname(localElectron!)), "Info.plist");
  const value = spawnSync("plutil", ["-extract", "LSBackgroundOnly", "raw", plist], { encoding: "utf8" });
  if (value.status !== 0 || value.stdout.trim() !== "true") throw new Error(`MOSS_UI_LOCAL_ELECTRON (${localElectron}) is not a background-only Electron`);
}

interface Facts {
  ok: boolean;
  origin: string;
  node: boolean;
  bridge: string;
  columns: string[];
  rows: number;
  faces: number;
  moods: string[];
  bubbles: number;
  attachments: number;
  cards: string[];
  cardFrames: number;
  behindBell: number;
  fromBell: { says: string; place: string } | null;
  composer: string | null;
  freeComposer: string | null;
  panel: number;
  picture: number;
  hello: { surface: string | null; mountPoints: string[] | null; release: unknown };
  visibleWindows: number;
  name: string;
  log: string[];
}

let work: string;
const tmp: string[] = [];

beforeAll(() => {
  if (!enabled) return;
  refuseForegroundElectron();
  work = mkdtempSync(join(tmpdir(), "moss-ui-"));
  tmp.push(work);
  const built = spawnSync(process.execPath, ["run", "scripts/build.ts", "--test-build"], { cwd: root, encoding: "utf8" });
  expect(built.status, built.stderr).toBe(0);
  // The build takes longer than a hook's default 5 s on a slow runner.
}, 180_000);

afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

async function smoke(e: FakeEngine, home: string, bot: string, dev = false): Promise<{ facts: Facts | undefined; output: string }> {
  const out = join(home, "smoke.json");
  const env: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: home, MOSS_USER_DATA: join(home, "user-data"), MOSS_TEST_FRONT: "1", MOSS_TEST_BOT: bot, MOSS_TEST_CARDS: "2", MOSS_TEST_FREE_BOT: "cobalt", ELECTRON_ENABLE_LOGGING: "1" };
  delete env.MOSS_PROFILE;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MOSS_APP_TOKEN;
  const flag = `--moss-smoke=${out}`;
  // The contributor command gets a private OS home. Its already-running engine is this test's, on ~/.moss-dev.
  const child = dev
    ? spawn(process.execPath, ["run", "dev:moss", "--no-build", flag], { cwd: join(root, "../.."), env: { ...env, HOME: dirname(home) }, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(electron(), [root, flag], { env, stdio: ["ignore", "pipe", "pipe"] });
  pid = dev ? undefined : child.pid;
  let output = "";
  child.stdout.on("data", (d: Buffer) => {
    output += d.toString();
    // The engine proves the pid of Electron, not that of the command that started it.
    const found = dev && /MOSS Dev started \(pid (\d+)\)/.exec(output);
    if (found) pid = Number(found[1]);
  });
  child.stderr.on("data", (d: Buffer) => { output += d.toString(); });
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 90_000);
    child.on("exit", () => { clearTimeout(t); resolve(); });
  });
  void e;
  return { facts: existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) as Facts : undefined, output: output.slice(-6000) };
}

let pid: number | undefined;

describe.skipIf(!enabled)("MOSS in Electron, headless, against the fake engine", () => {
  if (ci && process.platform === "linux") test("bun run dev:moss opens the bots window on the dev engine", async () => {
    const user = mkdtempSync(join(tmpdir(), "moss-dev-ui-"));
    tmp.push(user);
    const home = join(user, ".moss-dev");
    const e = await startFakeEngine({ home, picturePng: await pagePng(), frameMs: 300, peerPid: () => pid });
    try {
      const { facts, output } = await smoke(e, home, "juniper", true);
      expect(facts, output).toMatchObject({ ok: true, name: "MOSS Dev", visibleWindows: 0, origin: "moss-app://app", hello: { surface: "moss" }, columns: ["list", "conversation", "panel"], rows: 8 });
      expect(facts!.bubbles).toBeGreaterThan(0);
      expect(existsSync(join(user, ".moss"))).toBe(false);
    } finally { await e.close(); }
  }, 120_000);

  test("connects as moss and draws the three columns with the bots, a conversation, its cards and the side panel", async () => {
    const home = mkdtempSync(join(tmpdir(), "mu-"));
    tmp.push(home);
    const e = await startFakeEngine({ home, picturePng: await pagePng(), frameMs: 300, peerPid: () => pid });
    try {
      const { facts, output } = await smoke(e, home, "juniper");
      expect(facts, output).toBeDefined();
      const f = facts!;
      expect(f.ok, output).toBe(true);
      // Headless: nothing shown. The app is MOSS, the bots app, never MOSS Code.
      expect(f.visibleWindows).toBe(0);
      expect(f.name).toBe("MOSS");
      // The hello: the moss surface, which mounts nothing from plugins.
      expect(f.hello.surface).toBe("moss");
      expect(f.hello.mountPoints).toEqual([]);
      const hello = e.calls().find((c) => c.method === "protocol.hello")?.params as Record<string, unknown>;
      expect(hello).toMatchObject({ role: "app", surface: "moss" });
      // Its own page: the bridge, no Node.
      expect(f.origin).toBe("moss-app://app");
      expect(f.node).toBe(false);
      expect(f.bridge).toBe("object");
      // The three columns.
      expect(f.columns).toEqual(["list", "conversation", "panel"]);
      // Eight bots, each with a face and its mood in words. Two need the person: Kite asks, and a card of Juniper's is open while she
      // works; the other six each do something else.
      expect(f.rows).toBe(8);
      expect(f.faces).toBeGreaterThanOrEqual(9); // the rows' and the header's
      expect(f.moods.filter((m) => m === "Needs you").length).toBe(2);
      expect(new Set(f.moods).size).toBe(7);
      // The conversation, its attachment, the composer.
      expect(f.bubbles).toBe(4);
      expect(f.attachments).toBe(1);
      // While a card waits it stands in the message box, which is there again where none does.
      expect(f.composer).toBeNull();
      expect(f.freeComposer).toBe("Message Cobalt");
      // Juniper's card stands in the message box, in its own sealed frame. Kite's has the strip over the conversation, in one too; on a Mac it
      // waits behind the bell, which says so, and is drawn there once the person opens it.
      if (process.platform === "darwin") {
        expect({ cards: f.cards, frames: f.cardFrames, behindBell: f.behindBell }, output).toEqual({ cards: ["conversation"], frames: 1, behindBell: 1 });
        expect(f.fromBell?.place, JSON.stringify(f.fromBell)).toBe("strip");
        expect(f.fromBell?.says).toStartWith("Kite: ");
      } else {
        expect({ cards: f.cards.sort(), frames: f.cardFrames, behindBell: f.behindBell }, output).toEqual({ cards: ["conversation", "strip"], frames: 2, behindBell: 0 });
      }
      // The strip on the right: the live picture, and in its place every bot's routines, Juniper's five and Fern's two.
      expect(f.picture).toBe(1);
      expect(f.panel).toBe(7);
      // MOSS registered its own key, said where it is, and reported its presence showing Juniper.
      const methods = e.calls().map((c) => c.method);
      for (const m of ["device.programKey.set", "release.record", "presence.report", "events.subscribe", "card.placement"]) expect(methods, m).toContain(m);
      expect(e.keys.keyOf("devstudio0000000001", "moss")).toBeDefined();
      // (The last report, as MOSS quits, says its window is gone.)
      const reports = e.calls().filter((c) => c.method === "presence.report").map((c) => c.params as { windows: { window: string; focused: boolean; showing: unknown }[] });
      expect(reports.some((r) => r.windows[0]?.window === "main" && r.windows[0].focused && JSON.stringify(r.windows[0].showing) === JSON.stringify({ kind: "bot", id: "juniper" }))).toBe(true);
      expect(reports.at(-1)?.windows).toEqual([]);
      // MOSS never asked to stop the engine.
      expect(methods).not.toContain("pair.quit");
    } finally {
      await e.close();
    }
  }, 120_000);

  // The system ends MOSS as each one does it: Linux tells every process of it to end together, a Mac says so and then has MOSS quit, Windows says it to the window.
  // Also while it is still starting, its pages on their way and its windows not all open yet.
  for (const early of [false, true]) test(`a logout or a restart${early ? ", also while it starts" : ""}: MOSS holds nothing up, leaves with no crash, and doesn't tell the engine to quit`, async () => {
    const home = mkdtempSync(join(tmpdir(), "mu-"));
    tmp.push(home);
    const ends = join(home, "system-ends");
    const linux = process.platform === "linux";
    let child: ReturnType<typeof spawn> | undefined;
    const e = await startFakeEngine({ home, peerPid: () => child?.pid });
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: home, MOSS_USER_DATA: join(home, "user-data"), MOSS_TEST_SYSTEM_ENDS: ends, ELECTRON_ENABLE_LOGGING: "1" };
      delete env.MOSS_PROFILE;
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.MOSS_APP_TOKEN;
      // Its own process group on Linux, so the signal reaches MOSS and its helpers and nothing else.
      child = spawn(electron(), [root, "--moss-headless"], { env, stdio: ["ignore", "pipe", "pipe"], detached: linux });
      let output = "";
      child.stdout!.on("data", (d: Buffer) => { output += d.toString(); });
      child.stderr!.on("data", (d: Buffer) => { output += d.toString(); });
      const exited = new Promise<{ status: number | null; signal: NodeJS.Signals | null }>((resolve) => child!.on("exit", (status, signal) => resolve({ status, signal })));
      const end = Date.now() + 60_000;
      const there = () => e.calls().some((c) => early || c.method === "bot.records");
      while (!there() && Date.now() < end) await Bun.sleep(early ? 10 : 100);
      expect(there(), output.slice(-4000)).toBe(true);
      if (!early) await Bun.sleep(2_000);
      expect(child.exitCode, output.slice(-4000)).toBeNull();
      if (linux) process.kill(-child.pid!, "SIGTERM"); else writeFileSync(ends, "now");
      // On Linux its helpers end with it, so it ends itself on the spot (SIGKILL, by its own hand); a crash is another signal.
      const left = await Promise.race([exited, Bun.sleep(20_000).then(() => undefined)]);
      expect(left, `still running 20 s after the system's word, or crashed\n${output.slice(-4000)}`).toEqual(linux ? { status: null, signal: "SIGKILL" } : { status: 0, signal: null });
      expect(output).not.toContain("GPU process isn't usable");
      expect(e.calls().some((c) => c.method === "pair.quit")).toBe(false);
      // The next start draws as before: a drawing process that ended with MOSS is no sign of a broken one.
      expect(output).not.toContain("the next start draws in software");
    } finally {
      try { if (linux) process.kill(-child!.pid!, "SIGKILL"); else child?.kill("SIGKILL"); } catch { /* already gone */ }
      await e.close();
    }
  }, 120_000);

  test("the list rests, one thinking bot stays under budget, hides completely and wakes to work", async () => {
    const home = mkdtempSync(join(tmpdir(), "mu-idle-"));
    tmp.push(home);
    const e = await startFakeEngine({ home, noCards: true, peerPid: () => pid });
    // Ten bots, a full strip.
    for (const name of ["Wren", "Pip"]) {
      const made = await e.bots.create({ name }, { kind: "user" });
      e.feed.set({ subject: { kind: "bots", id: made.id }, state: "idle", name, since: Date.now() - 3_600_000 });
    }
    // Put all bots idle (Onyx stays asleep) so the bot list is genuinely idle.
    for (const b of BOTS) {
      e.feed.set({ subject: { kind: "bots", id: botId(b.name) }, state: b.mood === "asleep" ? "asleep" : "idle", name: b.name, since: Date.now() - b.ago * 60_000 });
    }
    const out = join(home, "idle-measure.json");
    const workMarker = join(home, IDLE_WORK_FILE);
    let phase = "";
    const watchWork = setInterval(() => {
      if (!existsSync(workMarker)) return;
      const next = readFileSync(workMarker, "utf8");
      if (next === phase || (next !== "thinking" && next !== "working")) return;
      phase = next;
      e.feed.set({ subject: { kind: "bots", id: "juniper" }, state: next, name: "Juniper", ...(next === "working" ? { tool: "Read" } : {}), since: Date.now() });
    }, 100);
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, MOSS_HOME: home, MOSS_USER_DATA: join(home, "user-data"), MOSS_TEST_FRONT: "1", ELECTRON_ENABLE_LOGGING: "1" };
      delete env.MOSS_PROFILE;
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.MOSS_APP_TOKEN;
      const child = spawn(electron(), [root, `--moss-idle-measure=${out}`, "--force-prefers-no-reduced-motion"], { env, stdio: ["ignore", "pipe", "pipe"] });
      pid = child.pid;
      let output = "";
      child.stdout.on("data", (d: Buffer) => { output += d.toString(); });
      child.stderr.on("data", (d: Buffer) => { output += d.toString(); });
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 120_000);
        child.on("exit", () => { clearTimeout(t); resolve(); });
      });
      expect(existsSync(out), output.slice(-6000)).toBe(true);
      interface Phase { seconds: number; frames: number; framesPerSec: number; draws: number; drawsPerSec: number; faces?: number; byFace?: Record<string, number>; shownPerSec: number; longestMs: number }
      interface HiddenPhase extends Phase { mainFrames: number; docFrames: number }
      interface IdleResult { ok: boolean; platform: string; visibleWindows: number; start: { seconds: number; framesPerSec: number; cpuByType: Record<string, number>; reduced: boolean; shownLightMs: number; hiddenLightMs: number; light: number }; longer: Phase & { soft: boolean; cpuByType: Record<string, number>; thinkingDraws: Record<string, number> }; idle: Phase & { faces: number; cpuSeconds20s: number; cpuByType20s: Record<string, number> }; hidden: HiddenPhase; thinking: Phase & { visible: boolean; thinkingDraws: Record<string, number>; cpuByType20s: Record<string, number> }; reference: { drawn: number; gpuSeconds: number }; working: Phase }
      const m = JSON.parse(readFileSync(out, "utf8")) as IdleResult;
    console.log(`EDGE-MEASURE [${m.platform}] ${JSON.stringify((m as IdleResult & { outputPaints: unknown }).outputPaints)}`);
      /** What the display gave the window meanwhile. */
      const display = (p: Phase): string => `of ${p.shownPerSec} display frames a second, the longest wait for one ${p.longestMs} ms`;
      console.log(`IDLE-MEASURE [${m.platform}] faces=${m.idle.faces} | idle: ${m.idle.framesPerSec} fps (${m.idle.drawsPerSec} draws/s, 20s CPU=${m.idle.cpuSeconds20s}s ${JSON.stringify(m.idle.cpuByType20s)}) | hidden: ${m.hidden.framesPerSec} fps (main=${m.hidden.mainFrames}, doc=${m.hidden.docFrames}, draws=${m.hidden.draws}) | working: ${m.working.framesPerSec} fps (${m.working.drawsPerSec} draws/s, ${display(m.working)})`);
      expect(m.ok, output.slice(-6000)).toBe(true);
      expect(m.visibleWindows).toBe(0);
      // The start page's breathing light: the same ceiling and floor, and nothing once the window is put away.
      console.log(`START-MEASURE [${m.platform}] ${m.start.framesPerSec} fps, reduced motion ${m.start.reduced}, the light moved ${m.start.shownLightMs} ms while shown and ${m.start.hiddenLightMs} ms while hidden, CPU seconds ${JSON.stringify(m.start.cpuByType)}`);
      expect((m.start.cpuByType.GPU ?? 0) / m.start.seconds).toBeLessThanOrEqual(0.25);
      expect(m.start.framesPerSec).toBeGreaterThanOrEqual(10);
      expect(m.start.light).toBeGreaterThan(0);
      expect(m.start.hiddenLightMs).toBe(0);
      // Same quarter-core ceiling as the host acceptance row, over the measured idle interval.
      expect((m.idle.cpuByType20s.GPU ?? 0) / m.idle.seconds).toBeLessThanOrEqual(0.25);
      expect(m.idle.faces).toBe(11);
      console.log(`THINKING-MEASURE [${m.platform}] ${m.thinking.framesPerSec} fps ${display(m.thinking)}, paints ${JSON.stringify(m.thinking.thinkingDraws)}, CPU seconds ${JSON.stringify(m.thinking.cpuByType20s)}`);
      console.log(`REFERENCE-MEASURE [${m.platform}] a fixed drawing cost the graphics process ${(1000 * m.reference.gpuSeconds / m.reference.drawn).toFixed(2)} ms a picture, ${JSON.stringify(m.reference)}`);
      expect(m.reference.drawn).toBeGreaterThan(0);
      expect(m.thinking.visible).toBe(true);
      for (const surface of ["face face--list", "face face--header"]) {
        expect((m.thinking.thinkingDraws[surface] ?? 0) / m.thinking.seconds).toBeGreaterThanOrEqual(10);
      }
      expect(m.thinking.framesPerSec, display(m.thinking)).toBeGreaterThanOrEqual(10);
      expect((m.thinking.cpuByType20s.GPU ?? 0) / m.thinking.seconds).toBeLessThanOrEqual(0.25);
      // And over a conversation that goes on under the top's soft edge, where the face moves over the blur: no more than that either.
      console.log(`LONGER-MEASURE [${m.platform}] ${m.longer.framesPerSec} fps ${display(m.longer)}, soft ${m.longer.soft}, paints ${JSON.stringify(m.longer.thinkingDraws)}, CPU seconds ${JSON.stringify(m.longer.cpuByType)}`);
      expect(m.longer.soft).toBe(true);
      expect(m.longer.framesPerSec, display(m.longer)).toBeGreaterThanOrEqual(10);
      expect((m.longer.cpuByType.GPU ?? 0) / m.longer.seconds).toBeLessThanOrEqual(0.25);
      // Hidden window (both main-process hide/pause and Page Visibility API) must draw 0 frames.
      expect(m.hidden.mainFrames).toBe(0);
      expect(m.hidden.docFrames).toBe(0);
      expect(m.hidden.frames).toBe(0);
      expect(m.hidden.draws).toBe(0);
      // Idle bot list must rest at a low frame rate (a few frames/sec at most).
      expect(m.idle.framesPerSec).toBeLessThanOrEqual(5);
      // Working bot must animate actively without dragging all idle siblings up to full rate.
      expect(m.working.framesPerSec).toBeGreaterThan(m.idle.framesPerSec * 2);
      expect(m.working.framesPerSec, display(m.working)).toBeGreaterThanOrEqual(10);
      expect(m.working.drawsPerSec).toBeLessThan(m.working.framesPerSec * 5);
    } finally {
      clearInterval(watchWork);
      await e.close();
    }
  }, 150_000);
});
