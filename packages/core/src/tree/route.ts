// Where a session's own tool call runs (spec §9.1 [D]: `Read`, `Write`, `Edit`, `Glob` and `Grep` run on the computer
// that holds the path; `Bash` on the computer that holds its working folder). The runtime's built-in tools know only
// this computer's disk, and a tree path (`home/<Computer>/…`, `home/memory/…`, `bots/<bot>/…`) is not a path on it, so
// the session's PreToolUse hook asks this router first (lane XC's step 0 design):
//
// * `local`: not a tree path: an absolute path, or a relative one that names no part of the tree. The call is
//   untouched: the hook answers exactly what it answered before.
// * `here`: a tree path this computer holds. The call is rewritten to the real path (`CoreTree.resolve` as the session,
//   so `home/memory/` is the calling bot's own memory and nobody else's), and the runtime's own tool runs on it. The
//   file fence, the sandbox, the write roots and the approval check then judge the real path exactly as they judge any
//   absolute path: the session gains nothing it couldn't get by typing the real path.
// * `other`: a tree path another computer holds. It goes to that computer (lane XC's hand-off).
// * `refused`: a path that names the tree but can't be one (`.` or `..` in it, `home/memory/` for a session with no
//   memory, `home/<a name no computer has>/`): answered with the reason, never run, never left to land in the session's
//   folder under that name (the review of #1a: a misfile must never be silent).
//
// What counts as naming the tree: `home/<name>/…`, any `<name>` (a computer's name in any case, `memory` in any case,
// or else refused), and `bots/<bot>/…` for a bot the tree knows. A relative path is one only where it would resolve
// against the session's own start folder: always for the file tools (their relative paths are the start folder's),
// and for Bash only while its shell is still there (no command of the session's has changed folder yet).
//
// TWO MODES (`ShellMode`). `attached` (the default for a session that starts now) and `by-folder` (the option "Beta 1";
// what a session recorded before attaching existed stays, and what the rest of this header describes). `attached`: a session has ONE current computer, the one it runs on until `attach_environment` moves it
// (`attach`), and Bash and the file tools act there. A tree path on another environment needs an attach first.
// Files move between environments with `transfer_files`.
//
// By folder:
// Bash keeps a tree folder per session, as a shell keeps its folder: after a call whose folder is on another computer
// (`cd home/Studio/x`, alone or followed by `&&`/`;`), later calls with no leading `cd` run there; a `cd` to anything
// else clears it. A plain `mv` or `cp` between tree paths takes the direct path when an end is on another computer, and
// runs here on the real paths when both ends are here. Other paths inside a command are the shell's: the bot's prompt
// gives it the real paths to use there (`bots/prompt.ts`).
import type { FarCommands } from "./far-commands";
import { attachFirst, environmentFieldRefusal } from "./attach-first";
import type { Caller } from "@waifucave/moss-protocol";
import { isContractError } from "../contracts/common";
import { splitTreePath } from "../contracts/tree";
import { MEMORY_FOLDER } from "./holder";
import { incompleteCdMessage, movesFolder, parseLeadingCd, withWorkdir } from "./leading-cd";
import { transferParse, treePathFor, type Transfer } from "./tools";
import type { TreeDirectory } from "./tree";

/** The file tools whose path the router reads, and the field each names it in. */
const PATH_FIELD: Readonly<Record<string, "file_path" | "notebook_path" | "path">> = {
  Read: "file_path", Write: "file_path", Edit: "file_path", NotebookEdit: "notebook_path", Glob: "path", Grep: "path",
};

/** The computers the tree knows, for a refusal that names them (`ComputerRegistry.list`). */
export interface TreeRouteDeps {
  directory: TreeDirectory;
  /** A tree path's computer and its real path there (`CoreTree.resolve`). Throws for a path no computer holds. */
  resolve(path: string, as: Caller): { computer: string; path: string };
  /** The computers' names, for the refusal of a name no computer has. */
  names?(): readonly string[];
  /** An absolute path under one of the engine's live mounts as its tree path (`LiveMounts.treePathOf`): a file tool
   *  given the mount's real path goes to the computer that holds it, never through the kernel from the engine. */
  mountTreePath?(path: string): string | undefined;
  /** A real path on a computer as its tree path (`CoreTree.toTreePath`); null outside that computer's home. Attached, a
   *  path in a call means the attached computer's, and this is how its real path becomes a tree path. */
  toTreePath?(computer: string, realPath: string): string | null;
  /** Any absolute real path on a computer as its `disk/<Computer>/…` tree path (`CoreTree.toDiskPath`): an attached session's
   *  file tools reach the whole disk of the computer they are attached to, as a command there does. */
  toDiskPath?(computer: string, realPath: string): string | null;
  /** Whether a path is one of the places THIS computer's engine named to the session (its scratch folder, memory, saved tool
   *  output, copies, what the person sent, a plugin's skills: `tree/engine-places.ts`). Attached, those open here. */
  here?(path: string): boolean;
  /** The person's phones, in memory: environments with one folder of files (MOSS, `phone-holder.ts`) and, on an iPhone, the built-in
   *  browser. A session attached to one has no shell there (`phoneNoShellLine`). */
  phones?(): readonly PhoneEnvironment[];
  /** The engine keeps background commands and watches on other environments (`far-commands.ts`); without it `Monitor` runs on this one alone. */
  far?(): FarCommands | undefined;
}

/** A paired phone as an environment: its place name (the browser's name for it), its device id, whether its app is open and
 *  connected now, and its OS. */
export interface PhoneEnvironment {
  name: string;
  device: string;
  online: boolean;
  os?: "ios" | "android";
  /** The name the person gave it, when it differs from `name`. */
  alias?: string;
  /** It serves the built-in browser too. */
  browser?: boolean;
}

/** The one line a command answers when it would run on a phone: what a phone has instead, and how to come back. */
export function phoneNoShellLine(phone: string, self: string): string {
  return `A phone has no shell, so nothing ran on ${phone}: Read, Write, Edit, Glob, Grep and transfer_files work in its MOSS folder (home/${phone}/…); for a command, call attach_environment with ${self}.`;
}
/** The one line for a path that isn't in a phone's folder. */
export function phoneFolderLine(phone: string, path: string): string {
  return `${path} isn't in the MOSS folder of ${phone}, the only files there: give a path in it, home/${phone}/… or a relative one.`;
}

/** The one line a tool that follows the attachment (a built-in that acts on its machine's screen: computer use) answers when
 *  the environment the session is attached to can't serve it; nothing runs. */
export function followsAttachLine(environment: string, why: string): string {
  return `This tool acts on the screen of the environment you are attached to, and ${environment} can't run it: ${why}. Nothing ran.`;
}

