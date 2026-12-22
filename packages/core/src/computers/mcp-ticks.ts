// Which local MCP servers run on this computer (spec §9.1, "Plugin folders still sync to every computer… a local
// server inside a plugin runs only on the computers ticked for it, and Mirror ticks the rest"; the controller's
// ruling on J-M2's default). Each computer keeps its own ticks, never synced, in the fenced `levels/` folder (as its
// level is), so a bot can't tick a server onto a computer:
//
// * **Installed here:** the plugin install flow, after the plugin's OK card's yes on this computer, ticks every local
//   server of that plugin here (`installed(plugin)`). A synced copy that arrives on another computer never runs that
//   flow, so it isn't ticked there.
// * **Mirror** ticks one server on the computer it installs on, after that computer's own card (`set(server, true)`).
// * **Untick:** the user takes a server off this computer (`set(server, false)`), which wins over the plugin's tick.
// * **Bundled:** a server of a bundled plugin (the core's own, with no OK card) that runs per computer is ticked on every
//   computer by rule, unless the user unticked it here (`unticked`): the same on every start, kept across restarts
//   and upgrades, since the untick is this file's (the controller's ruling, 2026-11-10). The node applies the rule;
//   this file only keeps the untick, and the migration never takes a bundled server.
// * **The one-time migration:** while this file doesn't exist, what the node lists of the local servers installed
//   here when it starts, once per run, is ticked (`adopt`: a snapshot, so a plugin installed or synced in later in
//   that run is ticked only by its install flow, Mirror or the user; the stage 1 review), and that writes the file;
//   so plugins installed before ticks existed keep running. A run whose start lists none writes nothing, and the next
//   run adopts at its start. Once the file exists, only the ways above tick. The listing is the installed plugins'
//   declared local servers (lane A, from the registry, open before the node starts), never the running ones.
//   It runs once per HOME (the stage 2 review): the first time this file is written, a marker is written beside it
//   (`mcp-servers.migrated`), and a home with either never adopts again. So a ticks file deleted or lost after the
//   user unticked a server doesn't adopt it back: what was on it is unticked until the install flow, Mirror or the
//   user says (fail closed). A home whose ticks file exists from before the marker gets the marker at its next start.
// * **A `levels/` that can't be written** never stops the node: the reason is logged, nothing is adopted, and what
//   isn't on record is unticked; a tick that can't be saved throws to its caller (the install flow, Mirror, the user).
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The one-time migration's marker: written with the ticks record, kept when that is lost (`FileMcpTicks`). */
export function mcpTicksMigratedPath(ticksPath: string): string {
  return join(dirname(ticksPath), "mcp-servers.migrated");
}

/** `<MOSS home>/levels/mcp-servers.json`. */
export function mcpTicksPath(mossHome: string): string {
  return join(mossHome, "levels", "mcp-servers.json");
}

/** The most entries each list keeps. */
const MAX_ENTRIES = 4096;

interface TicksFile {
  /** Plugins whose install flow ran here: their local servers are ticked here. */
  plugins: Record<string, true>;
  /** A server ticked or unticked on its own (Mirror, the user): wins over its plugin's tick. */
  servers: Record<string, boolean>;
}

export interface McpTicks {
  /** Whether `server` (of `plugin`) runs on this computer. */
  ticked(server: string, plugin: string): boolean;
  /** The one-time migration (only while there's no record yet): ticks `servers`, the first listing with any, once.
   *  Answers whether it ticked anything. */
  adopt?(servers: readonly { server: string; plugin: string }[]): boolean;
  /** The plugin install flow ran here (after its OK card's yes): its local servers run here. */
  installed(plugin: string): void;
  /** Mirror (`true`) or the user's untick (`false`), for one server. */
  set(server: string, on: boolean): void;
  /** Whether the user unticked `server` here (`set(server, false)`): what a bundled server's rule yields to. */
  unticked(server: string): boolean;
}

export class FileMcpTicks implements McpTicks {
  readonly #path: string;
  readonly #marker: string;
  readonly #log: (line: string) => void;
  #file: TicksFile = { plugins: {}, servers: {} };
  /** There's no file yet and no snapshot taken: `adopt` ticks the first listing with any. */
  #adopting: boolean;
  readonly #onChange: () => void;

