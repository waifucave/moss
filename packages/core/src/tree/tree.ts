import { actorField, targetLevel } from "./session-level";
// The folder tree, as one computer's core sees it (spec §9.1, the contract in `contracts/tree.ts`; the owner's items
// 88 and 89). `home/<Computer>/` for each connected computer and `bots/<bot>/` for each bot, every call run by the
// computer that holds the files: this computer's own part through its `LocalHolder`, every other computer's over the
// link through a `RemoteHolder`. Nothing is mounted and nothing is synced.
//
// * A computer that is off answers `computer_offline` at once, before anything is sent.
// * A call for another computer carries the calling computer's level for it, the stricter of the computers it touches
//   (§9.1 "Approvals follow the files"), and the holder judges it at the stricter of that and its own (review N2).
// * `home/memory/` is the calling bot's memory (the owner's ruling for J-M3): its own sessions alone see it, on this
//   computer's holder, which keeps a copy on every computer that runs the core (lane H syncs them). It is never a
//   computer's, and never another computer's call. Files leave it for another computer by Read and Write.
// * A move between two computers, and any copy, takes the direct path (`transfer.ts`; edit J8, review S1): the
//   destination's holder takes the files straight from the source's, each judging the whole operation once, and for a
//   move the source lets go of what it sent only once the files are in place.
import type { Caller, FileStat, Level, Os, TreePatchChange, TreeWas } from "@waifucave/moss-protocol";
import { DEFAULT_LEVEL, pluginIdFromSegment, pluginIdToSegment } from "@waifucave/moss-protocol";
import { strictestLevel } from "../contracts/approval-broker";
import { ContractError, type Unsubscribe } from "../contracts/common";
import { checkNoFollow, splitTreePath, type Tree, type TreeCallOptions, type TreeData, type TreeLocation } from "../contracts/tree";
import { MOSS_HOME_NAME, MEMORY_FOLDER, memoryBotOf, type Holder, type HolderCall } from "./holder";
import type { TransferResult } from "./transfer";
import { foldName } from "./names";
import type { TreeWatchEvent } from "./watch";

/** Local receipt for a completed direct transfer. Never sent to a holder. */
type TransferOptions = TreeCallOptions & { transferred?: (bytes: number) => void };

/** One computer, as the tree needs it. */
export interface TreeComputer {
  name: string;
  aliases: readonly string[];
  online: boolean;
  level: Level;
  /** Omitted by older environments. */
  botLevel?: Level;
  /** Its home folder's real path and its OS; unknown until its first hello over the link. */
  home?: string;
  os?: Os;
  /** Where the bots it runs keep their folders (`<MOSS home>/bots`). */
  botsRoot?: string;
  /** Its paired device's id (`deviceIdFor`): what stays the same across a rename. Absent in a directory that knows none. */
  device?: string;
  /** What kind of environment it is for agents, as it said in its hello (`computers/environment-kind.ts`); absent: unknown. */
  kind?: "desktop" | "headless";
}

export interface TreeDirectory {
  /** This computer's name. */
  self(): string;
  /** By name or an old name. */
  get(nameOrAlias: string): TreeComputer | undefined;
  /** By its device id (`TreeComputer.device`), whatever it is called now. */
  byDevice?(device: string): TreeComputer | undefined;
}

/** A phone of the person's that serves its MOSS folder, as the tree needs it: `home/<name>/…` is that folder. It is no computer:
 *  it has no home, no bots, no shell and no level of its own. */
export interface TreePhone { name: string; device: string; online: boolean; alias?: string }

export interface CoreTreeOptions {
  directory: TreeDirectory;
  /** The phone `name` names, or undefined. A computer's name always wins. */
  phone?(name: string): TreePhone | undefined;
  /** The holder for a computer: this one's `LocalHolder`, another's `RemoteHolder`. */
  holder(computer: string): Holder;
  /** Which computer runs `bot` (its `bots/<bot>/` lives there). */
  botComputer(bot: string): string | undefined;
  /** The direct path between holders (`transfer.ts`), for a move between computers or any copy, with the one signed
   *  answer for the whole operation that both holders check (ruling R15). */
  transfer?: (o: { from: string; to: string; move: boolean; source: string; destination: string; call: HolderCall }) => Promise<TransferResult>;
}

