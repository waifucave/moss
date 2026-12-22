// scripts/build-daemon.ts's pure half: the targets, the command each one runs, and the arguments. Nothing here
// compiles; CI's daemon job runs the real build on each of the four runners.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildStampAt, DAEMON_TARGETS, daemonCompileCommand, distExecArgv, hostBundlesLine, PACKAGE_EXEC_ARGV, MANIFEST_EMBED, occurrences, daemonFileName, daemonOutput, hostTarget, parseBuildDaemonArgs, versionLine } from "./build-daemon";
import { TEST_BUILD_LABEL } from "./test-build";

const compileCore = (JSON.parse(readFileSync(join(import.meta.dir, "..", "packages", "cli", "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["compile:core"]!;

describe("build:daemon", () => {
  test("the four targets, and which one this machine is", () => {
    expect(DAEMON_TARGETS).toEqual({ "darwin-arm64": "bun-darwin-arm64", "linux-x64": "bun-linux-x64", "linux-arm64": "bun-linux-arm64", "windows-x64": "bun-windows-x64" });
    expect(hostTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(hostTarget("linux", "x64")).toBe("linux-x64");
    expect(hostTarget("linux", "arm64")).toBe("linux-arm64");
    expect(hostTarget("win32", "x64")).toBe("windows-x64");
    expect(hostTarget("darwin", "x64")).toBeUndefined();
    expect(hostTarget("win32", "arm64")).toBeUndefined();
    expect(hostTarget("freebsd", "x64")).toBeUndefined();
  });

  test("each target's output, with .exe on Windows only", () => {
    expect(daemonFileName("windows-x64")).toBe("moss-core.exe");
    expect(daemonOutput("windows-x64")).toBe("dist/daemon/windows-x64/moss-core.exe");
    for (const t of ["darwin-arm64", "linux-x64", "linux-arm64"] as const) expect(daemonOutput(t)).toBe(`dist/daemon/${t}/moss-core`);
  });

  test("a test-marked core's command differs only in the test-build define, which carries the label", () => {
    const real = daemonCompileCommand(compileCore, "darwin-arm64");
    const test = daemonCompileCommand(compileCore, "darwin-arm64", false, true);
    expect(test).toBe(real.replaceAll("--define __MOSS_TEST_BUILD__=false ", `--define '__MOSS_TEST_BUILD__="${TEST_BUILD_LABEL}"' `));
    for (const step of test.split("&&")) expect(step.split(`'__MOSS_TEST_BUILD__="${TEST_BUILD_LABEL}"'`)).toHaveLength(2);
    expect(test).not.toContain("__MOSS_TEST_BUILD__=false");
    expect(daemonCompileCommand(compileCore, "linux-x64", false, true)).toContain(`'__MOSS_TEST_BUILD__="${TEST_BUILD_LABEL}"'`);
    expect(daemonCompileCommand(compileCore, "windows-x64", false, true)).toContain(`'__MOSS_TEST_BUILD__="${TEST_BUILD_LABEL}"'`);
    expect(() => daemonCompileCommand(compileCore, "linux-arm64", false, true)).toThrow("not linux-arm64");
    expect(versionLine("1.2.3")).toBe("moss 1.2.3");
    expect(versionLine("1.2.3", true)).toBe(`moss 1.2.3 test build (${TEST_BUILD_LABEL}: a test-marked build, never for release)`);
  });

  test("a build stamp is one more define on every step, a bare number; with none the command is what it was", () => {
    const plain = daemonCompileCommand(compileCore, "darwin-arm64");
    const stamped = daemonCompileCommand(compileCore, "darwin-arm64", false, false, "20261120090807");
    expect(stamped).toBe(plain.replaceAll("--define __MOSS_TEST_BUILD__=false ", "--define __MOSS_TEST_BUILD__=false --define __MOSS_ENGINE_BUILD__=20261120090807 "));
    for (const step of stamped.split("&&")) expect(step.split("--define __MOSS_ENGINE_BUILD__=20261120090807 ")).toHaveLength(2);
    expect(plain).not.toContain("__MOSS_ENGINE_BUILD__");
    expect(() => daemonCompileCommand(compileCore, "darwin-arm64", false, false, "2026-11-20")).toThrow("14 digits");
    // The stamp is the time of the build in UTC and orders as numbers: a later build is a larger stamp.
    expect(buildStampAt(new Date("2026-11-20T09:08:07.123Z"))).toBe("20261120090807");
    expect(Number(buildStampAt(new Date("2026-11-20T10:00:00Z")))).toBeGreaterThan(Number(buildStampAt(new Date("2026-11-20T09:59:59Z"))));
  });

  test("a release's exec argv is one flag: the OS's certificate store and the sync-call clock's preload at the target's embedded root, quoted for the building shell", () => {
    expect(distExecArgv("darwin-arm64", "darwin")).toBe("'--compile-exec-argv=--use-system-ca --preload=/$bunfs/root/sync-clock-preload.js'");
    expect(distExecArgv("linux-x64", "linux")).toBe("'--compile-exec-argv=--use-system-ca --preload=/$bunfs/root/sync-clock-preload.js'");
    expect(distExecArgv("windows-x64", "win32")).toBe('"--compile-exec-argv=--use-system-ca --preload=B:/~BUN/root/sync-clock-preload.js"');
    // The scripts' own exec argv is replaced, never left beside the release's (a second --compile-exec-argv would replace the first).
    for (const target of Object.keys(DAEMON_TARGETS) as (keyof typeof DAEMON_TARGETS)[]) {
      const command = daemonCompileCommand(compileCore, target, false, false, undefined, target.startsWith("windows-") ? "win32" : "linux");
      expect(command.split("--compile-exec-argv").length).toBe(2);
      expect(command).not.toContain(PACKAGE_EXEC_ARGV);
    }
    expect(() => daemonCompileCommand(compileCore.replace(PACKAGE_EXEC_ARGV, ""), "linux-x64")).toThrow("update scripts/build-daemon.ts");
  });

  test("the command is compile:core itself, with only the target and the output changed", () => {
    for (const target of Object.keys(DAEMON_TARGETS) as (keyof typeof DAEMON_TARGETS)[]) {
      const command = daemonCompileCommand(compileCore, target);
      expect(command).toBe(compileCore
        .replace("bun build --compile", `bun build --compile --target=${DAEMON_TARGETS[target]}`)
        .replace(PACKAGE_EXEC_ARGV, distExecArgv(target))
        .replace("--outfile ../../dist/moss-core", `--outfile ../../${daemonOutput(target)}`)
        .replaceAll("bun build ", "bun build --define __MOSS_DIST__=true --define __MOSS_TEST_BUILD__=false "));
      // The pre-bundles (the five workers, the plugin host's two bundles, the client builder's) stay as they are but for
      // the dist define and the test-build define's `false` (scripts/test-build.ts), and the compile keeps all ten entrypoints.
      const steps = command.split("&&").map((s) => s.trim());
      expect(steps.length).toBe(9);
      for (const step of steps) expect(step.startsWith("bun build --define __MOSS_DIST__=true --define __MOSS_TEST_BUILD__=false ")).toBe(true);
      expect(steps.slice(0, 8)).toEqual(compileCore.split("&&").map((s) => s.trim().replace("bun build ", "bun build --define __MOSS_DIST__=true --define __MOSS_TEST_BUILD__=false ")).slice(0, 8));
      expect(steps[8]).toContain("src/main.ts src/embedded-worker.ts src/fd-receiver-worker.ts src/linux-supervisor-worker.ts src/project-keys-worker.ts src/win-profile-worker.ts src/sync-clock-preload.ts .build/moss-plugin-host.bundle .build/moss-plugin-worker.bundle .build/moss-plugin-builder.bundle");
    }
  });

  test("--plugins-manifest: the compile step embeds the manifest file (a fourth input, beside the worker bundles)", () => {
    const command = daemonCompileCommand(compileCore, "darwin-arm64", true);
    const steps = command.split("&&").map((s) => s.trim());
    expect(steps[8]).toContain(`src/main.ts src/embedded-worker.ts src/fd-receiver-worker.ts src/linux-supervisor-worker.ts src/project-keys-worker.ts src/win-profile-worker.ts src/sync-clock-preload.ts .build/moss-plugin-host.bundle .build/moss-plugin-worker.bundle .build/moss-plugin-builder.bundle ${MANIFEST_EMBED} --outfile ../../dist/daemon/darwin-arm64/moss-core`);
    expect(MANIFEST_EMBED).toBe(".build/moss-bundled-plugins.manifest");
    expect(steps.slice(0, 8).join(" ")).not.toContain(MANIFEST_EMBED);
    expect(daemonCompileCommand(compileCore, "darwin-arm64")).not.toContain(MANIFEST_EMBED);
    expect(parseBuildDaemonArgs(["--plugins-manifest", "/x/m.manifest"], "darwin-arm64")).toEqual({ targets: ["darwin-arm64"], smoke: false, dryRun: false, pluginsManifest: "/x/m.manifest" });
    expect(parseBuildDaemonArgs(["--plugins-manifest=/y"], "darwin-arm64").pluginsManifest).toBe("/y");
    expect(() => parseBuildDaemonArgs(["--plugins-manifest"], "darwin-arm64")).toThrow("--plugins-manifest takes a file");
  });

  test("the plugin host's bundles: the line __host-bundles prints is each one's size and SHA-256", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    const sha = (t: string) => new Bun.CryptoHasher("sha256").update(t).digest("hex");
    expect(hostBundlesLine(enc("ab"), enc("cde"))).toBe(`host 2 bytes, sha256 ${sha("ab")}; worker 3 bytes, sha256 ${sha("cde")}`);
  });

  test("a cross-built core is checked by the manifest's bytes in it, exactly once", () => {
    const m = new TextEncoder().encode('{"format":1,"files":{}}\n');
    const bin = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));
    const junk = new Uint8Array([0, 1, 2, 3]);
    expect(occurrences(bin(junk, m, junk), m)).toBe(1);
    expect(occurrences(bin(junk, junk), m)).toBe(0);
    expect(occurrences(bin(m, junk, m), m)).toBe(2);
  });

  test("a compile:core of another shape is refused, not guessed at", () => {
    expect(() => daemonCompileCommand("bun build --compile src/main.ts --outfile elsewhere", "linux-x64")).toThrow("update scripts/build-daemon.ts");
    expect(() => daemonCompileCommand("bun build src/main.ts --outfile ../../dist/moss-core", "linux-x64")).toThrow("update scripts/build-daemon.ts");
  });

  test("the screen app: --profile names whose identity it carries (dist by default), --require-screen refuses a build without it", () => {
    expect(parseBuildDaemonArgs([], "darwin-arm64")).toEqual({ targets: ["darwin-arm64"], smoke: false, dryRun: false });
    expect(parseBuildDaemonArgs(["--profile", "dev"], "darwin-arm64").profile).toBe("dev");
    expect(parseBuildDaemonArgs(["--profile=dist"], "darwin-arm64").profile).toBe("dist");
    expect(parseBuildDaemonArgs(["--require-screen"], "darwin-arm64").requireScreen).toBe(true);
    expect(parseBuildDaemonArgs([], "darwin-arm64").requireScreen).toBeUndefined();
    expect(() => parseBuildDaemonArgs(["--profile", "beta"], "darwin-arm64")).toThrow("--profile takes dist or dev");
    expect(() => parseBuildDaemonArgs(["--profile"], "darwin-arm64")).toThrow("--profile takes dist or dev");
  });

  test("arguments: the host by default, a list or --all, and --smoke only with the host's own target", () => {
    expect(parseBuildDaemonArgs([], "linux-x64")).toEqual({ targets: ["linux-x64"], smoke: false, dryRun: false });
    expect(parseBuildDaemonArgs(["--target", "linux-arm64,windows-x64", "--dry-run"], "darwin-arm64")).toEqual({ targets: ["linux-arm64", "windows-x64"], smoke: false, dryRun: true });
    expect(parseBuildDaemonArgs(["--target=darwin-arm64", "--smoke"], "darwin-arm64").smoke).toBe(true);
    expect(parseBuildDaemonArgs(["--all"], "darwin-arm64").targets).toEqual(["darwin-arm64", "linux-x64", "linux-arm64", "windows-x64"]);
    expect(() => parseBuildDaemonArgs(["--target", "darwin-x64"], "darwin-arm64")).toThrow("not darwin-x64");
    expect(() => parseBuildDaemonArgs(["--target"], "darwin-arm64")).toThrow("--target takes");
    expect(() => parseBuildDaemonArgs(["--target", "linux-x64", "--smoke"], "darwin-arm64")).toThrow("--smoke runs the host's own binary");
    expect(() => parseBuildDaemonArgs([], undefined)).toThrow("name one with --target");
    expect(() => parseBuildDaemonArgs(["--sign"], "darwin-arm64")).toThrow("unknown argument --sign");
    // A test-marked core (scripts/test-build.ts): macOS's, linux-x64's and windows-x64's only.
    expect(parseBuildDaemonArgs(["--test-build"], "darwin-arm64").testBuild).toBe(true);
    expect(parseBuildDaemonArgs([], "darwin-arm64").testBuild).toBeUndefined();
    expect(parseBuildDaemonArgs(["--test-build"], "linux-x64").testBuild).toBe(true);
    expect(() => parseBuildDaemonArgs(["--test-build"], "linux-arm64")).toThrow("not linux-arm64");
    expect(parseBuildDaemonArgs(["--test-build", "--target", "windows-x64"], "darwin-arm64").testBuild).toBe(true);
    expect(() => parseBuildDaemonArgs(["--test-build", "--target", "linux-arm64"], "darwin-arm64")).toThrow("not linux-arm64");
    expect(() => parseBuildDaemonArgs(["--test-build", "--all"], "darwin-arm64")).toThrow("not linux-arm64)");
  });
});
