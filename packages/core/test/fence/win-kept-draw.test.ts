// The sandbox draw a bot's Windows command reuses (fence/win-kept-draw.ts): after each change of something the draw
// reads, the next command draws fresh and gets what a direct draw gives; with nothing changed the second command
// reuses the first's. The draw here is the daemon's chain (`botSandboxSettings`, the secret and key reads, the floors)
// over a real temporary home. It runs on this computer's own system; the symlink row needs a system that allows them
// (not Windows without the privilege). CI runs it with the fence's tests.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Level, Os } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { liveMounts } from "../../src/fence/live-mounts";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { KeptDraws, windowsDrawKey } from "../../src/fence/win-kept-draw";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";

/** This computer's system, as the fence names it. */
const OS: Os = new MossFence({ home: tmpdir(), mossHome: join(tmpdir(), ".moss") }).os;
const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

/** A home with a MOSS home in it and one bot, `luna`; the session `s1` is hers. */
function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-kept-draw-")));
  homes.push(home);
  const moss = join(home, ".moss");
  for (const d of [join(moss, "scratch", "luna"), join(moss, "bots", "luna", "memory"), join(moss, "outputs"), join(moss, "plugins"), join(home, "work"), join(home, "docs")]) mkdirSync(d, { recursive: true });
  const st = { level: "automatic" as Level | undefined, grants: [] as string[], path: [] as string[], ports: [] as number[], bot: "luna", caller: "session s1" };
  const fence = new MossFence({ os: OS, home, mossHome: moss, temp: join(home, "tmp"), canonical: (p) => p, loopbackPorts: () => st.ports });
  const ff = { home: moss, userHome: home, os: OS };
  const ownFolders = (bot: string) => [join(moss, "scratch", bot), join(moss, "bots", bot)];
  const settings = (session: string) => botSandboxSettings(fence.policy({ sessionId: session, memoryOf: st.bot }), {
    mossHome: moss, userHome: home, level: st.level, grantedWrite: st.grants, ownFolders: ownFolders(st.bot), pathFolders: st.path, os: OS,
    ...(OS === "windows" ? { windows: true } : {}),
  });
  /** Today's draw: the daemon's chain, whole, with no kept draw. */
  const direct = (session: string) => botSandbox(withBotKeyReads(withSecretReads(settings(session), ff), ff), { userHome: home, os: OS });
  let clock = Date.now() + 60_000; // well after every folder the rows make: none is "just changed"
  const counts: string[] = [];
  // When the repository look the draw used was made: the draw's own time unless a row says it reused an older one.
  let lookAt: number | undefined;
  const kept = new KeptDraws({ now: () => clock, scanAt: () => lookAt ?? clock, count: (name) => counts.push(name) });
  let drawn = 0;
  const command = (session = "s1", o: { fail?: boolean } = {}) => {
    const key = windowsDrawKey({
      sessionId: session, botId: st.bot, kind: "bot", caller: st.caller + session, level: st.level, policy: fence.policy({ sessionId: session, memoryOf: st.bot }),
      grantedWrite: st.grants, pathFolders: st.path, ownFolders: ownFolders(st.bot), mossHome: moss, userHome: home, os: OS,
    });
    return kept.get(session, key, () => { drawn++; if (o.fail === true) throw new Error("the draw failed"); return direct(session); });
  };
  const last = () => counts[counts.length - 1];
  return { home, moss, st, fence, direct, command, counts, last, tick: (ms: number) => { clock += ms; }, lookMadeEarlier: (ms: number | undefined) => { lookAt = ms === undefined ? undefined : clock - ms; }, draws: () => drawn };
}

/** After `change`, the next command draws again, for the named part, and what it gets is what a direct draw gives. */
function after(name: string, part: string, change: (w: ReturnType<typeof world>) => void, setup?: (w: ReturnType<typeof world>) => void) {
  test(name, () => {
    const w = world();
    setup?.(w);
    w.command();
    expect(w.command()).toEqual(w.direct("s1"));
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
    const before = w.draws();
    change(w);
    const next = w.command();
    expect(w.last()).toBe(`bot sandbox: kept draw redrawn (Windows): ${part}`);
    expect(w.draws()).toBe(before + 1);
    expect(next).toEqual(w.direct("s1"));
  });
}