/** A computer's MOSS home: where its bots' folders are, less `bots`, or `<home>/.moss` until it says. */
function mossHomeOf(c: TreeComputer): string | undefined {
  if (c.botsRoot !== undefined) return c.botsRoot.replace(/[\\/]+bots[\\/]*$/, "");
  return c.home === undefined ? undefined : joinReal(c.os, c.home, MOSS_HOME_NAME);
}

/** A real path inside `home`, joined the way that computer's OS writes paths. */
function joinReal(os: Os | undefined, root: string, rest: string): string {
  if (rest === "") return root;
  if (os === "windows") return `${root.replace(/[\\/]+$/, "")}\\${rest.split("/").join("\\")}`;
  return `${root.replace(/\/+$/, "")}/${rest}`;
}

/** The real path `disk/<Computer>/<rest>` means on a computer of `os`: `/<rest>` there, or `<drive>:\\<rest>` on Windows (the
 *  first part is the drive letter); undefined for one that can't be (a Windows rest with no drive letter). */
export function diskReal(os: Os | undefined, rest: string): string | undefined {
  const parts = rest === "" ? [] : rest.split("/");
  if (os === "windows") {
    const [drive, ...below] = parts;
    if (drive === undefined || !/^[A-Za-z]$/.test(drive)) return undefined;
    return `${drive.toUpperCase()}:\\${below.join("\\")}`;
  }
  return `/${parts.join("/")}`;
}

/** An absolute real path on a computer as its `disk/<Computer>/…` tree path: `/etc/hosts` is `disk/Beta/etc/hosts`; Windows'
 *  `C:\Users\x` is `disk/Beta/C/Users/x`. Null for a path that isn't absolute, a UNC path, or one with a `.`, `..` or empty part. */
export function toDiskTreePath(name: string, os: Os | undefined, realPath: string): string | null {
  let parts: string[];
  if (os === "windows") {
    const m = /^([A-Za-z]):[\\/](.*)$/.exec(realPath);
    if (m === null) return null;
    parts = [m[1]!.toUpperCase(), ...(m[2] === "" ? [] : m[2]!.replace(/[\\/]+$/, "").split(/[\\/]/))];
  } else {
    if (!realPath.startsWith("/")) return null;
    parts = realPath.replace(/\/+$/, "").split("/").slice(1);
  }
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return parts.length === 0 ? `disk/${name}` : `disk/${name}/${parts.join("/")}`;
}

export class CoreTree implements Tree {
  readonly #o: CoreTreeOptions;

  constructor(opts: CoreTreeOptions) {
    this.#o = opts;
  }

  /** `as`: who asks, for `home/memory/` (the calling bot's memory, here). */
  resolve(path: string, as?: Caller): TreeLocation {
    const parts = splitTreePath(path);
    if (!parts) throw new ContractError("invalid", `${path} isn't in the folder tree (home/<Environment>/… or bots/<bot>/…)`);
    if (parts.area === "disk") {
      const c = this.#o.directory.get(parts.name);
      if (!c) throw new ContractError("not_found", `no environment ${parts.name}`);
      const real = diskReal(c.os, parts.rest);
      if (real === undefined) throw new ContractError("invalid", `${path} isn't a path on ${c.name}'s disk (disk/${c.name}/… then, on Windows, the drive letter first)`);
      return { computer: c.name, path: real, area: "disk" };
    }
    if (parts.area === "home" && parts.name === MEMORY_FOLDER) {
      const bot = as ? memoryBotOf(as) : undefined;
      const c = this.#o.directory.get(this.#o.directory.self());
      if (bot === undefined || !c?.home) throw new ContractError("not_found", `no environment ${MEMORY_FOLDER}`);
      const root = c.botsRoot ?? joinReal(c.os, c.home, ".moss/bots");
      const inside = `${pluginIdToSegment(bot)}/${MEMORY_FOLDER}${parts.rest === "" ? "" : `/${parts.rest}`}`;
      return { computer: c.name, path: joinReal(c.os, root, inside), area: "bot", bot };
    }
    if (parts.area === "home") {
      const c = this.#o.directory.get(parts.name);
      if (!c) {
        const phone = this.#o.phone?.(parts.name);
        if (phone !== undefined) return { computer: phone.name, path: `/${parts.rest}`, area: "home" };
        throw new ContractError("not_found", `no environment ${parts.name}`);
      }
      if (c.home === undefined) throw new ContractError("computer_offline", `${c.name} hasn't said where its home folder is yet`, { computer: c.name });
      // `home/<Computer>/.moss/` is that computer's MOSS home, wherever it is on its disk.
      const [first, ...below] = parts.rest.split("/");
      const mossHome = mossHomeOf(c);
      if (first !== undefined && mossHome !== undefined && foldName(first, c.os ?? "macos") === MOSS_HOME_NAME) {
        return { computer: c.name, path: joinReal(c.os, mossHome, below.join("/")), area: "home" };
      }
      return { computer: c.name, path: joinReal(c.os, c.home, parts.rest), area: "home" };
    }
    const bot = pluginIdFromSegment(parts.name);
    const name = this.#o.botComputer(bot);
    const c = name === undefined ? undefined : this.#o.directory.get(name);
    if (!c) throw new ContractError("not_found", `no environment runs ${bot}`);
    if (c.home === undefined) throw new ContractError("computer_offline", `${c.name} hasn't said where its home folder is yet`, { computer: c.name });
    const root = c.botsRoot ?? joinReal(c.os, c.home, ".moss/bots");
    return { computer: c.name, path: joinReal(c.os, root, parts.rest === "" ? pluginIdToSegment(bot) : `${pluginIdToSegment(bot)}/${parts.rest}`), area: "bot", bot };
  }

