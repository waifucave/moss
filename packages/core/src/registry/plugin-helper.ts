// A plugin's helper (spec §5.2): a macOS app in the plugin's own folder (`helper.bin["darwin-arm64"]`) that the engine
// starts and supervises, and that holds the OS permissions (Accessibility, Screen Recording…) its plugin's programs
// need. The plugin's fenced processes never hold those grants: they reach the helper over its socket.
//
// The start contract. The engine starts the app through Launch Services, never as its own child, so the app is its own
// responsible process for macOS's privacy checks and its grants are its own signature's:
//
//   /usr/bin/open -g -n -a <app> --args --socket <dir>/h.sock --data <dir>/data
//
// The helper listens on `--socket`, keeps what it writes in `--data`, writes its own pid to `helper.pid` in its socket's
// folder (`<dir>/helper.pid`) once it runs, and exits on SIGTERM. `<dir>` is `<home>/run/plugin-helpers/<key>`, made by the engine (mode 0700), with a short key
// (`helperKey`), so the socket's path stays under macOS's 104 bytes for a long home too; a path too long for a socket
// address isn't started, with one log line.
//
// Its pid. A process Launch Services starts isn't the engine's child, so the engine learns its pid from `helper.pid`,
// and trusts it only while that pid's executable (the kernel's own path for it, `proc_pidpath`) is inside the app's
// `Contents/MacOS`: it checks that before every signal and at each look, never signalling by name or pattern, so a file
// naming any other process gets nothing sent to it.
//
// Who uses it. A helper is its OWNER's: the plugin whose manifest names the app (a top-level plugin, or a child of MOSS's
// own tree). The owner may list other plugins that use it too (`helper.clients`), so the person grants a permission
// once; a client names the owner (`helper.of`), and is given the helper only while the owner lists it. The processes
// that get it are the owner's and its clients' own, each fenced apart: their stdio MCP servers, and a host half that
// runs in a process of its own (`host.process: "own"`); never a host process that holds other plugins.
//
// When it runs. While any of those processes runs and has used it: a host half takes a lease when it starts
// (`PluginHelperAccess.acquire`), a stdio server at its FIRST `tools/call` (listing its tools never starts the helper,
// so macOS's own prompts for the helper's permissions come at a bot's first use, not at the engine's start), and each
// gives it back when it ends, and the helper starts with the first lease and stops (SIGTERM, then SIGKILL after a
// grace) when the last is given back. It also stops when its owner is turned off, removed or stopped, when the owner's
// folder changes (the next lease starts the new one), and when the engine stops. An exit nobody asked for starts it
// again after a delay that grows, and after `HELPER_CRASH_LIMIT` such exits inside `HELPER_CRASH_WINDOW_MS` the engine
// gives up on it until every lease has been given back. One log line each for a start, a stop, a restart and a give-up.
//
// A part of MOSS's own app. One of MOSS's own plugins may name, instead of an app of its own, a part built into MOSS Screen
// (`helper.part`): the engine starts that app with `--part <name>` before the arguments above, as a process of its own, and
// macOS sees one program with one pair of permissions. The engine's screen helper runs from the same app, so such a helper is
// known by the pid it wrote alone, never by looking for what runs from the app. It isn't started while macOS's permissions
// for the app are missing: the app's own permission window opens instead (`HelperApp.allowed`), a running one stops while
// that window is open, and it starts, for the processes that still use it, once the window has closed.
//
// Off macOS a plugin's own processes run as the user and start their own programs, so nothing is started there; the
// paths still resolve, so a server that names them starts and finds nothing listening.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { BUNDLED_ROOT_PLUGIN } from "@waifucave/moss-protocol";
import { HELPER_PART_RE } from "@waifucave/moss-plugin-sdk";
import { SCREEN_APP_FILE } from "../bundled-identities";
import { RUNNING_STATES, type PluginRecord, type PluginRegistry } from "../contracts/plugin-registry";
import { processImage } from "../platform/caller-probe";
import { RestartTracker } from "./restarts";
import { blocking } from "../loop-watch";

/** The folder under the home's run folder that holds every plugin's helper folder. */
export const HELPER_FOLDER = "plugin-helpers";
/** A socket address's room on macOS (`sun_path`, its terminating NUL included). */
export const SOCKET_PATH_MAX = 104;
/** How long a start waits for the helper's pid and socket. */
export const HELPER_START_WAIT_MS = 10_000;
/** How long the FIRST start of a helper waits for its pid: a large app's first launch on a computer goes through
 *  Gatekeeper's check, which can take about 30 s, so 60 s covers it twice over. Later starts wait `HELPER_START_WAIT_MS`. */