/** Where an attached session's call of a tool that follows the attachment (`BotMcpTool.followsAttach`) runs: on the environment
 *  it is attached to (by that environment's engine and its own helper, under its own level, cards and holds), or the one line
 *  saying why it can't, from what this engine knows (offline, not installed there), with no round trip. A phone runs no tools:
 *  attached to one, the tool runs at home, where its built-in browser opens the tabs on the phone (`BrowserService.placeOf`) and
 *  its apps are refused (`approvals/app-access.ts` `phoneAccessLine`). `computers`: the computers that run the tool's server. In
 *  memory. */
export function followPlace(o: { self: string; phone?: string; attached: string; computers: readonly string[]; directory?: Pick<TreeDirectory, "get"> }): { at: string } | { line: string } {
  if (o.phone !== undefined) return o.computers.includes(o.self) ? { at: o.self } : { line: followsAttachLine(o.phone, "it is a phone") };
  const c = o.directory?.get(o.attached);
  const name = c?.name ?? o.attached;
  if (name !== o.self && c !== undefined && c.online !== true) return { line: followsAttachLine(name, "it is offline") };
  if (!o.computers.includes(name)) return { line: followsAttachLine(name, "it isn't installed there (it needs a system and a helper that environment doesn't have)") };
  return { at: name };
}

/** Where a plugin's call runs, or the one line instead of it. `ran`: said after its answer, where that isn't the environment in use. */
export type PluginRunsAt = { at: string; ran?: string } | { line: string };

/** Local plugin tools run only on a host that has them. The screen helper also brokers phone tabs. `atHome`: a tool used only from the
 *  session's own environment runs there, whatever the session is attached to. */
export function pluginPlace(o: Parameters<typeof followPlace>[0], screen: boolean, atHome = false): PluginRunsAt {
  if (atHome) { const ran = ranElsewhereLine(o.self, o.attached); return { at: o.self, ...(ran === undefined ? {} : { ran }) }; }
  if (!o.computers.includes(o.attached) && !(screen && o.phone !== undefined)) {
    const host = o.computers.includes(o.self) ? o.self : o.computers[0];
    if (host) return { line: attachFirst(host) };
  }
  if (screen) return followPlace(o);
  if (!o.computers.includes(o.attached)) return { line: `This tool isn't installed on ${o.attached}.` };
  return { at: o.attached };
}

/** The line after the answer of a plugin's call that ran on another environment than the one the session is attached to, so that nobody takes a file
 *  or a place it names for one of the environment in use. Undefined: it ran there. */
export function ranElsewhereLine(at: string, attached: string): string | undefined {
  return at === attached ? undefined : `(This ran on ${at}, where this conversation lives, not on ${attached}, which it is attached to.)`;
}

export type TreeRoute =
  | { kind: "local" }
  | {
    kind: "here"; input: Record<string, unknown>;
    /** Bash only: the call names this computer's paths in full and leaves the session's folder (on another computer)
     *  where it is: a cp or mv with both ends here while the shell is elsewhere. */
    keepsFolder?: true;
  }
  | {
    kind: "other"; computer: string; online: boolean;
    /** Bash only: the session's tree folder the call runs in (its leading `cd` may move it). */
    cwd?: string;
    /** The call's input as it runs there, when the router rewrote a path in it to the tree path it means (attached mode). */
    input?: Record<string, unknown>;
    /** Bash only: the folder came from the call's `workdir`, which never changes the session's remembered folder. */
    transient?: true;
  }
  | { kind: "refused"; reason: string };

type Place = { here: string } | { other: string; online: boolean } | { refused: string };

const LOCAL: TreeRoute = { kind: "local" };

/** How a session's calls pick their computer: `attached` (one current computer, moved by `attach_environment`) or `by-folder`
 *  (the folder a call names decides; the option "Beta 1"). */
export type ShellMode = "attached" | "by-folder";
/** The mode a new session gets when nothing says otherwise. One line: the product's default (a saved session without a
 *  recorded mode is `by-folder` whatever this says: `shellModeOf`). */
export const DEFAULT_SHELL_MODE: ShellMode = "attached";

/** A recorded or stored mode as a mode: the two known values; anything else (a later release's, a hand edit) is
 *  `by-folder`, never an error. */
export function shellModeOf(value: unknown): ShellMode {
  return value === "attached" ? "attached" : "by-folder";
}
/** The mode a session that starts now records, from the stored `computers.mode`: not set is the default, a known value is itself,
 *  anything else (a later release's) is `by-folder` (`shellModeOf`). A session already recorded keeps its own, whatever this says. */
export function newSessionShellMode(stored: string | undefined): ShellMode {
  return stored === undefined ? DEFAULT_SHELL_MODE : shellModeOf(stored);
}
// A leading `cd`, alone or followed by `&&`, `;` or a NEW LINE and the rest, is read by `parseLeadingCd` (leading-cd.ts):
// the one reading the dispatch (`tools.ts` `bashTarget`) uses too. The bot's prompt promises these three forms
// (`otherComputersLine`: "start the command with `cd home/<Computer>/…`: it runs on that computer"); route.test.ts pins them.
const GLOB_CHARS = /[*?[\]{}!]/;

/** A path that is not relative to a folder: `/…`, `~`, `\\…` or a drive. */
function isAbsoluteish(p: string): boolean {
  return p.startsWith("/") || p.startsWith("~") || p.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(p);
}

/** A path in single quotes for a POSIX shell. */
export function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** The most computers a router remembers having been attached to (`TreeRouter.visited`). */
const VISITED_MAX = 32;

/** One session's router: its tree folder for Bash, and how each of its calls runs. */
export class TreeRouter {
  readonly #d: TreeRouteDeps;
  readonly #as: Caller;
  /** Bash's folder on another computer, when a call left it there. */
  #treeCwd: string | undefined;
  /** A cp or mv with both ends here that this router rewrote to real paths while the session's folder is on another
   *  computer (`keepsFolder`): the same command, routed again by a later hook, stays here. */
  #keptHere: string | undefined;
  /** Where the runtime's shell is: its start folder; a folder of this computer's tree that our own rewritten `cd` put
   *  it in (a leading `cd home/<this computer>/y` still names the tree there: no such folder is under it); or
   *  anywhere, after a command of the bot's own that may have moved it. */
  #shellAt: "start" | "tree" | "moved" = "start";
  /** Attached mode: every computer the session has been attached to, its first included, by its device id where known (else its
   *  name as attached), the latest `VISITED_MAX`: kept for compatibility with saved sessions. The host keeps it with the attach record (`visitedRecord`), so a restart starts from it (`o.visited`). */
  readonly #visited = new Map<string, { device?: string; name: string }>();
  readonly #shell: ShellMode;
  /** Attached mode: the computer every call acts on (this computer until `attach` says otherwise), BY ITS DEVICE ID when the
   *  directory knows it: a rename between two calls, a restart or a takeover keeps the session on the same computer. Its name as
   *  last known stands in when the directory knows no device (`#attachedName`). */
  #attachedDevice: string | undefined;
  #attachedName: string;
  /** Attached mode: where a command starts there when `attach` named a folder: its path below that computer's home (`""` for the
   *  home itself), so a rename of the computer keeps it; undefined: its home. */
  #folderRest: string | undefined;
  /** Attached mode: the phone the session is attached to (`attachPhone`), by its device id and its place name as last known.
   *  While set, a command answers `phoneNoShellLine`, the file tools act in its MOSS folder, and the built-in browser opens its tabs there. */
  #phone: { device: string; name: string } | undefined;

