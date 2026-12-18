// The bundled plugins on a server install (#244, the controller's ruling (a) and the per-target tarball ruling): a
// server's daemon lives at `<home>/bin/daemon/moss-core` and its bundled plugins at `<home>/bin/plugins`, the folder
// core's `bundledPluginsDir` finds beside it. Each core embeds the manifest of the plugins it was built with
// (packages/core/src/bundled-plugins-dir.ts), and the registry trusts a bundled file only when its bytes are that
// manifest's; this module only makes the folder hold that tree, so the plugins are there to be trusted.
//
// The tree comes from the release whose tag is the core's version (`releases/tags/v<version>`, its channel checked),
// as the daemon itself and plain Bun do, checked in the same order and stopping at the first thing that fails:
//   1. the update file (`<channel>-plugins-<target>.yml`) and its signature, before a byte of it is read; it must name
//      exactly `moss-plugins-<version>-<target>.tar.gz` for the core's own version
//   2. the tarball, streamed to a file beside the folder (`<staging>.download`, at most its signed size, hashed as it
//      comes): its signature over that hash, then its SHA-512 and size against the update file, before a byte of it
//      is unpacked
//   3. unpacked as it streams from that file (packages/update-feed's strict `readTarball`: regular files, plain
//      portable paths, no duplicates), each file written into the staging folder and flushed as it comes and hashed on
//      the way; the measured manifest's text must hash to the one the core carries, and the file read must be the one
//      checked in step 2
// Then the staging folder is measured again from disk and flushed, and swapped in whole (durable.ts's steps, so a
// power cut leaves a whole folder at one of the names below). Nothing along the way holds the tarball, the tar or a
// whole file in memory, so the plugins' weight doesn't decide whether a small server can take them. Any failure
// removes the staging folder and the download; the folder in place is never touched before the swap.
//
// Names beside `<home>/bin/plugins`:
//   .new    a self-update's staged tree (self-update.ts), against the NEW core's manifest
//   .old    the tree before a self-update's swap, kept until a good boot (a rollback puts it back); never removed
//           while `<home>/update/boot.json` still watches an update
//   .fetch  the start-time refetch's staging folder (its own name: it never meets a self-update's `.new`)
//   .bad    a folder set aside by a recovery or a rollback
//   <staging>.download  the tarball as it was downloaded (`.new.download`, `.fetch.download`), removed when the
//           staging ends, whatever its end
// At each start, before the registry reads anything (`recoverServerPlugins`): a folder that doesn't measure to this
// core's manifest is replaced by `.new` or `.old` when either does, with no download. Only then, and after the daemon
// is up, is the tree fetched (`ensureServerPlugins`), with a back-off on failure (`<home>/update/plugins-fetch.json`).
// Every step that touches the folder runs in one `PluginsLock`, and the self-update starts only after the start-time
// refetch settled; a refetch never swaps once the update gate committed a restart.
import { createHash, type Hash } from "node:crypto";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { formatBundledManifest, type BundledEntry, type BundledManifest } from "@waifucave/moss-core";
import {
  parsePluginsFeed, plainRelativePath, pluginsFeedFile, pluginsTarballFile, readTarball, SIGNATURE_SUFFIX, verifyFeed, verifyFeedDigest,
  type CoreFeed, type CoreTarget, type FeedChannel, type TarballEntry,
} from "@waifucave/moss-update-feed";
import { flush, realOps, syncDir, type DurableOps } from "./durable";
import { httpFetch, MAX_FEED_BYTES, UPDATE_REPO, type Fetcher } from "./self-update";

/** Where a server install keeps its bundled plugins: `<home>/bin/plugins`, beside `<home>/bin/daemon/`. */
export function serverPluginsDir(home: string): string {
  return join(home, "bin", "plugins");
}

/** The SHA-256 (hex) of a manifest's one text form: what a core's `__bundled-manifest` prints and a tree must match. */
export function manifestSha256(m: BundledManifest): string {
  return createHash("sha256").update(formatBundledManifest(m)).digest("hex");
}

