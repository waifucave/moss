// What ran since this computer started (src/mount/engine-records.ts, lane XC): each engine start recorded by its MOSS
// home's real path and this boot's id, in a private folder of the person's; a record from another boot never counts; a
// folder that isn't private, or is a link, is trusted for nothing. And the fresh-home rule's other half: a home this
// start's own `mkdir` made (`bootstrapMossDir`'s `createdHome`). Temp folders only; nothing of the person's is read.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentBootId, darwinUserTempDir, defaultMossHomes, defaultMossHomeSpellings, EngineRecords, engineRecordsPlace, recordsPlaceFor, systemRecordsDir } from "../../src/mount/engine-records";
import { deniedMossHomes, MOSS_HOMES_MAX, setOtherMossHomes, tooManyMossHomes } from "../../src/fence/mount-homes";
import { bootstrapMossDir } from "../../src/moss-dir";
import { hostOs } from "../../src/tree/names";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "engine-records-"))); dirs.push(d); return d; };
const POSIX = process.platform !== "win32";
const uid = POSIX ? process.getuid!() : undefined;

describe("the engine records", () => {
  test("a start is recorded by home and boot; ran-since-boot follows the boot id; another boot's record never counts", () => {
    const dir = join(temp(), "moss-engines");
    const boot1 = new EngineRecords({ dir, boot: "BOOT-1", ...(uid === undefined ? {} : { uid }) });
    expect(boot1.thisBoot()).toEqual([]);
    expect(boot1.ranSinceBoot("/u/.moss")).toBe(false);
    boot1.note("/u/.moss", ["/u/.moss", "/u/.moss-dev"]);
    expect(boot1.ranSinceBoot("/u/.moss")).toBe(true);
    expect(boot1.ranSinceBoot("/u/.moss-dev")).toBe(false);
    expect(boot1.thisBoot()).toEqual([{ home: "/u/.moss", boot: "BOOT-1", denies: ["/u/.moss", "/u/.moss-dev"] }]);
    // The next boot: nothing from before counts (a temp folder that wasn't cleared changes nothing).
    const boot2 = new EngineRecords({ dir, boot: "BOOT-2", ...(uid === undefined ? {} : { uid }) });
    expect(boot2.ranSinceBoot("/u/.moss")).toBe(false);
    expect(boot2.thisBoot()).toEqual([]);
    // Yet the home an earlier boot named is still one to look for a running engine at.
    expect(boot2.everyHome()).toEqual(["/u/.moss"]);
    // No boot id: unknown, so "ran" (never fresh) and no records to trust.
    const none = new EngineRecords({ dir, boot: undefined });
    expect(none.ranSinceBoot("/u/.moss")).toBe(true);
    expect(none.thisBoot()).toBeUndefined();
    expect(() => none.note("/u/.moss", [])).toThrow();
  });

  test("a folder that isn't private, or is a link, is trusted for nothing; a record under another home's name is skipped", () => {
    if (!POSIX) return;
    const root = temp();
    const open = join(root, "open");
    mkdirSync(open, { mode: 0o755 });
    chmodSync(open, 0o755);
    expect(new EngineRecords({ dir: open, boot: "B", uid: uid! }).thisBoot()).toBeUndefined();
    expect(new EngineRecords({ dir: open, boot: "B", uid: uid! }).ranSinceBoot("/h")).toBe(true);
    const real = join(root, "real");
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, join(root, "link"));
    expect(new EngineRecords({ dir: join(root, "link"), boot: "B", uid: uid! }).thisBoot()).toBeUndefined();
    expect(() => new EngineRecords({ dir: join(root, "link"), boot: "B", uid: uid! }).note("/h", [])).toThrow();
    // A file whose name isn't its home's: never read as that home's.
    const r = new EngineRecords({ dir: real, boot: "B", uid: uid! });
    r.note("/h", ["/h"]);
    writeFileSync(join(real, "0".repeat(32) + ".json"), JSON.stringify({ home: "/other", boot: "B", denies: [] }));
    expect(r.thisBoot()!.map((x) => x.home)).toEqual(["/h"]);
  });

  test("this computer's boot id reads as one (macOS and Linux); the default homes are both profiles'", () => {
    const id = currentBootId(hostOs());
    if (hostOs() === "windows") expect(id).toBeUndefined();
    else expect(id).toMatch(/^[0-9A-Fa-f-]{36}$/);
    expect(defaultMossHomes("/Users/u")).toEqual(["/Users/u/.moss", "/Users/u/.moss-dev"]);
  });

  test("a default home that is a link to the person's home, or to a folder above it, is no MOSS home; one that is a link to a folder beside it still is", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "default-homes-up-")));
    try {
      const person = join(root, "outer", "person");
      mkdirSync(join(person, "sibling"), { recursive: true });
      mkdirSync(join(root, "beside"), { recursive: true });
      symlinkSync(person, join(person, ".moss"));            // a link to the person's own home
      symlinkSync(join(root, "outer"), join(person, ".moss-dev")); // a link to a folder above it
      expect(defaultMossHomes(person, { leaf: true })).toEqual([]);
      // The link's own name stays denied (what a bot writes AT it), never what it leads to.
      expect(defaultMossHomeSpellings(person, { leaf: true })).toEqual([join(person, ".moss"), join(person, ".moss-dev")]);
      rmSync(join(person, ".moss"));
      symlinkSync(join(root, "beside"), join(person, ".moss"));
      expect(defaultMossHomes(person, { leaf: true })).toEqual([join(root, "beside")]);
      // The filesystem root is above everything.
      rmSync(join(person, ".moss"));
      symlinkSync("/", join(person, ".moss"));
      expect(defaultMossHomes(person, { leaf: true })).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("the default homes are the disk's own spelling, behind a HOME that is a link and when a home folder is one itself; the written spelling is kept beside them (denies only grow)", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "default-homes-")));
    try {
      mkdirSync(join(root, "real", "elsewhere"), { recursive: true });
      symlinkSync(join(root, "real"), join(root, "link"));
      // HOME alone (what a unit-test process does with the real account: no default home is looked at).
      expect(defaultMossHomes(join(root, "link"))).toEqual([join(root, "real", ".moss"), join(root, "real", ".moss-dev")]);
      // And with the homes themselves resolved (every other process), one of them a link of its own.
      symlinkSync(join(root, "real", "elsewhere"), join(root, "real", ".moss-dev"));
      expect(defaultMossHomes(join(root, "link"), { leaf: true })).toEqual([join(root, "real", ".moss"), join(root, "real", "elsewhere")]);
      expect(defaultMossHomeSpellings(join(root, "link"), { leaf: true })).toEqual([join(root, "real", ".moss"), join(root, "real", "elsewhere"), join(root, "link", ".moss"), join(root, "link", ".moss-dev")]);
      // A HOME that is no link: one spelling each.
      expect(defaultMossHomeSpellings(join(root, "real", "elsewhere"), { leaf: true })).toEqual([join(root, "real", "elsewhere", ".moss"), join(root, "real", "elsewhere", ".moss-dev")]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("the fresh-home rule's own half: the start's own mkdir made the home, or it didn't", () => {
    const home = join(temp(), "made-here");
    expect(bootstrapMossDir(home).createdHome).toBe(true);
    expect(bootstrapMossDir(home).createdHome).toBe(false);
  });
});

