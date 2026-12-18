// Unsaved work is read from the editor's backups folder in the plugin's data folder; real temp folders, no editor.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupPath, backupsFolder, countsFor, dirtyFolder, readDirty } from "../host/dirty";

const made: string[] = [];
const data = () => { const d = mkdtempSync(join(tmpdir(), "moss-vscode-dirty-")); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const put = (d: string, rel: string, body: string) => { const f = join(backupsFolder(d), rel); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, body); };

describe("unsaved work", () => {
  test("no data folder, or no backups folder, is no unsaved work", async () => {
    expect(await readDirty(undefined)).toEqual({ dirty: false, count: 0 });
    expect(await readDirty(data())).toEqual({ dirty: false, count: 0 });
  });

  test("a backup of a file and of an untitled buffer each count; the folder holds them by workspace and scheme", async () => {
    const d = data();
    put(d, "ws1/file/abc", "file:///p/a.ts\n{}\ntext");
    put(d, "ws1/untitled/def", "untitled:Untitled-1\n{}\ntext");
    expect(await readDirty(d)).toEqual({ dirty: true, count: 2 });
  });

  test("an empty backup is not work, and a saved buffer (its backup gone) leaves none", async () => {
    const d = data();
    put(d, "ws1/file/abc", "");
    expect(await readDirty(d)).toEqual({ dirty: false, count: 0 });
    mkdirSync(join(backupsFolder(d), "ws2", "file"), { recursive: true });
    expect(await readDirty(d)).toEqual({ dirty: false, count: 0 });
  });

  test("a link inside the folder is not followed", async () => {
    const d = data();
    const outside = data();
    writeFileSync(join(outside, "x"), "not a backup");
    mkdirSync(backupsFolder(d), { recursive: true });
    symlinkSync(outside, join(backupsFolder(d), "ws"));
    symlinkSync(join(outside, "x"), join(backupsFolder(d), "file"));
    expect(await readDirty(d)).toEqual({ dirty: false, count: 0 });
  });

  test("two folders, an unsaved file in one: only the panel on that folder is dirty", async () => {
    const d = data();
    put(d, "1a2b/vscode-remote/abc", 'vscode-remote://moss-editor/Users/me/proj-a/src/x.ts {"typeId":""}\ntext');
    const a = dirtyFolder("/Users/me/proj-a", "linux");
    const b = dirtyFolder("/Users/me/proj-b", "linux");
    expect(await readDirty(d, a)).toEqual({ dirty: true, count: 1 });
    expect(await readDirty(d, b)).toEqual({ dirty: false, count: 0 });
    // A folder whose name only starts the same is another folder.
    expect(await readDirty(d, dirtyFolder("/Users/me/proj", "linux"))).toEqual({ dirty: false, count: 0 });
    // No folder given: every backup counts, as before.
    expect(await readDirty(d)).toEqual({ dirty: true, count: 1 });
  });

  test("an untitled buffer names no folder: it counts for every panel", async () => {
    const d = data();
    put(d, "1a2b/untitled/def", 'untitled:Untitled-1 {"typeId":""}\nUNSAVED');
    expect(await readDirty(d, dirtyFolder("/Users/me/proj-a", "linux"))).toEqual({ dirty: true, count: 1 });
    expect(await readDirty(d, dirtyFolder("/Users/me/proj-b", "linux"))).toEqual({ dirty: true, count: 1 });
  });

  test("a backup's first line names its file: encoded paths, Windows drives, case on a Mac", () => {
    expect(backupPath("vscode-remote://moss-editor/Users/me/my%20proj/a.ts {}\nx")).toBe("/Users/me/my proj/a.ts");
    expect(backupPath("file:///home/me/p/a.ts {}")).toBe("/home/me/p/a.ts");
    expect(backupPath("untitled:Untitled-1 {}")).toBeUndefined();
    expect(backupPath("not a uri")).toBeUndefined();
    expect(countsFor(backupPath("vscode-remote://moss-editor/c%3A/Users/me/p/a.ts {}"), dirtyFolder("C:\\Users\\me\\p", "win32"))).toBe(true);
    expect(countsFor("/Users/Me/P/a.ts", dirtyFolder("/Users/me/p", "darwin"))).toBe(true);
    expect(countsFor("/home/Me/P/a.ts", dirtyFolder("/home/me/p", "linux"))).toBe(false);
  });

  test("a backup's first line is read only up to the editor's own limit", async () => {
    const d = data();
    put(d, "w/vscode-remote/big", `vscode-remote://moss-editor/Users/me/p/${"a".repeat(20_000)}.ts {}\nx`);
    // Past the limit the line is cut, and the path still starts in the folder: it counts, and nothing past 10000 bytes is read.
    expect(await readDirty(d, dirtyFolder("/Users/me/p", "linux"))).toEqual({ dirty: true, count: 1 });
  });
});
