// What the plugin keeps in its own data folder: the recent projects (the folders the person picked, as the grants the app
// holds for them) and the auto-saved copies of unsaved work, as Mochi Maker's desktop build keeps them: each copy under
// `autosave/<key>/<time>/`, with `meta.json`, the newest five per project, a save of the project clearing its copies.
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isAutosaveKey, isRelativeInside, KEEP } from "../shared/project-files";
import type { Files } from "../shared/blobs";

/** On Windows one write of a large file's whole contents waits for the disk, for seconds when it is busy; pieces of 8 MB don't. */
const WRITE_PIECE = 8 * 1024 * 1024;
async function writeInPieces(path: string, bytes: Uint8Array): Promise<void> {
  const file = await open(path, "w");
  try {
    for (let at = 0; at < bytes.byteLength;) {
      const { bytesWritten } = await file.write(bytes, at, Math.min(WRITE_PIECE, bytes.byteLength - at), at);
      if (bytesWritten === 0) throw new Error(`${path}: nothing more was written after ${at} of ${bytes.byteLength} bytes`);
      at += bytesWritten;
    }
  } finally {
    await file.close();
  }
}

export interface RecentEntry { label: string; token: string; time: number }
/** `token`: the grant of the folder `dir` names, so that a recovered copy is saved to that folder and no other of its name. */
export interface AutosaveMeta { key: string; name: string; dir: string | null; token?: string; time: number }

const RECENT_MAX = 12;

export class PluginData {
  constructor(private readonly root: string, private readonly now: () => number = Date.now) {}

  // ---- recent projects ---------------------------------------------------------------------------------------------

  private get recentFile(): string {
    return join(this.root, "recent.json");
  }

  async recent(): Promise<RecentEntry[]> {
    try {
      const list = JSON.parse(await readFile(this.recentFile, "utf8")) as unknown;
      if (!Array.isArray(list)) return [];
      return list.filter((e): e is RecentEntry => e !== null && typeof e === "object" && typeof (e as RecentEntry).label === "string" && typeof (e as RecentEntry).token === "string" && typeof (e as RecentEntry).time === "number").slice(0, RECENT_MAX);
    } catch {
      return [];
    }
  }

  async addRecent(label: string, token: string): Promise<RecentEntry[]> {
    const rest = (await this.recent()).filter((e) => e.token !== token && e.label !== label);
    const list = [{ label, token, time: this.now() }, ...rest].slice(0, RECENT_MAX);
    await mkdir(this.root, { recursive: true });
    await writeFile(this.recentFile, JSON.stringify(list));
    return list;
  }

  // ---- auto-saved copies -------------------------------------------------------------------------------------------

  private keyDir(key: string): string {
    if (!isAutosaveKey(key)) throw new Error(`Not an auto-save key: ${key}`);
    return join(this.root, "autosave", key);
  }

  private async times(key: string): Promise<number[]> {
    try {
      return (await readdir(this.keyDir(key))).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  async saveCopy(meta: Omit<AutosaveMeta, "time">, files: Files): Promise<AutosaveMeta> {
    const keyDir = this.keyDir(meta.key);
    let time = this.now();
    const last = (await this.times(meta.key)).at(-1);
    if (last !== undefined && time <= last) time = last + 1;
    const dir = join(keyDir, String(time));
    for (const [path] of files) if (!isRelativeInside(path)) throw new Error(`${path} is not a relative path inside the folder.`);
    const full: AutosaveMeta = { ...meta, time };
    try {
      for (const [path, bytes] of files) {
        const target = join(dir, "project", ...path.split("/"));
        await mkdir(join(target, ".."), { recursive: true });
        await writeInPieces(target, bytes);
      }
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "meta.json"), JSON.stringify(full));
    } catch (err) {
      // A copy cut short (a full disk) takes no whole one's place.
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    // Of the older ones, a copy a crash cut short (no meta.json) goes and counts for nothing; the newest whole ones stay.
    const older = (await this.times(meta.key)).filter((t) => t < time).reverse();
    const whole: number[] = [];
    for (const t of older) if ((await stat(join(keyDir, String(t), "meta.json")).catch(() => null)) !== null) whole.push(t);
    const stay = new Set(whole.slice(0, KEEP - 1));
    for (const t of older) if (!stay.has(t)) await rm(join(keyDir, String(t)), { recursive: true, force: true });
    return full;
  }

  /** The newest whole copy of each project. */
  async latest(): Promise<AutosaveMeta[]> {
    let keys: string[];
    try {
      keys = (await readdir(join(this.root, "autosave"), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
    const out: AutosaveMeta[] = [];
    for (const key of keys) {
      if (!isAutosaveKey(key)) continue;
      for (const t of (await this.times(key)).reverse()) {
        try {
          out.push(JSON.parse(await readFile(join(this.keyDir(key), String(t), "meta.json"), "utf8")) as AutosaveMeta);
          break;
        } catch {
          // A copy cut short (its meta.json is written last): the one before it.
        }
      }
    }
    return out.sort((a, b) => b.time - a.time);
  }

  async readCopy(key: string, time: number): Promise<Files> {
    const base = join(this.keyDir(key), String(Math.trunc(time)), "project");
    const out: Files = [];
    const walk = async (dir: string, rel: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory()) await walk(join(dir, e.name), `${rel}${e.name}/`);
        else if (e.isFile()) out.push([`${rel}${e.name}`, new Uint8Array(await readFile(join(dir, e.name)))]);
      }
    };
    await walk(base, "");
    return out;
  }

  async clear(key: string): Promise<void> {
    await rm(this.keyDir(key), { recursive: true, force: true });
  }
}
