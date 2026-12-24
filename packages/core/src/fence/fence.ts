// The real Fence (B's contract `contracts/fence.ts`, owner lane C; spec §9.1 "The fence, precisely"). One per
// computer, over its own MOSS home: the fenced set laid out by layout.ts, every path resolved on this disk
// (canonical.ts) and compared folded (fold.ts), so a link, a `..` after a link, a fenced name in another case or
// Unicode form, or a Windows short name, trailing dot or stream suffix never leads past it, whether or not the item
// exists yet. A name that isn't ASCII where MOSS names things (the home's top level, a folder holding a fenced
// item) is refused outright. A hard link is
// another name for the same file: a write, delete or move of a file with more than one link is judged as the
// fenced file it shares an inode with (J-M1's review), and refused outright when the fenced set holds too many
// files to tell (fail closed).
//
// The verdict itself is B's shared `judge`, so the real fence and the fake agree, caller by caller: the MOSS home
// is default-deny for every tool runner, with only the caller's own `outputs/<session>`, `scratch/<bot>`,
// `routines/<bot>`, `bots/<x>` (read) and `memory` (read and write), and a plugin's own `plugin-data/<id>` letting
// it back in. The sandbox profiles (macOS, Linux) apply the same order through `policy`.
import { machineName } from "../platform/machine-name";
import { lstatSync, readdirSync, type BigIntStats } from "node:fs";
import { join, posix, win32 } from "node:path";
import { isAnyPluginId, type Caller, type Os } from "@waifucave/moss-protocol";
import { Listeners, type Unsubscribe } from "../contracts/common";
import {
  agentConfigPaths, BOT_READ_DENIED, segmentMatches, CLOSED_DOORS, foldName, CLOUD_METADATA_ADDRESSES, fenceContextFor, gitHooksRoot, isBotCaller, judge, ownFoldersOf, patternItemAt, pluginLoadDenies, pythonSiteDirNames,
  READ_DENIED_KINDS, writesPluginLoadDeny,
  type CallerFence, type Fence, type FenceContext, type FencedKind, type FencedPath, type FenceOp, type FenceVerdict,
  type SandboxPolicy,
} from "../contracts/fence";
import { canonicalPath, linksOnTheWay, memoIo, TooManyLinks, type CanonicalIo } from "./canonical";
import { components, foldPath, nonAsciiAlias } from "./fold";
import { mountHomeDenies } from "./mount-homes";
import { engineRecordsDir } from "../mount/engine-records";
import { instructionsReach } from "../bots/made-by";
import { otherInstallReadDenied, otherInstallReadPatterns } from "../other-installs";
import { botFolders, fenceLayout, globalHooksPathDirs, loginStartPaths, pendingFenced, type LaidOutKind } from "./layout";

/** Pending kinds this fence enforces before B's contract has them. */
export const ENFORCED_AHEAD = ["hook-shell", "session-transcripts", "self-update"] as const;

export interface MossFenceOptions {
  os?: Os;
  /** The user's home folder: commands may write in it (§9.1). */
  home: string;
  /** This computer's MOSS home. */
  mossHome: string;
  temp?: string;
  devFolders?: string[];
  /** The bots there are, by id (`pack/luna` for a child's), for their memory items (pattern rules the rest). */
  bots?: string[];
  /** The install folders of the coding agents the user has OK'd to run unsandboxed (lane K). */
  agentInstalls?: readonly string[];
  /** The app's userData folder (E's), which holds the MOSS Browser's partitions; the OS's usual one by default. */
  userData?: string;
  /** A headless run's session data folder (lane E passes `app.getPath("sessionData")` here; TODO(lane E): wire it).
   *  Its `Partitions` folder is fenced like the app's. */
  sessionData?: string;
  /** Other folders plugin code loads from (the app's bundled plugins), for `pluginLoadDenies` (B's #234). */
  pluginLoadFolders?: string[];
  /** Replaces the layout for some items (tests). */
  layout?: Partial<Record<FencedKind, string[]>>;
  /** The MOSS Browser's SOCKS5 filter's loopback ports (lane L's `DaemonBrowser.filterPorts()`): unauthenticated, since
   *  Chromium sends no SOCKS credentials, so no fenced command may reach them. L's filter takes connections only from
   *  the browser's own network process; this is the second layer. */
  loopbackPorts?: () => readonly number[];
  /** How a path is resolved on this disk; the conformance suite's paths are fictional, so it passes its own. `io`, when
   *  given, is one fenced-set build's shared disk calls (`memoIo`): a resolver of this disk may use it, any other ignores it. */
  canonical?: (path: string, io?: CanonicalIo) => string;
  /** The links on the way to a path (`linksOnTheWay`); a test that passes its own `canonical` gets none unless it
   *  passes these too (its paths aren't on this disk). `io` as for `canonical`. */
  linksOf?: (path: string, io?: CanonicalIo) => string[];
  /** Enforce `ENFORCED_AHEAD` (default true). Off for B's contract suite until its next version names those kinds. */
  enforceAhead?: boolean;
  /** The plugins a bot built (its workshop, `FenceContext.workshop`): the ids whose install record says
   *  `provenance {by: "bot", bot}`. Default none; the daemon follows the registry (`followWorkshop`). */
  workshopOf?: (bot: string) => readonly string[];
  /** The instructions rule (lane BT, `FenceContext.instructionsOf`): the bots whose instructions folder a bot writes,
   *  itself and the bots it made. Default: read from the records on this home's disk at each check and policy
   *  (`bots/made-by.ts`), failing closed (none) when they can't be read. */
  instructionsOf?: (bot: string) => readonly string[];
}

