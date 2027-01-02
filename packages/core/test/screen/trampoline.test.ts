// How the engine starts the screen helper: through the spawn trampoline on the plugin Bun, with an empty environment and the wire's three
// descriptors, and never any other way. The command is a pure function (no start, no libSystem); one row starts a stand-in shell as the
// "Bun" to see the command it is given really is what runs, and what happens when the plugin runtime is missing.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScreenHost } from "../../src/screen";
import { screenHelperFor, type ScreenHelperChoice } from "../../src/screen/binary";
import { HELPER_RUNTIME_MISSING } from "../../src/screen/permissions";
import { spawnHelperProcess, trampolineCommand } from "../../src/screen/process";
import { darwinTest } from "../helpers/darwin-only";
import { FakeTransport, until } from "./fakes";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const launch = { bun: "/run/bin/moss-plugin-bun", trampoline: "/home/.moss/run/plugin-run/spawn.mjs" };
const HELPER = "/home/.moss/bin/daemon/MOSS Screen.app/Contents/MacOS/moss-screen";

describe("the command that starts the helper", () => {
  test("is the plugin Bun running the trampoline on the helper's executable, and nothing else", () => {
    expect(trampolineCommand(HELPER, launch).argv).toEqual([launch.bun, launch.trampoline, HELPER]);
  });

  test("hands the trampoline an empty environment for the helper and the wire's three descriptors", () => {
    const { env, cwd } = trampolineCommand(HELPER, launch);
    expect(env.MOSS_SPAWN_ENV).toBe("{}");
    expect(JSON.parse(env.MOSS_SPAWN_ENV!)).toEqual({});
    expect(env.MOSS_SPAWN_FDS).toBe("0,1,2");
    expect(Object.keys(env).sort()).toEqual(["MOSS_SPAWN_ENV", "MOSS_SPAWN_FDS", "PATH"]);
    expect(cwd).toBe("/home/.moss/run/plugin-run");
  });
});

describe("a helper started through the trampoline's command", () => {
  // A shell stands in for the Bun: the row needs one, so it runs on the macOS job (test/helpers/darwin-only.ts).
  darwinTest("the process runs what the command says: the trampoline's file, on the helper's path, with those two variables, in the run folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-screen-trampoline-"));
    made.push(dir);
    // A shell stands in for the Bun and a script for the trampoline: it prints what it was given.
    const trampoline = join(dir, "spawn.sh");
    writeFileSync(trampoline, 'printf "%s|%s|%s|%s" "$MOSS_SPAWN_ENV" "$MOSS_SPAWN_FDS" "$PWD" "$1"\n');
    let out = "";
    let exited = false;
    spawnHelperProcess("/some/MOSS Screen.app/Contents/MacOS/moss-screen", { data: (b) => { out += new TextDecoder().decode(b); }, exit: () => { exited = true; } }, { bun: "/bin/sh", trampoline });
    await until(() => exited, 3000);
    const [envText, fds, pwd, arg] = out.split("|");
    expect(envText).toBe("{}");
    expect(fds).toBe("0,1,2");
    expect(pwd!.endsWith(dir.split("/").pop()!)).toBe(true);
    expect(arg).toBe("/some/MOSS Screen.app/Contents/MacOS/moss-screen");
  });
});

describe("when the plugin Bun or the trampoline is missing", () => {
  const missing = (): never => { throw new Error(HELPER_RUNTIME_MISSING); };
  const choice = (): ScreenHelperChoice => screenHelperFor({ platform: "darwin", execPath: "/app/moss-core", realpath: (p) => p, exists: () => true, launch: missing });

  test("the helper is unavailable with a plain reason: the displays say it, a watch is refused with it, and nothing is started", async () => {
    const host = new ScreenHost({ helper: choice(), transport: new FakeTransport(), helperTimeouts: { readyMs: 100, displaysMs: 100, startMs: 100, stopMs: 100 } });
    const listed = await host.displays();
    expect(listed.displays).toEqual([]);
    expect(listed.reason).toBe(HELPER_RUNTIME_MISSING);
    const refused = await host.watch({ device: "a".repeat(32), display: 1 }).catch((e: unknown) => e);
    expect((refused as Error).message).toBe(HELPER_RUNTIME_MISSING);
    host.close();
  });

  test("where the check waited for before the start refuses, the displays say it and nothing is started", async () => {
    let started = 0;
    const host = new ScreenHost({ helper: { ready: async () => { throw new Error(HELPER_RUNTIME_MISSING); }, spawn: () => { started++; throw new Error("started"); } }, transport: new FakeTransport(), helperTimeouts: { readyMs: 100, displaysMs: 100, startMs: 100, stopMs: 100 } });
    expect((await host.displays()).reason).toBe(HELPER_RUNTIME_MISSING);
    expect(started).toBe(0);
    host.close();
  });

  test("the start throws and never falls back to starting the program directly", () => {
    const c = choice();
    expect("spawn" in c).toBe(true);
    expect(() => (c as { spawn: (io: never) => unknown }).spawn({ data: () => {}, exit: () => {} } as never)).toThrow(HELPER_RUNTIME_MISSING);
  });

  test("the reason is plain: no path, no code, no file name", () => {
    expect(HELPER_RUNTIME_MISSING).not.toMatch(/[\\/]|\.mjs|bun:ffi|moss-plugin-bun/);
  });
});