export const HELPER_FIRST_START_WAIT_MS = 60_000;
/** How often a running helper is looked at (its pid verified against the helper's image). Ten seconds: a helper
 *  that exits is noticed within one interval and restarted on the usual delays, and a running helper no longer
 *  costs a verifying look — a process probe — every two seconds for as long as it runs. */
export const HELPER_POLL_MS = 10_000;
/** The delays before each restart in a row. */
export const HELPER_RESTART_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];
/** Exits nobody asked for, inside the window, after which the engine gives up on a helper. */
export const HELPER_CRASH_LIMIT = 4;
export const HELPER_CRASH_WINDOW_MS = 60_000;
/** How long a stopped helper has between SIGTERM and SIGKILL. */
export const HELPER_STOP_GRACE_MS = 5_000;

/** Where a plugin's helper lives on this computer. */
export interface HelperPaths {
  key: string;
  /** `<home>/run/plugin-helpers/<key>`: the engine's, mode 0700. */
  dir: string;
  /** What the helper listens on (`--socket`); its plugin's fenced processes may connect to it. */
  socket: string;
  /** What the helper writes (`--data`); its plugin's fenced processes may read it. */
  data: string;
  /** Where the helper writes its pid: `helper.pid` beside its socket. */
  pidFile: string;
}

/** The short key of a plugin's helper folder: the start of its id's SHA-256, so every id gives a path of one length. */
export function helperKey(pluginId: string): string {
  return createHash("sha256").update(pluginId).digest("hex").slice(0, 12);
}

export function helperPaths(mossHome: string, pluginId: string): HelperPaths {
  const key = helperKey(pluginId);
  const dir = join(mossHome, "run", HELPER_FOLDER, key);
  return { key, dir, socket: join(dir, "h.sock"), data: join(dir, "data"), pidFile: join(dir, "helper.pid") };
}

