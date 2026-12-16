// The host half of MOSS Editor (its `host.entry`): starts the editor's server on the first panel that opens, shares it
// between the panels of this computer, and stops it 15 minutes after the last panel closed. The server is the one
// `host.outside.servers` names for this computer's system; the engine runs it as the person, picks its port, writes its
// token file and keeps it running (a restart reaches the panels as an event, `moss.outside.server-restarted`).
//
// Exports (the plugin SDK's `HostModule` and handlers):
//   start(api) / stop()    the idle count, from the moment the host half starts
//   ui                     what the panel calls: open (answers the page to frame), beat (it is still open: it serves the editor
//                          again, with the page to frame, when the server isn't running), release (it closed), dirty (whether the editor holds unsaved work)
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, posix, win32 } from "node:path";
import { IDLE_STOP_MS, LEASE_MS, type OpenAnswer, type OpenArgs } from "../shared/protocol";
import { nativeFolder, pageUrl, panelUrl, SERVE_ENV, serveArgs, serverEntryFor, type ServerEntry } from "../shared/plan";
import { MACHINE_SETTINGS } from "../shared/look";
import { readDirty, type DirtyAnswer } from "./dirty";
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

export const realEditorWorld = (): EditorWorld => ({ platform: process.platform, arch: process.arch, userHome: homedir(), clock: realIdleClock });

const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v !== "" && v.length <= max ? v : undefined);

export class EditorHost {
  readonly #api: EditorHostApi;
  readonly #world: EditorWorld;
  readonly #entry: ServerEntry | undefined;
  readonly #idle: IdleStop;

  constructor(api: EditorHostApi, world: EditorWorld = realEditorWorld()) {
    this.#api = api;
    this.#world = world;
    this.#entry = serverEntryFor(world.platform, world.arch);
    this.#idle = new IdleStop({
      clock: world.clock, idleMs: world.idleMs ?? IDLE_STOP_MS, leaseMs: world.leaseMs ?? LEASE_MS,
      // Only what this host half started: a server not running is no error for the engine's `stop`.
      stop: () => (this.#entry === undefined ? undefined : this.#api.outside.stop(this.#entry.name)),
    });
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
   *  folder, where the person's own settings still win. Written only when it changed; the running workbench reads it live. */
  look(args: unknown): { written: boolean } {
    const settings = (args as { settings?: unknown } | null)?.settings;
    const data = this.#api.storage.dataFolder;
    if (data === undefined || typeof settings !== "object" || settings === null || Array.isArray(settings)) return { written: false };
    const join = this.#world.platform === "win32" ? win32.join : posix.join;
    const file = join(data, "server", ...MACHINE_SETTINGS);
    const text = `${JSON.stringify(settings, null, 2)}\n`;
    try {
      if (readFileSync(file, "utf8") === text) return { written: false };
    } catch { /* none yet */ }
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, file);
    return { written: true };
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
      const { url, token } = await this.#api.outside.serve(this.#entry.program, serveArgs(data, this.#world.platform === "win32" ? win32.join : posix.join), { env: SERVE_ENV, name: this.#entry.name });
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

  /** Whether the editor holds unsaved work (its backups of unsaved buffers, `dirty.ts`). */
  dirty(): Promise<DirtyAnswer> {
    return readDirty(this.#api.storage.dataFolder);
  }

  /** The panel closed. */
  release(args: unknown): void {
    const lease = text((args as { lease?: unknown } | null)?.lease, 80);
    if (lease !== undefined) this.#idle.release(lease);
  }

  close(): void {
    this.#idle.close();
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
  dirty: () => ready().dirty(),
  look: (a: unknown) => ready().look(a),
};
