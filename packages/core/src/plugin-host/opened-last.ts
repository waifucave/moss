// The plugins whose panels the person opened last, newest first: when MOSS starts, those come up first among their like (`start-line.ts`). One small
// file under the run folder, private to the person, read once as the engine starts and written when the order changes. A missing or unreadable one is
// "nothing yet", never an error: then the plugins keep the order they have.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isAnyPluginId } from "@waifucave/moss-protocol";
import { writePrivateFile } from "../secrets/private-file";

/** How many are kept. */
export const OPENED_LAST_MAX = 32;

export class OpenedLast {
  readonly #path: string;
  readonly #changed: () => void;
  #ids: string[] = [];
  #writing: Promise<void> = Promise.resolve();
  /** Settles once the file was read. */
  readonly ready: Promise<void>;

  constructor(home: string, o: { /** What was kept has been read. */ read?(): void } = {}) {
    this.#path = join(home, "run", "panels", "opened-last.json");
    this.#changed = o.read ?? (() => {});
    this.ready = this.#read();
  }

  async #read(): Promise<void> {
    try {
      const kept = JSON.parse(await readFile(this.#path, "utf8")) as unknown;
      if (!Array.isArray(kept)) return;
      // What was opened while this was read stands before it.
      this.#ids = [...new Set([...this.#ids, ...kept.filter((x): x is string => typeof x === "string" && isAnyPluginId(x))])].slice(0, OPENED_LAST_MAX);
      this.#changed();
    } catch { /* nothing yet */ }
  }

  /** A plugin's place: 0 for the last one opened; undefined for one never opened. */
  placeOf(pluginId: string): number | undefined {
    const at = this.#ids.indexOf(pluginId);
    return at < 0 ? undefined : at;
  }

  /** The person opened a panel of this plugin. */
  opened(pluginId: string): Promise<void> {
    if (this.#ids[0] === pluginId) return this.#writing;
    this.#ids = [pluginId, ...this.#ids.filter((x) => x !== pluginId)].slice(0, OPENED_LAST_MAX);
    return (this.#writing = this.#writing.then(() => this.ready).then(() => this.#write()).catch(() => undefined));
  }

  async #write(): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    await writePrivateFile(this.#path, JSON.stringify(this.#ids));
  }
}
