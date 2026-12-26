// The plugins tree's signing on a Mac build (scripts/release/plugin-signing.ts): a helper app a manifest declares is
// signed last, as a bundle under its declared identifier, with nothing inside it signed alone, and checked against its
// manifest. The codesign rows sign ad hoc (no identity of anyone's) in a temporary folder, on the macOS job.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { darwinTest } from "../../packages/core/test/helpers/darwin-only";
import { machOFiles, nativeIdentifier } from "./build";
import { codesignArgs } from "./lib";
import { declaredExecutables, declaredHelpers, executableEntitlementProblems, helperAppProblems, pluginSigningPlan, publisherDisplayProblems, publisherSignatureProblems, signPluginTree, type Runner } from "./plugin-signing";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const TEAM = "AB12CD34EF";
const HELPER = "moss/plugins/tool/helper/Tool.app";
const ID = "com.example.tool.helper";
const run: Runner = (cmd) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8" });
  return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

const plist = (id: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${id}</string>
  <key>CFBundleExecutable</key><string>tool</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict>
</plist>
`;

/** A staged plugins tree: MOSS's top plugin and a child declaring `HELPER` under `identifier` (none when undefined),
 *  the app itself (its executable a copy of a system binary, its signature taken off), and a loose native addon. */
function tree(o: { identifier?: string; bundleId?: string } = { identifier: ID }): string {
  const dir = mkdtempSync(join(tmpdir(), "moss-plugin-sign-"));
  temps.push(dir);
  const put = (rel: string, body: string) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); };
  put("moss/moss.json", JSON.stringify({ manifest: 1, id: "moss", name: "MOSS" }));
  put("moss/plugins/tool/moss.json", JSON.stringify({ manifest: 1, name: "Tool", helper: { bin: { "darwin-arm64": "helper/Tool.app" }, ...(o.identifier !== undefined ? { identifier: { "darwin-arm64": o.identifier } } : {}) } }));
  put(`${HELPER}/Contents/Info.plist`, plist(o.bundleId ?? o.identifier ?? ID));
  for (const rel of [`${HELPER}/Contents/MacOS/tool`, "moss/plugins/tool/node_modules/x/addon.node"]) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    copyFileSync("/usr/bin/true", join(dir, rel));
    if (process.platform === "darwin") spawnSync("codesign", ["--remove-signature", join(dir, rel)]);
  }
  return dir;
}

describe("the plugins tree's signing plan", () => {
  test("a declared helper app is signed last, as a bundle under its declared identifier; nothing inside it is signed alone; a declared program gets its entitlements", () => {
    const machO = ["moss/plugins/tool/node_modules/x/addon.node", `${HELPER}/Contents/MacOS/tool`, "moss/plugins/tool/bin/yt"];
    const steps = pluginSigningPlan(machO, [{ app: HELPER, identifier: ID }], [{ file: "moss/plugins/tool/bin/yt", entitlements: ["com.apple.security.cs.allow-jit"] }], nativeIdentifier);
    expect(steps).toEqual([
      { path: "moss/plugins/tool/node_modules/x/addon.node", identifier: nativeIdentifier("moss/plugins/tool/node_modules/x/addon.node"), entitlements: [], bundle: false },
      { path: "moss/plugins/tool/bin/yt", identifier: nativeIdentifier("moss/plugins/tool/bin/yt"), entitlements: ["com.apple.security.cs.allow-jit"], bundle: false },
      { path: HELPER, identifier: ID, entitlements: [], bundle: true },
    ]);
  });

  test("a helper app is signed with what its build file declares, no more", () => {
    const keys = ["com.apple.security.personal-information.calendars"];
    expect(pluginSigningPlan([], [{ app: HELPER, identifier: ID }], [{ file: HELPER, entitlements: keys }], nativeIdentifier)).toEqual([{ path: HELPER, identifier: ID, entitlements: keys, bundle: true }]);
    expect(declaredExecutables(join(import.meta.dir, "../../plugins"), "darwin-arm64").find((e) => e.file.endsWith("MOSS Connect.app"))).toEqual({ file: "moss/plugins/mac-connect/helper/MOSS Connect.app",
      entitlements: ["com.apple.security.automation.apple-events", "com.apple.security.personal-information.addressbook", "com.apple.security.personal-information.calendars"] });
  });

  test("every Mach-O a fetch brings is signed on its own under a file identifier, none of them declared", () => {
    const machO = ["moss/plugins/media/bin/ffmpeg/ffmpeg", "moss/plugins/media/bin/ffmpeg/ffprobe"];
    expect(pluginSigningPlan(machO, [], [], nativeIdentifier)).toEqual(machO.map((path) => ({ path, identifier: nativeIdentifier(path), entitlements: [], bundle: false })));
  });

  test("a program that keeps its publisher's signature, a file or a folder, is never signed again", () => {
    const machO = ["moss/plugins/x/bin/deno", "moss/plugins/x/bin/yt/yt-dlp", "moss/plugins/x/bin/yt/lib/a.dylib", "moss/plugins/x/bin/ffmpeg"];
    const steps = pluginSigningPlan(machO, [], [{ file: "moss/plugins/x/bin/deno", entitlements: [], publisher: "ABCDE12345" }, { file: "moss/plugins/x/bin/yt", entitlements: [], publisher: "ABCDE12345" }], nativeIdentifier);
    expect(steps.map((s) => s.path)).toEqual(["moss/plugins/x/bin/ffmpeg"]);
  });

  test("the helpers come from the manifests in the tree; one whose manifest names no identifier can't be signed", () => {
    expect(declaredHelpers(tree())).toEqual([{ app: HELPER, identifier: ID }]);
    const bare = declaredHelpers(tree({}));
    expect(bare).toEqual([{ app: HELPER }]);
    expect(() => pluginSigningPlan([], bare, [], nativeIdentifier)).toThrow("its manifest names no helper.identifier");
  });

  test("a declared program whose signature carries other entitlements than its build file's is named", () => {
    const declared = [{ file: "moss/plugins/tool/bin/yt", entitlements: ["com.apple.security.cs.allow-jit"] }];
    expect(executableEntitlementProblems("MOSS.app", declared, () => ["com.apple.security.cs.allow-jit"])).toEqual([]);
    expect(executableEntitlementProblems("MOSS.app", declared, () => [])).toEqual(["MOSS.app's plugins/moss/plugins/tool/bin/yt has the entitlements [], not [com.apple.security.cs.allow-jit]"]);
    expect(executableEntitlementProblems("MOSS.app", declared, () => undefined)).toEqual(["MOSS.app's plugins/moss/plugins/tool/bin/yt is missing"]);
  });
});

describe("a program that keeps its publisher's signature", () => {
  // codesign -dvvv's lines for a program its publisher signed (a stand-in: no Developer ID is made in a test).
  const display = (o: { team?: string; authority?: boolean; timestamp?: boolean; runtime?: boolean } = {}) => [
    "Executable=/x/bin/deno",
    "Identifier=deno",
    `CodeDirectory v=20500 size=1 flags=0x${o.runtime === false ? "0(none)" : "10000(runtime)"} hashes=1+7 location=embedded`,
    ...(o.authority === false ? [] : ["Authority=Developer ID Application: Example Publisher (PUBL123456)", "Authority=Developer ID Certification Authority", "Authority=Apple Root CA"]),
    ...(o.timestamp === false ? [] : ["Timestamp=Dec 1, 2026 at 10:00:00"]),
    `TeamIdentifier=${o.team ?? "PUBL123456"}`,
  ].join("\n");
  const name = "MOSS.app's plugins/x/bin/deno";

  test("signed by the declared team with a Developer ID, the hardened runtime and a timestamp passes", () => {
    expect(publisherDisplayProblems(name, display(), "PUBL123456")).toEqual([]);
  });

  test("another team, no Developer ID authority, no timestamp or no hardened runtime each fails the check", () => {
    expect(publisherDisplayProblems(name, display({ team: "OTHER12345" }), "PUBL123456")).toEqual([`${name} is signed by team OTHER12345, not PUBL123456`]);
    expect(publisherDisplayProblems(name, display({ authority: false }), "PUBL123456")).toEqual([`${name} has no Developer ID Application authority`]);
    expect(publisherDisplayProblems(name, display({ timestamp: false }), "PUBL123456")).toEqual([`${name} has no secure timestamp`]);
    expect(publisherDisplayProblems(name, display({ runtime: false }), "PUBL123456")).toEqual([`${name} has no hardened runtime`]);
  });

  test("the build's check reads each Mach-O of a declared file or folder, and runs codesign --verify --strict on it", () => {
    const asked: string[] = [];
    const run: Runner = (cmd) => {
      asked.push(`${cmd.slice(0, -1).join(" ")} ${cmd.at(-1)!.split("/plugins/")[1]}`);
      return cmd[1] === "-dvvv" ? { status: 0, out: display({ team: "OTHER12345" }) } : { status: 1, out: "a sealed resource is missing or invalid" };
    };
    const problems = publisherSignatureProblems("MOSS.app", "/x/plugins", [{ file: "x/bin/yt", entitlements: [], publisher: "PUBL123456" }], ["x/bin/yt/yt-dlp", "x/bin/ffmpeg"], run);
    expect(asked).toEqual(["codesign -dvvv x/bin/yt/yt-dlp", "codesign --verify --strict --verbose=2 x/bin/yt/yt-dlp"]);
    expect(problems).toEqual(["MOSS.app's plugins/x/bin/yt/yt-dlp is signed by team OTHER12345, not PUBL123456", "codesign --verify --strict refuses MOSS.app's plugins/x/bin/yt/yt-dlp: a sealed resource is missing or invalid"]);
  });
});

describe("the signed helper app (ad hoc, on the macOS job)", () => {
  const signAdHoc = (dir: string) => signPluginTree(dir, machOFiles(dir), [], nativeIdentifier, (path, identifier, entitlements) => {
    const args = codesignArgs(path, "-", identifier, entitlements);
    const r = spawnSync(args[0]!, args.slice(1), { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`${args.join(" ")}: ${r.stderr}`);
  });
  const identifierOf = (path: string) => /^Identifier=(.*)$/m.exec(run(["codesign", "-dvvv", path]).out)?.[1]?.trim();

  darwinTest("after the whole signing pass, the helper carries its declared identifier, not a plugin file's, and codesign --verify --strict passes on it", () => {
    const dir = tree();
    const steps = signAdHoc(dir);
    expect(steps.map((s) => [s.path, s.bundle])).toEqual([["moss/plugins/tool/node_modules/x/addon.node", false], [HELPER, true]]);
    expect(identifierOf(join(dir, HELPER))).toBe(ID);
    expect(identifierOf(join(dir, HELPER))).not.toBe(nativeIdentifier(`${HELPER}/Contents/MacOS/tool`));
    expect(identifierOf(join(dir, "moss/plugins/tool/node_modules/x/addon.node"))).toBe(nativeIdentifier("moss/plugins/tool/node_modules/x/addon.node"));
    const strict = run(["codesign", "--verify", "--strict", "--verbose=2", join(dir, HELPER)]);
    expect([strict.status, strict.out.includes("valid on disk")]).toEqual([0, true]);
    // The build's check: an ad hoc signature is no team's, so it fails there only, never on the identifier, the
    // Info.plist or the seal.
    const problems = helperAppProblems("Test.app", dir, TEAM, run);
    expect(problems.slice(0, 2)).toEqual([`Test.app's plugins/${HELPER} is not signed with a Developer ID`, `Test.app's plugins/${HELPER} has no secure timestamp`]);
    expect(problems.length).toBe(3);
    expect(problems[2]!.startsWith(`codesign --verify --strict against the team's requirement refuses Test.app's plugins/${HELPER}`)).toBe(true);
  });

  darwinTest("an unsigned helper fails the build's check, and so does a wrongly identified one", () => {
    const unsigned = helperAppProblems("Test.app", tree(), TEAM, run);
    expect(unsigned).toContain(`Test.app's plugins/${HELPER}'s identifier is (none), not ${ID}`);
    expect(unsigned).toContain(`Test.app's plugins/${HELPER} is not signed with a Developer ID`);
    // Signed and built as another app than the manifest declares.
    const other = tree({ identifier: "com.example.other" });
    signAdHoc(other);
    const wrong = helperAppProblems("Test.app", other, TEAM, run, { helpers: [{ app: HELPER, identifier: ID }] });
    expect(wrong).toContain(`Test.app's plugins/${HELPER}'s identifier is com.example.other, not ${ID}`);
    expect(wrong).toContain(`Test.app's plugins/${HELPER}'s Info.plist names the bundle com.example.other, not ${ID}`);
  });
});
