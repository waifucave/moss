// scripts/dev-app.ts's plan. Nothing here builds or opens the app: a window on this screen is CI's alone (plan §8).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeDevAppPlan, DEV_APP_BUNDLE, devAppEnv, devAppPaths, devAppPlan, devAppSignSteps, devAppStale, electronBinaryMissing, MICROPHONE_USAGE } from "./dev-app";
import { appPeerRequirement } from "../packages/core/src/platform/peer-signature";
import { hostRequirement } from "../packages/core/src/host/world";
import { appRequirement } from "../packages/core/src/bundled-identities";

const plan = (argv: string[], platform: NodeJS.Platform = "linux", env: NodeJS.ProcessEnv = {}) => devAppPlan({ argv, env, platform, userHome: "/home/u" });

describe("the dev app's plan", () => {
  test("builds, then runs apps/desktop under Electron on ~/.moss-dev with the dev profile, on every OS", () => {
    for (const [platform, os] of [["darwin", "macos"], ["linux", "linux"], ["win32", "windows"]] as const) {
      expect(plan([], platform)).toEqual({
        program: "code",
        os,
        home: "/home/u/.moss-dev",
        build: true,
        args: ["apps/desktop"],
        env: { MOSS_HOME: "/home/u/.moss-dev", MOSS_PROFILE: "dev" },
        dryRun: false,
      });
    }
  });

  test("the flags, and Electron's arguments after them or after a --", () => {
    expect(plan(["--no-build"]).build).toBe(false);
    expect(plan(["--dry-run", "--no-build"])).toMatchObject({ dryRun: true, build: false });
    expect(plan(["--", "--no-build"]).args).toEqual(["apps/desktop", "--no-build"]);
    expect(plan(["--inspect=9229"]).args).toEqual(["apps/desktop", "--inspect=9229"]);
  });

  test("the dev home's own refusals: never the dist home", () => {
    expect(() => plan([], "linux", { MOSS_HOME: "/home/u/.moss" })).toThrow("dist home");
    expect(plan([], "linux", { MOSS_HOME: "/tmp/h" }).home).toBe("/tmp/h");
  });

  test("--dry-run says what would run, as which identity", () => {
    const lines = describeDevAppPlan(plan(["--dry-run"]), "/x/electron");
    expect(lines).toEqual([
      "dev:app: the plan on linux (dry run: nothing is built or opened)",
      "  home     /home/u/.moss-dev",
      "  build    (in apps/desktop) bun run build",
      "  run      /x/electron apps/desktop",
      "  as       MOSS Code Dev (com.waifucave.moss.code.dev), MOSS_HOME=/home/u/.moss-dev MOSS_PROFILE=dev",
    ]);
  });
});

describe("dev:moss", () => {
  test("the bots app has the development home, profile, service and user data on every system", () => {
    const scripts = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")).scripts;
    expect(scripts["dev:moss"]).toBe("bun run scripts/dev-app.ts --moss");
    for (const os of ["darwin", "linux", "win32"] as const) {
      const p = plan(["--moss", "--dry-run"], os);
      expect(p).toMatchObject({ program: "moss", build: true, dryRun: true, args: ["apps/moss"] });
      const env = devAppEnv(p, { MOSS_PROFILE: "dist", MOSS_DAEMON_BIN: "other", MOSS_KEYCHAIN_SERVICE: "other", MOSS_USER_DATA: "other", MOSS_APP_TOKEN: "other", ELECTRON_RUN_AS_NODE: "1", MOSS_TEST_KEYCHAIN: "other" });
      expect(env).toEqual({ MOSS_HOME: p.home, MOSS_PROFILE: "dev", MOSS_USER_DATA: join(p.home, "moss-user-data") });
      const lines = describeDevAppPlan(p, "electron").join("\n");
      expect(lines).toContain("MOSS Dev (com.waifucave.moss.dev)");
      expect(lines).toContain("com.waifucave.moss.core.dev");
      expect(lines).toContain("(in apps/moss) bun run build");
      expect(lines).not.toContain("MOSS Code");
      if (os === "darwin") expect(lines).toContain("MOSS Dev.app/Contents/MacOS/Electron apps/moss");
    }
  });

  test("only the development home, and flags after -- go to the app", () => {
    expect(() => plan(["--moss"], "linux", { MOSS_HOME: "/home/u/.moss" })).toThrow("dist home");
    expect(() => plan(["--moss"], "linux", { MOSS_HOME: "/elsewhere" })).toThrow("Unset MOSS_HOME");
    expect(plan(["--moss", "--no-build", "--", "--new-bot"])).toMatchObject({ build: false, args: ["apps/moss", "--new-bot"] });
    expect(plan(["--", "--moss"]).program).toBe("code");
  });
});

