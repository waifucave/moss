import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYCHAIN_MACH_SERVICES } from "../packages/core/src/workflows/sandbox-guard";
import { accountHome, gateMayRun, hookShimProblems, internalEntries, isolatedArgv, isolationProblems, keychainDenyProfile, isolatedEnv, KEYCHAIN_DENY_PROFILE, NO_BUS, NOT_STARTED, routesOf } from "./internal-entries";

const ROOT = join(import.meta.dir, "..");

/** The entries main.ts routes today, as a snapshot compared for equality: a new or removed route fails here until it is decided on purpose. */
const EXPECTED_ROUTES = [
  "__automation-worker", "__bundled-manifest", "__dev-keychain-adopt", "__embedded-probe", "__fd-receiver-probe", "__fetch-probe", "__ffi-probe",
  "__host-bundles", "__host-code-adapter-probe", "__host-env-lazy-probe", "__keychain-ffi-probe", "__linux-bus-relay", "__linux-confine", "__linux-sandbox-shim",
  "__runtime-state-probe", "__runtime-workflow-worker", "__runtimes-probe", "__verify-feed", "__worker-entry-probe", "__workflow-worker", "bridge",
  "code-agent", "hook-shim",
];

describe("the compiled binary's internal entries are derived from main.ts's own routes", () => {
  const entries = internalEntries(ROOT);
  test("the derived route list equals the committed snapshot", () => {
    expect(entries).toEqual([...EXPECTED_ROUTES].sort());
  });
  test("no argv mention in main.ts's route block escapes the derivation", () => {
    expect(routesOf(ROOT).unexplained).toEqual([]);
  });
  test("every entry listed as not started is still a route (no stale reason)", () => {
    for (const e of Object.keys(NOT_STARTED)) expect(entries).toContain(e);
  });
  test("code-agent (it reads the login Keychain's harness token) is never started", () => {
    expect(NOT_STARTED["code-agent"]).toBeDefined();
  });
  test("the plugin run probes (compiled out of a release) are not entries", () => {
    for (const e of ["__plugin-run-probe", "__plugin-host-probe", "__restrict-probe"]) expect(entries).not.toContain(e);
  });
});

describe("where the gate may run", () => {
  test("only on GitHub Actions: CI=true or the opt-in variable alone is not enough", () => {
    expect(gateMayRun({ CI: "true" })).toBe(false);
    expect(gateMayRun({ MOSS_INTERNAL_ENTRIES: "1" })).toBe(false);
    expect(gateMayRun({})).toBe(false);
    expect(gateMayRun({ GITHUB_ACTIONS: "true" })).toBe(false);
    expect(gateMayRun({ GITHUB_ACTIONS: "true", CI: "true" })).toBe(true);
    expect(gateMayRun({ GITHUB_ACTIONS: "true", MOSS_INTERNAL_ENTRIES: "1" })).toBe(true);
    expect(gateMayRun({ GITHUB_ACTIONS: "false", CI: "true" })).toBe(false);
  });
});

describe("the gate cannot reach the Keychain, by construction", () => {
  test("macOS: every process runs under a seatbelt that denies both Keychain mach services", () => {
    const argv = isolatedArgv(["/bin/echo", "x"], `${"dar"}${"win"}` as NodeJS.Platform);
    expect(argv.slice(0, 2)).toEqual(["/usr/bin/sandbox-exec", "-p"]);
    expect(argv.slice(3)).toEqual(["/bin/echo", "x"]);
    expect(argv[2]).toContain("(deny mach-lookup");
    for (const s of KEYCHAIN_MACH_SERVICES) expect(KEYCHAIN_DENY_PROFILE).toContain(`(global-name "${s}")`);
  });
  test("macOS profile also denies the Keychains folder's reads and every write under the account home, taken from the password database", () => {
    const p = keychainDenyProfile("/Users/someone");
    expect(p).toContain('(deny file-read* (subpath "/Users/someone/Library/Keychains"))');
    expect(p).toContain('(deny file-write* (subpath "/Users/someone"))');
    expect(accountHome()).toBe(require("node:os").userInfo().homedir);
  });
  test("macOS (a no-op elsewhere): a stand-in read under ~/Library/Keychains and a write under the account home are denied, controls work", () => {
    expect(isolationProblems()).toEqual([]);
  });
  test("Linux: the session bus leads nowhere and no user runtime dir or display is passed on", () => {
    const env = isolatedEnv({ PATH: "/bin", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", XDG_RUNTIME_DIR: "/run/user/1000", DISPLAY: ":0" }, "linux");
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe(NO_BUS);
    expect(env.DBUS_SYSTEM_BUS_ADDRESS).toBe(NO_BUS);
    expect(env.XDG_RUNTIME_DIR).toBeUndefined();
    expect(env.DISPLAY).toBeUndefined();
  });
  test("the only spawn in internal-entries.ts is the isolating one", () => {
    const src = readFileSync(join(ROOT, "scripts/internal-entries.ts"), "utf8");
    expect(src.match(/spawnSync\(/g)?.length).toBe(1);
    expect(src).toContain("const r = spawnSync(full[0]!, full.slice(1), { env: isolatedEnv(env)");
  });
});

describe.skipIf(process.platform === "win32")("the hook wrapper's rows hold from source, started the way Claude Code starts a hook", () => {
  test("no problems when the binary is `bun main.ts` (a stand-in for the compiled one)", () => {
    const wrapper = join(ROOT, "packages", "cli", "src", "main.ts");
    const dir = mkdtempSync(join(tmpdir(), "moss-stand-in-"));
    const stand = join(dir, "stand.sh");
    writeFileSync(stand, `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`, { mode: 0o755 });
    try {
      // Throwaway HOME and MOSS_HOME; the hook shim reads no key, and the stand-in is a source run, so it does not refuse (expectRefusal false).
      expect(hookShimProblems(stand, { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, MOSS_HOME: join(dir, "home") }, false)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
