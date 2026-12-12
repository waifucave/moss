// `moss-core engine prepare` (main.ts `enginePrepare`): the placement, the login item and the start in one run, over fakes: a temp
// home, a recording OS, a stand-in placement. Nothing here runs launchctl, systemctl or schtasks, or starts an engine.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoginOsDeps, LoginSpec } from "@waifucave/moss-core";
import { boundedRunner, enginePrepare } from "../src/main";

const root = mkdtempSync(join(tmpdir(), "moss-prepare-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function world(o: { answering?: boolean; startAnswers?: boolean; unsafe?: boolean; profile?: "dist" | "dev"; homeRelease?: string; os?: "darwin" | "linux"; leaving?: boolean } = {}) {
  const dir = join(root, `w${n++}`);
  const bin = join(dir, ".moss", "bin", "daemon", "moss-core");
  mkdirSync(join(bin, ".."), { recursive: true });
  writeFileSync(bin, "engine");
  const calls: string[] = [];
  let state: "on" | "off" | "absent" = "absent";
  const os: LoginOsDeps = {
    async register(_s, r) { calls.push(`register ${r.loginOn ? "on" : "off"}`); state = r.loginOn ? "on" : "off"; return true; },
    async unregister() { calls.push("unregister"); state = "absent"; },
    async query() { return state; },
  };
  let answering = o.answering === true;
  const lines: string[] = [];
  const specOf = (b: string | undefined): LoginSpec => ({ os: o.os ?? "darwin", bin: b ?? "/app/moss-core", home: join(dir, ".moss"), logsDir: join(dir, ".moss", "logs"), profile: o.profile ?? "dist", homedir: dir });
  const run = (argv: string[] = ["--app", "/App.app", "--start"]) => enginePrepare(argv, {
    install: async (_a, out) => { calls.push("install"); out(JSON.stringify({ installed: false, binary: bin, release: o.homeRelease ?? "1.0.0", ...(o.unsafe ? { unsafe: true } : {}) })); return 0; },
    spec: async (homeCopy) => specOf(homeCopy),
    os,
    startThroughOs: async () => { calls.push("start"); if (o.startAnswers !== false) answering = true; return "started"; },
    answers: async () => answering,
    sleep: async () => {},
    now: (() => { let t = 0; return () => (t += 1_000); })(),
    out: (l) => lines.push(l),
    err: () => {},
    own: { release: "1.0.0" },
    enableFrom: async (b) => { calls.push(`enable from ${b === bin ? "the home's copy" : b}`); state = "on"; return true; },
    disableFrom: async (b) => { calls.push(`disable from ${b === bin ? "the home's copy" : b}`); return true; },
    gone: () => o.leaving === true,
  });
  return { run, calls, lines, specOf, bin, last: () => JSON.parse(lines.at(-1)!) as Record<string, unknown> };
}

describe("engine prepare", () => {
  test("no login item and no engine: one run places, registers the item from the home's copy and starts it", async () => {
    const w = world();
    expect(await w.run()).toBe(0);
    expect(w.calls).toEqual(["install", "register on", "start"]);
    expect(w.last()).toMatchObject({ binary: w.bin, release: "1.0.0", registered: true, start: "answered" });
  });

  test("an item already naming the home's copy is left as it is; an engine that answers is not started", async () => {
    const w = world();
    await w.run();
    w.calls.length = 0;
    expect(await w.run()).toBe(0); // the engine the first run started answers now
    expect(w.calls).toEqual(["install"]);
    expect(w.last()).toMatchObject({ registered: true, unchanged: true, start: "running" });
  });

  test("an item that names another binary is registered again from the home's copy", async () => {
    const w = world({ answering: true });
    // An item written by an older layout (the app's own binary).
    const { loginEnable } = await import("@waifucave/moss-core");
    await loginEnable(w.specOf("/Applications/MOSS.app/Contents/Resources/daemon/moss-core"), { register: async () => true, unregister: async () => {}, query: async () => "on" });
    expect(await w.run()).toBe(0);
    expect(w.last()).toMatchObject({ unchanged: false, reregistered: true, start: "running" });
  });

  test("a refused or unanswered start is said as such; the dev profile registers nothing; an unsafe copy is never named by the item", async () => {
    const slow = world({ startAnswers: false });
    await slow.run();
    expect(slow.last().start).toBe("timeout");
    const dev = world({ profile: "dev" });
    await dev.run();
    expect(dev.calls).toEqual(["install", "start"]);
    const unsafe = world({ unsafe: true });
    await unsafe.run(["--app", "/App.app"]);
    expect(unsafe.calls).toEqual(["install"]);
    expect(unsafe.last()).toMatchObject({ unsafe: true, registered: false });
  });

  test("a home copy newer than this binary writes its own definition (autostart enable run from it), never this binary's older one", async () => {
    const w = world({ homeRelease: "1.1.0" });
    expect(await w.run()).toBe(0);
    expect(w.calls).toEqual(["install", "enable from the home's copy", "start"]);
    const on = world({ homeRelease: "1.1.0", answering: true });
    const { loginEnable } = await import("@waifucave/moss-core");
    await loginEnable(on.specOf(on.bin), { register: async () => true, unregister: async () => {}, query: async () => "on" });
    await on.run();
    expect(on.calls).toEqual(["install", "enable from the home's copy"]);
    expect(on.last()).toMatchObject({ reregistered: true, start: "running" });
  });

  test("an item the person turned off stays off, on macOS and on Linux: no re-registration, no registration at the start", async () => {
    const { loginDisable } = await import("@waifucave/moss-core");
    for (const os of ["darwin", "linux"] as const) {
      const w = world({ os });
      await loginDisable(w.specOf(w.bin), { register: async () => true, unregister: async () => {}, query: async () => "off" });
      await w.run();
      expect([os, w.calls.filter((c) => c.startsWith("register") || c.startsWith("enable"))]).toEqual([os, []]);
    }
  });

  test("after the login start retired the item (macOS: both plists deleted, the job still loaded), the app's start registers it again and starts the engine", async () => {
    const { existsSync } = await import("node:fs");
    const { loginEnable, loginUnitPath, retireLoginItem } = await import("@waifucave/moss-core");
    const w = world();
    await loginEnable(w.specOf(w.bin), { register: async () => true, unregister: async () => {}, query: async () => "on" });
    const retired = await retireLoginItem(w.specOf(w.bin), async () => ({ ok: true, out: "" }));
    expect(retired.removed.length).toBe(1);
    expect(existsSync(loginUnitPath(w.specOf(w.bin))!)).toBe(false);
    expect(await w.run()).toBe(0);
    expect(w.calls).toEqual(["install", "register on", "start"]);
    expect(existsSync(loginUnitPath(w.specOf(w.bin))!)).toBe(true);
    expect(w.last()).toMatchObject({ registered: true, start: "answered" });
  });

  test("an app that is leaving (it sent SIGTERM) has its placement finished and nothing started", async () => {
    const w = world({ leaving: true });
    expect(await w.run()).toBe(0);
    expect(w.calls).toEqual(["install"]);
    expect(w.last().start).toBe("left");
  });

  test("an item the person turned off is kept current, login left off: an older engine's parked item (another binary, Background) is written again; a current one is left", async () => {
    const { loginDisable } = await import("@waifucave/moss-core");
    const { readFileSync, writeFileSync } = await import("node:fs");
    const { parkedPlistPath } = await import("../../core/src/platform/login/render");
    const w = world();
    const fake = { register: async () => true, unregister: async () => {}, query: async () => "off" as const };
    await loginDisable(w.specOf("/Applications/MOSS.app/Contents/Resources/daemon/moss-core"), fake);
    const parked = parkedPlistPath(w.specOf(w.bin));
    writeFileSync(parked, readFileSync(parked, "utf8").replace("Interactive", "Background"));
    await w.run();
    expect(w.last()).toMatchObject({ refreshedOff: true });
    const now = readFileSync(parked, "utf8");
    expect(now).toContain(`<string>${w.bin}</string>`);
    expect(now).toContain("<string>Interactive</string>");
    expect(w.calls.filter((c) => c.startsWith("register on") || c.startsWith("enable"))).toEqual([]);
    const again = (w.lines.length = 0, await w.run(), w.last());
    expect(again.refreshedOff).toBeUndefined();
  });

  test("an OS command that hangs inside prepare is cut at its bound, and prepare ends", async () => {
    if (process.platform === "win32") return;
    const began = Date.now();
    const r = await boundedRunner(300)(["/bin/sh", "-c", "trap '' TERM; exec sleep 30"]);
    expect(r.ok).toBe(false);
    expect(Date.now() - began).toBeLessThan(10_000);
    expect((await boundedRunner(5_000)(["/bin/sh", "-c", "echo fine"])).ok).toBe(true);
  });
});