describe("macOS: the dev app's signed copy (the daemon's app check takes only a signed MOSS Code Dev)", () => {
  test("--dry-run names the copy it signs and runs", () => {
    const lines = describeDevAppPlan(plan(["--dry-run"], "darwin"), "/x/electron");
    expect(lines[3]).toBe(`  sign     ${DEV_APP_BUNDLE} (a copy of Electron.app as com.waifucave.moss.code.dev, signed with the dev identity of team 37N77U9RSZ), unless it is already`);
    expect(lines[4]).toBe(`  run      ${DEV_APP_BUNDLE}/Contents/MacOS/Electron apps/desktop`);
  });

  test("copy, rename, sign the nested code inside out, sign the app as com.waifucave.moss.code.dev, check the daemon's requirement", () => {
    const hash = "A".repeat(40);
    const steps = devAppSignSteps({
      source: "/n/Electron.app", target: "/r/dist/dev/app/MOSS Code Dev.app", identityHash: hash, teamId: "37N77U9RSZ", entitlements: "/r/e.plist",
      nested: ["Electron Helper.app", "Squirrel.framework", "Electron Framework.framework", "Electron Helper (GPU).app", ".DS_Store"],
    });
    const T = "/r/dist/dev/app/MOSS Code Dev.app";
    expect(steps.slice(0, 6)).toEqual([
      ["rm", "-rf", T], ["mkdir", "-p", "/r/dist/dev/app"], ["ditto", "/n/Electron.app", T],
      ["plutil", "-replace", "CFBundleIdentifier", "-string", "com.waifucave.moss.code.dev", `${T}/Contents/Info.plist`],
      ["plutil", "-replace", "CFBundleName", "-string", "MOSS Code Dev", `${T}/Contents/Info.plist`],
      ["plutil", "-replace", "CFBundleDisplayName", "-string", "MOSS Code Dev", `${T}/Contents/Info.plist`],
    ]);
    // The packaged app's own words for macOS's question about the microphone; the entitlement that lets it be asked is in the signing file.
    expect(steps[6]).toEqual(["plutil", "-replace", "NSMicrophoneUsageDescription", "-string", MICROPHONE_USAGE, `${T}/Contents/Info.plist`]);
    expect(readFileSync(join(import.meta.dir, "../apps/desktop/electron-builder.yml"), "utf8")).toContain(`    NSMicrophoneUsageDescription: ${MICROPHONE_USAGE}\n`);
    expect(readFileSync(join(import.meta.dir, "../packaging/macos/entitlements.mac.plist"), "utf8")).toContain("<key>com.apple.security.device.audio-input</key>\n\t<true/>");
    // The loose libraries first (Electron Framework's Libraries/*.dylib: --deep leaves them ad hoc, and the hardened runtime
    // then refuses them), each signed and hardened.
    expect(steps[7]).toEqual(["find", `${T}/Contents/Frameworks`, "-name", "*.dylib", "-type", "f", "-exec", "codesign", "--force", "--sign", hash, "--options", "runtime", "--timestamp=none", "{}", "+"]);
    // Then the frameworks, then the helper apps (with the entitlements), never a stray file.
    expect(steps.slice(8, 12).map((s) => s.at(-1))).toEqual(["Electron Framework.framework", "Squirrel.framework", "Electron Helper (GPU).app", "Electron Helper.app"].map((n) => `${T}/Contents/Frameworks/${n}`));
    expect(steps[8]).not.toContain("--entitlements");
    expect(steps[10]).toContain("--entitlements");
    for (const s of steps.slice(8, 12)) expect(s.slice(0, 5)).toEqual(["codesign", "--force", "--deep", "--sign", hash]);
    // Every signature is hardened (the daemon's app check requires it), the app's with the packaging entitlements.
    for (const s of steps.slice(8, 13)) expect(s.join(" ")).toContain("--options runtime");
    expect(steps[12]![steps[12]!.indexOf("--entitlements") + 1]).toBe("/r/e.plist");
    expect(steps[12]).toContain("--identifier");
    expect(steps[12]![steps[12]!.indexOf("--identifier") + 1]).toBe("com.waifucave.moss.code.dev");
    expect(steps[12]).toContain(`-r=designated => ${appRequirement("dev")}`);
    expect(steps[12]!.at(-1)).toBe(T);
    expect(steps[13]).toEqual(["codesign", "--verify", "--deep", "--strict", `-R=${appRequirement("dev")}`, T]);
    expect(steps).toHaveLength(14);
    expect(devAppSignSteps({ source: "/n/Electron.app", target: T, identityHash: hash, teamId: "37N77U9RSZ", entitlements: "/e", nested: [], keychain: "/k.keychain" })[7]).toContain("/k.keychain");
    expect(() => devAppSignSteps({ source: "/n/Electron.app", target: T, identityHash: "Apple Development: x", teamId: "37N77U9RSZ", entitlements: "/e", nested: [] })).toThrow("SHA-1");
  });

  test("made again for another Electron or another identity, or a stamp it can't read", () => {
    const want = { electron: "45.2.3", identity: "A".repeat(40) };
    expect(devAppStale(null, want)).toBe(true);
    expect(devAppStale("{", want)).toBe(true);
    expect(devAppStale(JSON.stringify(want), want)).toBe(false);
    expect(devAppStale(JSON.stringify({ ...want, electron: "45.2.2" }), want)).toBe(true);
    expect(devAppStale(JSON.stringify({ ...want, identity: "B".repeat(40) }), want)).toBe(true);
    // With the background host inside: its helper says the release it was made at, which the engine compares with its own.
    const host = { ...want, host: 1, version: "0.124.0" };
    expect([devAppStale(JSON.stringify(host), host), devAppStale(JSON.stringify({ ...host, version: "0.123.0" }), host), devAppStale(JSON.stringify(want), host)]).toEqual([false, true, true]);
  });
});