/** Makes a helper's folder and its data folder, the user's alone. */
export function ensureHelperFolders(p: HelperPaths): void {
  for (const d of [p.dir, p.data]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
}

/** Whether a socket's path fits a socket address (`sun_path`), as given and as the kernel resolves it. */
export function socketPathFits(path: string): boolean {
  let real = path;
  try {
    real = join(realpathSync(join(path, "..")), basename(path));
  } catch {
    /* its folder isn't there yet: as given */
  }
  return Buffer.byteLength(path) < SOCKET_PATH_MAX && Buffer.byteLength(real) < SOCKET_PATH_MAX;
}

/** The socket of the helper `owner` brings (its path whether or not it runs), for the engine's own use: no RPC. */
export function helperSocketPath(mossHome: string, owner: string): string {
  return helperPaths(mossHome, owner).socket;
}

type HelperField = { bin?: Record<string, unknown>; part?: unknown; before?: unknown; clients?: unknown; of?: unknown };
const helperField = (r: Pick<PluginRecord, "manifest"> | undefined): HelperField | undefined =>
  (r?.manifest as { helper?: HelperField } | undefined)?.helper;

/** The helper's app a plugin's manifest names (`helper.bin["darwin-arm64"]`, relative to its folder), for a top-level
 *  plugin or a child of MOSS's own tree; undefined for one that brings none. */
export function helperBinOf(r: Pick<PluginRecord, "manifest" | "parent"> | undefined): string | undefined {
  if (r === undefined || (r.parent !== undefined && r.parent !== BUNDLED_ROOT_PLUGIN)) return undefined;
  const bin = helperField(r)?.bin?.["darwin-arm64"];
  return typeof bin === "string" ? bin : undefined;
}

/** The part of MOSS's own app that is a plugin's helper (`helper.part`): one of MOSS's own plugins' alone. */
export function helperPartOf(r: Pick<PluginRecord, "manifest" | "parent" | "source"> | undefined): string | undefined {
  if (r === undefined || r.source !== "bundled" || r.parent !== BUNDLED_ROOT_PLUGIN) return undefined;
  const part = helperField(r)?.part;
  return typeof part === "string" && HELPER_PART_RE.test(part) ? part : undefined;
}

const bringsHelper = (r: Pick<PluginRecord, "manifest" | "parent" | "source"> | undefined): boolean => helperBinOf(r) !== undefined || helperPartOf(r) !== undefined;

/** The plugins a helper's owner lets use it (`helper.clients`). */
export function helperClientsOf(r: Pick<PluginRecord, "manifest" | "parent" | "source"> | undefined): string[] {
  if (!bringsHelper(r)) return [];
  const c = helperField(r)?.clients;
  return Array.isArray(c) ? c.filter((x): x is string => typeof x === "string") : [];
}

/** Whose helper `pluginId`'s processes get: its own, or the owner's it names (`helper.of`) while that owner lists it
 *  among its clients; undefined otherwise. */
export function helperOwnerOf(registry: Pick<PluginRegistry, "get">, pluginId: string): string | undefined {
  const r = registry.get(pluginId);
  if (bringsHelper(r)) return pluginId;
  const of = helperField(r)?.of;
  if (typeof of !== "string" || of === pluginId) return undefined;
  return helperClientsOf(registry.get(of)).includes(pluginId) ? of : undefined;
}

/** The app's real path, inside the plugin's real folder and an app bundle (`Contents/Info.plist`), or why not. */
export function resolveHelperApp(folder: string, bin: string): { app: string } | { problem: string } {
  let root: string;
  let app: string;
  try {
    root = realpathSync(folder);
    app = realpathSync(join(folder, bin));
  } catch {
    return { problem: `its app ${bin} isn't in the plugin's folder` };
  }
  if (!app.startsWith(root.endsWith(sep) ? root : root + sep)) return { problem: `its app ${bin} leads out of the plugin's folder` };
  if (!app.endsWith(".app")) return { problem: `${bin} isn't an app bundle` };
  try {
    if (!statSync(app).isDirectory() || !statSync(join(app, "Contents", "Info.plist")).isFile()) return { problem: `${bin} isn't an app bundle (no Contents/Info.plist)` };
  } catch {
    return { problem: `${bin} isn't an app bundle (no Contents/Info.plist)` };
  }
  return { app };
}

/** The app a part is built into, by its real path. */
function partApp(app: HelperApp | undefined): { app: string } | { problem: string } {
  try {
    const path = app?.path();
    if (path !== undefined) return { app: realpathSync(path) };
  } catch {
    /* not there */
  }
  return { problem: "the MOSS app it is a part of isn't installed with this program" };
}

/** The name of a part's own app, where this computer still has what that app wrote here: its data folder without a part's mark. The mark is made now, so
 *  it is answered once. */
function usedBefore(h: Helper): string | undefined {
  if (h.before === undefined) return undefined;
  const mark = join(h.paths.dir, "part");
  if (existsSync(mark)) return undefined;
  const used = existsSync(h.paths.pidFile) || readdirSync(h.paths.data).length > 0;
  writeFileSync(mark, "", { mode: 0o600 });
  return used ? basename(h.before, ".app") : undefined;
}

/** The name macOS lists an app under in System Settings: its `CFBundleDisplayName` (MOSS Dev's own is "MOSS Screen Dev", in a folder of the released name),
 *  else its folder's name. */
export function appDisplayName(app: string): string {
  try {
    const said = /<key>CFBundleDisplayName<\/key>\s*<string>([^<&]{1,80})<\/string>/.exec(readFileSync(join(app, "Contents", "Info.plist"), "utf8"))?.[1]?.trim();
    if (said) return said;
  } catch {
    /* its folder's name, then */
  }
  return basename(app, ".app");
}

/** Where a part's own app was before it was one, inside the plugin's folder. */
function beforeOf(r: PluginRecord): { before?: string } {
  const before = helperField(r)?.before;
  if (typeof before !== "string") return {};
  try {
    return { before: join(realpathSync(r.folder), before) };
  } catch {
    return {};
  }
}

/** Whether a process's executable (`image`) is inside the app: its `Contents/MacOS`. */
export function imageInApp(image: string | null | undefined, appReal: string): boolean {
  return typeof image === "string" && image.startsWith(join(appReal, "Contents", "MacOS") + sep);
}

/** The pid a helper wrote (at most 32 bytes read), or undefined. */
export function readHelperPid(file: string): number | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(32);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, n).toString("utf8").trim();
    if (!/^[0-9]{1,10}$/.test(text)) return undefined;
    const pid = Number(text);
    return pid > 1 ? pid : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** How a helper is started: Launch Services, by the app's path. */
export interface HelperLauncher {
  open(app: string, args: readonly string[]): Promise<void>;
}

