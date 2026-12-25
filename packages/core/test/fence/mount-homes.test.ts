// Every profile and each scratch's `home/` (lane XC's engine slice 4; the security review's condition 2): writes there
// are denied to every caller, the session's own included, so no command or file tool can swap or rename the points;
// on macOS reads too, a session's own allowed back for its runtime alone.
import { beforeEach, describe, expect, test } from "bun:test";
import { setEntryRecords } from "../../src/mount/entry-records";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { macFenceProfile } from "../../src/fence/macos-profile";
import { callerPlaces } from "../../src/fence/per-caller";
import { botSandboxSettings, mountHomePatterns, ownScratchPattern, sandboxSettingsOf } from "../../src/fence/sandbox-settings";
import { hostOs } from "../../src/tree/names";
import { deniedMossHomes, setOtherMossHomes } from "../../src/fence/mount-homes";
import { defaultMossHomeSpellings, engineRecordsDir } from "../../src/mount/engine-records";
import { darwinTest } from "../helpers/darwin-only";

// A daemon an earlier test file started in this process may still have its scratch records set: these rows draw as an engine without them.
beforeEach(() => setEntryRecords(undefined));

describe("the other MOSS homes on this account (the security review's question)", () => {
  test("an engine that stops lets go of those it named, and leaves what another engine named since", () => {
    try {
      const first = setOtherMossHomes(["/u/a"]);
      const second = setOtherMossHomes(["/u/b"]);
      first();
      expect(deniedMossHomes("/m")).toEqual(["/m", ...defaultMossHomeSpellings(), "/u/b"]);
      second();
      expect(deniedMossHomes("/m")).toEqual(["/m", ...defaultMossHomeSpellings()]);
    } finally { setOtherMossHomes([]); }
  });

  test("every caller's policy denies the default homes' and every recorded home's live folders too, and the engine records' folder", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-homes-others-")));
    try {
      const moss = join(home, ".moss-dev");
      const custom = join(home, "custom-moss");
      setOtherMossHomes([custom]);
      expect(deniedMossHomes(moss)).toEqual([moss, ...defaultMossHomeSpellings(), custom]);
      for (const os of ["macos", "linux"] as const) {
        const p = new MossFence({ os, home, mossHome: moss, temp: join(home, "tmp") }).policy({ sessionId: "s1", memoryOf: "luna" } as never);
        for (const other of [...defaultMossHomeSpellings(), custom]) for (const x of mountHomePatterns(other, os)) {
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

  test("condition 24: the pattern left out for reads is the one that matches the own scratch: a bot's, or a botless session's", () => {
    const [bots, botless] = mountHomePatterns(HOME, "macos");
    expect(ownScratchPattern(HOME, `${HOME}/scratch/luna`, "macos")).toBe(bots);
    expect(ownScratchPattern(HOME, `${HOME}/scratch/_/c1`, "macos")).toBe(botless);
    expect(ownScratchPattern(HOME, "/elsewhere/scratch/luna", "macos")).toBeUndefined();
  });

  darwinTest("condition 24: a bot's settings leave its own home/ out of the read denies (static, live or not), deny every other scratch's home/ by literal path and the other kind's pattern; writes keep every pattern and literal", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-homes-own-")));
    try {
      const moss = join(home, ".moss");
      for (const d of ["luna", "sol", "_/c1"]) mkdirSync(join(moss, "scratch", d), { recursive: true });
      const fence = new MossFence({ os: "macos", home, mossHome: moss, temp: join(home, "tmp") });
      const [bots, botless] = mountHomePatterns(moss, "macos");
      const own = join(moss, "scratch", "luna", "home");
      const bot = sandboxSettingsOf(fence.policy({ sessionId: "s1", memoryOf: "luna" } as never), moss).filesystem!;
      expect(bot.denyRead).not.toContain(own);
      expect(bot.denyRead).not.toContain(bots);
      expect(bot.denyRead).toContain(join(moss, "scratch", "sol", "home"));
      expect(bot.denyRead).toContain(join(moss, "scratch", "_", "c1", "home"));
      expect(bot.denyRead).toContain(botless);
      expect(bot.allowRead ?? []).not.toContain(own);
      for (const w of [own, bots, botless, join(moss, "scratch", "sol", "home")]) expect(bot.denyWrite).toContain(w);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  darwinTest("condition 26: a caller WITHOUT open access has no own scratch in its policy (only a bot caller owns one, and every bot caller has open access), so it keeps BOTH patterns for reads and a scratch made later is denied to it; the window is a bot's alone", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-homes-nonopen-")));
    try {
      const moss = join(home, ".moss");
      for (const d of ["luna", "_/c1"]) mkdirSync(join(moss, "scratch", d), { recursive: true });
      const fence = new MossFence({ os: "macos", home, mossHome: moss, temp: join(home, "tmp") });
      const policy = fence.policy({ sessionId: "c1" } as never);
      expect(policy.ownScratch).toBeUndefined();
      expect(policy.botAccess).toBeUndefined();
      const s = sandboxSettingsOf(policy, moss).filesystem!;
      for (const g of mountHomePatterns(moss, "macos")) {
        expect(s.denyRead).toContain(g);
        expect(s.denyWrite).toContain(g);
      }
      // A bot caller: an own scratch AND open access, always together.
      const bot = fence.policy({ sessionId: "s1", memoryOf: "luna" } as never);
      expect(bot.ownScratch).toBeDefined();
      expect(bot.botAccess).toBeDefined();
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
