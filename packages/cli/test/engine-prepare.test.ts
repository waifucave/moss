// `moss-core engine prepare` (main.ts `enginePrepare`): the placement, the login item and the start in one run, over fakes: a temp
// home, a recording OS, a stand-in placement. Nothing here runs launchctl, systemctl or schtasks, or starts an engine.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoginOsDeps, LoginSpec } from "@waifucave/moss-core";
import { enginePrepare } from "../src/main";

const root = mkdtempSync(join(tmpdir(), "moss-prepare-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function world(o: { answering?: boolean; startAnswers?: boolean; unsafe?: boolean; profile?: "dist" | "dev" } = {}) {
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
  const specOf = (b: string | undefined): LoginSpec => ({ os: "darwin", bin: b ?? "/app/moss-core", home: join(dir, ".moss"), logsDir: join(dir, ".moss", "logs"), profile: o.profile ?? "dist", homedir: dir });
  const run = (argv: string[] = ["--app", "/App.app", "--start"]) => enginePrepare(argv, {
    install: async (_a, out) => { calls.push("install"); out(JSON.stringify({ installed: false, binary: bin, release: "1.0.0", ...(o.unsafe ? { unsafe: true } : {}) })); return 0; },
    spec: async (homeCopy) => specOf(homeCopy),
    os,
    startThroughOs: async () => { calls.push("start"); if (o.startAnswers !== false) answering = true; return "started"; },
    answers: async () => answering,
    sleep: async () => {},
    now: (() => { let t = 0; return () => (t += 1_000); })(),
    out: (l) => lines.push(l),
    err: () => {},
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
});
