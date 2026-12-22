// The host half of MOSS Editor (its `host.entry`): starts the editor's server on the first panel that opens, shares it
// between the panels of this computer, and stops it 15 minutes after the last panel closed. The server is the one
// `host.outside.servers` names for this computer's system; the engine runs it as the person, picks its port, writes its
// token file and keeps it running (a restart reaches the panels as an event, `moss.outside.server-restarted`).
//
// Exports (the plugin SDK's `HostModule` and handlers):
//   start(api) / stop()    the idle count, from the moment the host half starts
//   ui                     what the panel calls: open (answers the page to frame), beat (it is still open: it serves the editor
//                          again, with the page to frame, when the server isn't running), release (it closed), dirty (whether the editor holds unsaved work)
import { createHash } from "node:crypto";
import { statSync, existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, posix, win32 } from "node:path";
import { IDLE_STOP_MS, LEASE_MS, type OpenAnswer, type OpenArgs } from "../shared/protocol";
import { nativeFolder, pageUrl, panelUrl, SERVE_ENV, serveArgs, serverEntryFor, type ServerEntry } from "../shared/plan";
import { MACHINE_SETTINGS, machineSettings, parseSettings, USER_SETTINGS } from "../shared/look";
import { dirtyFolder, readDirty, type DirtyAnswer } from "./dirty";
import { IdleStop, realIdleClock, type IdleClock } from "./idle";

/** The parts of the plugin API this half uses. */
export interface EditorHostApi {
  readonly plugin: { readonly computer: string };
  readonly outside: {
    serve(program: string, args?: readonly string[], opts?: { env?: Readonly<Record<string, string>>; readyLine?: string; name?: string }): Promise<{ url: string; token: string }>;
    stop(name: string): Promise<void>;
  };
  readonly storage: { readonly dataFolder?: string };
}

/** What this half takes from the computer: its system, the user's home and a clock. Tests give their own. */
export interface EditorWorld {
  platform: string;
  arch: string;
  userHome: string;
  clock: IdleClock;
  idleMs?: number;
  leaseMs?: number;
}

/** How long a new file watch is given to start before the person's settings are read once more. */
const WATCH_SETTLE_MS = 1_000;

export const realEditorWorld = (): EditorWorld => ({ platform: process.platform, arch: process.arch, userHome: homedir(), clock: realIdleClock });

const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v !== "" && v.length <= max ? v : undefined);

export class EditorHost {
  readonly #api: EditorHostApi;
  readonly #world: EditorWorld;
  readonly #entry: ServerEntry | undefined;
  readonly #idle: IdleStop;
  /** MOSS's look as the panel last gave it, the person's own settings as last read whole, and the watch on their folder. */
  #look: Record<string, unknown> | undefined;
  #own: Record<string, unknown> = {};
  #ownBad = false;
  #watcher: FSWatcher | undefined;
  #pending: unknown;

  constructor(api: EditorHostApi, world: EditorWorld = realEditorWorld()) {
    this.#api = api;
    this.#world = world;
    this.#entry = serverEntryFor(world.platform, world.arch);
    this.#idle = new IdleStop({
      clock: world.clock, idleMs: world.idleMs ?? IDLE_STOP_MS, leaseMs: world.leaseMs ?? LEASE_MS,
      // Only what this host half started: a server not running is no error for the engine's `stop`.
      stop: () => (this.#entry === undefined ? undefined : this.#api.outside.stop(this.#entry.name)),
    });
    // The person's settings are watched from the start, before anything reads them, so no save of theirs falls between a read and the watch.
    if (api.storage.dataFolder !== undefined) {
      const folder = dirname(this.#file(USER_SETTINGS));
      if (existsSync(folder)) this.#watch(folder);
    }
  }

  /** The server entry this computer runs, if the editor is built for its system. */
  get entry(): ServerEntry | undefined {
    return this.#entry;
  }

  /** How many panels are open now. */
  panels(): number {
    return this.#idle.open();
  }