describe("condition 20: the records folder comes from the system, never the environment", () => {
  test("two engines started with different TMPDIR values find the same folder (and never one under either TMPDIR)", () => {
    if (!POSIX) return;
    const was = process.env.TMPDIR;
    const a = temp(), b = temp();
    try {
      process.env.TMPDIR = a;
      const one = systemRecordsDir(hostOs());
      process.env.TMPDIR = b;
      const two = systemRecordsDir(hostOs());
      expect(one).toBeDefined();
      expect(one).toBe(two!);
      expect(one!.startsWith(a)).toBe(false);
      expect(one!.startsWith(b)).toBe(false);
      if (process.platform === "linux") expect(one).toBe(`/tmp/moss-engines-${uid}`);
      if (process.platform === "darwin") {
        expect(darwinUserTempDir()).toMatch(/^\/(private\/)?var\/folders\/.+\/T\/$/);
        expect(one!.endsWith("/T/moss-engines")).toBe(true);
      }
    } finally {
      if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was;
    }
  });

  test("a test process uses the preload's folder; with none set it refuses the production folder; an engine with no system folder keeps a private, unshared one", () => {
    const here = engineRecordsPlace(hostOs());
    expect(here.dir.includes("moss-test-engines-")).toBe(true); // the preload's, in this process's temp root
    expect(() => recordsPlaceFor({ os: "macos", configured: undefined, unitTest: true, system: () => "/private/var/folders/x/T/moss-engines" })).toThrow("refuses the production engine records folder");
    expect(recordsPlaceFor({ os: "macos", configured: undefined, unitTest: false, system: () => "/private/var/folders/x/T/moss-engines" })).toEqual({ dir: "/private/var/folders/x/T/moss-engines", shared: true });
    const none = recordsPlaceFor({ os: "windows", home: "/no/such/home", configured: undefined, unitTest: false, system: () => undefined });
    expect(none).toEqual({ dir: join("/no/such/home", "run", "engine-records"), shared: false });
  });

  test(`the cap: at most ${MOSS_HOMES_MAX} homes are denied (its own and the two defaults always among them); 32 are kept apart, 33 are too many`, () => {
    const own = "/u/a/.moss-custom";
    const extra = (n: number) => Array.from({ length: n }, (_, i) => `/u/other-${i}`);
    try {
      const defaults = defaultMossHomeSpellings().length; // 2 (4 behind a HOME that is a link)
      setOtherMossHomes(extra(MOSS_HOMES_MAX - 1 - defaults)); // own + the defaults + the rest = 32
      expect(deniedMossHomes(own).length).toBe(32);
      expect(tooManyMossHomes(own)).toBe(false);
      setOtherMossHomes(extra(MOSS_HOMES_MAX - defaults)); // 33
      expect(tooManyMossHomes(own)).toBe(true);
      const denied = deniedMossHomes(own);
      expect(denied.length).toBe(32);
      expect(denied.slice(0, 1 + defaults)).toEqual([own, ...defaultMossHomeSpellings()]);
    } finally { setOtherMossHomes([]); }
  });
});
