// The files MOSS's window shows (a reply's, one in the bot's own folder), as main has them: attached to a message, opened, shown in their
// folder, or dragged out of the window. The engine says where one is on this disk (`bot.file`: its own checks each time); the window never
// learns a path. No Electron here, so it is tested on its own.
//
// Dragging out: the system takes a drag only at the moment the pointer moves, so the file is got ready as the button goes down. One that
// has to be got from another environment first isn't ready then: it is dragged inside the window alone. On a Mac the system may move what
// is dragged, so it is given a copy (a clone, which takes no room on the disk); Windows and Linux only copy.
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { ShownFile } from "../shared/view";

/** Which file the window means, as the engine's door takes it; undefined for one it has no name for. */
export type FileName = { seq: number; n: number } | { path: string } | { library: string };
export function fileNameOf(a: unknown): { bot: string; name: string; file: FileName } | undefined {
  const f = (a ?? {}) as Partial<ShownFile>;
  if (typeof f.bot !== "string" || f.bot === "" || f.bot.length > 200 || typeof f.name !== "string") return undefined;
  const name = f.name.slice(0, 255);
  if (typeof f.library === "string" && f.library !== "" && f.library.length <= 700) return { bot: f.bot, name, file: { library: f.library } };
  if (typeof f.path === "string" && f.path !== "" && f.path.length <= 1024) return { bot: f.bot, name, file: { path: f.path } };
  const whole = (v: unknown, least: number, most: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= least && v <= most;
  return whole(f.seq, 0, Number.MAX_SAFE_INTEGER) && whole(f.n, 1, 20) ? { bot: f.bot, name, file: { seq: f.seq, n: f.n } } : undefined;
}

export class DragsOut<Icon> {
  #ready: { key: string; path: string; icon: Icon; copy?: string; gone?: true } | undefined;
  #turn = 0;
  #room: Promise<string> | undefined;
  #made: string | undefined;
  constructor(private readonly deps: { place(bot: string, file: FileName): Promise<string | undefined>; icon(path: string): Promise<Icon>; /** The system may move what it is given. */ copies: boolean; temp(): string }) {}

  /** The button went down on it. True once it can be handed to the system. */
  async ready(a: unknown): Promise<boolean> {
    const f = fileNameOf(a), turn = ++this.#turn, was = this.#ready;
    this.#ready = undefined;
    // (A copy that was dragged out may still be read by who took it.)
    if (was?.copy !== undefined && was.gone !== true) void rm(was.copy, { recursive: true, force: true }).catch(() => {});
    if (f === undefined) return false;
    const path = await this.deps.place(f.bot, f.file).catch(() => undefined);
    if (path === undefined || turn !== this.#turn) return false;
    let copy: string | undefined, given = path;
    try {
      if (this.deps.copies) {
        this.#room ??= mkdtemp(join(this.deps.temp(), "moss-dragged-")).then((d) => (this.#made = d));
        copy = join(await this.#room, String(turn));
        await mkdir(copy);
        given = join(copy, basename(path));
        await copyFile(path, given, constants.COPYFILE_FICLONE);
      }
      const icon = await this.deps.icon(path);
      if (turn === this.#turn) { this.#ready = { key: JSON.stringify(f), path: given, icon, ...(copy === undefined ? {} : { copy }) }; return true; }
    } catch { /* not ready: it is dragged inside the window alone */ }
    if (copy !== undefined) await rm(copy, { recursive: true, force: true }).catch(() => {});
    return false;
  }

  /** The drag begins: what the system is given; undefined when this file wasn't made ready. */
  start(a: unknown): { file: string; icon: Icon } | undefined {
    const f = fileNameOf(a), r = this.#ready;
    if (f === undefined || r === undefined || r.key !== JSON.stringify(f)) return undefined;
    r.gone = true;
    return { file: r.path, icon: r.icon };
  }

  /** MOSS quits: its copies go. */
  end(): void { if (this.#made !== undefined) rmSync(this.#made, { recursive: true, force: true }); }
}