  toDiskPath(computer: string, realPath: string): string | null {
    const c = this.#o.directory.get(computer);
    if (c === undefined) return null;
    return toDiskTreePath(c.name, c.os, realPath);
  }

  toTreePath(computer: string, realPath: string): string | null {
    const c = this.#o.directory.get(computer);
    if (!c?.home) return null;
    const win = c.os === "windows";
    const norm = (p: string) => (win ? p.replace(/\//g, "\\").replace(/\\+$/, "") : p.replace(/\/+$/, "") || "/");
    const home = norm(c.home);
    const real = norm(realPath);
    const same = (a: string, b: string) => (c.os === "linux" ? a === b : foldName(a, c.os ?? "macos") === foldName(b, c.os ?? "macos"));
    const s = win ? "\\" : "/";
    // The MOSS home first: it is `home/<Computer>/.moss/` wherever it is.
    const ch = mossHomeOf(c);
    if (ch !== undefined) {
      const moss = norm(ch);
      if (same(real, moss)) return `home/${c.name}/${MOSS_HOME_NAME}`;
      if (real.length > moss.length + 1 && same(real.slice(0, moss.length + 1), moss + s)) {
        const rest = real.slice(moss.length + 1).split(s);
        if (!rest.some((x) => x === "" || x === "." || x === "..")) return `home/${c.name}/${MOSS_HOME_NAME}/${rest.join("/")}`;
      }
    }
    if (same(real, home)) return `home/${c.name}`;
    if (real.length <= home.length + 1 || !same(real.slice(0, home.length + 1), home + s)) return null;
    const rest = real.slice(home.length + 1).split(s);
    if (rest.some((x) => x === "" || x === "." || x === "..")) return null;
    return `home/${c.name}/${rest.join("/")}`;
  }

  /** `noFollow`: no link anywhere on the way is followed (one is refused), for the user's own file viewers. */
  async stat(path: string, opts: TreeCallOptions & { noFollow?: boolean }): Promise<FileStat | null> {
    checkNoFollow(opts);
    const { holder, call } = this.#reach([path], opts);
    return holder.stat(path, { ...call, ...(opts.noFollow ? { noFollow: true } : {}) });
  }

  /** `noFollow`: as `stat`, in the same call: only a plain file reached without a link is read. */
  async read(path: string, opts: TreeCallOptions & { encoding?: "utf8" | "base64"; noFollow?: boolean }): Promise<TreeData> {
    checkNoFollow(opts);
    const { holder, call } = this.#reach([path], opts);
    return holder.read(path, { ...call, ...(opts.encoding === undefined ? {} : { encoding: opts.encoding }), ...(opts.noFollow ? { noFollow: true } : {}) });
  }

  async write(path: string, data: TreeData, opts: TreeCallOptions & { executable?: boolean; was?: TreeWas }): Promise<void> {
    const { holder, call } = this.#reach([path], opts);
    await holder.write(path, data, { ...call, ...(opts.executable === undefined ? {} : { executable: opts.executable }), ...(opts.was === undefined ? {} : { was: opts.was }) });
  }

  /** Several files of one environment changed together, all of them or none (tree 1.5): `unsupported` where that isn't known. */
  async patch(changes: readonly TreePatchChange[], opts: TreeCallOptions): Promise<{ already: boolean }> {
    const paths = changes.flatMap((c) => (c.from === undefined ? [c.path] : [c.path, c.from.path]));
    const computers = this.computersFor(paths);
    if (computers.length !== 1) throw new ContractError("invalid", `a patch changes the files of one environment, and these are on ${computers.join(" and ")}`);
    const { holder, call } = this.#reach(paths, opts);
    if (holder.patch === undefined) throw new ContractError("unsupported", `${computers[0]} takes its files one by one`, { computer: computers[0] });
    return holder.patch(changes, call);
  }

  async list(path: string, opts: TreeCallOptions): Promise<FileStat[]> {
    const { holder, call } = this.#reach([path], opts);
    return holder.list(path, call);
  }

  async remove(path: string, opts: TreeCallOptions & { recursive?: boolean }): Promise<void> {
    const { holder, call } = this.#reach([path], opts);
    await holder.remove(path, { ...call, ...(opts.recursive === undefined ? {} : { recursive: opts.recursive }) });
  }

  /** A move between computers is judged by both holders, each at the stricter of its level and the call's, so it may
   *  need the user's answer at each: `answer` and `answers` go to the holder whose card each binds. */
  async move(from: string, to: string, opts: TransferOptions): Promise<void> {
    const src = this.#computerOf(from);
    const dst = this.#computerOf(to);
    if (src === dst) {
      const { holder, call } = this.#reach([from, to], opts);
      await holder.move(from, to, call);
      return;
    }
    await this.#direct(true, from, to, opts);
  }

  /** Copies a file or a folder, on one computer or between two, by the direct path: the files never pass through
   *  this computer unless it holds one end. */
  async copy(from: string, to: string, opts: TransferOptions): Promise<void> {
    await this.#direct(false, from, to, opts);
  }

  async #direct(move: boolean, from: string, to: string, opts: TransferOptions): Promise<void> {
    const src = this.#computerOf(from);
    const dst = this.#computerOf(to);
    const { call } = this.#reach([from, to], opts);
    if (this.#isMemory(from) && dst !== src) {
      throw new ContractError("invalid", `${from} is in this bot's memory, which only its own sessions reach: read it and write it to ${to} instead`);
    }
    if (!this.#o.transfer) throw new ContractError("invalid", "this tree has no direct path between environments");
    const r = await this.#o.transfer({ from, to, move, source: src, destination: dst, call });
    if (r.stopped !== undefined) {
      throw new ContractError("refused", `${to} has the files, but ${r.stopped}`, { kept: r.kept });
    }
    if (r.kept > 0) {
      throw new ContractError("conflict", `${to} has the files; ${r.kept} of them changed at ${from} while they moved, so they stay there too`, { kept: r.kept });
    }
    opts.transferred?.(r.bytes);
  }

  async glob(pattern: string, opts: TreeCallOptions & { cwd: string }): Promise<string[]> {
    const { holder, call } = this.#reach([opts.cwd], opts);
    return (await holder.glob(pattern, { ...call, cwd: opts.cwd })).paths;
  }

  async grep(pattern: string, opts: TreeCallOptions & { path: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ path: string; line: number; text: string }[]> {
    const { holder, call } = this.#reach([opts.path], opts);
    const res = await holder.grep(pattern, {
      ...call, cwd: opts.path,
      ...(opts.glob === undefined ? {} : { glob: opts.glob }),
      ...(opts.ignoreCase === undefined ? {} : { ignoreCase: opts.ignoreCase }),
      ...(opts.limit === undefined ? {} : { limit: opts.limit }),
    });
    return res.matches;
  }

  computersFor(paths: readonly string[]): string[] {
    return [...new Set(paths.map((p) => this.#computerOf(p)))];
  }

  /** `home/memory/…` names a bot's memory, held here. */
  #isMemory(path: string): boolean {
    const parts = splitTreePath(path);
    return parts?.area === "home" && parts.name === MEMORY_FOLDER;
  }

  /** The computer a path's files are on: this one for a bot's memory. */
  #computerOf(path: string): string {
    return this.#isMemory(path) ? this.#o.directory.self() : this.resolve(path).computer;
  }

  /** Glob with the truncation flag, for the tool layer and the `tree.glob` method. */
  async globAll(pattern: string, opts: TreeCallOptions & { cwd: string; limit?: number }): Promise<{ paths: string[]; truncated: boolean }> {
    const { holder, call } = this.#reach([opts.cwd], opts);
    return holder.glob(pattern, { ...call, cwd: opts.cwd, ...(opts.limit === undefined ? {} : { limit: opts.limit }) });
  }

  /** Grep with the truncation flag. */
  async grepAll(pattern: string, opts: TreeCallOptions & { cwd: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }> {
    const { holder, call } = this.#reach([opts.cwd], opts);
    return holder.grep(pattern, {
      ...call, cwd: opts.cwd,
      ...(opts.glob === undefined ? {} : { glob: opts.glob }),
      ...(opts.ignoreCase === undefined ? {} : { ignoreCase: opts.ignoreCase }),
      ...(opts.limit === undefined ? {} : { limit: opts.limit }),
    });
  }

  /** Change events under a folder, from the computer that holds it: what a code session's Files panel shows fresh
   *  (the owner's item 88). The folder's holder fences them as it fences a listing. */
  async watch(path: string, opts: TreeCallOptions, fn: (e: TreeWatchEvent) => void): Promise<Unsubscribe> {
    const { holder, call } = this.#reach([path], opts);
    return holder.watch(path, call, fn);
  }

  /** A file's bytes in parts, for the tool layer: `offset` and `length` reach the holder. */
  async readPart(path: string, opts: TreeCallOptions & { encoding?: "utf8" | "base64"; offset?: number; length?: number; noFollow?: boolean }): Promise<TreeData> {
    checkNoFollow(opts);
    const { holder, call } = this.#reach([path], opts);
    return holder.read(path, {
      ...call, ...(opts.noFollow ? { noFollow: true } : {}),
      ...(opts.encoding === undefined ? {} : { encoding: opts.encoding }),
      ...(opts.offset === undefined ? {} : { offset: opts.offset }),
      ...(opts.length === undefined ? {} : { length: opts.length }),
    });
  }

  /** A mount's request (lane XC, `mount/requests.ts`): the holder of `path` and the call it carries, exactly as any tree
   *  call's (the computer online, else `computer_offline` at once; the stricter level). */
  mountReach(path: string, opts: TreeCallOptions): { holder: Holder; call: HolderCall } {
    return this.#reach([path], opts);
  }

  /** Where every path lives, each computer online, and what a call to them carries. The holder of the first path
   *  serves the call. */
  #reach(paths: readonly string[], opts: TreeCallOptions): { holder: Holder; call: HolderCall } {
    if (!opts || typeof opts.as !== "object" || opts.as === null) throw new ContractError("invalid", "a tree call says whom it is for (`as`)");
    const computers = [...new Set(paths.map((p) => this.#computerOf(p)))];
    const levels: Level[] = [];
    const { actor } = actorField(opts.as);
    for (const name of computers) {
      const c = this.#o.directory.get(name);
      if (c === undefined) {
        // A phone: whether it can be reached is asked of it (`phone-link.ts`), and its files go by this environment's level.
        const self = this.#o.directory.get(this.#o.directory.self());
        levels.push(self ? targetLevel(self, actor) : DEFAULT_LEVEL);
        continue;
      }
      if (!c.online) throw new ContractError("computer_offline", `${c.name} is offline`, { computer: c.name });
      levels.push(targetLevel(c, actor) ?? DEFAULT_LEVEL);
    }
    const self = this.#o.directory.self();
    const remote = computers.some((c) => c !== self);
    // A call for another computer says its level (the stricter of those it touches); the holder judges at the stricter
    // of that and its own. A peer's own call, relayed, keeps the level it came with.
    // A level the caller passes (a session's own, its bot's here) only ever tightens it (lane XC).
    const level = opts.as.kind === "peer" ? opts.level : remote ? strictestLevel([...levels, ...(opts.level === undefined ? [] : [opts.level])]) : opts.level;
    const call: HolderCall = {
      as: opts.as,
      ...(level === undefined ? {} : { level }),
      ...(opts.answer === undefined ? {} : { answer: opts.answer }),
      // In-process only (askUser's card for this call): never on the wire (`viaPeer` sends neither).
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      ...(opts.afterAnswer === undefined ? {} : { afterAnswer: opts.afterAnswer }),
      ...(opts.cardNotice === undefined ? {} : { cardNotice: opts.cardNotice }),
      ...(opts.here === undefined ? {} : { here: opts.here }),
    };
    return { holder: this.#o.holder(computers[0]!), call };
  }
}
