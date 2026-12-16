// Unsaved work is read from the editor's backups folder in the plugin's data folder; real temp folders, no editor.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupsFolder, readDirty } from "../host/dirty";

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
});