  /** The editor's look (`shared/look.ts`, from the panel's live tokens), kept as the server's machine settings in the plugin's data
   *  folder, less every look key the person set in their own settings (`machineSettings`): their value wins. Written only when it
   *  changed; the running workbench reads it live. The person's settings file is read, never written, and watched, so a value they
   *  set while the editor is open is theirs at once. */
  look(args: unknown): { written: boolean } {
    const settings = (args as { settings?: unknown } | null)?.settings;
    if (this.#api.storage.dataFolder === undefined || typeof settings !== "object" || settings === null || Array.isArray(settings)) return { written: false };
    this.#look = settings as Record<string, unknown>;
    return this.#write();
  }

  #file(parts: readonly string[]): string {
    const join = this.#world.platform === "win32" ? win32.join : posix.join;
    return join(this.#api.storage.dataFolder!, "server", ...parts);
  }

  #write(): { written: boolean } {
    if (this.#look === undefined || this.#api.storage.dataFolder === undefined) return { written: false };
    const userFile = this.#file(USER_SETTINGS);
    // Watched before it is read (a folder the editor hasn't made yet is made for the watch).
    this.#watch(dirname(userFile));
    let ownText: string | undefined;
    try { ownText = readFileSync(userFile, "utf8"); } catch { /* none: the person set nothing */ }
    const own = ownText === undefined ? {} : parseSettings(ownText);
    if (own === undefined) {
      // Mid-edit or broken: the last whole read stands (the editor itself keeps what it last read too).
      if (!this.#ownBad) console.warn("MOSS Editor: the editor's User/settings.json does not parse; MOSS's look keeps the person's settings as last read");
      this.#ownBad = true;
    } else {
      this.#own = own;
      this.#ownBad = false;
    }
    const file = this.#file(MACHINE_SETTINGS);
    let existingText: string | undefined;
    try { existingText = readFileSync(file, "utf8"); } catch { /* none yet */ }
    const existing = existingText === undefined ? {} : (parseSettings(existingText) ?? {});
    const text = `${JSON.stringify(machineSettings(this.#look, this.#own, existing), null, 2)}\n`;
    if (existingText === text) return { written: false };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, file);
    return { written: true };
  }

  /** Watches the person's settings folder (the editor saves the file by replacing it): a change writes the machine settings again,
   *  shortly after, only when the result differs. A system's watch starts a moment after it is asked for (macOS's file events
   *  report only what happens once their stream runs), so the file is read once more when that moment has passed: a save made
   *  right after the start is not left to the next beat. */
  #watch(folder: string): void {
    if (this.#watcher !== undefined) return;
    try {
      mkdirSync(folder, { recursive: true });
      const w = watch(folder, (_event, name) => {
        if (name === null || name === "settings.json") this.#again(100);
      });
      w.on("error", () => { w.close(); if (this.#watcher === w) this.#watcher = undefined; });
      this.#watcher = w;
      this.#again(WATCH_SETTLE_MS);
    } catch { /* no watch: each beat (30 s) writes it again */ }
  }

  /** The machine settings written again after `ms` (one pending at a time; a write that changes nothing writes nothing). */
  #again(ms: number): void {
    if (this.#pending !== undefined) this.#world.clock.clearTimeout(this.#pending);
    this.#pending = this.#world.clock.setTimeout(() => {
      this.#pending = undefined;
      try { this.#write(); } catch { /* the next beat writes it */ }
    }, ms);
  }

  /** A panel opens: the page to frame, or why there is none. */
  async open(args: unknown): Promise<OpenAnswer> {
    const a = (typeof args === "object" && args !== null ? args : {}) as Partial<OpenArgs>;
    const lease = text(a.lease, 80);
    if (lease === undefined) return { kind: "failed", message: "the panel gave no name for itself" };
    const computer = text(a.computer, 256);
    // A session on another computer is never framed: the editor runs where the session's folder is.
    if (computer !== undefined && computer.toLowerCase() !== this.#api.plugin.computer.toLowerCase()) return { kind: "elsewhere", computer };
    if (this.#entry === undefined) return { kind: "unsupported", system: `${this.#world.platform}-${this.#world.arch}` };
    const data = this.#api.storage.dataFolder;
    if (data === undefined) return { kind: "failed", message: "MOSS gave this plugin no folder of its own to keep the editor's state in" };
    this.#idle.touch(lease);
    // Its look first, so the workbench's first frame is MOSS's; a file it can't write never stops the editor opening.
    try { this.look({ settings: a.look }); } catch { /* the editor's own look */ }
    try {
      const titles = join(data, "tab-titles");
      try { mkdirSync(titles, { recursive: true }); } catch { /* Titles can fall back to the folder. */ }
      const { url, token } = await this.#api.outside.serve(this.#entry.program, serveArgs(data, this.#world.platform === "win32" ? win32.join : posix.join), { env: { ...SERVE_ENV, MOSS_EDITOR_TITLES: titles }, name: this.#entry.name });
      const folder = computer === undefined ? undefined : nativeFolder(text(a.root, 4096), computer, this.#world.userHome, this.#world.platform);
      return { kind: "ready", src: panelUrl(url, token, folder), page: pageUrl(url, folder), server: url };
    } catch (err) {
      return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
    }
  }

  /** The panel is still open. It carries what `open` did, and answers as `open` does: the engine answers the running server
   *  as it is (the same page), and starts it again when it isn't running (a host half that stopped took its servers with it
   *  and a panel's beat started this one), so the panel sees a different page and frames that one. */
  beat(args: unknown): Promise<OpenAnswer> {
    return this.open(args);
  }

  /** Whether the editor holds unsaved work for the panel that asks (its backups of unsaved buffers, `dirty.ts`): the panel
   *  gives what it opened with (its computer and folder), and only backups of its folder's files, or of buffers that name no
   *  folder, count. A panel that gives none counts every backup. */
  dirty(args?: unknown): Promise<DirtyAnswer> {
    const a = (typeof args === "object" && args !== null ? args : {}) as Partial<OpenArgs>;
    const computer = text(a.computer, 256);
    // A session on another computer has no editor here, so nothing of it is unsaved here.
    if (computer !== undefined && computer.toLowerCase() !== this.#api.plugin.computer.toLowerCase()) return Promise.resolve({ dirty: false, count: 0 });
    const folder = computer === undefined ? undefined : nativeFolder(text(a.root, 4096), computer, this.#world.userHome, this.#world.platform);
    const data = this.#api.storage.dataFolder;
    return readDirty(data, dirtyFolder(folder, this.#world.platform)).then(answer => {
      if (!data) return answer;
      try {
        const path = join(data, "tab-titles", createHash("sha256").update(folder ?? "").digest("hex"));
        const info = statSync(path);
        if (info.size > 1024 || Date.now() - info.mtimeMs > 12000) return answer;
        const active = readFileSync(path, "utf8");
        if (active && !/[\\/\x00-\x1f]/.test(active)) return { ...answer, active };
      } catch { /* No front file yet. */ }
      return answer;
    });
  }

  /** The panel closed. */
  release(args: unknown): void {
    const lease = text((args as { lease?: unknown } | null)?.lease, 80);
    if (lease !== undefined) this.#idle.release(lease);
  }

  close(): void {
    this.#idle.close();
    this.#watcher?.close();
    this.#watcher = undefined;
    if (this.#pending !== undefined) this.#world.clock.clearTimeout(this.#pending);
    this.#pending = undefined;
  }
}

let host: EditorHost | undefined;

export function start(api: EditorHostApi): void {
  host?.close();
  host = new EditorHost(api);
}

export function stop(): void {
  host?.close();
  host = undefined;
}

const ready = (): EditorHost => {
  if (host === undefined) throw new Error("MOSS Editor's host half isn't started yet");
  return host;
};

/** What the panel calls (`host.call(name, args)`), by name. */
export const ui = {
  open: (a: unknown) => ready().open(a),
  beat: (a: unknown) => ready().beat(a),
  release: (a: unknown) => { ready().release(a); },
  dirty: (a: unknown) => ready().dirty(a),
  look: (a: unknown) => ready().look(a),
};