  /** `o.shell`: how calls pick their computer (`DEFAULT_SHELL_MODE`). `o.attached`: the computer an attached session starts
   *  on (a child starts on its parent's current computer), by name; `o.attachedDevice`, by device id, wins when the directory
   *  knows it. This computer when both are left out. `o.phone`: a phone it starts attached to instead (recorded by device). */
  constructor(deps: TreeRouteDeps, as: Caller, o: { shell?: ShellMode; attached?: string; attachedDevice?: string; phone?: { device: string; name: string }; visited?: readonly string[] } = {}) {
    this.#d = deps;
    this.#as = as;
    this.#shell = o.shell ?? DEFAULT_SHELL_MODE;
    const byDevice = o.attachedDevice === undefined ? undefined : deps.directory.byDevice?.(o.attachedDevice);
    const named = byDevice ?? deps.directory.get(o.attached ?? deps.directory.self());
    this.#attachedName = named?.name ?? o.attached ?? deps.directory.self();
    this.#attachedDevice = named?.device ?? o.attachedDevice;
    if (this.#shell === "attached") {
      // As recorded: a device id the directory knows is that computer by its name now; else a name.
      for (const r of o.visited ?? []) {
        const byDevice = deps.directory.byDevice?.(r);
        const c = byDevice ?? deps.directory.get(r);
        this.#visit(c?.name ?? r, byDevice !== undefined ? r : c?.device);
      }
      this.#visit(this.#attachedName, this.#attachedDevice);
    }
    if (o.phone !== undefined && this.#shell === "attached") this.#phone = { ...o.phone };
  }

  /** Attached mode: the phone the session is attached to now (its place name followed by device), or undefined. */
  get attachedPhone(): { device: string; name: string } | undefined {
    const p = this.#phone;
    if (p === undefined) return undefined;
    const now = this.#d.phones?.().find((x) => x.device === p.device);
    return { device: p.device, name: now?.name ?? p.name };
  }

  /** The phone a call's own environment names (its place name or the person's name for it, in any case, or a start of its
   *  device id of 8 characters or more), or undefined. */
  #phoneNamed(name: string): { device: string; name: string } | undefined {
    const w = name.trim().toLowerCase();
    if (w === "") return undefined;
    const p = this.#d.phones?.().find((x) => x.name.toLowerCase() === w || x.alias?.toLowerCase() === w || (w.length >= 8 && x.device.toLowerCase().startsWith(w)));
    return p === undefined ? undefined : { device: p.device, name: p.name };
  }

  /** Attached mode: the session acts on a phone from now on (the caller checked it is there and online): its files are the MOSS
   *  folder's, and a command answers `phoneNoShellLine` until it attaches elsewhere. */
  attachPhone(phone: { device: string; name: string }): void {
    this.#phone = { ...phone };
    this.#folderRest = undefined;
    this.#folderKept = undefined;
  }

