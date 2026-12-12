// A folder of the run's temp home kept beside its logs before the temp folder goes (the sessions' index folder, the
// sessions' own event logs under transcripts/): file by file, so one file that can't be copied is said and the rest are still
// kept; the SQLite files left out (an index the engine rebuilds, and a copy taken mid-write proves nothing); links not
// followed; and no more than `maxBytes` in all, the files past it counted and said.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface KeptTree {
  /** Files copied. */
  files: number;
  /** Their bytes. */
  bytes: number;
  /** Lines for the run's log: a missing folder, a file that could not be copied, the files left out over the cap. */
  notes: string[];
}

const SQLITE_FILE = /\.db(?:-wal|-shm|-journal)?$/;

export function keepTree(from: string, to: string, maxBytes = 512 * 1024 * 1024): KeptTree {
  const out: KeptTree = { files: 0, bytes: 0, notes: [] };
  if (!existsSync(from)) {
    out.notes.push(`no folder at ${from}`);
    return out;
  }
  let over = 0;
  const walk = (dir: string, dest: string): void => {
    mkdirSync(dest, { recursive: true });
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const src = join(dir, e.name);
      if (SQLITE_FILE.test(e.name)) continue;
      try {
        if (e.isDirectory()) {
          walk(src, join(dest, e.name));
          continue;
        }
        if (!e.isFile()) continue;
        const size = statSync(src).size;
        if (out.bytes + size > maxBytes) {
          over++;
          continue;
        }
        copyFileSync(src, join(dest, e.name));
        out.files++;
        out.bytes += size;
      } catch (err) {
        out.notes.push(`could not keep ${src}: ${String(err).slice(0, 120)}`);
      }
    }
  };
  walk(from, to);
  const cap = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MiB` : `${maxBytes} bytes`;
  if (over > 0) out.notes.push(`${over} file(s) under ${from} not kept: past ${cap} in all`);
  return out;
}