describe("a Windows command's kept draw", () => {
  test("two commands with nothing changed: the second reuses the first's draw, and it equals a fresh draw", () => {
    const w = world();
    const first = w.command();
    expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): none kept yet");
    const second = w.command();
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
    expect(w.draws()).toBe(1);
    expect(second).toEqual(w.direct("s1"));
    expect(second).toEqual(first);
    // A copy each time: what one command does to its settings never reaches the next.
    second.filesystem!.allowWrite!.length = 0;
    expect(w.command()).toEqual(w.direct("s1"));
  });

  after("a grant answered mid-turn: the next command draws fresh", "grants", (w) => {
    const granted = join(w.home, "granted");
    mkdirSync(granted);
    w.st.grants = [granted];
  }, (w) => { w.st.level = "ask"; });

  after("the level lowered: the next command draws fresh", "level", (w) => { w.st.level = "ask"; });
  after("the level raised: the next command draws fresh", "level", (w) => { w.st.level = "automatic"; }, (w) => { w.st.level = "ask"; });

  test("a mount added: the next command draws fresh", () => {
    const w = world();
    w.command();
    const point = join(w.moss, "scratch", "luna", "home", "other");
    try {
      liveMounts.add({ point, computer: "other", session: "s1" });
      const next = w.command();
      expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): mounts");
      expect(next).toEqual(w.direct("s1"));
    } finally { liveMounts.remove(point); }
  });

  after("a new bot folder under bots/: the next command draws fresh", "folders", (w) => { mkdirSync(join(w.moss, "bots", "sol", "memory"), { recursive: true }); });
  after("a memory folder made in a bot's folder: the next command draws fresh", "folders", (w) => { mkdirSync(join(w.moss, "bots", "luna", "agents")); });
  after("a new entry in the MOSS home: the next command draws fresh", "folders", (w) => { mkdirSync(join(w.moss, "routines")); });
  after("a new entry in the user's home: the next command draws fresh", "folders", (w) => { mkdirSync(join(w.home, "projects")); });
  after("the PATH changed: the next command draws fresh", "path", (w) => { w.st.path = [join(w.home, "tools")]; });
  after("the fence's policy changed: the next command draws fresh", "policy", (w) => { w.st.ports = [4321]; });
  after("a different caller for the same session: the next command draws fresh", "caller", (w) => { w.st.caller = "session s1, another"; });

  test("ten seconds passed: the next command draws fresh", () => {
    const w = world();
    w.command();
    w.tick(9_999);
    w.command();
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
    w.tick(2);
    const next = w.command();
    expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): age");
    expect(next).toEqual(w.direct("s1"));
  });

  test("a draw that reused a repository look made earlier is not kept past that look's ten seconds", () => {
    const w = world();
    w.lookMadeEarlier(4_000);
    w.command();
    w.lookMadeEarlier(undefined);
    w.tick(5_999);
    w.command();
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
    w.tick(2);
    const next = w.command();
    expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): age");
    expect(next).toEqual(w.direct("s1"));
  });

  test("a different session draws for itself, and the first session's draw is still kept", () => {
    const w = world();
    const one = w.command("s1");
    const two = w.command("s2");
    expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): none kept yet");
    expect(two).toEqual(w.direct("s2"));
    expect(two).not.toEqual(one);
    expect(w.command("s1")).toEqual(w.direct("s1"));
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
    expect(w.command("s2")).toEqual(w.direct("s2"));
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
  });

  test("a draw that throws is not kept: the next command draws again", () => {
    const w = world();
    w.command();
    w.tick(10_001);
    expect(() => w.command("s1", { fail: true })).toThrow("the draw failed");
    const n = w.draws();
    const next = w.command();
    expect(w.draws()).toBe(n + 1);
    expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): none kept yet");
    expect(next).toEqual(w.direct("s1"));
    w.command();
    expect(w.last()).toBe("bot sandbox: kept draw reused (Windows)");
  });

  test("a folder the draw lists that changed within the two seconds before it is not kept", () => {
    const w = world();
    const real = new KeptDraws({ count: (name) => w.counts.push(name) });
    const key = () => windowsDrawKey({
      sessionId: "s1", botId: "luna", kind: "bot", caller: "c", level: w.st.level, policy: w.fence.policy({ sessionId: "s1", memoryOf: "luna" }),
      grantedWrite: [], pathFolders: [], ownFolders: [join(w.moss, "scratch", "luna"), join(w.moss, "bots", "luna")], mossHome: w.moss, userHome: w.home, os: OS,
    });
    mkdirSync(join(w.moss, "bots", "fresh"));
    real.get("s1", key(), () => w.direct("s1"));
    expect(w.last()).toBe("bot sandbox: kept draw not kept (Windows): a folder it lists changed within 2 s");
    real.get("s1", key(), () => w.direct("s1"));
    expect(w.last()).toBe("bot sandbox: kept draw not kept (Windows): a folder it lists changed within 2 s");
    expect(real.size).toBe(0);
  });

  test.skipIf(process.platform === "win32")("a held name made a link under a write root: the next command draws fresh", () => {
    const w = world();
    writeFileSync(join(w.home, "docs", "settings"), "x");
    w.command();
    symlinkSync(join(w.home, "docs", "settings"), join(w.home, "work", ".vscode"));
    const next = w.command();
    expect(w.last()).toBe("bot sandbox: kept draw redrawn (Windows): links");
    expect(next).toEqual(w.direct("s1"));
  });
});