  /** `onChange`: told after `installed` or `set` changed something (the node tells the other computers itself).
   *  `log`: where a record that can't be written is reported. */
  constructor(path: string, onChange: () => void = () => {}, log: (line: string) => void = () => {}) {
    this.#path = path;
    this.#marker = mcpTicksMigratedPath(path);
    this.#log = log;
    this.#onChange = onChange;
    const record = existsSync(path);
    // A home with a record from before the marker existed has migrated: it gets the marker now.
    if (record) this.#markMigrated();
    this.#adopting = !record && !existsSync(this.#marker);
    if (!record) {
      if (!this.#adopting) {
        log(`MCP ticks: ${path} is gone, and this home migrated before: what was on it is unticked until the install flow, Mirror or the user ticks it`);
        return;
      }
      // Not written yet (the snapshot writes it); only checked that it can be.
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        accessSync(dirname(path), constants.W_OK);
      } catch (e) {
        log(`MCP ticks: ${path} can't be written (${e instanceof Error ? e.message : String(e)}); local MCP servers stay unticked here`);
        this.#adopting = false;
      }
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<TicksFile>;
      const plugins = typeof raw.plugins === "object" && raw.plugins !== null ? raw.plugins : {};
      const servers = typeof raw.servers === "object" && raw.servers !== null ? raw.servers : {};
      for (const [k, v] of Object.entries(plugins)) if (v === true) this.#file.plugins[k] = true;
      for (const [k, v] of Object.entries(servers)) if (typeof v === "boolean") this.#file.servers[k] = v;
    } catch {
      // Unreadable: nothing is ticked until the install flow, Mirror or the user says (never all at once).
    }
  }

  ticked(server: string, plugin: string): boolean {
    const own = this.#file.servers[server];
    if (own !== undefined) return own;
    return this.#file.plugins[plugin] === true;
  }

  adopt(servers: readonly { server: string; plugin: string }[]): boolean {
    // Once per run, at the node's start, empty or not (the stage 1 review): a plugin installed later in that run is
    // ticked by its install flow, never by the migration.
    if (!this.#adopting) return false;
    this.#adopting = false;
    if (servers.length === 0) return false;
    let ticked = false;
    for (const { server } of servers.slice(0, MAX_ENTRIES)) {
      if (this.#file.servers[server] === undefined) {
        this.#file.servers[server] = true;
        ticked = true;
      }
    }
    try {
      this.#save();
    } catch {
      // Kept for this run; not on disk, so the next run adopts again (the same installs).
    }
    return ticked;
  }

  unticked(server: string): boolean {
    return this.#file.servers[server] === false;
  }

  installed(plugin: string): void {
    if (this.#file.plugins[plugin] === true) return;
    // A tick before any listing is a record of its own: the migration is over.
    this.#adopting = false;
    if (Object.keys(this.#file.plugins).length >= MAX_ENTRIES) throw new Error("too many plugins ticked on this environment");
    this.#file.plugins[plugin] = true;
    this.#save();
    this.#onChange();
  }

  set(server: string, on: boolean): void {
    if (this.#file.servers[server] === on) return;
    this.#adopting = false;
    if (!(server in this.#file.servers) && Object.keys(this.#file.servers).length >= MAX_ENTRIES) throw new Error("too many servers ticked on this environment");
    this.#file.servers[server] = on;
    this.#save();
    this.#onChange();
  }

  #save(): void {
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    // The marker first: a record on disk always means the migration is over for this home.
    this.#markMigrated();
    const tmp = `${this.#path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.#file, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.#path);
  }

  #markMigrated(): void {
    if (existsSync(this.#marker)) return;
    try {
      mkdirSync(dirname(this.#marker), { recursive: true, mode: 0o700 });
      writeFileSync(this.#marker, `${JSON.stringify({ migrated: true, at: Date.now() })}\n`, { mode: 0o600, flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") this.#log(`MCP ticks: the migration's marker can't be written (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}