/** Launch Services: in the background (`-g`), a new instance whatever else runs (`-n`), by path (`-a`), with its
 *  arguments. Whether it draws anything is the helper's own business (an `LSUIElement` app shows nothing by itself).
 *  `open` returns once Launch Services has started it. */
export const launchServicesHelperLauncher: HelperLauncher = {
  open: (app, args) => new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/open", ["-g", "-n", "-a", app, "--args", ...args], { stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`open exited ${code}`))));
  }),
};

/** MOSS's own app that parts are built into (MOSS Screen), as the supervisor needs it. */
export interface HelperApp {
  /** The app's path, or undefined where this program has none beside it. */
  path(): string | undefined;
  /** Whether macOS lets the app do what a part needs. When not, the app's permission window opens (or is open already), and nothing is started.
   *  `before`: the name of the plugin's own app that did the part's work here earlier, which that window says can be removed. */
  allowed(before?: string): Promise<boolean>;
  /** Called when that window opens (`true`) and once it has closed (`false`). */
  watch(fn: (open: boolean) => void): () => void;
}

/** What the supervisor asks of the computer about a process. */
export interface HelperWorld {
  alive(pid: number): boolean;
  /** The process's executable, as the kernel holds it. */
  image(pid: number): string | null;
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  /** Every running process whose executable (the kernel's path for it) is inside `appReal`'s `Contents/MacOS`. Found by
   *  listing pids and comparing each one's path exactly, never by name. Absent: none are found. */
  instances?(appReal: string): number[];
}

export const realHelperWorld: HelperWorld = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as { code?: string }).code === "EPERM";
    }
  },
  image: (pid) => processImage(pid),
  signal: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch {
      /* gone already */
    }
  },
  instances: (appReal) => {
    let listed: string;
    try {
      listed = blocking("process list (child process)", () => execFileSync("/bin/ps", ["-axo", "pid="], { encoding: "utf8", timeout: 5_000, maxBuffer: 4_000_000 }));
    } catch {
      return [];
    }
    const found: number[] = [];
    for (const line of listed.split("\n")) {
      const pid = Number(line.trim());
      if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) continue;
      if (imageInApp(processImage(pid), appReal)) found.push(pid);
    }
    return found;
  },
};

/** A process's hold on a helper: `ready` answers whether the helper runs with its socket there (it never rejects), and
 *  `release` gives the hold back (once; a second call does nothing). */
export interface HelperLease {
  ready: Promise<boolean>;
  release(): void;
}

/** What a plugin's processes are given of the helper they may use (`helperOwnerOf`): whose it is, its socket and data
 *  folder, and a lease each process takes when it starts and gives back when it ends. */
export interface PluginHelperAccess {
  owner: string;
  socket: string;
  data: string;
  /** The name macOS lists the helper's app under. */
  name: string;
  acquire(): HelperLease;
}

export interface PluginHelpersOptions {
  home: string;
  registry: Pick<PluginRegistry, "get" | "watch">;
  launcher?: HelperLauncher;
  world?: HelperWorld;
  /** MOSS's own app with the parts; without it a plugin whose helper is a part has none. */
  app?: HelperApp;
  platform?: NodeJS.Platform;
  log?: (line: string) => void;
  startWaitMs?: number;
  /** The wait of a helper's first start (default `HELPER_FIRST_START_WAIT_MS`; when only `startWaitMs` is given, that). */
  firstStartWaitMs?: number;
  pollMs?: number;
  restartDelaysMs?: readonly number[];
  crashLimit?: number;
  crashWindowMs?: number;
  stopGraceMs?: number;
}

interface Helper {
  pluginId: string;
  paths: HelperPaths;
  /** The app's real path, and its file name for the log. */
  app: string;
  name: string;
  /** The part of MOSS's own app it is, when it is one. */
  part?: string;
  /** Where the plugin's own app was before that (`helper.before`): one still running from there is ended first. */
  before?: string;
  /** The plugin's tree when it started: a changed folder stops it. */
  treeHash: string | undefined;
  wanted: boolean;
  pid?: number;
  starting?: Promise<boolean>;
  /** Launches made for this helper so far: the first gets the long wait, and a later one looks for an instance of the
   *  app that is still coming up before it launches another. */
  launches: number;
  poll?: ReturnType<typeof setInterval>;
  restart?: ReturnType<typeof setTimeout>;
  /** Its ends nobody asked for (`restarts.ts`): the next delay, or giving up. */
  restarts: RestartTracker;
}

const startable = (r: PluginRecord): boolean => r.enabled && RUNNING_STATES.has(r.state);