describe("Electron's binary", () => {
  test("is missing until its install step wrote path.txt (bun skips the postinstall)", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-electron-"));
    try {
      expect(electronBinaryMissing(dir)).toBe(true);
      writeFileSync(join(dir, "path.txt"), "Electron.app/Contents/MacOS/Electron");
      expect(electronBinaryMissing(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("the dev app carries the host's dev helper: made inside the copy, signed inside out as com.waifucave.moss.host.dev, checked, before the app seals it", () => {
  const hash = "A".repeat(40);
  const T = "/r/dist/dev/app/MOSS Code Dev.app";
  const H = `${T}/Contents/Frameworks/MOSS Host Dev.app`;
  const steps = devAppSignSteps({ source: "/n/Electron.app", target: T, identityHash: hash, teamId: "37N77U9RSZ", entitlements: "/e", nested: ["Electron Framework.framework", "Electron Helper (GPU).app"], host: { script: "/r/h.mjs", desktop: "/r/apps/desktop" } });
  const at = steps.findIndex((s) => s[1] === "/r/h.mjs");
  expect(steps[at]).toEqual(["bun", "/r/h.mjs", "make-dev", T, "/r/apps/desktop"]);
  expect(steps[at + 1]!.slice(0, 2)).toEqual(["find", `${H}/Contents/Frameworks`]);
  expect(steps.slice(at + 2, at + 4).map((s) => s.at(-1))).toEqual([`${H}/Contents/Frameworks/Electron Framework.framework`, `${H}/Contents/Frameworks/MOSS Host Dev Helper (GPU).app`]);
  expect(steps[at + 4]![steps[at + 4]!.indexOf("--identifier") + 1]).toBe("com.waifucave.moss.host.dev");
  expect(steps[at + 5]).toEqual(["codesign", "--verify", "--deep", "--strict", `-R=${hostRequirement("dev", "37N77U9RSZ")}`, H]);
  // The app itself is signed after (it seals the helper), then checked.
  expect(steps.at(-2)!.at(-1)).toBe(T);
  expect(devAppStale(JSON.stringify({ electron: "45.2.3", identity: hash }), { electron: "45.2.3", identity: hash, host: 1 })).toBe(true);
});

test("MOSS Dev's signed copy: com.waifucave.moss.dev named MOSS Dev, checked against the engine's requirement for the moss program", () => {
  const hash = "A".repeat(40);
  const T = "/r/dist/dev/app/MOSS Dev.app";
  expect(devAppPaths("moss")).toEqual({ bundle: "dist/dev/app/MOSS Dev.app", stamp: "dist/dev/app/signed-moss.json" });
  expect(devAppPaths("code")).toEqual({ bundle: DEV_APP_BUNDLE, stamp: "dist/dev/app/signed.json" });
  const steps = devAppSignSteps({ source: "/n/Electron.app", target: T, identityHash: hash, teamId: "37N77U9RSZ", entitlements: "/e", nested: ["Electron Framework.framework"], program: "moss" });
  expect(steps.slice(3, 6)).toEqual([
    ["plutil", "-replace", "CFBundleIdentifier", "-string", "com.waifucave.moss.dev", `${T}/Contents/Info.plist`],
    ["plutil", "-replace", "CFBundleName", "-string", "MOSS Dev", `${T}/Contents/Info.plist`],
    ["plutil", "-replace", "CFBundleDisplayName", "-string", "MOSS Dev", `${T}/Contents/Info.plist`],
  ]);
  const app = steps.at(-2)!;
  expect(app[app.indexOf("--identifier") + 1]).toBe("com.waifucave.moss.dev");
  expect(steps.at(-1)).toEqual(["codesign", "--verify", "--deep", "--strict", `-R=${appPeerRequirement("dev", () => false, "moss")}`, T]);
  // No host helper unless asked; a copy made with the host's layout is made again without it, and the other way round.
  expect(steps.some((s) => s.includes("make-dev"))).toBe(false);
  expect(devAppStale(JSON.stringify({ electron: "45.2.3", identity: hash, host: 1 }), { electron: "45.2.3", identity: hash })).toBe(true);
  // A copy signed before the loose libraries were (no `libs` in its stamp) is made again.
  expect(devAppStale(JSON.stringify({ electron: "45.2.3", identity: hash }), { electron: "45.2.3", identity: hash, libs: 1 })).toBe(true);
  // So is one signed before it could ask for the microphone.
  expect(devAppStale(JSON.stringify({ electron: "45.2.3", identity: hash, libs: 1 }), { electron: "45.2.3", identity: hash, libs: 1, mic: 1 })).toBe(true);
});