  /** The attached computer's name now: by its device when the directory knows it (a rename is followed), else as last known.
   *  A phone's place name while attached to one. */
  get #attached(): string {
    const phone = this.attachedPhone;
    if (phone !== undefined) return phone.name;
    if (this.#attachedDevice !== undefined) {
      const c = this.#d.directory.byDevice?.(this.#attachedDevice);
      if (c !== undefined) return c.name;
    }
    return this.#d.directory.get(this.#attachedName)?.name ?? this.#attachedName;
  }

  /** Where a command starts on the attached computer when `attach` named a folder (a tree path), in the computer's name now. */
  get #folder(): string | undefined {
    const rest = this.#folderRest;
    if (rest === undefined) return this.#folderKept;
    return rest === "" ? `home/${this.#attached}` : `home/${this.#attached}/${rest}`;
  }

  /** Attached mode: the device id of the computer the session acts on, when the directory knows it. */
  get attachedDevice(): string | undefined {
    return this.#phone?.device ?? this.#attachedDevice;
  }

  get shell(): ShellMode {
    return this.#shell;
  }

  #visit(name: string, device?: string): void {
    const key = device ?? name;
    this.#visited.delete(key);
    this.#visited.set(key, { ...(device === undefined ? {} : { device }), name });
    while (this.#visited.size > VISITED_MAX) this.#visited.delete(this.#visited.keys().next().value!);
  }

  /** Attached mode: the computers this session has been attached to, by their names now (a renamed one followed by device), its
   *  first included. */
  get visited(): readonly string[] {
    const out = new Set<string>();
    for (const v of this.#visited.values()) {
      const now = v.device === undefined ? this.#d.directory.get(v.name) : this.#d.directory.byDevice?.(v.device);
      out.add(now?.name ?? v.name);
    }
    return [...out];
  }

  /** The same as the host keeps it with the attach record: device ids, a name where none is known. */
  get visitedRecord(): readonly string[] {
    return [...this.#visited.keys()];
  }

  /** Attached mode: the computer the session acts on now. */
  get attachedTo(): string {
    return this.#attached;
  }

  /** Attached mode: where a command starts on the attached computer when it is another one (its home, or the folder
   *  `attach` named); undefined here. Attached to a phone: `home/<phone>`, its MOSS folder; a command sent there is answered by
   *  the router (`phoneNoShellLine`). */
  get attachedFolder(): string | undefined {
    if (this.#phone !== undefined) return `home/${this.#attached}`;
    return this.#attached === this.#d.directory.self() ? undefined : (this.#folder ?? `home/${this.#attached}`);
  }

  /** Attached mode: the session acts on `computer` from now on (the caller checked it is there and online), starting in
   *  `folder`, a tree path on it (its home when left out). */
  attach(computer: string, folder?: string): void {
    this.#phone = undefined;
    const c = this.#d.directory.get(computer);
    const name = c?.name ?? computer;
    this.#attachedName = name;
    this.#attachedDevice = c?.device;
    this.#visit(name, c?.device);
    // The folder below that computer's home, so it follows a rename; a folder spelt another way is kept as given.
    const home = `home/${name}`;
    this.#folderRest = folder === undefined ? undefined : folder === home ? "" : folder.startsWith(`${home}/`) ? folder.slice(home.length + 1) : undefined;
    if (folder !== undefined && this.#folderRest === undefined) this.#folderKept = folder;
    else this.#folderKept = undefined;
  }

  /** A folder `attach` was given that isn't spelt under the computer's current name (an old name of it): kept as given. */
  #folderKept: string | undefined;

  /** A copy with this router's state, to ask a question of `route` without changing what a later call meets. */
  #clone(): TreeRouter {
    const c = new TreeRouter(this.#d, this.#as, { shell: this.#shell });
    c.#attachedName = this.#attachedName;
    c.#attachedDevice = this.#attachedDevice;
    c.#folderRest = this.#folderRest;
    c.#folderKept = this.#folderKept;
    c.#phone = this.#phone;
    c.#treeCwd = this.#treeCwd;
    c.#keptHere = this.#keptHere;
    c.#shellAt = this.#shellAt;
    c.#visited.clear();
    for (const [k, v] of this.#visited) c.#visited.set(k, v);
    return c;
  }

  /** The computer a call runs on, by the same routing `route` does and without touching this router's state (`route` moves
   *  the folder a later call meets): for a lock that is one per computer. A `cp` or `mv` between computers, written as a
   *  command (by-folder) or given to `transfer_files`, is the DESTINATION's computer. A call that is refused (or names no
   *  computer) is the attached computer's, or this one's. */
  computerOf(tool: string, input: unknown, o: { computer?: string } = {}): string {
    const self = this.#d.directory.self();
    const resolved = o.computer === undefined ? undefined : this.#d.directory.get(o.computer)?.name;
    if (tool === "transfer_files") {
      const to = (input as { to?: unknown } | null)?.to;
      if (typeof to === "string") {
        try {
          const path = treePathFor(to, this.#attached === self ? undefined : (this.#folder ?? `home/${this.#attached}`));
          const p = this.#place(path);
          if (p !== null && "here" in p) return self;
          if (p !== null && "other" in p) return p.other;
        } catch { /* not a path of the tree: the attached computer's */ }
      }
      return resolved ?? this.#attached;
    }
    const r = this.#clone().route(tool, input, o);
    if (tool === "Bash" && this.#shell === "by-folder" && input !== null && typeof input === "object") {
      const written = (input as { command?: unknown }).command;
      const command = typeof written === "string" ? withWorkdir(written, (input as { workdir?: unknown }).workdir) : written;
      if (typeof command === "string") {
        const cd = parseLeadingCd(command);
        const rest = cd === null ? command : (cd.rest ?? "");
        const t = rest === "" ? null : transferParse(rest, cd === null ? "\0" : cd.folder);
        if (t !== null && !("refused" in t)) {
          const p = this.#place(t.to);
          if (p !== null && "here" in p) return self;
          if (p !== null && "other" in p) return p.other;
        }
      }
    }
    if (r.kind === "other") return r.computer;
    if (r.kind === "refused") return this.#shell === "attached" ? this.#attached : self;
    return self;
  }

  /** Bash's folder on another computer, if any. */
  get treeCwd(): string | undefined {
    return this.#treeCwd;
  }

  /** The path with `home/<memory in any case>/` spelt `home/memory/`, or undefined when it doesn't name the tree. */
  #treeSpelling(path: string): string | "unknown" | undefined {
    const head = /^(home|bots|disk)\/([^/\\]+)(?=[/\\]|$)/.exec(path);
    if (!head) return undefined;
    const [, area, name] = head;
    // `disk/<Computer>/…` is the attached computer's whole disk: it names the tree only in an attached session, and for a computer
    // the tree knows (an ordinary relative folder named `disk` is never taken for it).
    if (area === "disk") return this.#shell === "attached" && this.#d.directory.get(name!) !== undefined ? path : undefined;
    if (area === "home") {
      if (name!.toLowerCase() === MEMORY_FOLDER) return `home/${MEMORY_FOLDER}${path.slice(head[0].length)}`;
      return this.#d.directory.get(name!) !== undefined || this.#phoneNamed(name!) !== undefined ? path : "unknown";
    }
    // `bots/<name>` only for a bot the tree knows (a project's own `bots/` folder stays the project's). A known bot
    // whose computer hasn't said where its home is yet still names the tree (`#place` refuses it with the reason),
    // never a folder of that name here.
    try {
      this.#d.resolve(`bots/${name}`, this.#as);
      return path;
    } catch (e) {
      return isContractError(e) && e.code === "computer_offline" ? path : undefined;
    }
  }

  /** Where a path is, when it names the tree: this computer (with its real path), another one, or refused. */
  #place(path: string): Place | null {
    const spelt = this.#treeSpelling(path);
    if (spelt === undefined) return null;
    if (spelt === "unknown") {
      const name = path.split("/")[1]!;
      const names = this.#d.names?.() ?? [this.#d.directory.self()];
      return { refused: `${path}: no environment is called ${name} (the environments: ${names.join(", ")}). A folder of your own goes in your scratch folder under another name.` };
    }
    if (splitTreePath(spelt) === null) return { refused: `${path}: a path in the folder tree takes no "." or ".." parts, empty parts or backslashes; name the folder itself` };
    let at: { computer: string; path: string };
    try {
      at = this.#d.resolve(spelt, this.#as);
    } catch (e) {
      if (isContractError(e) && e.code === "computer_offline") {
        const named = (e.detail as { computer?: unknown } | undefined)?.computer;
        const computer = typeof named === "string" ? named : spelt.split("/")[1]!;
        // This computer's own home not known yet is no offline computer: say so.
        if (computer === this.#d.directory.self()) return { refused: `${path}: this environment's home folder isn't known to MOSS yet; try again in a moment` };
        // Its link up but its hello not in yet (it says where its home is there): not offline, and said so.
        if (this.#d.directory.get(computer)?.online === true) return { refused: `${computer} hasn't said where its home is yet; try again in a moment` };
        return { other: computer, online: false };
      }
      return { refused: `${path}: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (at.computer === this.#d.directory.self()) return { here: at.path };
    return { other: at.computer, online: this.#reachable(at.computer) };
  }

  /** The attached computer's route: this computer's own shell and tools (local), or the other computer's, in its home. */
  /** An absolute (or `~`) path as the attached computer's tree path, or why it can't be: a file tool or a workdir reaches only a
   *  computer's home folder (`home/<Computer>/…`); the rest of its disk is for a shell command there. */
  #attachedReal(path: string, at: string, what: "file" | "workdir" = "file"): { tree: string } | { refused: string } {
    const c = this.#d.directory.get(at);
    let real = path;
    if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
      if (c?.home === undefined) return { refused: `${at} hasn't said where its home folder is yet; try again in a moment` };
      real = path === "~" ? c.home : `${c.home.replace(/[\\/]+$/, "")}${c.os === "windows" ? "\\" : "/"}${path.slice(2)}`;
    }
    const t = this.#d.toTreePath?.(at, real);
    if (typeof t === "string") return { tree: t };
    // A file tool's path outside the home folder is the attached computer's own disk, served as a command there reads it
    // (`disk/<Computer>/…`; the holder judges it by its own fence, rules and level). A workdir stays a folder under home.
    if (what === "file") {
      const d = this.#d.toDiskPath?.(at, real);
      if (typeof d === "string") return { tree: d };
      if (c?.os === "windows" && /^[\\/]{2}[^?.\\/]/.test(real)) {
        return { refused: `File tools attached to ${at} need a drive letter for a network folder. Map it in File Explorer on ${at} and sign in there if asked.` };
      }
      return { refused: `${path} isn't a path ${at} can serve (an absolute path with no \`.\` or \`..\` parts, on a drive on Windows)` };
    }
    return { refused: `${path} is outside ${at}'s home; a workdir is a folder under home/${at}/… (a command in your shell, which runs on ${at}, reaches the rest of its disk)` };
  }

  /** Whether a call to `name` is sent there. A phone's always is: another of the person's computers may have the link to it, and one
   *  nobody reaches says so in its own line at once (`phoneAwayLine`). */
  #reachable(name: string): boolean {
    const c = this.#d.directory.get(name);
    return c === undefined ? this.#phoneNamed(name) !== undefined : c.online === true;
  }

  /** A file tool's call on a phone: a tree path names its own environment, the places this computer's engine named to the session open
   *  here, a relative path is the phone's folder's, and any other path is none of the phone's. */
  #phoneRoute(tool: string, i: Record<string, unknown>, phone: string): TreeRoute {
    if (tool === "Bash") return { kind: "refused", reason: phoneNoShellLine(phone, this.#d.directory.self()) };
    const field = PATH_FIELD[tool]!, path = i[field], home = `home/${phone}`;
    const key = tool === "Glob" ? "pattern" : tool === "Grep" ? "glob" : undefined;
    for (const given of [path, key === undefined ? undefined : i[key]]) {
      if (typeof given !== "string" || !isAbsoluteish(given)) continue;
      if (given === path && !given.startsWith("~") && this.#d.here?.(given) === true) return LOCAL;
      return { kind: "refused", reason: phoneFolderLine(phone, given) };
    }
    if (typeof path === "string") {
      const named = this.#fileRoute(i, field, path);
      if (named.kind !== "local") return named;
    } else if (key !== undefined && typeof i[key] === "string") {
      const split = splitPattern(i[key] as string);
      const named = split === undefined ? LOCAL : this.#fileRoute({ ...i, [key]: split.rest }, "path", split.root);
      if (split !== undefined && named.kind !== "local") return split.rest.split("/").includes("..") ? { kind: "refused", reason: `${i[key] as string}: a search pattern in the folder tree takes no ".." parts` } : named;
    }
    return this.#otherOn(phone, home);
  }

  #otherOn(at: string, cwd: string, input?: Record<string, unknown>): TreeRoute {
    return { kind: "other", computer: at, online: this.#reachable(at), cwd, ...(input === undefined ? {} : { input }) };
  }

  #onAttached(at: string, workdir?: unknown): TreeRoute {
    if (at === this.#d.directory.self()) return LOCAL;
    const base = this.#folder ?? `home/${at}`;
    let cwd = base;
    // A Bash call's `workdir` is a folder on THE CALL'S computer and never picks one: a tree path names that computer's
    // folder (another computer's is refused), an absolute or `~` path is that computer's own, a relative one is the
    // starting folder's.
    if (typeof workdir === "string" && workdir !== "") {
      if (splitTreePath(workdir) !== null) {
        const p = this.#place(workdir);
        if (p === null || "refused" in p) return { kind: "refused", reason: `cd to '${workdir}' was refused: ${p === null ? "it isn't in the folder tree" : p.refused}` };
        const on = "other" in p ? p.other : this.#d.directory.self();
        if (on !== at) return { kind: "refused", reason: `cd to '${workdir}' was refused: it is on ${on}, and this call runs on ${at}; a workdir is a folder of the environment the call runs on and never moves it (attach to ${on} with attach_environment to work there, or use transfer_files)` };
        cwd = workdir.replace(/\/+$/, "");
      } else if (isAbsoluteish(workdir)) {
        const m = this.#attachedReal(workdir, at, "workdir");
        if ("refused" in m) return { kind: "refused", reason: `cd to '${workdir}' was refused: ${m.refused}` };
        cwd = m.tree.replace(/\/+$/, "");
      } else {
        try { cwd = treePathFor(workdir, base); } catch (e) { return { kind: "refused", reason: `cd to '${workdir}' was refused: ${e instanceof Error ? e.message : String(e)}` }; }
      }
    }
    return this.#otherOn(at, cwd);
  }

  /** Attached mode: a path in a call means the attached computer's (`/…`, `~`, `C:\…` and a relative one alike), except a
   *  tree path (it must name this attachment) and the places this computer's engine
   *  named to the session (`here`), which open here. A search with no path is the attached computer's; Bash is the attached
   *  computer's whatever its text starts with. */
  #attachedRoute(tool: string, i: Record<string, unknown>, at: string): TreeRoute {
    if (tool === "Bash") return typeof i.command === "string" ? this.#onAttached(at, i.workdir) : LOCAL;
    const field = PATH_FIELD[tool];
    if (field === undefined) return LOCAL;
    const away = at !== this.#d.directory.self();
    const base = this.#folder ?? `home/${at}`;
    const path = i[field];
    if (typeof path === "string") {
      const named = this.#fileRoute(i, field, this.#d.mountTreePath?.(path) ?? path);
      if (named.kind !== "local") return named;
      if (!away) return LOCAL;
      if (!isAbsoluteish(path)) return this.#onAttached(at);
      if (!path.startsWith("~") && this.#d.here?.(path) === true) return LOCAL;
      const m = this.#attachedReal(path, at);
      if ("refused" in m) return { kind: "refused", reason: m.refused };
      return this.#otherOn(at, base, { ...i, [field]: m.tree });
    }
    const key = tool === "Glob" ? "pattern" : tool === "Grep" ? "glob" : undefined;
    if (key !== undefined && typeof i[key] === "string") {
      const pattern = i[key] as string;
      const split = splitPattern(pattern);
      if (split !== undefined) {
        const route = this.#fileRoute({ ...i, [key]: split.rest }, "path", split.root);
        if (route.kind !== "local") return split.rest.split("/").includes("..") ? { kind: "refused", reason: `${pattern}: a search pattern in the folder tree takes no ".." parts` } : route;
      } else if (away && isAbsoluteish(pattern)) {
        // An absolute pattern: its fixed folder is the attached computer's (or one of this computer's engine places).
        const parts = pattern.split("/");
        let n = 0;
        while (n < parts.length - 1 && !GLOB_CHARS.test(parts[n]!)) n++;
        const root = parts.slice(0, n).join("/") || "/";
        const rest = parts.slice(n).join("/");
        if (!pattern.startsWith("~") && this.#d.here?.(root) === true) return LOCAL;
        const m = this.#attachedReal(root, at);
        if ("refused" in m) return { kind: "refused", reason: m.refused };
        return this.#otherOn(at, base, { ...i, path: m.tree, [key]: rest === "" ? "*" : rest });
      }
    }
    return tool === "Glob" || tool === "Grep" ? this.#onAttached(at) : LOCAL;
  }

  /** Where a call runs. A file tool's path is read without the blanks around it, as the runtime's own tools read it, and goes on so. */
  route(tool: string, input: unknown, o: { computer?: string } = {}): TreeRoute {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return LOCAL;
    const i = input as Record<string, unknown>, field = PATH_FIELD[tool], path = field === undefined ? undefined : i[field];
    if (typeof path !== "string" || path === path.trim()) return this.#route(tool, i, o);
    const trimmed = { ...i, [field!]: path.trim() }, r = this.#route(tool, trimmed, o);
    return r.kind === "other" && r.input === undefined ? { ...r, input: trimmed } : r;
  }

  /** A legacy target can confirm the attachment but never change it. */
  #route(tool: string, i: Record<string, unknown>, o: { computer?: string }): TreeRoute {
    const named = environmentFieldRefusal(tool, i, (given) => {
      if (this.#shell !== "attached") return "A command picks where it runs with `cd home/<Environment>/…`, a file tool with a path that starts so.";
      const name = this.#d.directory.get(given)?.name ?? this.#phoneNamed(given)?.name ?? given;
      return name === this.#attached ? `You are attached to ${name} already.` : `Call attach_environment with ${name} first.`;
    });
    if (named !== undefined) return { kind: "refused", reason: named };
    if (this.#shell === "attached") {
      const current = this.#attached;
      if (o.computer !== undefined) {
        const name = this.#d.directory.get(o.computer)?.name ?? this.#phoneNamed(o.computer)?.name;
        if (name === undefined) return { kind: "refused", reason: `no environment is called ${o.computer} (the environments: ${(this.#d.names?.() ?? [this.#d.directory.self()]).join(", ")})` };
        if (name !== current) return { kind: "refused", reason: attachFirst(name) };
      }
      if ((tool === "AppScreenshot" || tool === "PluginInstall" || tool === "PluginStatus") && current !== this.#d.directory.self()) {
        return { kind: "refused", reason: attachFirst(this.#d.directory.self()) };
      }
      // A script's patch is made where the session is attached (`door.ts`), and where that is here by the runtime's own tool.
      if (tool === "apply_patch") return this.#phone ? { kind: "refused", reason: `Nothing was patched: ${current} is a phone, which takes its files one by one. Use edit_file and write_file there.` } : this.#onAttached(current);
      // Runtime-only shells have no remote executor. A running task keeps its own handle.
      if ((tool === "PowerShell" || (tool === "Monitor" && this.#d.far?.() === undefined)) && current !== this.#d.directory.self()) {
        return { kind: "refused", reason: attachFirst(this.#d.directory.self()) };
      }
      if ((tool === "Bash" || tool === "PowerShell" || tool === "Monitor") && typeof i.command === "string") {
        const cd = parseLeadingCd(i.command);
        const transfer = transferParse(cd ? cd.rest ?? "" : i.command, "\0");
        const paths = [i.workdir, cd?.folder];
        if (transfer && !("refused" in transfer)) paths.push(...transfer.sources.map(s => s.path), transfer.to);
        for (const path of paths) {
          if (typeof path !== "string") continue;
          const line = this.#otherPath(path);
          if (line) return { kind: "refused", reason: line };
        }
      }
      if (this.#phone && (tool === "Bash" || PATH_FIELD[tool] !== undefined)) return this.#phoneRoute(tool, i, current);
      return this.#attachedRoute(tool === "Monitor" && current !== this.#d.directory.self() ? "Bash" : tool, i, current);
    }
    if (o.computer !== undefined) return { kind: "refused", reason: "a call's own environment_id is for a session attached to an environment; here a command picks where it runs with `cd home/<Environment>/…`" };
    if (tool === "Bash") {
      const r = this.#bash(i);
      if (r.kind !== "other" || typeof i.command !== "string" || this.#d.directory.get(r.computer) !== undefined) return r;
      // A phone: `cp` and `mv` between home/ paths carry files there, and nothing else runs.
      const cd = parseLeadingCd(i.command);
      const t = transferParse(cd === null ? i.command : (cd.rest ?? ""), cd === null ? "\0" : cd.folder);
      return t === null ? { kind: "refused", reason: phoneNoShellLine(r.computer, this.#d.directory.self()) } : r;
    }
    const field = PATH_FIELD[tool];
    if (field === undefined) return LOCAL;
    const path = i[field];
    if (typeof path === "string") return this.#fileRoute(i, field, this.#d.mountTreePath?.(path) ?? path);
    // Glob and Grep with no path search the start folder; a pattern (Glob) or a `glob` (Grep) that begins with a
    // tree path names its folder: split it there, never search the start folder under that name.
    const key = tool === "Glob" ? "pattern" : tool === "Grep" ? "glob" : undefined;
    if (key === undefined || typeof i[key] !== "string") return LOCAL;
    const split = splitPattern(i[key] as string);
    if (split === undefined) return LOCAL;
    const route = this.#fileRoute({ ...i, [key]: split.rest }, "path", split.root);
    // The kept part searches below the tree folder: a `..` in it would climb out.
    if (route.kind !== "local" && split.rest.split("/").includes("..")) {
      return { kind: "refused", reason: `${i[key] as string}: a search pattern in the folder tree takes no ".." parts` };
    }
    return route.kind === "local" ? LOCAL : route;
  }

  #otherPath(path: string): string | undefined {
    const name = /^(?:home|disk)\/([^/]+)(?:\/|$)/.exec(path)?.[1];
    if (!name || name.toLowerCase() === MEMORY_FOLDER) return;
    const at = this.#d.directory.get(name)?.name ?? this.#phoneNamed(name)?.name;
    if (at && at !== this.#attached) return attachFirst(at);
  }

  #fileRoute(i: Record<string, unknown>, field: string, path: string): TreeRoute {
    const line = this.#shell === "attached" ? this.#otherPath(path) : undefined;
    const p = this.#place(path);
    // get_file may name a copy in scratch or received files by its home/<host>/… spelling.
    if (line && !(p && "here" in p && this.#d.here?.(p.here))) return { kind: "refused", reason: line };
    if (p === null) return LOCAL;
    if ("refused" in p) return { kind: "refused", reason: p.refused };
    if (this.#shell === "attached" && !/^home\/memory(?:\/|$)/i.test(path)) {
      const at = "here" in p ? this.#d.directory.self() : p.other;
      if (at !== this.#attached && !("here" in p && this.#d.here?.(p.here))) return { kind: "refused", reason: attachFirst(at) };
    }
    if ("here" in p) return { kind: "here", input: { ...i, [field]: p.here } };
    return { kind: "other", computer: p.other, online: p.online };
  }

  /** A relative path in a command names the tree only while the shell is in the session's start folder; a leading
   *  `cd` also while our own `cd` put the shell in a tree folder. */
  #bashPlace(path: string, leadingCd = false): Place | null {
    return this.#shellAt === "start" || (leadingCd && this.#shellAt === "tree") ? this.#place(path) : null;
  }

  #bash(input: Record<string, unknown>): TreeRoute {
    if (typeof input.command !== "string") return LOCAL;
    // A `workdir` that is a tree path routes exactly like a leading `cd` (`withWorkdir`); the input the runtime's own shell
    // gets then has no `workdir`.
    const command = withWorkdir(input.command, input.workdir);
    if (command !== input.command) {
      // A routed `workdir` never changes the session's remembered folder: the call is routed on a copy of this router.
      const i = (({ workdir: _w, ...rest }) => rest)(input);
      const r = this.#clone().#bashCore(i, command);
      const wd = String(input.workdir);
      if (r.kind === "refused") return { kind: "refused", reason: `cd to '${wd}' was refused: ${r.reason}` };
      if (r.kind === "other") return { ...r, transient: true };
      if (r.kind === "here") return { ...r, keepsFolder: true };
      return r;
    }
    return this.#bashCore(input, command);
  }

  #bashCore(i: Record<string, unknown>, command: string): TreeRoute {
    const m = parseLeadingCd(command);
    if (m) {
      const folder = m.folder;
      // Into another computer's folder, a `cd` goes there wherever the shell is (the spec's `cd home/Studio/x && …`;
      // nothing of this computer's is touched). Into this computer's tree, only from the start folder.
      const anywhere = this.#place(folder);
      // `cd <folder> &&` with nothing after it is a syntax error in a shell, never a folder choice: refused before anything
      // runs or any folder is remembered.
      if (m.incomplete && (anywhere !== null || this.#treeCwd !== undefined)) return { kind: "refused", reason: incompleteCdMessage(command) };
      // Into this computer's tree (a tree path naming this computer): always the session's own shell on the real path,
      // under the runtime's sandbox, wherever the shell has been. Its folder is here now, so no later call inherits a
      // folder on another computer (lane XC's C: never the tree's own executor for this computer's folders).
      if (anywhere !== null && "here" in anywhere) {
        this.#treeCwd = undefined;
        const rest = m.rest;
        // `cd <a folder here> && cp|mv …` with an end on another computer: the transfer goes from that folder (its
        // relative paths are the folder's), by the direct path, judged on this computer as the bot's own Read (and for
        // a move its Write) of what leaves and its Write of what lands (tools.ts `#transfer`).
        const away = rest ? this.#transferAway(rest, folder) : null;
        if (away !== null && "refused" in away) return { kind: "refused", reason: away.refused };
        if (away !== null) return { kind: "other", computer: away.other, online: away.online, cwd: folder };
        return { kind: "here", input: { ...i, command: `cd ${shellQuote(anywhere.here)}${rest ? ` ${m.separator} ${rest}` : ""}` } };
      }
      const p = anywhere !== null && "other" in anywhere ? anywhere : this.#bashPlace(folder, true);
      if (p === null) {
        // A `cd` to a folder that isn't in the tree: this computer's own, as before. A relative one while the folder
        // is on another computer is relative to that folder, as in a shell.
        if (this.#treeCwd !== undefined && !folder.startsWith("/") && !folder.startsWith("~") && !/^[A-Za-z]:[\\/]/.test(folder)) {
          return this.#elsewhere(this.#treeCwd);
        }
        return LOCAL;
      }
      if ("refused" in p) return { kind: "refused", reason: p.refused };
      if ("here" in p) {
        const rest = m.rest;
        // `cd <a folder here> && cp|mv …` with an end on another computer: the transfer goes from that folder (its
        // relative paths are the folder's), by the direct path.
        const away = rest ? this.#transferAway(rest, folder) : null;
        if (away !== null && "refused" in away) return { kind: "refused", reason: away.refused };
        if (away !== null) return { kind: "other", computer: away.other, online: away.online, cwd: folder };
        return { kind: "here", input: { ...i, command: `cd ${shellQuote(p.here)}${rest ? ` ${m.separator} ${rest}` : ""}` } };
      }
      return { kind: "other", computer: p.other, online: p.online, ...(this.#treeCwd === undefined ? {} : { cwd: this.#treeCwd }) };
    }
    // A cp or mv with both ends written as this computer's tree paths while the shell is on another computer: the session's
    // own shell runs it on the real paths, under its sandbox and level (lane XC's C), decided before the folder there
    // takes the command; that folder stays the session's.
    if (this.#treeCwd !== undefined) {
      // The command this router itself rewrote to real paths a moment ago, routed again by a later hook: still here.
      if (command === this.#keptHere) return LOCAL;
      const both = transferParse(command, "\0");
      if (both !== null && !("refused" in both)) {
        const where = (x: { path: string; glob: boolean }) => this.#place(x.glob ? x.path.slice(0, x.path.lastIndexOf("/")) : x.path);
        const ends = [...both.sources.map(where), this.#place(both.to)];
        if (ends.every((e) => e !== null && "here" in e)) {
          const rewritten = hereCommand(both, ends as { here: string }[]);
          if ("refused" in rewritten) return { kind: "refused", reason: rewritten.refused };
          this.#keptHere = rewritten.command;
          return { kind: "here", input: { ...i, command: rewritten.command }, keepsFolder: true };
        }
      }
      return this.#elsewhere(this.#treeCwd);
    }
    // A plain `mv` or `cp` between tree paths: against a folder that is never in the tree, so only ends written as
    // tree paths count.
    const t = transferParse(command, "\0");
    if (t !== null && "refused" in t) return { kind: "refused", reason: t.refused };
    if (t !== null) {
      // A pattern's place is its folder's.
      const where = (x: { path: string; glob: boolean }) => this.#bashPlace(x.glob ? x.path.slice(0, x.path.lastIndexOf("/")) : x.path);
      const ends = [...t.sources.map(where), this.#bashPlace(t.to)];
      for (const e of ends) if (e !== null && "refused" in e) return { kind: "refused", reason: e.refused };
      const away = ends.find((e): e is { other: string; online: boolean } => e !== null && "other" in e);
      if (away) return { kind: "other", computer: away.other, online: away.online, cwd: `home/${this.#d.directory.self()}` };
      // Every end here: the same command on their real paths (a pattern's folder quoted, the pattern itself left to the
      // shell when it is plain: letters, digits, `.`, `_`, `-` and the pattern's own characters).
      if (ends.every((e) => e !== null && "here" in e)) {
        const rewritten = hereCommand(t, ends as { here: string }[]);
        if ("refused" in rewritten) return { kind: "refused", reason: rewritten.refused };
        return { kind: "here", input: { ...i, command: rewritten.command } };
      }
    }
    return LOCAL;
  }

  /** A `cp` or `mv` (`rest`, its relative paths `folder`'s) with an end on another computer: that computer; its
   *  refusal; or null (not a transfer, or every end here). */
  #transferAway(rest: string, folder: string): { other: string; online: boolean } | { refused: string } | null {
    const t = transferParse(rest, folder);
    if (t === null) return null;
    if ("refused" in t) return t;
    const ends = [...t.sources.map((x) => (x.glob ? x.path.slice(0, x.path.lastIndexOf("/")) : x.path)), t.to].map((x) => this.#place(x));
    return ends.find((e): e is { other: string; online: boolean } => e !== null && "other" in e) ?? null;
  }

  /** A call run in the session's folder on another computer. */
  #elsewhere(cwd: string): TreeRoute {
    const p = this.#place(cwd);
    if (p === null || "refused" in p) return { kind: "refused", reason: p !== null && "refused" in p ? p.refused : `${cwd} isn't in the folder tree` };
    if ("here" in p) return { kind: "refused", reason: `${cwd} is in this environment now; cd into it again` };
    return { kind: "other", computer: p.other, online: p.online, cwd };
  }

  /** A Bash call has run: its folder afterwards. `other`: where the holder left it (a tree path); anything else, the
   *  call ran here, where its shell's folder may have moved. */
  settled(route: TreeRoute, cwd?: string, command?: string): void {
    // Attached: the attached computer is the session's one folder state; no call changes it (only `attach`).
    if (this.#shell === "attached") return;
    // A routed `workdir` moves nothing.
    if (route.kind === "other" && route.transient === true) return;
    if (route.kind === "other" && cwd !== undefined) {
      this.#keptHere = undefined;
      const p = this.#place(cwd);
      this.#treeCwd = p !== null && "other" in p ? cwd : undefined;
      return;
    }
    if (route.kind !== "here" && route.kind !== "local") return;
    if (route.kind === "here" && route.keepsFolder === true) return;
    this.#treeCwd = undefined;
    this.#keptHere = undefined;
    // The command as it ran here. Our own leading `cd` to a tree folder, with nothing after it that moves the shell,
    // leaves it in a known tree folder; any other `cd`, `pushd` or `popd` leaves it anywhere.
    if (route.kind === "here" && typeof command === "string") {
      const m = parseLeadingCd(command);
      const rest = m?.rest ?? "";
      if (m && !movesFolder(rest)) {
        if (this.#shellAt !== "moved") this.#shellAt = "tree";
        return;
      }
    }
    const ran = route.kind === "here" ? route.input.command : command;
    if (typeof ran === "string" && movesFolder(ran)) this.#shellAt = "moved";
  }
}

/** A search pattern's leading literal folders, when they name the tree: `home/memory/**\/*.md` is `home/memory` and
 *  `**\/*.md`. Undefined when the pattern doesn't begin with `home/`, `bots/` or `disk/`, or has no literal folder part. */
function splitPattern(pattern: string): { root: string; rest: string } | undefined {
  if (!/^(home|bots|disk)\//.test(pattern)) return undefined;
  const parts = pattern.split("/");
  let n = 0;
  while (n < parts.length - 1 && !GLOB_CHARS.test(parts[n]!)) n++;
  if (n < 2) return undefined;
  const rest = parts.slice(n).join("/");
  return { root: parts.slice(0, n).join("/"), rest: rest === "" ? "*" : rest };
}

/** When a command that ran on `here` failed, and its text names a path on another computer the tree knows
 *  (`home/<Name>/…`, quoted or not): one line saying where that path is and the two ways to use it. Undefined when no
 *  such path is named (an unknown name, or `here` itself). The command text only: a bot may print such a string, or
 *  have a real folder of that name, so this never refuses, and is said only after a failure. */
export function elsewhereHint(command: string, here: string, names: readonly string[], shell: ShellMode = "by-folder"): string | undefined {
  // A cp or mv between computers is the direct path, not a command run on one of them: its own errors say it all.
  const cd = parseLeadingCd(command);
  const rest = cd ? (cd.rest ?? "") : command;
  if (rest !== "" && transferParse(rest, cd ? cd.folder : "\0") !== null) return undefined;
  const token = /(?:^|[\s'"=:(<>|;&`])(home\/([^/\s'"`;&|<>()]+)(?:\/[^\s'"`;&|<>()]*)?)/g;
  for (let m = token.exec(command); m !== null; m = token.exec(command)) {
    const name = names.find((n) => n.toLowerCase() === m![2]!.toLowerCase());
    if (name === undefined || name.toLowerCase() === here.toLowerCase()) continue;
    const path = m[1]!.replace(/\/+$/, "");
    const parts = path.split("/");
    const folder = parts.length > 3 ? parts.slice(0, -1).join("/") : path;
    if (shell === "attached") return `${path} is on ${name}; this command ran on ${here}, the environment you are attached to. Attach to ${name} (attach_environment) to run it there, or use transfer_files.`;
    return `${path} is on ${name}; this command ran on ${here}. Run it there (\`cd ${folder} && <command>\`) or copy the files here first (\`cp ${path} <a folder here>\`).`;
  }
  return undefined;
}

/** Whether a Bash result of the runtime's (this computer's shell) says the command ended non-zero or timed out, from
 *  the runtime's own status trailer. Another computer's result: `treeBashFailed`. */
export function bashFailed(text: string): boolean {
  // The runtime's own status line, which it writes after all of the command's output (only notes about the sandbox,
  // its denials among them, come after it): the last such line decides, so one the command printed itself before it
  // never does.
  const lines = text.split("\n");
  for (let k = lines.length - 1; k >= 0; k--) {
    const l = lines[k]!.trim();
    if (/^\[exit \d+\]$/.test(l)) return l !== "[exit 0]";
    if (/^\[timed out after/.test(l) || /^\[stopped after .+, its time limit\]$/.test(l)) return true;
  }
  return false;
}

/** Whether a command another computer ran failed, from its result's own status (`code`, `timedOut`, `aborted`), never
 *  from its output's text (the review's nit); a result without a status (an error) failed. */
export function treeBashFailed(output: unknown): boolean {
  if (output === null || typeof output !== "object") return true;
  const o = output as { code?: unknown; timedOut?: unknown; aborted?: unknown };
  if (typeof o.code !== "number") return true;
  return o.code !== 0 || o.timedOut === true || o.aborted === true;
}

/** A cp or mv whose every end is here, on their real paths (`reals`: each source's place, a pattern's its folder's, then
 *  the destination's): a pattern's folder quoted, the pattern itself left to the shell when it is plain (letters,
 *  digits, `.`, `_`, `-` and the pattern's own characters). */
function hereCommand(t: Transfer, reals: readonly { here: string }[]): { command: string } | { refused: string } {
  const words: string[] = [];
  for (const [k, x] of t.sources.entries()) {
    if (!x.glob) { words.push(shellQuote(reals[k]!.here)); continue; }
    const pattern = x.path.slice(x.path.lastIndexOf("/") + 1);
    if (!/^[A-Za-z0-9._*?[\]-]+$/.test(pattern)) return { refused: `${x.path}: a pattern here takes letters, digits, ".", "_", "-", "*", "?" and [...] only` };
    words.push(`${shellQuote(reals[k]!.here)}/${pattern}`);
  }
  return { command: `${t.move ? "mv" : "cp"}${t.flags === "" ? "" : ` -${t.flags}`} ${words.join(" ")} ${shellQuote(reals.at(-1)!.here)}` };
}
