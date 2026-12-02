// What ran since this computer started (src/mount/engine-records.ts, lane XC): each engine start recorded by its MOSS
// home's real path and this boot's id, in a private folder of the person's; a record from another boot never counts; a
// folder that isn't private, or is a link, is trusted for nothing. And the fresh-home rule's other half: a home this
// start's own `mkdir` made (`bootstrapMossDir`'s `createdHome`). Temp folders only; nothing of the person's is read.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentBootId, defaultMossHomes, EngineRecords } from "../../src/mount/engine-records";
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

  test("the fresh-home rule's own half: the start's own mkdir made the home, or it didn't", () => {
    const home = join(temp(), "made-here");
    expect(bootstrapMossDir(home).createdHome).toBe(true);
    expect(bootstrapMossDir(home).createdHome).toBe(false);
  });
});
