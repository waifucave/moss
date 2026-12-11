import { describe, expect, test } from "bun:test";
import { afterAdopt, engineAnswered, parseEnginePrepare, prepareHomeEngine, preparedNoLoginUnit, runStoppable, TakeOnce, type AutostartStatus, type DaemonLauncher, type LoginResult } from "../src/engine-launch";

function launcherOf(name: string, seen: string[]): DaemonLauncher {
  return {
    status: async () => { seen.push(`${name} status`); return { registered: true }; },
    enable: async () => { seen.push(`${name} enable`); return { ok: true, code: 0, out: "" }; },
    start: async () => { seen.push(`${name} start`); return { ok: true, code: 0, out: "" }; },
  };
}

describe("dialling before the engine is placed (afterAdopt)", () => {
  test("no login command runs before the placement is done, and each runs from the binary named then", async () => {
    const seen: string[] = [];
    let placed: string | undefined;
    let finish: () => void = () => {};
    const adopted = new Promise<void>((r) => { finish = () => { placed = "home"; seen.push("placed"); r(); }; });
    const l = afterAdopt(adopted, () => launcherOf(placed ?? "own", seen));
    const asked = l.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual([]);
    finish();
    expect(await asked).toEqual({ ok: true, code: 0, out: "" });
    await l.status();
    await l.enable();
    expect(seen).toEqual(["placed", "home start", "home status", "home enable"]);
  });

  test("a placement that failed still lets the start go, from the app's own copy", async () => {
    const seen: string[] = [];
    const l = afterAdopt(Promise.reject(new Error("no")), () => launcherOf("own", seen));
    expect(await l.status()).toEqual({ registered: true });
    expect(seen).toEqual(["own status"]);
  });

  test("the status the placement read is used once, for the first ask; a later ask goes to the binary", async () => {
    const seen: string[] = [];
    const l = afterAdopt(Promise.resolve(), () => launcherOf("home", seen), () => ({ registered: false }));
    expect(await l.status()).toEqual({ registered: false });
    expect(seen).toEqual([]);
    expect(await l.status()).toEqual({ registered: true });
    expect(seen).toEqual(["home status"]);
  });

  test("the start engine prepare already asked for answers the first start; a later one asks the OS again", async () => {
    const seen: string[] = [];
    const l = afterAdopt(Promise.resolve(), () => launcherOf("home", seen), () => undefined, () => ({ ok: true, code: 0, out: "moss-core started" }));
    expect(await l.start()).toEqual({ ok: true, code: 0, out: "moss-core started" });
    expect(seen).toEqual([]);
    await l.start();
    expect(seen).toEqual(["home start"]);
  });
});

describe("the app's starts after the first (a launcher made afresh for each, as MOSS's startEngine does)", () => {
  test("what the placement read answers the first start only; the second start, and any after a connection, reach the OS", async () => {
    const seen: string[] = [];
    const status = new TakeOnce<AutostartStatus>();
    const started = new TakeOnce<LoginResult>();
    status.put({ registered: true });
    started.put({ ok: false, code: 1, out: "the OS refused to start moss-core" });
    const startOnce = async () => {
      const l = afterAdopt(Promise.resolve(), () => launcherOf("home", seen), () => status.take(), () => started.take());
      await l.status();
      return l.start();
    };
    expect(await startOnce()).toEqual({ ok: false, code: 1, out: "the OS refused to start moss-core" });
    expect(seen).toEqual([]);
    expect(await startOnce()).toEqual({ ok: true, code: 0, out: "" });
    expect(seen).toEqual(["home status", "home start"]);
    // Connected: whatever is left is dropped, so a start after a later loss asks the OS too.
    started.put({ ok: true, code: 0, out: "moss-core is already running" });
    started.clear();
    status.clear();
    await startOnce();
    expect(seen).toEqual(["home status", "home start", "home status", "home start"]);
  });
});

