// Whether the editor holds work the person has not saved. The workbench keeps a backup of every unsaved buffer (untitled
// ones included) in its server's data folder as it changes (the hot-exit backups, MOSS Editor v1.150.0-moss.2's patch 0008:
// `<server-data-dir>/data/User/Backups/<workspace>/<scheme>/<buffer>`) and removes it when the buffer is saved or reverted. So
// a backup file there is an unsaved buffer. Only the folder is read, never the editor or its page.
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { folderParam } from "../shared/plan";

/** Where the backups are, from the plugin's data folder (the server is started with `--server-data-dir <data>/server`). */
export const backupsFolder = (dataFolder: string): string => join(dataFolder, "server", "data", "User", "Backups");

/** The most entries one look reads: a folder of thousands of backups is dirty, and more would only be counted. */
const READ_MAX = 2000;
/** A backup's first line is at most this long (the editor's own `PREAMBLE_MAX_LENGTH`). */
const PREAMBLE_MAX = 10_000;

export interface DirtyAnswer {
  /** At least one unsaved buffer. */
  dirty: boolean;
  /** How many were found (up to the read limit). */
  count: number;
}

/** The folder a panel shows, as the server names paths (`folderParam`), and whether names differ by case only on this system. */
export interface DirtyFolder { folder: string; caseless: boolean }

/** The path of the buffer a backup is of, from its first line: `<resource> <meta-json>` (microsoft/vscode 1.150.0,
 *  workingCopyBackupService.ts:342). A file's resource is `vscode-remote://moss-editor/<path>` (patch 0008) or `file:///<path>`;
 *  anything else (an untitled buffer, `untitled:Untitled-1`) names no folder: undefined. */
export function backupPath(preamble: string): string | undefined {
  const end = preamble.indexOf("\n");
  const line = end < 0 ? preamble : preamble.slice(0, end);
  const sep = line.indexOf(" ");
  const resource = sep < 0 ? line : line.slice(0, sep);
  let u: URL;
  try { u = new URL(resource); } catch { return undefined; }
  if (u.protocol !== "file:" && u.protocol !== "vscode-remote:") return undefined;
  try { return decodeURIComponent(u.pathname); } catch { return undefined; }
}

/** Whether a backup counts for the panel on `at`: one of a file in its folder does, one of a file elsewhere doesn't, and one
 *  that names no folder (an untitled buffer) counts for every panel, as the editor files those by a workspace hash this
 *  doesn't reproduce. A wrong guess only keeps a panel awake (the hold survives a quit: nothing is asked). */
export function countsFor(path: string | undefined, at: DirtyFolder | undefined): boolean {
  if (path === undefined || at === undefined) return true;
  const norm = (p: string) => { const x = p.replace(/\/+$/, ""); return at.caseless ? x.toLowerCase() : x; };
  const f = norm(at.folder);
  const p = norm(path);
  return p === f || p.startsWith(`${f}/`);
}

/** The panel's folder as `dirty` is asked for it: the native folder (`nativeFolder`), in the server's form. */
export const dirtyFolder = (folder: string | undefined, platform: string): DirtyFolder | undefined =>
  folder === undefined ? undefined : { folder: folderParam(folder), caseless: platform === "win32" || platform === "darwin" };

async function preambleOf(file: string): Promise<string> {
  const h = await open(file, "r");
  try {
    const buf = Buffer.alloc(PREAMBLE_MAX);
    const { bytesRead } = await h.read(buf, 0, PREAMBLE_MAX, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await h.close();
  }
}

/** Counts the backup files under `<Backups>/<workspace>/<scheme>/` (and `<Backups>/<workspace>/` itself, as the editor's own
 *  layout may have one level less) that count for the panel on `at` (`countsFor`; all of them with no folder). Anything
 *  missing or unreadable counts as none. Links are never followed. */
export async function readDirty(dataFolder: string | undefined, at?: DirtyFolder): Promise<DirtyAnswer> {
  if (dataFolder === undefined) return { dirty: false, count: 0 };
  let count = 0;
  let read = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (read >= READ_MAX) return;
      if (e.isDirectory()) {
        if (depth < 3) await walk(join(dir, e.name), depth + 1);
      } else if (e.isFile()) {
        read++;
        // An empty file is a backup being written or left empty: not work.
        try {
          const f = join(dir, e.name);
          if ((await stat(f)).size === 0) continue;
          if (countsFor(at === undefined ? undefined : backupPath(await preambleOf(f)), at)) count++;
        } catch { /* gone as it was read */ }
      }
    }
  };
  await walk(backupsFolder(dataFolder), 0);
  return { dirty: count > 0, count };
}