/** The engine's helpers, one per plugin that brings one. */
export class PluginHelpers {
  readonly #o: PluginHelpersOptions;
  readonly #launcher: HelperLauncher;
  readonly #world: HelperWorld;
  readonly #log: (line: string) => void;
  readonly #helpers = new Map<string, Helper>();
  /** A start still in flight of a helper that was stopped meanwhile, by plugin: the next start waits for it to end, so
   *  two starts never share the pid file (the stopped one ends what it started, `#launch`). */
  readonly #settling = new Map<string, Promise<boolean>>();
  /** The leases held on each owner's helper. */
  readonly #leases = new Map<string, number>();
  readonly #names = new Map<string, string>();
  /** Plugins whose "can't start here" was logged, so it is said once. */
  readonly #said = new Set<string>();
  readonly #off: () => void;
  readonly #offApp: (() => void) | undefined;
  #closed = false;

  constructor(o: PluginHelpersOptions) {
    this.#o = o;
    this.#launcher = o.launcher ?? launchServicesHelperLauncher;
    this.#world = o.world ?? realHelperWorld;
    this.#log = o.log ?? (() => {});
    this.#offApp = o.app?.watch((open) => {
      const parts = [...new Set([...this.#helpers.keys(), ...this.#leases.keys()])].filter((id) => helperPartOf(o.registry.get(id)) !== undefined);
      for (const id of parts) {
        if (open) this.stop(id, "its permission window is open");
        else void this.#ensure(id);
      }
    });
    this.#off = o.registry.watch((c) => {
      if (c.type === "removed") return this.stop(c.id, "its plugin was removed");
      if (c.type !== "plugin") return;
      const r = o.registry.get(c.id);
      const h = this.#helpers.get(c.id);
      if (h !== undefined) {
        if (r === undefined) return this.stop(c.id, "its plugin is gone");
        if (!startable(r)) return this.stop(c.id, `its plugin is ${r.enabled ? r.state : "off"}`);
        if (r.treeHash !== h.treeHash) this.stop(c.id, "its plugin's folder changed");
      }
      // Leases still held (a client's process outlives its owner's restart, an update, a turn off and on): it runs again.
      if (!this.#helpers.has(c.id) && this.leasesOf(c.id) > 0 && r !== undefined && startable(r)) void this.#ensure(c.id);
    });
  }

