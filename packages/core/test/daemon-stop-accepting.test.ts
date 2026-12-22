// A daemon that is stopping must not look connectable (try 9: the owner quit with a turn running and reopened 4 s
// later; the old daemon, still going, took the new app's connection and never answered its proof). Once the pair
// stops the daemon, its listener is gone at once: a new connection is refused before the stop's tail has run, and the
// whole stop is bounded (`stopWithin`).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon, stopWithin, type RunningDaemon } from "../src/daemon";

let daemon: RunningDaemon | undefined;
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
});

const connects = (path: string): Promise<boolean> => Bun.connect({ unix: path, socket: { data() {} } }).then((s) => { s.end(); return true; }, () => false);

describe.skipIf(process.platform === "win32")("a daemon the pair stops", () => {
  test("takes no new connection from the moment the pair stops it, and its stop ends within the bound", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-stopacc-"));
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none",
      links: { binary: null, handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
      parts: { userHome: mkdtempSync(join(tmpdir(), "moss-stopacc-user-")) },
    });
    expect(await connects(daemon.socketPath)).toBe(true);
    // The pair stops (no app: at once). The daemon's own stop runs a moment later (the pair's answer goes first).
    daemon.quitPair("quit");
    expect(await connects(daemon.socketPath)).toBe(false);
    const why = await daemon.pairStopped;
    expect(why).toContain("quit");
    const t0 = performance.now();
    const d = daemon;
    daemon = undefined;
    const stopping = stopWithin(d, 5_000);
    // While its tail runs (stopWithin calls stop a microtask on), the stop names what it still waits on; once done,
    // nothing.
    await Promise.resolve();
    await Promise.resolve();
    expect(d.stopPending?.()).toContain("the bot side, the node and the links");
    await stopping;
    expect(performance.now() - t0).toBeLessThan(5_500);
    expect(existsSync(d.socketPath)).toBe(false);
    expect(d.stopPending?.()).toEqual([]);
  }, 60_000);
});

describe("stopWithin cut off at its bound", () => {
  test("names the tail steps still pending", async () => {
    const lines: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      await stopWithin({ stop: () => new Promise<void>(() => {}), stopPending: () => ["the bot conversations' drivers", "runtime-state.db's close"] }, 30);
      await stopWithin({ stop: () => new Promise<void>(() => {}) }, 30);
    } finally {
      console.error = error;
    }
    // Only the stop's own lines: another test's daemon may still be logging (its plugin start) while console.error is replaced here.
    const stops = lines.filter((l) => l.startsWith("[stop] "));
    expect(stops).toEqual([
      "[stop] not done after 0.03 s (still waiting on the bot conversations' drivers; runtime-state.db's close): the process ends anyway",
      "[stop] not done after 0.03 s: the process ends anyway",
    ]);
  });
});

describe.skipIf(process.platform === "win32")("a stop that keeps the app open (RL: a release switch)", () => {
  const boot = (home: string) => startDaemon({
    home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none",
    links: { binary: null, handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
    parts: { userHome: mkdtempSync(join(tmpdir(), "moss-keepapp-user-")) },
  });

  test("leaves the mark the next daemon takes; a plain stop leaves none", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-keepapp-"));
    const mark = join(home, "run", "app-kept.json");
    const first = await boot(home);
    await stopWithin(first, 5_000, { keepApp: true });
    expect(existsSync(mark)).toBe(true);
    // The next daemon on this home takes it (and the mark is gone, so a later start is an ordinary one).
    daemon = await boot(home);
    expect(existsSync(mark)).toBe(false);
    await stopWithin(daemon, 5_000);
    daemon = undefined;
    expect(existsSync(mark)).toBe(false);
  }, 60_000);
});