/** The tree at `dir` measured as core's `measureBundledTree` (packages/core/src/bundled-plugins-dir.ts) measures it
 *  (every regular file by its plain portable relative path; a symlink or anything else refused, never followed), each
 *  file read a piece at a time rather than whole: a big file of the tree costs no more memory than a small one. Kept
 *  here so core's stays as it is; test/plugins-install.test.ts ("the folder is measured a piece at a time, as core
 *  measures it") holds the two to the same manifest. */
export function measureTree(dir: string): BundledManifest {
  const files: Record<string, BundledEntry> = {};
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const walk = (rel: string): void => {
    for (const name of readdirSync(rel === "" ? dir : join(dir, rel)).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      const path = join(dir, r);
      const st = lstatSync(path);
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) {
        if (!plainRelativePath(r)) throw new Error(`${r}: not a plain relative path every OS can hold`);
        const hash = createHash("sha256");
        let size = 0;
        const fd = openSync(path, "r");
        try {
          for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) {
            hash.update(buf.subarray(0, n));
            size += n;
          }
        } finally {
          closeSync(fd);
        }
        files[r] = { sha256: hash.digest("hex"), size };
      } else throw new Error(`${path} is ${st.isSymbolicLink() ? "a symlink" : "not a regular file"}: the bundled tree holds regular files only`);
    }
  };
  walk("");
  return { files };
}

/** The SHA-256 of the manifest the tree at `dir` measures to, or undefined when there is no tree or it can't be
 *  measured (a symlink, a file that can't ship). */
export function treeManifestSha256(dir: string): string | undefined {
  try {
    return existsSync(dir) ? manifestSha256(measureTree(dir)) : undefined;
  } catch {
    return undefined;
  }
}

/** One GET's body as it streams, or undefined on anything but a 200 or a declared length over `maxBytes`. The reader
 *  stops it once more than `maxBytes` came. */
export type Opener = (url: string, opts: { maxBytes: number }) => Promise<AsyncIterable<Uint8Array> | Iterable<Uint8Array> | undefined>;

/** How long one tarball's download may take, start to end. */
export const DOWNLOAD_TIMEOUT_MS = 60 * 60 * 1000;

export const httpOpen: Opener = async (url, opts) => {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "moss-core" }, redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    const declared = Number(r.headers.get("content-length") ?? NaN);
    if (!r.ok || r.body === null || (Number.isFinite(declared) && declared > opts.maxBytes)) {
      await r.body?.cancel().catch(() => {});
      return undefined;
    }
    return r.body;
  } catch {
    return undefined;
  }
};

function writeAll(fd: number, bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at);
}

/** Streams `url` into the file `to` (made new), hashing it on the way: its SHA-512 and size, or undefined when it
 *  could not be read or ran over `maxBytes` (the download stops there). */
