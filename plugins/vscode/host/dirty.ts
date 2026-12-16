// Whether the editor holds work the person has not saved. The workbench keeps a backup of every unsaved buffer (untitled
// ones included) in its server's data folder as it changes (the hot-exit backups, MOSS Editor v1.150.0-moss.2's patch 0008:
// `<server-data-dir>/data/User/Backups/<workspace>/<scheme>/<buffer>`) and removes it when the buffer is saved or reverted. So
// a backup file there is an unsaved buffer. Only the folder is read, never the editor or its page.
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** Where the backups are, from the plugin's data folder (the server is started with `--server-data-dir <data>/server`). */
export const backupsFolder = (dataFolder: string): string => join(dataFolder, "server", "data", "User", "Backups");

/** The most entries one look reads: a folder of thousands of backups is dirty, and more would only be counted. */
const READ_MAX = 2000;

export interface DirtyAnswer {
  /** At least one unsaved buffer. */
  dirty: boolean;
  /** How many were found (up to the read limit). */
  count: number;
}

/** Counts the backup files under `<Backups>/<workspace>/<scheme>/` (and `<Backups>/<workspace>/` itself, as the editor's own
 *  layout may have one level less). Anything missing or unreadable counts as none. Links are
 *  never followed. */
export async function readDirty(dataFolder: string | undefined): Promise<DirtyAnswer> {
  if (dataFolder === undefined) return { dirty: false, count: 0 };
  let count = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (count >= READ_MAX) return;
      if (e.isDirectory()) {
        if (depth < 3) await walk(join(dir, e.name), depth + 1);
      } else if (e.isFile()) {
        // An empty file is a backup being written or left empty: not work.
        try {
          if ((await stat(join(dir, e.name))).size > 0) count++;
        } catch { /* gone as it was read */ }
      }
    }
  };
  await walk(backupsFolder(dataFolder), 0);
  return { dirty: count > 0, count };
}