describe("what the launch read is dropped once an engine answered", () => {
  test("ahead and behind count, as connected does (an update's engine swap comes through them); waiting states don't", () => {
    for (const k of ["connected", "ahead", "behind"]) expect([k, engineAnswered(k)]).toEqual([k, true]);
    for (const k of ["connecting", "starting-engine", "starting-daemon", "reconnecting", "unavailable", "refused", "stopped"]) expect([k, engineAnswered(k)]).toEqual([k, false]);
  });

  test("after an ahead connection the saved answer is gone: the next start (the new engine's, after the swap) reaches the OS", async () => {
    const seen: string[] = [];
    const started = new TakeOnce<LoginResult>();
    started.put({ ok: true, code: 0, out: "moss-core is already running" });
    // What the app's state change does on `ahead`.
    if (engineAnswered("ahead")) started.clear();
    await afterAdopt(Promise.resolve(), () => launcherOf("home", seen), () => undefined, () => started.take()).start();
    expect(seen).toEqual(["home start"]);
  });
});

describe("the dev profile and a quit", () => {
  test("after prepare found no login unit, the first enable is skipped; a later one runs", async () => {
    const seen: string[] = [];
    const skip = new TakeOnce<boolean>();
    skip.put(preparedNoLoginUnit({ reregistered: false, start: { ok: false, code: 1, out: "moss-core has no login unit for this profile" } }));
    const make = () => afterAdopt(Promise.resolve(), () => launcherOf("own", seen), () => undefined, () => undefined, () => skip.take() === true);
    expect((await make().enable()).ok).toBe(false);
    expect(seen).toEqual([]);
    await make().enable();
    expect(seen).toEqual(["own enable"]);
    expect(preparedNoLoginUnit({ reregistered: false, start: { ok: false, code: 1, out: "the OS refused to start moss-core" } })).toBe(false);
  });

  test("a prepare stuck in an OS command (it ignores SIGTERM) is cut at the app's timeout, and the app takes the older steps", async () => {
    if (process.platform === "win32") return;
    const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "moss-prep-"));
    try {
      const bin = join(dir, "moss-core");
      writeFileSync(bin, "#!/bin/sh\ntrap '' TERM\nexec sleep 30\n");
      chmodSync(bin, 0o755);
      const began = Date.now();
      // undefined: the app's `.then` then runs `adoptHomeEngine`, the older steps, which start the engine.
      expect(await prepareHomeEngine({ binary: bin, home: dir, profile: "dist", bundlePath: "/App.app", timeoutMs: 400 })).toBeUndefined();
      expect(Date.now() - began).toBeLessThan(10_000);
      // The quit is a different word: SIGTERM, which the stuck stand-in ignores, so only the timeout ends it.
      const quit = new AbortController();
      const r = runStoppable({ binary: bin, home: dir, profile: "dist" }, [], 600, quit.signal);
      quit.abort();
      expect((await r).ok).toBe(false);
      expect(Date.now() - began).toBeLessThan(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an app already quitting runs no engine prepare at all", async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await prepareHomeEngine({ binary: "/nonexistent/moss-core", home: "/nonexistent", profile: "dist", bundlePath: "/App.app", signal: stop.signal })).toBeUndefined();
  });
});

describe("engine prepare's line", () => {
  test("names the home's copy, the item's status, a re-registration and the start's outcome in autostart start's words", () => {
    const p = parseEnginePrepare('{"installed":false,"binary":"/h/bin/daemon/moss-core","release":"1.2.0","registered":true,"unchanged":true,"start":"refused"}', () => true);
    expect(p).toEqual({ placed: { binary: "/h/bin/daemon/moss-core", release: "1.2.0" }, status: { registered: true, unchanged: true }, reregistered: false, start: { ok: false, code: 1, out: "the OS refused to start moss-core" } });
    expect(parseEnginePrepare('{"installed":true,"binary":"/h/x","release":"1.2.0","unsafe":true,"registered":false,"start":"answered"}', () => true)).toEqual({ status: { registered: false }, reregistered: false, start: { ok: true, code: 0, out: "moss-core started" } });
    expect(parseEnginePrepare('{"installed":true,"binary":"/h/x","release":"1.2.0"}', () => false)).toEqual({ reregistered: false });
    expect(parseEnginePrepare("usage: moss-core engine install")).toBeUndefined();
  });
});
