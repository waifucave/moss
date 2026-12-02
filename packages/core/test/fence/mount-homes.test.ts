// Every profile and each scratch's `home/` (lane XC's engine slice 4; the security review's condition 2): writes there
// are denied to every caller, the session's own included, so no command or file tool can swap or rename the points;
// on macOS reads too, a session's own allowed back for its runtime alone.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { macFenceProfile } from "../../src/fence/macos-profile";
import { callerPlaces } from "../../src/fence/per-caller";
import { botSandboxSettings, mountHomePatterns, sandboxSettingsOf, withOwnMountReads } from "../../src/fence/sandbox-settings";
import { hostOs } from "../../src/tree/names";
import { deniedMossHomes, setOtherMossHomes } from "../../src/fence/mount-homes";
import { defaultMossHomes, engineRecordsDir } from "../../src/mount/engine-records";

describe("the other MOSS homes on this account (the security review's question)", () => {
  test("every caller's policy denies the default homes' and every recorded home's live folders too, and the engine records' folder", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-homes-others-")));
    try {
      const moss = join(home, ".moss-dev");
      const custom = join(home, "custom-moss");
      setOtherMossHomes([custom]);
      expect(deniedMossHomes(moss)).toEqual([moss, ...defaultMossHomes(), custom]);
      for (const os of ["macos", "linux"] as const) {
        const p = new MossFence({ os, home, mossHome: moss, temp: join(home, "tmp") }).policy({ sessionId: "s1", memoryOf: "luna" } as never);
        for (const other of [...defaultMossHomes(), custom]) for (const x of mountHomePatterns(other, os)) {
          expect(p.denyWrite).toContain(x);
          expect(p.denyRead.includes(x)).toBe(os === "macos");
        }
        expect(p.denyWrite).toContain(engineRecordsDir());
      }
    } finally {
      setOtherMossHomes([]);
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the fence's policy for every caller", () => {
  test("a bot, a coding session and a plugin: writes to every scratch's home/ denied; reads too on macOS only", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-homes-fence-")));
    try {
      const moss = join(home, ".moss");
      mkdirSync(join(moss, "scratch", "luna"), { recursive: true });
      for (const os of ["macos", "linux"] as const) {
        const fence = new MossFence({ os, home, mossHome: moss, temp: join(home, "tmp") });
        for (const ctx of [{ sessionId: "s1", memoryOf: "luna" }, { sessionId: "s2" }, { pluginId: "acme.tool" }] as const) {
          const p = fence.policy(ctx as never);
          for (const x of mountHomePatterns(moss, os)) {
            expect(p.denyWrite).toContain(x);
            expect(p.denyRead.includes(x)).toBe(os === "macos");
          }
        }
        expect(mountHomePatterns(moss, "windows")).toEqual([]);
      }
      // MOSS's own fenced profile for the bot: the denies after its own folders' allows, its own home/ read back.
      const fence = new MossFence({ os: "macos", home, mossHome: moss, temp: join(home, "tmp") });
      const ctx = { sessionId: "s1", memoryOf: "luna" };
      const profile = macFenceProfile({ policy: fence.policy(ctx), mossHome: moss, home, caller: callerPlaces(moss, "macos", ctx) });
      const lines = profile.split("\n");
      const allowOwn = lines.findIndex((l) => l.startsWith("(allow file-read*") && l.includes("/scratch/luna/home(/|$)"));
      const denyWrite = lines.findLastIndex((l) => l.startsWith("(deny file-write*") && l.includes("/scratch/[^/]*/home(/|$)"));
      const scratchAllow = lines.findIndex((l) => l.includes("(allow file-read* file-write*") && l.includes("/scratch/luna/"));
      expect(allowOwn).toBeGreaterThan(-1);
      expect(denyWrite).toBeGreaterThan(scratchAllow); // the deny wins over the own scratch's allow
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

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