/** How many entries of the fenced set a hard-link walk refuses instead of scanning. */
export const HARD_LINK_SCAN_LIMIT = 20_000;

const osOf = (): Os => (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux");

/** The app's userData folder on each OS, under the user's home. */
function defaultUserData(os: Os, home: string): string {
  const p = os === "windows" && !home.startsWith("/") ? win32 : posix;
  if (os === "macos") return p.join(home, "Library", "Application Support", "MOSS Code");
  if (os === "windows") return p.join(home, "AppData", "Roaming", "MOSS Code");
  return p.join(home, ".config", "MOSS Code");
}

export class MossFence implements Fence {
  readonly os: Os;
  readonly #home: string;
  readonly #mossHome: string;
  readonly #temp: string;
  readonly #userData: string;
  readonly #sessionData: string | undefined;
  readonly #layout: Partial<Record<FencedKind, string[]>>;
  readonly #canonical: (path: string, io?: CanonicalIo) => string;
  readonly #linksOf: (path: string, io?: CanonicalIo) => string[];
  readonly #listeners = new Listeners<void>();
  readonly #loopbackPorts: () => readonly number[];
  readonly #agentInstalls: string[];
  readonly #bots: string[];
  #devFolders: string[];
  readonly #pluginLoadFolders: string[];

  constructor(opts: MossFenceOptions) {
    this.os = opts.os ?? osOf();
    this.#canonical = opts.canonical ?? ((p, io) => canonicalPath(p, undefined, io));
    this.#linksOf = opts.linksOf ?? (opts.canonical !== undefined ? () => [] : (p, io) => linksOnTheWay(p, undefined, io));
    this.#home = this.#canonical(opts.home);
    this.#mossHome = this.#canonical(opts.mossHome);
    this.#temp = this.#canonical(opts.temp ?? (this.os === "windows" ? win32.join(opts.home, "AppData", "Local", "Temp") : "/tmp"));
    this.#userData = this.#canonical(opts.userData ?? defaultUserData(this.os, opts.home));
    this.#sessionData = opts.sessionData === undefined ? undefined : this.#canonical(opts.sessionData);
    this.#devFolders = (opts.devFolders ?? []).map((p) => this.#canonical(p));
    this.#agentInstalls = [...(opts.agentInstalls ?? [])].map((p) => this.#canonical(p));
    this.#pluginLoadFolders = (opts.pluginLoadFolders ?? []).map((p) => this.#canonical(p));
    this.#bots = [...(opts.bots ?? [])];
    this.#layout = opts.layout ?? {};
    this.#loopbackPorts = opts.loopbackPorts ?? (() => []);
    this.#enforceAhead = opts.enforceAhead ?? true;
    this.#workshopOf = opts.workshopOf ?? (() => []);
    this.#instructionsOf = opts.instructionsOf ?? ((bot) => instructionsReach(this.#mossHome, bot));
  }

  #instructionsOf: (bot: string) => readonly string[];

  #workshopOf: (bot: string) => readonly string[];
  #knownPlugin: (name: string) => boolean = () => false;

  /** A caller's context with what only this fence knows: a bot caller's workshop, read now (an install or a removal
   *  reaches the next check). A context that names one already keeps it; any other caller's is left as it is. */
  #withWorkshop(ctx: FenceContext | undefined): FenceContext | undefined {
    if (ctx === undefined || !isBotCaller(ctx)) return ctx;
    let out = ctx;
    if (ctx.workshop === undefined) {
      let ids: readonly string[];
      try { ids = this.#workshopOf(ctx.memoryOf!); } catch { ids = []; } // the records can't be read: no workshop
      if (ids.length > 0) out = { ...out, workshop: [...ids] };
    }
    // The instructions rule (lane BT): the bots whose instructions it writes, read now (a bot made since counts).
    if (ctx.instructionsOf === undefined) {
      let ids: readonly string[];
      try { ids = this.#instructionsOf(ctx.memoryOf!); } catch { ids = []; } // fails closed: none
      if (ids.length > 0) out = { ...out, instructionsOf: [...ids] };
    }
    return out;
  }

  contextFor(caller: Caller): FenceContext {
    return this.#withWorkshop(fenceContextFor(caller))!;
  }

  /** Follows the plugin registry's install records for the workshop (`workshopOf`): a plugin whose record says
   *  `provenance {by: "bot", bot}` is that bot's. Watchers are told on each registry change, so a sandbox drawn next
   *  holds the new set. Returns the stop. */
  followWorkshop(registry: { list(): readonly { id: string; provenance: { by: string; bot?: string } }[]; watch(fn: () => void): () => void }, drops?: { pending(bot: string): readonly string[] }): () => void {
    // With the folders a bot dropped into the plugins folder that the registry hasn't recorded yet (the drop): its
    // sessions go on writing inside them meanwhile.
    this.#workshopOf = (bot) => [...new Set([...registry.list().filter((r) => r.provenance.by === "bot" && r.provenance.bot === bot).map((r) => r.id), ...(drops?.pending(bot) ?? [])])];
    // The plugins the records hold, by their folder's name: none of them is a new folder (the drop), there on the disk
    // or not.
    this.#knownPlugin = (name) => registry.list().some((r) => r.id === name || (r as { folder?: string }).folder?.split(/[\\/]/).pop() === name);
    this.#listeners.emit();
    return registry.watch(() => this.#listeners.emit());
  }

  readonly #enforceAhead: boolean;

  /** An item's path as the fence holds it, and the links on the way to it inside the user's home. A path with a link
   *  loop on the way (`TooManyLinks`) is held under its own name, never thrown out of every run (#392's review). */
  #held(path: string, io?: CanonicalIo): { path: string; links?: string[] } {
    let canonical: string;
    try { canonical = this.#canonical(path, io); } catch (e) {
      if (!(e instanceof TooManyLinks)) throw e;
      // Past the bound (a loop, or a chain built to tire the walk): held under its own name, and every hop the walk met held too (the closed answer:
      // none can be removed or re-pointed to shorten the chain, and the folder of each is a naming folder on Linux), never thrown out of every run.
      let hops: string[] = [];
      try { this.#linksOf(path, io); } catch (e2) { if (e2 instanceof TooManyLinks) hops = [...e2.hops]; }
      const links = [...new Set([...(this.os === "windows" ? [] : [path, ...hops]).filter((l) => inside(l, this.#home, this.os) && l !== this.#home)])];
      return links.length === 0 ? { path } : { path, links };
    }
    if (this.os === "windows") return { path: canonical };
    let links: string[];
    try { links = this.#linksOf(path, io).filter((l) => inside(l, this.#home, this.os) && l !== this.#home); } catch { return { path: canonical, links: [path] }; }
    return links.length === 0 ? { path: canonical } : { path: canonical, links };
  }

  /** How deep `oneFencedSet` runs now, and the set it worked out (none outside one). */
  #oneDepth = 0;
  #oneSet: readonly FencedPath[] | undefined;

  /** Opens one check's scope (bot-check's `oneCheck`): until the end it returns is called, the fenced set is worked out at
   *  most once however often it is asked for (a sandbox drawn from `policy`, a `check`), then thrown away, so the next
   *  check works it out again from the disk. Calling the end twice ends it once. Synchronous only: end it before any
   *  await (a rule, level, root or grant may change while one waits). */
  beginOneFencedSet(): () => void {
    this.#oneDepth++;
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      if (--this.#oneDepth === 0) this.#oneSet = undefined;
    };
  }

  /** `fn` inside one such scope; `fn` must be synchronous (the scope ends when it returns, never across an await). */
  oneFencedSet<T>(fn: () => T): T {
    const end = this.beginOneFencedSet();
    try {
      return fn();
    } finally {
      end();
    }
  }

  fencedSet(): readonly FencedPath[] {
    if (this.#oneDepth === 0) return this.#fencedSetNow();
    this.#oneSet ??= this.#fencedSetNow();
    return this.#oneSet;
  }

  #fencedSetNow(): readonly FencedPath[] {
    // The items share most folders on their way (the home, the MOSS home): each is looked at on the disk once in this build,
    // and the memo is dropped with it (the next build looks again).
    const io = memoIo();
    const out: FencedPath[] = [];
    const add = (kind: FencedKind, path: string) =>
      out.push({ kind, ...this.#held(path, io), deny: READ_DENIED_KINDS.includes(kind) ? "read-write" : kind === "bot-memory" ? "caller" : "write" });
    for (const [kind, paths] of Object.entries(fenceLayout(this.#mossHome, this.os)) as [LaidOutKind, string[]][]) {
      for (const p of this.#layout[kind] ?? paths) add(kind, p);
    }
    for (const p of this.#layout["dev-folders"] ?? this.#devFolders) add("dev-folders", p);
    // Enforced ahead of B's contract naming them: the per-user Git whose bash runs Windows hooks (write-denied),
    // the runtime's transcript store (write-denied: runners never write a transcript; the home default-deny
    // already keeps their reads out, while the core and the user's own surfaces still reach it), and lane M's
    // self-update files (write-denied, never owned). Ahead of the login-start places on purpose: the self-update
    // files sit under login-start's `bin/` folder, and the more specific kind names the attack (a runner swapping
    // the daemon), not the generic plant.
    const pending = pendingFenced({ home: this.#home, mossHome: this.#mossHome, os: this.os });
    const aheadDeny: Record<string, "write" | "read-write"> = { "hook-shell": "write", "session-transcripts": "write", "self-update": "write" };
    for (const kind of this.#enforceAhead ? ENFORCED_AHEAD : []) {
      for (const path of (this.#layout as Record<string, string[] | undefined>)[kind] ?? pending[kind] ?? []) {
        out.push({ kind: kind as FencedKind, ...this.#held(path, io), deny: aheadDeny[kind]! });
      }
    }
    // The kinds that need more than the MOSS home: the login places (under the user's home), the browser's
    // partitions (always both shipped and dev profiles from the OS app-data folder, so neither app build can read
    // the other's sign-ins, plus an explicitly passed userData and a headless sessionData when given), and the
    // OK'd agent installs.
    // The other installs' run folders, secret files and the old app's browser partitions: read-denied as each install's
    // own fence held them (their homes are write-denied whole through the run-later list). Listed before that list, so a refusal inside
    // one names its own kind, not the home's.
    if (this.#layout["browser-profiles"] === undefined) {
      for (const { kind, path } of otherInstallReadDenied(this.os, this.#home)) out.push({ kind, ...this.#held(path, io), deny: "read-write" });
    }
    for (const p of this.#layout["login-start"] ?? loginStartPaths(this.#home, this.#mossHome, this.os)) add("login-start", p);
    // Python's user site folders (one `site-packages` per `python*` folder read on this disk).
    if (this.#layout["login-start"] === undefined) {
      const jp = this.os === "windows" && !this.#home.startsWith("/") ? win32 : posix;
      const lib = jp.join(this.#home, ".local", "lib");
      const names = pythonSiteDirNames(() => readdirSync(lib, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name));
      for (const n of names) add("login-start", jp.join(lib, n, "site-packages"));
      // The user's configured global hooks folder, if any (ruling 5): a planted hook there runs later too.
      for (const p of globalHooksPathDirs(this.#home)) add("login-start", p);
    }
    const appData = this.os === "macos"
      ? joinHome(this.#home, this.os, "Library", "Application Support")
      : this.os === "windows"
        ? joinHome(this.#home, this.os, "AppData", "Roaming")
        : joinHome(this.#home, this.os, ".config");
    const browserProfiles = this.#layout["browser-profiles"] ?? [
      joinHome(appData, this.os, "MOSS Code", "Partitions"),
      joinHome(appData, this.os, "MOSS Code Dev", "Partitions"),
      joinHome(this.#userData, this.os, "Partitions"),
      ...(this.#sessionData === undefined ? [] : [joinHome(this.#sessionData, this.os, "Partitions")]),
    ];
    for (const p of [...new Set(browserProfiles)]) add("browser-profiles", p);
    for (const p of this.#layout["agent-installs"] ?? [...this.#agentInstalls, ...agentConfigPaths(this.os, this.#home)]) add("agent-installs", p);
    // Each bot's memory, `<home>/bots/<bot>/memory/` (deny `caller`: `judge` binds it by pattern to the bot whose id
    // folds equal). The known bots by id, plus the folders on the disk, so an unlisted leftover is still named.
    const seg = (bot: string) => bot.replace(/\//g, "--");
    const known = new Map<string, string>();
    for (const bot of this.#bots) known.set(seg(bot), bot);
    try { for (const folder of botFolders(this.#mossHome)) if (!known.has(folder)) known.set(folder, folder); }
    catch { /* the disk is unreadable: the pattern still rules */ }
    const p = this.os === "windows" && !this.#mossHome.startsWith("/") ? win32 : posix;
    for (const [folder, bot] of known) {
      out.push({ kind: "bot-memory", path: this.#canonical(p.join(this.#mossHome, "bots", folder, "memory"), io), deny: "caller", ...(this.#bots.includes(bot) ? { bot } : {}) });
    }
    return out;
  }

  /** The MOSS home, canonical: a command's sandbox names where MOSS names things from it. */
  get mossHome(): string { return this.#mossHome; }

  /** The user's home folder: commands may write in it (§9.1), less the fenced set. */
  get home(): string { return this.#home; }

  #fold(path: string): string {
    // `judge` and `isInside` are POSIX: a Windows path is compared as `c:/users/...`, which they take as relative.
    return foldPath(path, this.os);
  }

  /** The forms a path is judged in (#205's B1): as the disk resolves it, links first (`canonicalPath`: a `..` after a
   *  link climbs from its target, as POSIX kernels do), and with its `..` taken textually first (as Win32 and most
   *  path code do). A path is refused when either form is. Null, refused outright: a Windows device path that isn't a
   *  drive or a share once its prefix is taken off (`windowsLocalForm`), a `\\?\` path with a `.` or `..` component
   *  (Windows passes it through unresolved), or one past the walk's link limit. */
  #forms(raw: string): string[] | null {
    let path = raw;
    if (this.os === "windows") {
      const local = windowsLocalForm(raw);
      if (local === null) return null;
      // A drive-relative path (`C:name`) resolves against that drive's own current folder, which this process
      // doesn't track the way the opener does (#205's check 3): refused.
      if (/^[A-Za-z]:(?![\\/])/.test(local)) return null;
      // A share on this computer (localhost, a loopback address, its own names) reaches its disk past every drive
      // path the fence names, and an admin share (`C$`) anywhere does too (the controller's ruling): refused.
      if (isRefusedShare(local)) return null;
      path = local;
    }
    try {
      const linksFirst = this.#canonical(path);
      const textual = this.#canonical((this.os === "windows" ? win32 : posix).normalize(path));
      const forms = linksFirst === textual ? [linksFirst] : [linksFirst, textual];
      // On a real Windows disk every form judged is a drive path or a \\server\share path (#205's check 2).
      if (this.os === "windows" && isWindowsDiskForm(this.#mossHome) && !forms.every(isWindowsDiskForm)) return null;
      if (this.os === "windows" && forms.some((f) => isRefusedShare(f))) return null;
      return forms;
    } catch { return null; } // more links than the walk follows (`TooManyLinks`): refused
  }

  /** The other install's home a path matches a `*` entry of `otherInstallReadPatterns` under, or undefined. */
  #otherInstallPattern(path: string): string | undefined {
    const jp = this.os === "windows" && !this.#home.startsWith("/") ? win32 : posix;
    for (const { home, rel } of otherInstallReadPatterns(this.os, this.#home)) {
      if (!inside(path, home, this.os) || path === home) continue;
      const segs = path.slice(home.length + 1).split(/[\\/]/).filter((x) => x !== "");
      if (segs.length >= rel.length && rel.every((n, i) => segmentMatches(segs[i]!, n, this.os))) return jp.join(home, ...segs.slice(0, rel.length));
    }
    return undefined;
  }

  check(op: FenceOp, given?: FenceContext): FenceVerdict {
    let ctx = this.#withWorkshop(given);
    const write = op.op === "write" || op.op === "delete" || op.op === "move";
    const all: string[] = [];
    for (const raw of op.op === "move" ? [op.path, op.to] : [op.path]) {
      const forms = this.#forms(raw);
      if (forms === null) return { allowed: false, reason: "moss-home", path: this.#mossHome };
      all.push(...forms);
    }
    // The drop (the owner's ask on 14c): a bot's own session writes inside a folder it makes NEW in the plugins folder,
    // one no plugin and no other folder has there yet (`newPluginFolders`); the registry indexes it once it settles and
    // asks the OK, naming the bot that made it. An existing folder that isn't this bot's stays refused.
    if (write && isBotCaller(ctx)) {
      const fresh = this.#newPluginFolders(all);
      if (fresh.length > 0) ctx = { ...ctx!, workshop: [...(ctx!.workshop ?? []), ...fresh] };
    }
    // A hook planted in any repo under the user's home runs later, outside the sandbox (spec item 1116): refused
    // as `login-start`, ahead of the kinds, whatever the caller.
    if (write) {
      for (const p of all) {
        const hooks = gitHooksRoot(p, this.#home, this.os);
        if (hooks !== null) return { allowed: false, reason: "login-start", path: hooks };
      }
    }
    // B's #234 (check 4, H1): a `node_modules` above a folder plugin code loads from is no one's to write but the user's.
    if (write && ctx?.user !== true) {
      const denies = this.#pluginLoadDenies();
      for (const p of all) {
        const deny = writesPluginLoadDeny({ op: "write", path: p }, denies, this.os);
        if (deny !== undefined) return { allowed: false, reason: "plugins", path: deny };
      }
    }
    // B's shared `judge`: the fenced kinds, then the home default-deny, folded on every OS. Each folded item maps
    // back to its own; the pattern roots (`bots/<x>/memory`, `sessions-runtime`) come back in the home's own form.
    const set = this.fencedSet();
    // A held link (#392's review), or a folder holding one, by its own path (the folder resolved, the last name as
    // written): removing, moving or replacing it would point a fenced item elsewhere, so the core's own file tools
    // refuse it as the sandboxes do.
    if (write && this.os !== "windows") {
      const held = set.flatMap((i) => (i.links ?? []).map((l) => ({ l, kind: i.kind })));
      for (const raw of held.length > 0 ? (op.op === "move" ? [op.path, op.to] : [op.path]) : []) {
        let own: string;
        try { own = posix.join(this.#canonical(posix.dirname(raw)), posix.basename(raw)); } catch { continue; }
        const hit = held.find((h) => inside(h.l, own, this.os));
        if (hit) return { allowed: false, reason: hit.kind, path: own };
      }
    }
    // The other installs' `*` entries (`otherInstallReadPatterns`): the provider-state sidecars beside each transcript
    // there, unread by every runner as their own fence kept them.
    if (!write && this.#layout["browser-profiles"] === undefined) {
      for (const p of all) {
        const hit = this.#otherInstallPattern(p);
        if (hit !== undefined) return { allowed: false, reason: "transcripts", path: hit };
      }
    }
    for (const p of all) {
      const v = judge(set, { op: write ? "write" : "read", path: p }, { os: this.os, mossHome: this.#mossHome, ...(ctx ? { caller: ctx } : {}) });
      if (v.allowed) continue;
      // A pattern verdict's root comes back in the home's own form (backslashes on Windows, unless the home is
      // POSIX-style, as the conformance suite writes every OS's paths).
      if (v.reason === "bot-memory" || v.reason === "sessions-runtime") {
        const at = patternItemAt(p, this.#mossHome, this.os);
        if (at?.kind === "bot-memory") {
          const root = at.inside ? joinHome(this.#mossHome, this.os, "bots", at.folder, "memory") : joinHome(this.#mossHome, this.os, "bots", at.folder);
          return { allowed: false, reason: v.reason, path: root };
        }
        if (at?.kind === "sessions-runtime") return { allowed: false, reason: v.reason, path: joinHome(this.#mossHome, this.os, "sessions-runtime") };
      }
      return v;
    }
    for (const p of all) {
      const linked = this.#hardLinked(p, !write);
      if (linked) return { allowed: false, reason: linked.kind, path: linked.path };
    }
    // Lane BT (reads 65 and 65b): no caller but the user writes a bot's record (`bots/<seg>/bot.json`) or a file in its
    // instructions folder (`bots/<seg>/instructions/…`) by a second name. Those are kept from a bot by their names alone,
    // so a second name for one would let a bot edit, or empty, another bot's: refused at the guarded name itself when the
    // file has another, and at any other name in `bots/` that shares its inode (a memory note that is really a record).
    // A memory note linked only to other notes is the bot's own business. One lstat a path; the guarded files' inodes are
    // read only for a file with a second name.
    if (write && ctx?.user !== true) {
      const bots = joinHome(this.#mossHome, this.os, "bots");
      for (const p of all) {
        if (!inside(p, bots, this.os)) continue;
        let st: ReturnType<typeof lstatSync> | undefined;
        try { st = lstatSync(p); } catch { st = undefined; }
        if (st === undefined || !st.isFile() || st.nlink < 2) continue;
        if (this.#botGuarded(p, bots) || this.#sharesGuardedInode(st, bots)) return { allowed: false, reason: "bot-memory", path: p };
      }
    }
    const fenced = set.map((i) => i.path);
    for (const p of all) {
      if (nonAsciiAlias(p, fenced, this.#mossHome, this.os) !== null) return { allowed: false, reason: "moss-home", path: this.#mossHome };
    }
    return { allowed: true };
  }

  /** Whether a path under `<home>/bots/` names a bot's record or a file in its instructions folder. */
  #botGuarded(path: string, bots: string): boolean {
    const [seg, name, ...rest] = path.slice(bots.length).split(/[\\/]/).filter((x) => x !== "");
    if (seg === undefined || name === undefined) return false;
    if (rest.length === 0) return foldName(name, this.os) === foldName("bot.json", this.os);
    return foldName(name, this.os) === foldName("instructions", this.os);
  }

  /** Whether a file is another name of a bot's record or instructions file (same device and inode); fails closed past
   *  `HARD_LINK_SCAN_LIMIT` files. */
  #sharesGuardedInode(st: { dev: number; ino: number }, bots: string): boolean {
    let seen = 0;
    const same = (path: string): boolean => {
      seen++;
      try { const o = lstatSync(path); return o.isFile() && o.dev === st.dev && o.ino === st.ino; } catch { return false; }
    };
    let segs: string[];
    try { segs = readdirSync(bots); } catch { return false; }
    for (const seg of segs) {
      if (same(join(bots, seg, "bot.json"))) return true;
      let names: string[];
      try { names = readdirSync(join(bots, seg, "instructions")); } catch { names = []; }
      for (const n of names) if (same(join(bots, seg, "instructions", n))) return true;
      if (seen > HARD_LINK_SCAN_LIMIT) return true;
    }
    return false;
  }

  /** The fenced item a file with more than one link shares its inode with (for a read, only the read-denied items);
   *  also every such item when the set holds more files than `HARD_LINK_SCAN_LIMIT` (it can't be told, so it's
   *  refused). */
  #hardLinked(path: string, readsOnly = false): FencedPath | null {
    let st: BigIntStats;
    try { st = lstatSync(path, { bigint: true }); } catch { return null; }
    if (!st.isFile() || st.nlink < 2n) return null;
    const key = `${st.dev}:${st.ino}`;
    let seen = 0;
    for (const item of this.fencedSet()) {
      if (readsOnly && item.deny !== "read-write") continue;
      const stack = [item.path];
      while (stack.length > 0) {
        const at = stack.pop()!;
        if (++seen > HARD_LINK_SCAN_LIMIT) return item;
        let s: BigIntStats;
        try { s = lstatSync(at, { bigint: true }); } catch { continue; }
        if (s.isFile() && `${s.dev}:${s.ino}` === key) return item;
        if (s.isDirectory()) { try { for (const name of readdirSync(at)) stack.push(join(at, name)); } catch { /* unreadable */ } }
      }
    }
    return null;
  }

  touches(paths: readonly string[]): FencedPath | null {
    for (const raw of paths) for (const form of this.#forms(raw) ?? [this.#mossHome]) {
      // The pattern items first, by where the path is, whatever list of bots or sessions is known.
      const at = patternItemAt(form, this.#mossHome, this.os);
      if (at?.kind === "bot-memory") {
        const root = at.inside ? joinHome(this.#mossHome, this.os, "bots", at.folder, "memory") : joinHome(this.#mossHome, this.os, "bots", at.folder);
        return { kind: "bot-memory", path: root, deny: "caller" };
      }
      if (at?.kind === "sessions-runtime") return { kind: "sessions-runtime", path: joinHome(this.#mossHome, this.os, "sessions-runtime"), deny: "read-write" };
      const hooks = gitHooksRoot(form, this.#home, this.os);
      if (hooks !== null) return { kind: "login-start", path: hooks, deny: "write" };
      for (const item of this.fencedSet()) {
        if (item.deny === "caller") continue; // judged by its pattern above
        if (inside(form, item.path, this.os) || inside(item.path, form, this.os)) return item;
      }
    }
    return null;
  }

  /** A coding agent runs unsandboxed (§9.3), so its root may neither hold nor sit inside the MOSS home (an OK'd
   *  plugin's folder, the settings, plugin data), a development folder, or any other fenced item (#197's check 3).
   *  Compared folded, so a different case or a decomposed name is the same folder. */
  checkAgentRoot(root: string): FenceVerdict {
    const forms = this.#forms(root);
    if (forms === null) return { allowed: false, reason: "moss-home", path: this.#mossHome };
    for (const f of forms) {
      const v = this.#agentRoot(f);
      if (!v.allowed) return v;
    }
    return { allowed: true };
  }

  #agentRoot(form: string): FenceVerdict {
    const r = this.#fold(form);
    const home = this.#fold(this.#mossHome);
    if (inside(home, r, this.os) || inside(r, home, this.os)) return { allowed: false, reason: "moss-home", path: this.#mossHome };
    for (const dev of this.#layout["dev-folders"] ?? this.#devFolders) {
      const d = this.#fold(this.#canonical(dev));
      if (inside(d, r, this.os) || inside(r, d, this.os)) return { allowed: false, reason: "dev-folders", path: this.#canonical(dev) };
    }
    for (const item of this.fencedSet()) {
      if (item.kind === "dev-folders") continue;
      const f = this.#fold(item.path);
      if (inside(f, r, this.os) || inside(r, f, this.os)) return { allowed: false, reason: item.kind, path: item.path };
    }
    return { allowed: true };
  }

  /** `node_modules` above every folder plugin code loads from (B's #234): the plugins folder, the development folders and
   *  the others the fence was given. */
  #pluginLoadDenies(): string[] {
    const plugins = this.fencedSet().filter((i) => i.kind === "plugins").map((i) => i.path);
    return pluginLoadDenies([...plugins, ...(this.#layout["dev-folders"] ?? this.#devFolders), ...this.#pluginLoadFolders]);
  }

  /** The names in the plugins folder that `paths` go strictly inside and that aren't there yet: a valid plugin id, no
   *  dot-name, nothing on the disk under it (a link or a file under that name counts as there). */
  #newPluginFolders(paths: readonly string[]): string[] {
    const plugins = joinHome(this.#mossHome, this.os, "plugins");
    const root = foldPath(plugins, this.os);
    const out: string[] = [];
    for (const p of paths) {
      const f = foldPath(p, this.os);
      if (!f.startsWith(`${root}/`)) continue;
      // What follows the plugins folder, as the path spells it, by components (lane WS8): `foldPath` maps components one
      // to one, so the count lines up; before, the raw path was sliced by the folder's length and split on `/` only,
      // so on Windows `plugins\<id>\x` was one name and a new plugin folder went unseen.
      const rest = components(p, this.os).slice(components(plugins, this.os).length);
      if (rest.length < 2 || rest[0] === undefined || rest[0].startsWith(".") || !isAnyPluginId(rest[0])) continue;
      if (this.#knownPlugin(rest[0])) continue;
      try { lstatSync(joinHome(plugins, this.os, rest[0])); continue; } catch { /* not there: a new folder */ }
      out.push(rest[0]);
    }
    return [...new Set(out)];
  }

  /** The temp folder every runner may write (`allowWrite`), canonical: a fenced command's `TMPDIR` (lane J's
   *  executor, #364's review). A cross-lane addition (lane J, the controller's ruling), read only. */
  get temp(): string {
    return this.#temp;
  }

  policy(given?: FenceContext): SandboxPolicy {
    const ctx = this.#withWorkshop(given);
    // The whole MOSS home, for every runner (the home default-deny); its `own…` folders are the ways back in.
    // The `caller` items (`bot-memory`) stay out of the deny lists: the pattern, and the `own…` allows, rule them.
    const set = this.fencedSet().filter((i) => i.deny !== "caller");
    const patterns = [`${this.#mossHome}/bots/*/memory`, `${this.#mossHome}/sessions-runtime`];
    return {
      allowWrite: [this.#home, this.#temp],
      // The whole bots folder is write-denied (agents and the rest of a bot's folder are read-only); the
      // runner's own memory comes back below as `ownMemory`.
      // B's #234: the whole MOSS home too, for every runner (the home default-deny; its own folders come back below,
      // `ownFoldersOf`), and every `node_modules` above a folder plugin code loads from.
      // A bot writes every bot's memory (the owner's amendment): no memory pattern in its write list either.
      // Every scratch folder's `home/`, where the other computers' live folders are (lane XC, `fence/mount-homes.ts`):
      // written by the engine alone, for every runner, a bot's own Bash included; this MOSS home's, the two profiles'
      // default homes' and every home an engine recorded since boot (another install's bots write the user's home too).
      // And the engines' start records (mount/engine-records.ts), which the hard guard reads.
      denyWrite: [...set.map((i) => i.path), ...(isBotCaller(ctx) ? [] : [patterns[0]!]), `${this.#mossHome}/bots`, this.#mossHome, ...this.#pluginLoadDenies(), ...mountHomeDenies(this.#mossHome, this.os), engineRecordsDir()],
      // A bot's own conversation and side threads have open access to the home (the owner's ruling of November 9):
      // no memory or sessions-runtime pattern in their read list (the bot driver's state is a transcript id, no
      // secret), and what they still can't read named one by one (`BOT_READ_DENIED`),
      // so the open read can't re-open it (a deny always wins).
      denyRead: [...set.filter((i) => i.deny === "read-write").map((i) => i.path),
        ...(isBotCaller(ctx) ? BOT_READ_DENIED.map((rel) => joinHome(this.#mossHome, this.os, ...rel)) : patterns), this.#mossHome,
        // The other installs' `*` entries, as globs the runtime renders (the bots' own list above is written so too).
        ...(this.#layout["browser-profiles"] === undefined ? otherInstallReadPatterns(this.os, this.#home).map(({ home, rel }) => joinHome(home, this.os, ...rel)) : []),
        // macOS: a live folder is a mount the whole account sees, so every scratch's `home/` is read-denied too; the
        // session's own is left out when its settings are drawn (`botSandboxSettings`, condition 24; the fenced profile's own scratch).
        ...(this.os === "macos" ? mountHomeDenies(this.#mossHome, this.os) : [])],
      ...(() => { const h = [...new Set(set.flatMap((i) => i.links ?? []))]; return h.length > 0 ? { holdLinks: h } : {}; })(),
      closedDoors: [...CLOSED_DOORS[this.os]],
      // The cloud metadata address first, then the browser filter's ports on both loopbacks (`host:port`).
      blockedAddresses: [...CLOUD_METADATA_ADDRESSES, ...this.#loopbackPorts().flatMap((port) => [`127.0.0.1:${port}`, `[::1]:${port}`])],
      network: "none",
      // The runner's own folders, its memory included: only a valid bot id builds the way back in (`..` would climb
      // out of `bots/`).
      ...ownFoldersOf(ctx, this.#mossHome),
      ...(isBotCaller(ctx) ? { botAccess: { home: this.#mossHome, scratch: joinHome(this.#mossHome, this.os, "scratch"), bots: joinHome(this.#mossHome, this.os, "bots") } } : {}),
      // The drop: a bot's sessions make new folders in the plugins folder (every existing one not its own stays denied).
      ...(isBotCaller(ctx) ? { pluginDrop: joinHome(this.#mossHome, this.os, "plugins") } : {}),
    };
  }

  /** The fence as one caller meets it (B's `Fence.forCaller`): the caller's context, then the same rules. */
  forCaller(caller: Caller): CallerFence {
    // The caller's context is read again at each check and policy (`#withWorkshop`): a plugin it builds later counts.
    const context = fenceContextFor(caller);
    const base = this;
    return {
      os: base.os,
      get context() { return base.#withWorkshop(context)!; },
      fencedSet: () => base.fencedSet(),
      beginOneFencedSet: () => base.beginOneFencedSet(),
      oneFencedSet: <T>(fn: () => T): T => base.oneFencedSet(fn),
      touches: (paths: readonly string[]) => base.touches(paths),
      checkAgentRoot: (root: string) => base.checkAgentRoot(root),
      check: (op: FenceOp) => base.check(op, context),
      policy: () => base.policy(context),
    };
  }

  watch(fn: () => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  /** Follows the plugin registry's development folders (B's `PluginFolders.devFolderPaths()` and
   *  `onDevFoldersChanged()`, #197): the set is replaced on each change, and watchers are told. Returns the stop. */
  followDevFolders(source: { devFolderPaths(): readonly string[]; onDevFoldersChanged(fn: () => void): () => void }): () => void {
    const sync = () => {
      const next = [...new Set(source.devFolderPaths().map((p) => this.#canonical(p)))];
      if (next.length === this.#devFolders.length && next.every((p, i) => p === this.#devFolders[i])) return;
      this.#devFolders = next;
      this.#listeners.emit();
    };
    sync();
    return source.onDevFoldersChanged(sync);
  }

  /** A development folder was turned on (§5.6). */
  addDevFolder(path: string): void {
    const p = this.#canonical(path);
    if (this.#devFolders.includes(p)) return;
    this.#devFolders = [...this.#devFolders, p];
    this.#listeners.emit();
  }

  removeDevFolder(path: string): void {
    const p = this.#canonical(path);
    const next = this.#devFolders.filter((d) => d !== p);
    if (next.length === this.#devFolders.length) return;
    this.#devFolders = next;
    this.#listeners.emit();
  }
}

/** Join under the MOSS home in the home's own form (backslashes on Windows, unless the home is POSIX-style). */
function joinHome(mossHome: string, os: Os, ...parts: string[]): string {
  const p = os === "windows" && !mossHome.startsWith("/") ? win32 : posix;
  return p.join(mossHome, ...parts);
}

/** `isInside` over folded, `/`-separated paths (a Windows drive path has no leading `/`; `..` stays to `judge`). */
function inside(path: string, root: string, os: Os): boolean {
  const p = foldPath(path, os), r = foldPath(root, os);
  return p === r || p.startsWith(r.endsWith("/") ? r : `${r}/`);
}

/** A Windows path with its device prefix (`\\?\`, `\\.\`, and the NT `\??\` that Bun also opens) taken off:
 *  `C:\…` for a drive, `\\server\share\…` for `UNC\`. Null for anything else behind a prefix (`GLOBALROOT`, a
 *  volume GUID, a pipe or a device), and for a prefixed path with a `.` or `..` component, which Windows passes
 *  through unresolved (#205's B1 and check 2). A path without a prefix is returned as it is. */
export function windowsLocalForm(raw: string): string | null {
  const m = /^(?:[\\/]{2}[?.]|\\\?\?)[\\/](.*)$/s.exec(raw);
  if (!m) return raw;
  const rest = m[1]!;
  if (rest.split(/[\\/]/).some((c) => c === "." || c === "..")) return null;
  if (/^[A-Za-z]:([\\/]|$)/.test(rest)) return rest;
  const unc = /^UNC[\\/](.+)$/i.exec(rest);
  if (unc) return `\\\\${unc[1]}`;
  return null;
}

/** A drive path (`C:\…`) or a share path (`\\server\share\…`), nothing else. */
export function isWindowsDiskForm(p: string): boolean {
  return /^[A-Za-z]:([\\/]|$)/.test(p) || /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+/.test(p);
}

/** The names this computer answers to on a share path: localhost, loopback addresses, its NetBIOS and DNS names. */
function thisComputersNames(): Set<string> {
  const os = require("node:os") as typeof import("node:os");
  const names = new Set(["localhost", ".", "::1", "0:0:0:0:0:0:0:1", "[::1]"]);
  const host = machineName().toLowerCase();
  names.add(host);
  names.add(host.split(".")[0]!);
  const cn = process.env.COMPUTERNAME?.toLowerCase();
  if (cn) names.add(cn);
  const dns = process.env.USERDNSDOMAIN?.toLowerCase();
  if (cn && dns) names.add(`${cn}.${dns}`);
  for (const addrs of Object.values(os.networkInterfaces())) for (const a of addrs ?? []) names.add(a.address.toLowerCase());
  return names;
}

/** A `\\server\share` path to an admin share (`X$`, anywhere), or to any share on this computer (#205's check 3). */
export function isRefusedShare(p: string, names: () => Set<string> = thisComputersNames): boolean {
  const m = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(p);
  if (!m) return false;
  const server = unmapIpv4(m[1]!.toLowerCase().replace(/^\[|\]$/g, "")), share = m[2]!;
  if (share.endsWith("$")) return true;
  if (/^127\./.test(server) || server.endsWith(".ipv6-literal.net") || server === "localhost" || server.startsWith("localhost.")) return true;
  return names().has(server);
}

/** An IPv4-mapped IPv6 address (`::ffff:192.168.1.5`, `::ffff:c0a8:105`, `0:0:0:0:0:ffff:…`) as the IPv4 address it
 *  maps, so a mapped form of one of this computer's addresses is known by the same name (#205's check 4 note). */
export function unmapIpv4(server: string): string {
  const m = /^(?:0{0,4}:){1,6}ffff:(.+)$/.exec(server);
  if (!m) return server;
  const tail = m[1]!;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) return tail;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hex) return server;
  const a = parseInt(hex[1]!, 16), b = parseInt(hex[2]!, 16);
  return [a >> 8, a & 255, b >> 8, b & 255].join(".");
}