  /** What `pluginId`'s processes get of a helper (its own, or its owner's that lists it), or undefined when none.
   *  Makes the helper's folders, so a fence names them as they are. */
  access(pluginId: string): PluginHelperAccess | undefined {
    if (this.#closed) return undefined;
    const owner = helperOwnerOf(this.#o.registry, pluginId);
    if (owner === undefined) return undefined;
    const paths = helperPaths(this.#o.home, owner);
    try {
      ensureHelperFolders(paths);
    } catch (err) {
      // Its processes start without it, and say why once.
      this.#sayOnce(`${owner}:folders`, `[plugins] ${owner}: its helper's folder ${paths.dir} can't be made (${(err as { code?: string }).code ?? (err as Error).message}); its plugins' processes start without it`);
      return undefined;
    }
    return { owner, socket: paths.socket, data: paths.data, name: this.#nameOf(owner), acquire: () => this.#acquire(owner) };
  }

  /** `owner`'s app's name, read once for each app. */
  #nameOf(owner: string): string {
    const r = this.#o.registry.get(owner)!;
    const bin = helperBinOf(r);
    const found = bin === undefined ? partApp(this.#o.app) : resolveHelperApp(r.folder, bin);
    // Not there: nothing starts, and what its server says then names what the plugin does.
    if (!("app" in found)) return basename(bin ?? SCREEN_APP_FILE, ".app");
    let name = this.#names.get(found.app);
    if (name === undefined) this.#names.set(found.app, (name = appDisplayName(found.app)));
    return name;
  }

  /** The pid of `owner`'s helper while it runs (tests). */
  pidOf(owner: string): number | undefined {
    return this.#helpers.get(owner)?.pid;
  }

  /** The leases held on `owner`'s helper now (tests). */
  leasesOf(owner: string): number {
    return this.#leases.get(owner) ?? 0;
  }

  /** A lease on `owner`'s helper: started with the first, stopped when the last is given back. */
  #acquire(owner: string): HelperLease {
    if (this.#closed) return { ready: Promise.resolve(false), release: () => {} };
    this.#leases.set(owner, (this.#leases.get(owner) ?? 0) + 1);
    let held = true;
    return {
      ready: this.#ensure(owner).catch(() => false),
      release: () => {
        if (!held) return;
        held = false;
        const n = (this.#leases.get(owner) ?? 1) - 1;
        if (n > 0) return void this.#leases.set(owner, n);
        this.#leases.delete(owner);
        this.stop(owner, "no process of its plugins runs");
      },
    };
  }

  /** Starts `pluginId`'s helper unless it runs, while a lease is held on it; answers whether it runs with its socket
   *  there. Never throws. */
  async #ensure(pluginId: string): Promise<boolean> {
    try {
      return await this.#ensureOrThrow(pluginId);
    } catch (err) {
      this.#log(`[plugins] ${pluginId}: its helper didn't start: ${(err as { code?: string }).code ?? (err as Error).message}`);
      return false;
    }
  }

  async #ensureOrThrow(pluginId: string): Promise<boolean> {
    if (this.#closed || this.leasesOf(pluginId) === 0) return false;
    if (this.#closed) return false;
    const r = this.#o.registry.get(pluginId);
    const bin = helperBinOf(r), part = helperPartOf(r);
    if (r === undefined || (bin === undefined && part === undefined) || !startable(r)) return false;
    if ((this.#o.platform ?? process.platform) !== "darwin") {
      this.#sayOnce(pluginId, `[plugins] ${pluginId}: a helper runs on macOS only; it isn't started here`);
      return false;
    }
    const live = this.#helpers.get(pluginId);
    if (live !== undefined && live.treeHash !== r.treeHash) this.stop(pluginId, "its plugin's folder changed");
    // A stopped helper's start still in flight ends first (it ends what it started); then this one is judged afresh.
    const settling = this.#settling.get(pluginId);
    if (settling !== undefined && !this.#helpers.has(pluginId)) {
      await settling;
      return this.#ensure(pluginId);
    }
    const h = this.#helpers.get(pluginId);
    if (h !== undefined) {
      if (h.starting !== undefined) return h.starting;
      if (h.restarts.gaveUp || h.restart !== undefined) return false;
      if (h.pid !== undefined && this.#verified(h, h.pid)) return existsSync(h.paths.socket);
    }
    const resolved = part === undefined ? resolveHelperApp(r.folder, bin!) : partApp(this.#o.app);
    if ("problem" in resolved) {
      this.#sayOnce(pluginId, `[plugins] ${pluginId}: its helper can't start: ${resolved.problem}`);
      return false;
    }
    const paths = helperPaths(this.#o.home, pluginId);
    if (!socketPathFits(paths.socket)) {
      this.#sayOnce(pluginId, `[plugins] ${pluginId}: its helper can't start: its socket's path (${Buffer.byteLength(paths.socket)} bytes) is longer than macOS allows (${SOCKET_PATH_MAX - 1}); a MOSS home with a shorter path fixes it`);
      return false;
    }
    this.#said.delete(pluginId);
    // A client the owner lists that isn't installed here is fine: said once, and nothing waits for it.
    for (const client of helperClientsOf(r)) {
      if (this.#o.registry.get(client) === undefined) this.#sayOnce(`${pluginId}>${client}`, `[plugins] ${pluginId}: its helper lists ${client} among the plugins that use it, and ${client} isn't installed here`);
    }
    const helper: Helper = h ?? { pluginId, paths, app: resolved.app, name: basename(resolved.app), treeHash: r.treeHash, wanted: true, launches: 0, restarts: new RestartTracker(), ...(part === undefined ? {} : { part, ...beforeOf(r) }) };
    this.#helpers.set(pluginId, helper);
    helper.wanted = true;
    return this.#begin(helper);
  }

  /** Stops `pluginId`'s helper (SIGTERM, then SIGKILL after the grace), if it runs; its crash count goes with it. */
  stop(pluginId: string, why: string): void {
    const h = this.#helpers.get(pluginId);
    if (h === undefined) return;
    this.#helpers.delete(pluginId);
    h.wanted = false;
    if (h.starting !== undefined) {
      const settled = h.starting.catch(() => false).finally(() => {
        if (this.#settling.get(pluginId) === settled) this.#settling.delete(pluginId);
      });
      this.#settling.set(pluginId, settled);
    }
    if (h.poll !== undefined) clearInterval(h.poll);
    if (h.restart !== undefined) clearTimeout(h.restart);
    h.poll = undefined;
    h.restart = undefined;
    const pid = h.pid;
    h.pid = undefined;
    // A start in flight ends what it started itself (`#launch` reads `wanted`). Every instance of the app that runs is
    // signalled, the tracked one and any other (a slow first launch that was started again), each checked by path first.
    for (const p of new Set([...(pid !== undefined ? [pid] : []), ...this.#instances(h)])) {
      if (this.#terminate(h, p)) this.#log(`[plugins] ${pluginId}: helper ${h.name} stopped (pid ${p}): ${why}`);
    }
  }

  /** The running processes whose executable is inside this helper's app (path-checked; never by name). */
  #instances(h: Helper): number[] {
    // The engine's own screen helper runs from the same app as a part: only the pid the part wrote is the part.
    if (h.part !== undefined) {
      const pid = readHelperPid(h.paths.pidFile);
      return pid !== undefined && this.#verified(h, pid) ? [pid] : [];
    }
    try {
      return (this.#world.instances?.(h.app) ?? []).filter((p) => this.#verified(h, p));
    } catch {
      return [];
    }
  }

  /** The engine is stopping: every helper is stopped, and none starts again. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#off();
    this.#offApp?.();
    this.#leases.clear();
    for (const id of [...this.#helpers.keys()]) this.stop(id, "MOSS is stopping");
  }

  #sayOnce(pluginId: string, line: string): void {
    if (this.#said.has(pluginId)) return;
    this.#said.add(pluginId);
    this.#log(line);
  }

  #verified(h: Helper, pid: number): boolean {
    return this.#world.alive(pid) && imageInApp(this.#world.image(pid), h.app);
  }

  /** SIGTERM to a pid that is still the helper's, and SIGKILL after the grace if it is still there and still the
   *  helper's. Answers whether it was sent. */
  #terminate(h: Helper, pid: number): boolean {
    if (!this.#verified(h, pid)) return false;
    this.#world.signal(pid, "SIGTERM");
    const t = setTimeout(() => {
      if (this.#verified(h, pid)) this.#world.signal(pid, "SIGKILL");
    }, this.#o.stopGraceMs ?? HELPER_STOP_GRACE_MS);
    (t as { unref?: () => void }).unref?.();
    return true;
  }

  #begin(h: Helper): Promise<boolean> {
    // Never rejects: a file error on the way (the run folder unwritable, a folder where the pid file goes) is one log
    // line and no helper, as a start that never came up.
    const p = this.#launch(h).catch((err: unknown) => {
      this.#sayOnce(`${h.pluginId}:start`, `[plugins] ${h.pluginId}: helper ${h.name} can't be started: ${(err as { code?: string }).code ?? (err as Error).message}`);
      // Not a crash: nothing is retried until the next process that uses it starts.
      if (this.#helpers.get(h.pluginId) === h) this.#helpers.delete(h.pluginId);
      h.wanted = false;
      return false;
    }).finally(() => {
      if (h.starting === p) h.starting = undefined;
    });
    h.starting = p;
    return p;
  }

  async #launch(h: Helper): Promise<boolean> {
    const { paths } = h;
    if (h.poll !== undefined) clearInterval(h.poll);
    h.poll = undefined;
    h.pid = undefined;
    ensureHelperFolders(paths);
    // One a previous engine left running, still the app's: stopped before the new one starts.
    // (Only before this engine launched it: later the pid file is its own launch's.)
    const left = h.launches === 0 ? readHelperPid(paths.pidFile) : undefined;
    const old = (pid: number): boolean => this.#verified(h, pid) || (h.before !== undefined && this.#world.alive(pid) && imageInApp(this.#world.image(pid), h.before));
    if (left !== undefined && old(left)) {
      this.#world.signal(left, "SIGTERM");
      const until = Date.now() + (this.#o.stopGraceMs ?? HELPER_STOP_GRACE_MS);
      while (Date.now() < until && old(left)) await Bun.sleep(50);
      if (old(left)) this.#world.signal(left, "SIGKILL");
    }
    if (h.part !== undefined && !(await this.#o.app!.allowed(usedBefore(h)))) {
      // Not a crash: the window's closing starts it (`HelperApp.watch`), or the next process that uses it.
      if (this.#helpers.get(h.pluginId) === h) this.#helpers.delete(h.pluginId);
      this.#log(`[plugins] ${h.pluginId}: helper ${h.name} isn't started: macOS doesn't allow it what it needs yet`);
      h.wanted = false;
      return false;
    }
    // An instance of this app that is already running (a slow earlier launch still coming up) is waited for, never
    // launched over: a second launch is a second instance. Its pid file is kept for that.
    const adopting = h.launches > 0 && this.#instances(h).length > 0;
    if (!adopting) {
      rmSync(paths.pidFile, { force: true });
      rmSync(paths.socket, { force: true });
    }
    // Stopped meanwhile (while an earlier engine's helper was being stopped): nothing is started.
    if (!h.wanted || this.#closed) return false;
    if (!adopting) {
      try {
        h.launches++;
        await this.#launcher.open(h.app, [...(h.part === undefined ? [] : ["--part", h.part]), "--socket", paths.socket, "--data", paths.data]);
      } catch (err) {
        this.#exited(h, `Launch Services didn't start it (${(err as Error).message})`);
        return false;
      }
    } else {
      this.#log(`[plugins] ${h.pluginId}: helper ${h.name} is still coming up; waiting for it, not starting another`);
    }
    const first = h.launches === 1 && !adopting;
    const wait = first
      ? this.#o.firstStartWaitMs ?? (this.#o.startWaitMs !== undefined ? this.#o.startWaitMs : HELPER_FIRST_START_WAIT_MS)
      : this.#o.startWaitMs ?? HELPER_START_WAIT_MS;
    const until = Date.now() + wait;
    let pid: number | undefined;
    while (Date.now() < until) {
      const named = readHelperPid(paths.pidFile);
      if (named !== undefined && this.#verified(h, named)) {
        pid = named;
        break;
      }
      // An instance that is up with its socket there but wrote no pid file: taken by its path-checked pid.
      if (adopting && existsSync(paths.socket)) {
        const found = this.#instances(h);
        if (found.length > 0) {
          pid = found[0];
          break;
        }
      }
      await Bun.sleep(50);
    }
    if (pid === undefined) {
      // Stopped meanwhile: whatever came up of its launch is ended, not left.
      if (!h.wanted || this.#closed) for (const p of this.#instances(h)) this.#terminate(h, p);
      this.#exited(h, `it didn't start: no running ${h.name} wrote its pid within ${Math.round(wait / 1000)} s (a helper must write its pid to helper.pid beside its socket once it is listening)`);
      return false;
    }
    if (!h.wanted || this.#closed) {
      this.#terminate(h, pid);
      return false;
    }
    h.pid = pid;
    h.restarts.started(Date.now());
    this.#log(`[plugins] ${h.pluginId}: helper ${h.name} started (pid ${pid}), socket ${paths.socket}`);
    const poll = setInterval(() => {
      if (h.pid === undefined || this.#verified(h, h.pid)) return;
      this.#exited(h, `it exited (pid ${h.pid})`);
    }, this.#o.pollMs ?? HELPER_POLL_MS);
    (poll as { unref?: () => void }).unref?.();
    h.poll = poll;
    while (Date.now() < until && !existsSync(paths.socket) && h.pid === pid) await Bun.sleep(50);
    return h.pid === pid && existsSync(paths.socket);
  }

  /** It ended, or never started, without being asked: started again after a delay, or given up on. */
  #exited(h: Helper, why: string): void {
    if (h.poll !== undefined) clearInterval(h.poll);
    h.poll = undefined;
    h.pid = undefined;
    if (!h.wanted || this.#closed || this.#helpers.get(h.pluginId) !== h) return;
    const window = this.#o.crashWindowMs ?? HELPER_CRASH_WINDOW_MS;
    const next = h.restarts.ended(Date.now(), { delaysMs: this.#o.restartDelaysMs ?? HELPER_RESTART_DELAYS_MS, crashLimit: this.#o.crashLimit ?? HELPER_CRASH_LIMIT, crashWindowMs: window });
    if (next.giveUp) {
      this.#log(`[plugins] ${h.pluginId}: helper ${h.name} gave up: it stopped ${next.ends} times in ${Math.round(window / 1000)} s (last: ${why}); it starts again after every process that uses it has stopped and one starts, after its plugin is turned off and on, or after MOSS restarts`);
      return;
    }
    const delay = next.delayMs;
    this.#log(`[plugins] ${h.pluginId}: helper ${h.name} restarting in ${delay} ms: ${why}`);
    const t = setTimeout(() => {
      h.restart = undefined;
      if (!h.wanted || this.#closed || this.#helpers.get(h.pluginId) !== h || this.leasesOf(h.pluginId) === 0) return;
      void this.#begin(h);
    }, delay);
    (t as { unref?: () => void }).unref?.();
    h.restart = t;
  }
}
