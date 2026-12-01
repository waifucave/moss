// Every profile and each scratch's `home/` (lane XC's engine slice 4; the security review's condition 2): writes there
// are denied to every caller, the session's own included, so no command or file tool can swap or rename the points;
// on macOS reads too, a session's own allowed back for its runtime alone.
import { describe, expect, test } from "bun:test";
import { botSandboxSettings, mountHomePatterns, sandboxSettingsOf, withOwnMountReads } from "../../src/fence/sandbox-settings";
import { hostOs } from "../../src/tree/names";

const HOME = "/Users/someone/.moss";
const NET = { closedDoors: [] as string[], blockedAddresses: [] as string[], network: "none" as const };

describe("each scratch's home/ in every profile", () => {
  test("the patterns: a bot's scratch and a botless session's; the home's own `[` kept literal; none on Windows", () => {
    expect(mountHomePatterns(HOME, "macos")).toEqual([`${HOME}/scratch/*/home`, `${HOME}/scratch/_/*/home`]);
    expect(mountHomePatterns("/x/[a]/.moss", "linux")).toEqual(["/x/[[]a]/.moss/scratch/*/home", "/x/[[]a]/.moss/scratch/_/*/home"]);
    expect(mountHomePatterns("C:\\Users\\u\\.moss", "windows")).toEqual([]);
  });

  test("denied for writes whatever the policy; for reads on macOS only", () => {
    if (process.platform === "win32") return;
    const os = hostOs();
    const empty = sandboxSettingsOf({ allowWrite: [], denyWrite: [], denyRead: [], ...NET }, HOME);
    for (const p of mountHomePatterns(HOME, os)) expect(empty.filesystem!.denyWrite).toContain(p);
    const wide = sandboxSettingsOf({ allowWrite: [HOME, "/Users/someone"], denyWrite: [], denyRead: [], ownScratch: `${HOME}/scratch/luna`, ...NET }, HOME);
    for (const p of mountHomePatterns(HOME, os)) expect(wide.filesystem!.denyWrite).toContain(p);
    for (const p of mountHomePatterns(HOME, os)) expect(empty.filesystem!.denyRead!.includes(p)).toBe(os === "macos");
  });

  test("a bot's shell at fully automatic still writes none of it", () => {
    if (process.platform === "win32") return;
    const s = botSandboxSettings({ allowWrite: ["/Users/someone"], denyWrite: [], denyRead: [], ownScratch: `${HOME}/scratch/luna`, ...NET }, { mossHome: HOME, userHome: "/Users/someone", level: "automatic", list: () => [] });
    for (const p of mountHomePatterns(HOME, hostOs())) expect(s.filesystem!.denyWrite).toContain(p);
  });

  test("a session's own home/ read back on macOS, never another's; writes untouched; elsewhere nothing changes", () => {
    const deny = [...mountHomePatterns(HOME, "macos"), "/x"];
    const r = withOwnMountReads(deny, [], HOME, `${HOME}/scratch/luna`, "macos");
    expect(r.denyRead).toEqual(deny);
    expect(r.allowRead).toEqual([`${HOME}/scratch/luna/home`]);
    expect(withOwnMountReads(["/x"], [], HOME, `${HOME}/scratch/luna`, "macos").allowRead).toEqual([]);
    expect(withOwnMountReads(deny, [], HOME, `${HOME}/scratch/luna`, "linux").allowRead).toEqual([]);
  });
});