async function downloadTo(open: Opener, url: string, to: string, maxBytes: number): Promise<{ sha512: Buffer; size: number } | undefined> {
  const body = await open(url, { maxBytes });
  if (body === undefined) return undefined;
  const hash = createHash("sha512");
  let size = 0;
  // A failed write (a full disk) is said as it is; a failed read is the download's.
  let writeError: unknown;
  const fd = openSync(to, "wx");
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > maxBytes) return undefined;
      hash.update(chunk);
      try {
        writeAll(fd, chunk);
      } catch (err) {
        writeError = err;
        throw err;
      }
    }
  } catch (err) {
    if (writeError !== undefined) throw new Error(`the download could not be written: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  } finally {
    closeSync(fd);
  }
  return { sha512: hash.digest(), size };
}

/** The open file `fd` a piece at a time from where it stands, each piece added to `hash` as it passes (the caller
 *  opens and closes it, so it is closed before the file is removed, Windows included). */
function* hashedPieces(fd: number, hash: Hash): Generator<Uint8Array> {
  for (;;) {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    const n = readSync(fd, buf, 0, buf.length, null);
    if (n === 0) return;
    const piece = buf.subarray(0, n);
    hash.update(piece);
    yield piece;
  }
}

/** One at a time: every step that touches `<home>/bin/plugins` (the start's recovery and refetch, a self-update's
 *  staging and swap) runs through the daemon's one lock. */
export class PluginsLock {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.#tail.then(fn, fn);
    this.#tail = next.catch(() => {});
    return next;
  }
}

export interface PluginsDeps {
  /** `<home>/bin/plugins` (`serverPluginsDir`). */
  dir: string;
  /** The core's version: the release whose tarball it takes. */
  version: string;
  /** The SHA-256 of the manifest text the core carries; undefined when it carries none (nothing can be installed). */
  manifestSha256: string | undefined;
  target: CoreTarget;
  channel: FeedChannel;
  publicKey?: string | null;
  repo?: string;
  /** The release's listing, the update file and the signatures (small, read whole); the network but in tests. */
  fetch?: Fetcher;
  /** The tarball, as it streams: the network (`httpOpen`) but in tests, which serve it from memory in pieces. */
  open?: Opener;
  ops?: DurableOps;
  log(line: string): void;
}

export type PluginsResult =
  | { kind: "in place" }
  | { kind: "recovered"; from: ".new" | ".old" }
  | { kind: "installed"; version: string; files: number }
  | { kind: "refused"; why: string };

interface ReleaseAsset { name: string; browser_download_url: string }
interface Release { tag_name: string; draft: boolean; prerelease: boolean; assets: ReleaseAsset[] }

/**
 * Fetches, checks and writes the core's bundled plugins to `staged` (default `<dir>.new`), each file flushed, then the
 * folder measured from disk to the manifest the core carries and flushed: the files written, or why not. The tarball
 * is streamed to `<staged>.download` and unpacked from there as it streams, so nothing is held whole. Never throws; on
 * any failure `staged` is removed, and the download always is.
 */
export async function stageServerPlugins(d: PluginsDeps, staged = `${d.dir}.new`): Promise<{ files: number } | { why: string; final?: boolean }> {
  const download = `${staged}.download`;
  // A download a crash left behind is never of use: gone before anything else, whatever this call comes to.
  try { rmSync(download, { force: true }); } catch { /* removed again below, before it is written */ }
  let fd: number | undefined, readFd: number | undefined;
  /** Whether `staged` is this call's own (made in step 3), and whether it is finished: one not finished is removed. */
  let unpacking = false, finished = false;
  try {
    if (d.manifestSha256 === undefined) return { why: "this core carries no bundled-plugins manifest" };
    const get = (url: string, maxBytes: number, accept?: string) => (d.fetch ?? httpFetch)(url, { maxBytes, ...(accept ? { accept } : {}) });
    const verify = (name: string, bytes: Uint8Array, sig: Uint8Array | undefined) => {
      const text = sig === undefined ? undefined : new TextDecoder().decode(sig);
      return d.publicKey === undefined ? verifyFeed(name, bytes, text) : verifyFeed(name, bytes, text, d.publicKey);
    };
    const open: Opener = d.open ?? (d.fetch === undefined ? httpOpen : async (url, opts) => {
      const bytes = await d.fetch!(url, opts);
      return bytes === undefined ? undefined : [bytes];
    });
    const feedName = pluginsFeedFile(d.channel, d.target);
    const tarName = pluginsTarballFile(d.version, d.target);
    // The release tagged with the core's own version, and nothing else: its tag, and its channel.
    const tag = `v${d.version}`;
    const body = await get(`https://api.github.com/repos/${d.repo ?? UPDATE_REPO}/releases/tags/${tag}`, 4 * 1024 * 1024, "application/vnd.github+json");
    let release: Release | undefined;
    try {
      release = body === undefined ? undefined : (JSON.parse(new TextDecoder().decode(body)) as Release);
    } catch {
      release = undefined;
    }
    if (release === undefined || typeof release !== "object" || release === null) return { why: `release ${tag} could not be read` };
    if (release.tag_name !== tag || release.draft) return { why: `release ${tag} is not a published release of that tag` };
    if (d.channel === "latest" && release.prerelease) return { why: `release ${tag} is a beta, and this server takes latest` };
    if (!Array.isArray(release.assets)) return { why: `release ${tag} lists no files` };
    const asset = (name: string) => release!.assets.find((a) => a?.name === name)?.browser_download_url;
    if (asset(feedName) === undefined || asset(tarName) === undefined) return { why: `release ${tag} carries no ${tarName}` };
    // 1. The update file's signature, before a byte of it is read.
    const feedBytes = await get(asset(feedName)!, MAX_FEED_BYTES);
    if (feedBytes === undefined) return { why: `${feedName} could not be read (or is over ${MAX_FEED_BYTES} bytes)` };
    const feedSig = asset(`${feedName}${SIGNATURE_SUFFIX}`);
    const feedVerdict = verify(feedName, feedBytes, feedSig === undefined ? undefined : await get(feedSig, MAX_FEED_BYTES));
    // What the release itself holds is refused `final`: the same version would be refused the same way again.
    if (!feedVerdict.ok) return { why: `${feedName}: ${feedVerdict.reason}`, final: true };
    let feed: CoreFeed;
    try {
      feed = parsePluginsFeed(new TextDecoder().decode(feedBytes));
    } catch (err) {
      return { why: `${feedName}: ${(err as Error).message}`, final: true };
    }
    if (feed.version !== d.version || feed.file !== tarName) return { why: `${feedName} names ${feed.file}, not ${tarName}`, final: true };
    // 2. The tarball, streamed to a file beside the folder (at most its signed size), hashed as it came: its
    //    signature, then its SHA-512 and size, before a byte of it is unpacked.
    mkdirSync(dirname(staged), { recursive: true });
    rmSync(download, { recursive: true, force: true });
    const got = await downloadTo(open, asset(tarName)!, download, feed.size);
    if (got === undefined) return { why: `${tarName} could not be read (or is over its ${feed.size} bytes)` };
    const tarSig = asset(`${tarName}${SIGNATURE_SUFFIX}`);
    const sigBytes = tarSig === undefined ? undefined : await get(tarSig, MAX_FEED_BYTES);
    const sigText = sigBytes === undefined ? undefined : new TextDecoder().decode(sigBytes);
    const tarVerdict = d.publicKey === undefined ? verifyFeedDigest(tarName, got.sha512, sigText) : verifyFeedDigest(tarName, got.sha512, sigText, d.publicKey);
    if (!tarVerdict.ok) return { why: `${tarName}: ${tarVerdict.reason}`, final: true };
    if (got.sha512.toString("base64") !== feed.sha512 || got.size !== feed.size) return { why: `${tarName}'s sha512 or size doesn't match ${feedName}`, final: true };
    // 3. Unpacked from that file as it streams, each file written into the staging folder, flushed and hashed on the
    //    way; then the whole measured against the core's manifest, and the bytes read against the bytes checked.
    unpacking = true;
    rmSync(staged, { recursive: true, force: true });
    mkdirSync(staged, { recursive: true });
    const measured: Record<string, BundledEntry> = {};
    const dirs = new Set<string>([staged]);
    const reread = createHash("sha512");
    let entry: TarballEntry | undefined, path = "", hash = createHash("sha256"), size = 0;
    try {
      readFd = openSync(download, "r");
      await readTarball(hashedPieces(readFd, reread), {
        file: (e) => {
          entry = e;
          path = join(staged, ...e.path.split("/"));
          mkdirSync(dirname(path), { recursive: true });
          for (let p = dirname(path); p.length > staged.length; p = dirname(p)) dirs.add(p);
          fd = openSync(path, "wx", e.executable ? 0o755 : 0o644);
          hash = createHash("sha256");
          size = 0;
        },
        data: (bytes) => {
          writeAll(fd!, bytes);
          hash.update(bytes);
          size += bytes.length;
        },
        end: () => {
          flush(fd!);
          closeSync(fd!);
          fd = undefined;
          if (process.platform !== "win32") chmodSync(path, entry!.executable ? 0o755 : 0o644);
          measured[entry!.path] = { sha256: hash.digest("hex"), size };
        },
      });
    } catch (err) {
      // The tarball's own rules (a path, a type, a duplicate, the bounds, the gzip stream) are the release's; a system
      // error writing a file (a full disk: it carries a code) may pass.
      return { why: `${tarName}: ${(err as Error).message}`, ...((err as { code?: unknown }).code === undefined ? { final: true } : {}) };
    }
    if (!reread.digest().equals(got.sha512)) return { why: `${tarName} changed on disk between its check and its unpacking` };
    if (manifestSha256({ files: measured }) !== d.manifestSha256) return { why: `${tarName} isn't the tree this core's manifest names`, final: true };
    // Each folder flushed (its entries), then the whole measured again from what is on disk.
    for (const p of [...dirs].sort((a, b) => b.length - a.length)) syncDir(p);
    if (treeManifestSha256(staged) !== d.manifestSha256) return { why: `${staged} doesn't measure to the core's manifest once written` };
    finished = true;
    return { files: Object.keys(measured).length };
  } catch (err) {
    return { why: err instanceof Error ? err.message : String(err) };
  } finally {
    // Every handle closed before anything is removed (Windows removes no open file).
    for (const open of [fd, readFd]) if (open !== undefined) try { closeSync(open); } catch { /* best effort */ }
    try { rmSync(download, { force: true }); } catch { /* best effort */ }
    if (unpacking && !finished) try { rmSync(staged, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/**
 * `from` (a staged, flushed folder) takes `dir`'s place in two renames: the folder there goes to `aside` first (an
 * earlier `aside` is removed), then `from` to `dir`; if the second fails, the first is put back. Each rename is atomic and the parent folder is flushed after them, so a power cut leaves a whole tree
 * at `dir`, or at `aside` and `from`, which the next start's recovery takes back. A failed rename puts `dir` back and
 * throws. `.old` is the aside a self-update keeps for a rollback (`swapPluginsIn(dir, true)`). Once `from` is in place,
 * a failure to flush the parent folder doesn't undo it: it is returned (swapped, flush failed), else undefined.
 */
export function swapPluginsIn(dir: string, keepOld: boolean, ops: DurableOps = realOps, from = `${dir}.new`, aside = keepOld ? `${dir}.old` : `${dir}.bad`): string | undefined {
  ops.rm(aside);
  const had = existsSync(dir);
  if (had) ops.rename(dir, aside);
  try {
    ops.rename(from, dir);
  } catch (err) {
    if (had) ops.rename(aside, dir);
    throw err;
  }
  let flushed: string | undefined;
  try {
    ops.syncDir(dirname(dir));
  } catch (err) {
    flushed = err instanceof Error ? err.message : String(err);
  }
  if (!keepOld) ops.rm(aside);
  return flushed;
}

export interface RecoverDeps {
  dir: string;
  manifestSha256: string | undefined;
  /** Whether `<home>/update/boot.json` watches an update now: `.old` is the rollback's then, never removed. */
  watching: boolean;
  ops?: DurableOps;
  log(line: string): void;
}

/**
 * The start's local recovery, before anything reads the folder: when `dir` doesn't measure to this core's manifest
 * and `<dir>.new` or `<dir>.old` does (a power cut in a self-update's swap or a rollback, or a rollback with no
 * plugins step behind it), that copy takes its place, the one there set aside as `.bad`. Undefined when nothing was
 * to be done or nothing local matches. Never throws.
 */
export function recoverServerPlugins(d: RecoverDeps): PluginsResult | undefined {
  try {
    if (d.manifestSha256 === undefined || treeManifestSha256(d.dir) === d.manifestSha256) return undefined;
    // While an update is watched, `.old` is the rollback's copy: left where it is.
    for (const suffix of d.watching ? ([".new"] as const) : ([".new", ".old"] as const)) {
      const candidate = `${d.dir}${suffix}`;
      if (treeManifestSha256(candidate) !== d.manifestSha256) continue;
      // While an update is watched, the folder replaced is the old version's: it is kept as `.old` (the rollback's),
      // unless a `.old` is there already, which stays, and it goes to `.bad`.
      const keep = d.watching && !existsSync(`${d.dir}.old`);
      const flushed = swapPluginsIn(d.dir, keep, d.ops ?? realOps, candidate, keep ? `${d.dir}.old` : `${d.dir}.bad`);
      d.log(`bundled plugins: ${candidate} measures to this core's manifest and took ${d.dir}'s place${flushed === undefined ? "" : ` (but flushing the folder failed: ${flushed})`}`);
      return { kind: "recovered", from: suffix };
    }
    return undefined;
  } catch (err) {
    d.log(`bundled plugins: the local recovery failed: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** The start-time refetch's back-off record (`<home>/update/plugins-fetch.json`): failures so far, and when the next
 *  try may be. */
interface FetchBackoff { version: string; failures: number; until: number }
export const FETCH_BACKOFF_MS = 15 * 60 * 1000;
const MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;

export function fetchBackoffFile(home: string): string {
  return join(home, "update", "plugins-fetch.json");
}

function readBackoff(file: string): FetchBackoff | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as FetchBackoff;
    return typeof v.version === "string" && typeof v.failures === "number" && typeof v.until === "number" ? v : undefined;
  } catch {
    return undefined;
  }
}

export interface EnsureDeps extends PluginsDeps {
  home: string;
  /** Whether the update gate committed a restart: the refetch then never swaps. */
  committed(): boolean;
  now?(): number;
}

/**
 * The start-time refetch, after the daemon is up: puts the core's bundled plugins in `d.dir` unless they are there
 * already (the tree measures to its manifest), staged in `<dir>.fetch` (never a self-update's `.new`), with a back-off
 * on failure that a marker keeps across restarts. Never swaps once the update gate committed a restart.
 */
export async function ensureServerPlugins(d: EnsureDeps): Promise<PluginsResult> {
  // What a crash left of an earlier refetch or download (`.fetch`, `.fetch.download`, `.new.download`) goes first, on
  // every path, the folder in place or not. A self-update's `.new` stays: the start's recovery may need it.
  for (const left of [`${d.dir}.fetch`, `${d.dir}.fetch.download`, `${d.dir}.new.download`]) {
    try { rmSync(left, { recursive: true, force: true }); } catch { /* best effort; the staging removes them again */ }
  }
  if (d.manifestSha256 !== undefined && treeManifestSha256(d.dir) === d.manifestSha256) {
    rmSync(fetchBackoffFile(d.home), { force: true });
    return { kind: "in place" };
  }
  const now = (d.now ?? Date.now)();
  const backoff = readBackoff(fetchBackoffFile(d.home));
  if (backoff !== undefined && backoff.version === d.version && now < backoff.until) {
    return { kind: "refused", why: `fetching ${d.version}'s plugins failed ${backoff.failures} time(s); tried again after ${new Date(backoff.until).toISOString()}` };
  }
  const staging = `${d.dir}.fetch`;
  const staged = await stageServerPlugins(d, staging);
  const failed = (why: string): PluginsResult => {
    const failures = backoff !== undefined && backoff.version === d.version ? backoff.failures + 1 : 1;
    const wait = Math.min(MAX_BACKOFF_MS, FETCH_BACKOFF_MS * 2 ** (failures - 1));
    try {
      mkdirSync(dirname(fetchBackoffFile(d.home)), { recursive: true });
      const tmp = `${fetchBackoffFile(d.home)}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ version: d.version, failures, until: now + wait })}\n`);
      renameSync(tmp, fetchBackoffFile(d.home));
    } catch { /* the back-off is best effort */ }
    return { kind: "refused", why };
  };
  if ("why" in staged) return failed(staged.why);
  if (d.committed()) {
    rmSync(staging, { recursive: true, force: true });
    return { kind: "refused", why: "an update's restart is under way; the folder is left to it" };
  }
  try {
    const flushed = swapPluginsIn(d.dir, false, d.ops ?? realOps, staging, `${d.dir}.bad`);
    if (flushed !== undefined) d.log(`bundled plugins: swapped in, but flushing the folder failed: ${flushed}`);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    return failed(`the swap failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  rmSync(fetchBackoffFile(d.home), { force: true });
  d.log(`bundled plugins ${d.version} are in place at ${d.dir} (${staged.files} files)`);
  return { kind: "installed", version: d.version, files: staged.files };
}
