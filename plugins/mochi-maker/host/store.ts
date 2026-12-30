// What the plugin keeps in its own data folder: the recent projects (the folders the person picked, as the grants the app
// holds for them) and the auto-saved copies of unsaved work, as Mochi Maker's desktop build keeps them: each copy under
// `autosave/<key>/<time>/`, with `meta.json`, the newest five per project, a save of the project clearing its copies.
import { appendFile, mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isAutosaveKey, isRelativeInside, KEEP } from "../shared/project-files";

export interface RecentEntry { label: string; token: string; time: number }
/** `token`: the grant of the folder `dir` names, so that a recovered copy is saved to that folder and no other of its name. */
export interface AutosaveMeta { key: string; name: string; dir: string | null; token?: string; baseline?: string; time: number }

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

  private copyDir(key: string, time: number): string {
    if (!Number.isSafeInteger(time) || time < 0) throw new Error("Not an auto-saved copy's time.");
    return join(this.keyDir(key), String(time));
  }

  private fileIn(key: string, time: number, path: string): string {
    if (!isRelativeInside(path)) throw new Error(`${path} is not a relative path inside the folder.`);
    return join(this.copyDir(key, time), "project", ...path.split("/"));
  }

  /** A place for a new copy, by its time. Its files come in pieces (`putPart`), so a project of any size has copies; until `endCopy`
   *  it is a copy cut short, which nobody is offered. */
  async beginCopy(key: string): Promise<number> {
    await mkdir(this.keyDir(key), { recursive: true });
    for (let time = Math.max(this.now(), ((await this.times(key)).at(-1) ?? 0) + 1); ; time++) {
      try {
        await mkdir(this.copyDir(key, time));
        return time;
      } catch (err) {
        if ((err as { code?: unknown }).code !== "EEXIST") throw err;
      }
    }
  }

  /** A piece of a copy's file; the first (`at` 0) starts the file. */
  async putPart(key: string, time: number, path: string, at: number, bytes: Uint8Array): Promise<void> {
    const target = this.fileIn(key, time, path);
    if (at === 0) await mkdir(join(target, ".."), { recursive: true });
    await (at === 0 ? writeFile(target, bytes) : appendFile(target, bytes));
  }

  /** The copy is whole once every file has the size it was sent with. */
  async endCopy(meta: AutosaveMeta, files: readonly (readonly [string, number])[]): Promise<AutosaveMeta> {
    const { key, time } = meta, keyDir = this.keyDir(key);
    for (const [path, size] of files) if ((await stat(this.fileIn(key, time, path)).catch(() => null))?.size !== size) throw new Error(`The auto-saved copy isn't whole: ${path}.`);
    await writeFile(join(this.copyDir(key, time), "meta.json"), JSON.stringify(meta));
    // Of the older ones, a copy a crash cut short (no meta.json) goes and counts for nothing; the newest whole ones stay.
    const older = (await this.times(key)).filter((t) => t < time).reverse();
    const whole: number[] = [];
    for (const t of older) if ((await stat(join(keyDir, String(t), "meta.json")).catch(() => null)) !== null) whole.push(t);
    const stay = new Set(whole.slice(0, KEEP - 1));
    // The new copy is whole by now: one of the old that can't go (a file of it held open) costs it nothing, and goes with the next.
    for (const t of older) if (!stay.has(t)) await rm(join(keyDir, String(t)), { recursive: true, force: true }).catch(() => {});
    return meta;
  }

  /** A copy that couldn't be made whole (a full disk) goes, and takes no whole one's place. */
  async dropCopy(key: string, time: number): Promise<void> {
    await rm(this.copyDir(key, time), { recursive: true, force: true });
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

  /** A copy's files, with their sizes. */
  async copyFiles(key: string, time: number): Promise<[string, number][]> {
    const out: [string, number][] = [];
    const walk = async (dir: string, rel: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory()) await walk(join(dir, e.name), `${rel}${e.name}/`);
        else if (e.isFile()) out.push([`${rel}${e.name}`, (await stat(join(dir, e.name))).size]);
      }
    };
    await walk(join(this.copyDir(key, time), "project"), "");
    return out;
  }

  async readPart(key: string, time: number, path: string, at: number, length: number): Promise<Uint8Array> {
    const file = await open(this.fileIn(key, time, path), "r");
    try {
      const out = new Uint8Array(length), { bytesRead } = await file.read(out, 0, length, at);
      return out.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }

  async clear(key: string): Promise<void> {
    await rm(this.keyDir(key), { recursive: true, force: true });
  }
}
