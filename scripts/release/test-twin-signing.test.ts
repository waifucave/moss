// A test twin (`release/build.ts --test-build`) is signed with the team's Developer ID but without Apple's timestamp service; a real build keeps
// `--timestamp`. Ordinary rows on the codesign and electron-builder arguments and on the signature check.
import { describe, expect, test } from "bun:test";
import { parseReleaseBuildArgs, releaseBuilderArgs } from "./build";
import { codesignArgs, codesignDmgArgs, parseCodesignDisplay, signatureProblems, timestampArg } from "./lib";

const TEAM = "AB12CD34EF";
const env = { MOSS_MAC_IDENTITY: "Developer ID Application: Example Ltd (AB12CD34EF)" };
const signedDisplay = (o: { timestamp?: boolean; team?: string; adhoc?: boolean } = {}): string => o.adhoc === true
  ? "Identifier=x\nCodeDirectory v=20400 size=1 flags=0x20002(adhoc,linker-signed) hashes=1\nSignature=adhoc\nTeamIdentifier=not set\n"
  : ["Identifier=com.waifucave.moss.core", "CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1", "Authority=Developer ID Application: Example Ltd (AB12CD34EF)",
    ...(o.timestamp === false ? [] : ["Timestamp=6 Nov 2026 at 12:00:00"]), `TeamIdentifier=${o.team ?? TEAM}`].join("\n");

describe("the test twin is signed without the timestamp service", () => {
  test("--test-build: electron-builder gets mac.timestamp=none and the Developer ID; --sign keeps the timestamp", () => {
    const twin = releaseBuilderArgs(parseReleaseBuildArgs(["--test-build"], "darwin", "arm64"), env);
    expect(twin).toContain("-c.mac.timestamp=none");
    expect(twin).toContain("-c.mac.identity=Example Ltd (AB12CD34EF)");
    expect(twin).toContain("-c.mac.notarize=false");
    for (const real of [["--sign"], ["--sign", "--no-notarize"]]) expect(releaseBuilderArgs(parseReleaseBuildArgs(real, "darwin", "arm64"), env).some((x) => x.startsWith("-c.mac.timestamp"))).toBe(false);
  });

  test("our own codesign calls: --timestamp=none for a test build, --timestamp for a real one, the identity unchanged", () => {
    expect(timestampArg()).toBe("--timestamp");
    expect(timestampArg({ testBuild: true })).toBe("--timestamp=none");
    const real = codesignArgs("x/helper-binary", "ID", "com.waifucave.moss.core", undefined);
    const twin = codesignArgs("x/helper-binary", "ID", "com.waifucave.moss.core", undefined, { testBuild: true });
    expect(real).toContain("--timestamp");
    expect(real).not.toContain("--timestamp=none");
    expect(twin).toContain("--timestamp=none");
    expect(twin.filter((a) => a === "--timestamp")).toEqual([]);
    expect(twin.slice(0, 4)).toEqual(["codesign", "--force", "--sign", "ID"]);
    expect(codesignDmgArgs("a.dmg", "ID")).toEqual(["codesign", "--force", "--sign", "ID", "--timestamp", "a.dmg"]);
    expect(codesignDmgArgs("a.dmg", "ID", { testBuild: true })).toEqual(["codesign", "--force", "--sign", "ID", "--timestamp=none", "a.dmg"]);
  });

  test("the signature check: a test build accepts an untimestamped Developer ID signature, and still refuses ad hoc, another team and no runtime", () => {
    const untimed = parseCodesignDisplay(signedDisplay({ timestamp: false }));
    expect(signatureProblems("core", untimed, TEAM, "com.waifucave.moss.core")).toEqual(["core has no secure timestamp"]);
    expect(signatureProblems("core", untimed, TEAM, "com.waifucave.moss.core", { testBuild: true })).toEqual([]);
    expect(signatureProblems("core", parseCodesignDisplay(signedDisplay({ timestamp: false, team: "ZZZZZZZZZZ" })), TEAM, undefined, { testBuild: true })).toEqual([`core is signed by team ZZZZZZZZZZ, not ${TEAM}`]);
    expect(signatureProblems("core", parseCodesignDisplay(signedDisplay({ adhoc: true })), TEAM, undefined, { testBuild: true })[0]).toBe("core is not signed with a Developer ID");
    expect(signatureProblems("core", parseCodesignDisplay(signedDisplay({ timestamp: false }).replace("(runtime)", "(none)")), TEAM, undefined, { testBuild: true })).toEqual(["core has no hardened runtime"]);
    expect(signatureProblems("core", untimed, TEAM, "other.id", { testBuild: true })).toEqual(["core's identifier is com.waifucave.moss.core, not other.id"]);
  });
});
