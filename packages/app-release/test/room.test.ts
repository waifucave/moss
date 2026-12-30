// The room looked for before an update is downloaded or an engine asked for: what is missing is said as a number a person reads.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineRoomMissing, roomText, startRoomMissing, updateRoomMissing } from "../src/room";
import { BringWatch, type ReleaseNotice } from "../src/release";
import { checkAndDownload } from "../src/updater";

const root = mkdtempSync(join(tmpdir(), "room-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const info = { version: "1.1.0", files: [{ url: "MOSS-1.1.0.dmg", size: 950_000_000 }, { url: "MOSS-1.1.0-mac.zip", size: 900_000_000 }] };

describe("an update's room", () => {
  test("a Mac or Windows needs the download and the app unpacked beside the old one; an AppImage only itself", () => {
    expect(updateRoomMissing(info, "darwin", root, () => 1_000_000_000)).toBe(2_350_000_000);
    expect(updateRoomMissing(info, "win32", root, () => 1_000_000_000)).toBe(3_000_000_000);
    expect(updateRoomMissing(info, "darwin", root, () => 4_000_000_000)).toBeUndefined();
    expect(updateRoomMissing({ files: [{ url: "MOSS.AppImage", size: 900_000_000 }] }, "linux", root, () => 1_000_000_000)).toBe(100_000_000);
    expect([updateRoomMissing(info, "darwin", root, () => undefined), updateRoomMissing({ files: [] }, "linux", root, () => 0)]).toEqual([undefined, undefined]);
    expect([roomText(2_800_000_000), roomText(1_604_000_000), roomText(99_000_001)]).toEqual(["2.8 GB", "1.7 GB", "100 MB"]);
  });

  test("with too little room nothing is downloaded, and the check says what is missing; with room it downloads", async () => {
    const downloaded: string[] = [];
    const au = { checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: info }), downloadUpdate: async () => { downloaded.push("1.1.0"); } };
    expect(await checkAndDownload(au, undefined, () => 2_800_000_000)).toEqual({ kind: "room", missing: "2.8 GB" });
    expect(downloaded).toEqual([]);
    expect(await checkAndDownload(au, undefined, () => undefined)).toEqual({ kind: "ready", version: "1.1.0" });
    expect(downloaded).toEqual(["1.1.0"]);
  });

  test("the engine's copy under the home: what an earlier copy left aside counts as room, and a disk that clones isn't asked", () => {
    const bundle = join(root, "app"), home = join(root, "home");
    mkdirSync(join(bundle, "resources", "daemon"), { recursive: true });
    mkdirSync(join(bundle, "resources", "plugins"), { recursive: true });
    mkdirSync(join(home, "bin", "daemon"), { recursive: true });
    writeFileSync(join(bundle, "resources", "daemon", "moss-core"), Buffer.alloc(3000));
    writeFileSync(join(bundle, "resources", "plugins", "one"), Buffer.alloc(2000));
    writeFileSync(join(home, "bin", "daemon", "moss-core.old"), Buffer.alloc(1000));
    const no = () => false;
    expect(engineRoomMissing(bundle, home, "linux", () => 4000, no)).toBe(100_000_000);
    expect(engineRoomMissing(bundle, home, "linux", () => 100_004_000, no)).toBeUndefined();
    expect(engineRoomMissing(bundle, home, "linux", () => 4000, () => true)).toBeUndefined();
    expect(engineRoomMissing(join(root, "an.AppImage"), home, "linux", () => 0, no)).toBeUndefined();
  });

  test("an engine that doesn't answer on a disk without room to start says what is missing", () => {
    expect([startRoomMissing("/h/.moss", () => 0), startRoomMissing("/h/.moss", () => 500_000_000), startRoomMissing("/h/.moss", (d) => d === "/h" ? 100_000_000 : undefined), startRoomMissing("/h/.moss", () => undefined)])
      .toEqual([400_000_000, undefined, 300_000_000, undefined]);
  });

  test("an app ahead of its engine says what is missing and doesn't ask the engine until there is room", async () => {
    const notices: (ReleaseNotice | undefined)[] = [], later: (() => void)[] = [];
    let missing: string | undefined = "1.7 GB", asked = 0;
    const watch = new BringWatch({ bring: async () => { asked++; return { state: "waiting" }; }, room: () => missing, notice: (n) => notices.push(n), after: (_ms, fn) => { later.push(fn); return () => {}; }, log: () => {} });
    await watch.start("1.1.0", "/opt/moss");
    expect([asked, notices.at(-1)]).toEqual([0, { kind: "cannot", needs: "1.1.0", way: "engine", missing: "1.7 GB" }]);
    missing = undefined;
    later.at(-1)!();
    await Bun.sleep(5);
    expect(asked).toBe(1);
  });
});
