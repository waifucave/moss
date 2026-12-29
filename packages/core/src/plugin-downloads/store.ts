// The engine's store of plugins' pinned downloads (the manifest's `downloads`; the plugin API's `downloads.*`).
//
// * A download is fetched when its plugin first asks (`fetch`), never in the background, streamed to a temp file under
//   `<home>/run/plugin-downloads/.tmp/` and hashed on the way (`fetch.ts`). Bytes past its pinned `size`, or a body that
//   ends short of it, refuse it; so does a SHA-256 that isn't the pinned one. Nothing is unpacked before both match.
// * Unpacked (`unpack.ts`) into a staging folder beside its final one, `.moss-download.json` written, then renamed into
//   place: `<plugin id>/<name>/<sha256>/` is either whole or absent, so "ready" is read from the disk and survives a
//   restart. Once a new version is in place, the name's other versions are removed.
// * Two calls for the same download share one fetch; a failed one is remembered (its reason, for `status`) until the
//   next `fetch` tries again. A plugin's removal stops its fetches and removes its folder. A name its loaded manifest no
//   longer declares is an orphan: `dropUndeclared` removes that name's folder (never anything outside the plugin's own).
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { copyFile, lstat, readdir, rm } from "node:fs/promises";
import { isAbsolute, join, normalize, relative } from "node:path";
import { DOWNLOAD_READ_MAX_BYTES, type Download } from "@waifucave/moss-plugin-sdk";
import { ContractError } from "../contracts/common";
import { during } from "../loop-watch";
import type { FetchLimits } from "../registry/indexes/client";
import type { PlatformFetch } from "../plugin-host/pinned-fetch";
import { streamDownload } from "./fetch";
import { checkDownloadProgram, type DownloadProgram } from "./program";
import { DOWNLOAD_FILES, DOWNLOAD_STAMP, downloadBase, downloadFilesFolder, downloadFolder, downloadNameFolder, downloadsTmp, pluginDownloadsFolder } from "./paths";
import { unpackDownload, type PlacedFile } from "./unpack";

/** What a leftover temp file or staging folder must be older than to be swept (a younger one may still be filling). */
const STALE_MS = 60 * 60_000;
const SHA256_RE = /^[0-9a-f]{64}$/;

export type DownloadState = "absent" | "fetching" | "ready" | "failed";
export interface DownloadStatusView { state: DownloadState; size: number; got?: number; error?: string; base?: string }

/** `.moss-download.json`. `mtimes`: each file's modification time when it was placed, by its path, so a program in it
 *  is started only while it is still the file that was checked (`program.ts`). */
export interface DownloadStamp { v: 1; name: string; url: string; sha256: string; size: number; unpack: Download["unpack"]; root?: string; files: PlacedFile[]; mtimes?: Record<string, number> }

export interface PluginDownloadsOptions {
  carriedPreview?: string;
  home: string;
  /** The pinned https fetch by default; tests pass their own seam (a loopback server behind an https name). */
  platform?: PlatformFetch;
  limits?: FetchLimits;
  /** The wait before a server that is briefly unwell is asked again; a real one by default. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

interface Flight { got: number; promise: Promise<{ base: string }>; abort: AbortController; /** When it started, in the store's own count: a removal stops the flights started before it began, never after. */ seq: number }

/** A download's identity as placed: its hash, and how it is laid out (`unpack`, `root`). A change to any is another copy. */
type Identity = Pick<Download, "sha256" | "unpack" | "root">;
const layoutOf = (d: Identity) => `${d.unpack}\u0000${d.root ?? ""}`;
const keyOf = (pluginId: string, name: string, d: Identity) => `${pluginId}\u0000${name}\u0000${d.sha256}\u0000${layoutOf(d)}`;

/** The bytes of the files under a folder, links counted as links (never followed); read off the engine's thread. */
async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) total += await folderBytes(p);
      else total += (await lstat(p)).size;
    }
  } catch { /* what cannot be read is not counted */ }
  return total;
}

/** The download names a plugin's manifest declares, from the record the registry holds: undefined when the manifest did not load or the
 *  plugin was refused (nothing is dropped then), else every name it lists whatever the platform. */
export function declaredDownloadNames(record: { manifest?: { downloads?: Record<string, unknown> } | undefined; state?: string } | undefined): string[] | undefined {
  if (record === undefined || record.manifest === undefined || record.state === "invalid") return undefined;
  return Object.keys(record.manifest.downloads ?? {});
}

export class PluginDownloads {
  readonly #o: PluginDownloadsOptions;
  readonly #flights = new Map<string, Flight>();
  readonly #failed = new Map<string, string>();
  /** Pins whose stamp was read and matched once: a page's polls then look only that it is still there. */
  readonly #known = new Set<string>();
  /** A plugin's removal in progress (`forget`), which its new fetches wait for, so its folder goes before they write. */
  readonly #forgetting = new Map<string, Promise<void>>();
  /** How many removals each plugin has had (`forget`), so a fetch asked before one is cancelled by it. */
  readonly #removals = new Map<string, number>();
  /** A count of the flights started, so a removal knows which were there before it. */
  #seq = 0;

  constructor(o: PluginDownloadsOptions) {
    this.#o = o;
  }

  /** The folder `/_x/<plugin id>/<name>/` serves for this pin (whether or not it is there yet). */
  filesFolder(pluginId: string, name: string, d: Pick<Download, "sha256">): string {
    return downloadFilesFolder(this.#o.home, pluginId, name, d.sha256);
  }

  /** Whether this pin's folder is in place: its stamp names the same hash, unpack and root, and its files folder is there.
   *  A copy of the same hash laid out by another `unpack` or `root` isn't ready, and is removed (the app would serve its
   *  old layout under the same path); the next `fetch` places it again. */
  ready(pluginId: string, name: string, d: Identity): boolean {
    if (!SHA256_RE.test(d.sha256)) return false;
    const dir = downloadFolder(this.#o.home, pluginId, name, d.sha256);
    const key = keyOf(pluginId, name, d);
    if (this.#known.has(key)) {
      if (existsSync(join(dir, DOWNLOAD_STAMP))) return true;
      this.#known.delete(key);
    }
    try {
      const stamp = JSON.parse(readFileSync(join(dir, DOWNLOAD_STAMP), "utf8")) as { sha256?: unknown; name?: unknown; unpack?: unknown; root?: unknown };
      const same = stamp.sha256 === d.sha256 && stamp.name === name;
      const laidOut = stamp.unpack === d.unpack && (stamp.root ?? undefined) === (d.root ?? undefined);
      if (same && !laidOut && !this.#flights.has(key)) {
        this.#o.log?.(`downloads: ${pluginId}'s ${name} was laid out by another unpack or root; it is placed again when fetched`);
        void rm(dir, { recursive: true, force: true }).catch(() => undefined);
        return false;
      }
      const ok = same && laidOut && lstatSync(join(dir, DOWNLOAD_FILES)).isDirectory();
      if (ok) this.#known.add(key);
      return ok;
    } catch {
      return false;
    }
  }

  status(pluginId: string, name: string, d: Download): DownloadStatusView {
    const key = keyOf(pluginId, name, d);
    const flight = this.#flights.get(key);
    if (flight !== undefined) return { state: "fetching", size: d.size, got: flight.got };
    if (this.ready(pluginId, name, d)) return { state: "ready", size: d.size, base: downloadBase(pluginId, name) };
    const error = this.#failed.get(key);
    if (error !== undefined) return { state: "failed", size: d.size, error };
    return { state: "absent", size: d.size };
  }

  /** A status check may place the local archive. It never initiates a network request. */
  async prepare(pluginId: string, name: string, d: Download): Promise<DownloadStatusView> {
    const current = this.status(pluginId, name, d);
    const dir = this.#o.carriedPreview;
    if (!dir || pluginId !== "preview" || name !== "baguette" || !SHA256_RE.test(d.sha256) || current.state !== "absent") return current;
    const archive = join(dir, d.sha256 + ".tar.gz");
    const removals = this.#removals.get(pluginId) ?? 0;
    if (!await lstat(archive).catch(() => undefined)) return current;
    await this.#fetch(pluginId, name, d, removals, archive).catch(() => {});
    return this.status(pluginId, name, d);
  }

  /** Fetches the download unless it is ready, sharing a fetch already running; resolves with its `base`. */
  fetch(pluginId: string, name: string, d: Download): Promise<{ base: string }> {
    return this.#fetch(pluginId, name, d, this.#removals.get(pluginId) ?? 0);
  }

  /** `fetch`, asked while the plugin had seen `removals` removals: one that waits (for a stopping fetch) is cancelled by a
   *  removal made after it was asked. */
  #fetch(pluginId: string, name: string, d: Download, removals: number, archive?: string): Promise<{ base: string }> {
    if ((this.#removals.get(pluginId) ?? 0) !== removals) return Promise.reject(new ContractError("failed", `${name} couldn't be downloaded: it was cancelled (its plugin was removed)`));
    if (this.ready(pluginId, name, d)) return Promise.resolve({ base: downloadBase(pluginId, name) });
    const key = keyOf(pluginId, name, d);
    const running = this.#flights.get(key);
    // A fetch of this very pin that is being stopped (the manifest flipped away and back) isn't joined: this one waits
    // for it to end, then fetches afresh.
    if (running !== undefined && running.abort.signal.aborted) return running.promise.catch(() => undefined).then(() => this.#fetch(pluginId, name, d, removals, archive));
    if (running !== undefined) return running.promise;
    // A fetch of another pin of the same name (the manifest changed since) is stopped: only the pin now may land.
    for (const [k, f] of this.#flights) if (k.startsWith(`${pluginId}\u0000${name}\u0000`)) f.abort.abort(new Error("its pinned hash changed"));
    this.#failed.delete(key);
    const abort = new AbortController();
    const flight: Flight = { got: 0, abort, promise: Promise.resolve({ base: "" }), seq: ++this.#seq };
    flight.promise = during("plugin download: fetch and place", () => this.#place(pluginId, name, d, abort.signal, (got) => { flight.got = got; }, archive)).then(
      () => {
        this.#flights.delete(key);
        return { base: downloadBase(pluginId, name) };
      },
      (err: unknown) => {
        this.#flights.delete(key);
        const why = (err instanceof Error ? err.message : String(err)).slice(0, 300);
        if (!abort.signal.aborted) this.#failed.set(key, why);
        this.#o.log?.(`downloads: ${pluginId}'s ${name} failed: ${why}`);
        throw new ContractError("failed", `${name} couldn't be downloaded: ${why}`);
      },
    );
    this.#flights.set(key, flight);
    return flight.promise;
  }

  /** One file of a ready download, for its plugin's host half (`downloads.read`): inside the folder of the hash pinned
   *  now, with the `/_x/` route's checks (no `..`, no empty part, no absolute path, no link out by real path), at most
   *  `DOWNLOAD_READ_MAX_BYTES`. Any kind of file. */
  read(pluginId: string, name: string, d: Download, path: string, encoding?: "utf8"): string | Uint8Array {
    if (!this.ready(pluginId, name, d)) throw new ContractError("refused", `${name} isn't ready: fetch it first (downloads.fetch)`, { reason: "not_ready" });
    if (path === "" || path.includes("\0") || path.includes("\\") || isAbsolute(path) || /^[A-Za-z]:/.test(path)) throw new ContractError("invalid", `${JSON.stringify(path.slice(0, 200))} isn't a relative path in ${name}`);
    const parts = path.split("/");
    if (parts.some((p) => p === ".." || p === "" || p === ".")) throw new ContractError("invalid", `${JSON.stringify(path.slice(0, 200))} isn't a plain path in ${name}`);
    const inside = (base: string, p: string) => { const rel = relative(base, p); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
    let real: string;
    let base: string;
    try {
      base = realpathSync(this.filesFolder(pluginId, name, d));
      const full = normalize(join(base, ...parts));
      if (!inside(base, full)) throw new Error("outside");
      real = realpathSync(full);
    } catch {
      throw new ContractError("not_found", `${name} has no file ${path}`);
    }
    if (!inside(base, real)) throw new ContractError("refused", `${path} in ${name} leads out of its folder`);
    let fd: number | undefined;
    try {
      fd = openSync(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      const st = fstatSync(fd);
      if (!st.isFile()) throw new ContractError("not_found", `${path} in ${name} isn't a file`);
      if (st.size > DOWNLOAD_READ_MAX_BYTES) throw new ContractError("refused", `${path} in ${name} is ${st.size} bytes; downloads.read answers at most ${DOWNLOAD_READ_MAX_BYTES}`);
      const bytes = new Uint8Array(st.size);
      let at = 0;
      while (at < st.size) {
        const n = readSync(fd, bytes, at, st.size - at, at);
        if (n <= 0) break;
        at += n;
      }
      const out = bytes.subarray(0, at);
      return encoding === "utf8" ? new TextDecoder().decode(out) : out;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** A program file of a ready download, for the engine to start as the person (`download:<name>/<path>` in
   *  `host.outside`): the file it placed, of the size and time it had then, reached through no link (`program.ts`). */
  program(pluginId: string, name: string, d: Pick<Download, "sha256">, path: string): DownloadProgram {
    if (!SHA256_RE.test(d.sha256)) throw new ContractError("refused", `the download ${name} isn't ready: fetch it first (downloads.fetch)`, { reason: "not_ready" });
    return checkDownloadProgram(this.#o.home, pluginId, name, d.sha256, path);
  }

  /** A removed plugin: its fetches stopped, its remembered failures and its folder gone (removed off the engine's thread;
   *  the promise settles once it is). */
  forget(pluginId: string): Promise<void> {
    // A child's id (`moss/<child>`) has a folder of its own (`moss/@<child>`), removed alone.
    // Its fetches there now are stopped at once (a fetch asked for right after sees them stopping, and starts afresh once
    // this removal is done), and their placements (an unpack between two entries, its staging being removed) are waited
    // for, so nothing of theirs is written after the folder goes.
    // Every flight started before this removal began, those started during an earlier removal included; none after.
    const mark = this.#seq;
    this.#removals.set(pluginId, (this.#removals.get(pluginId) ?? 0) + 1);
    const placing: Promise<unknown>[] = [];
    for (const [key, f] of [...this.#flights]) {
      if (!key.startsWith(`${pluginId}\u0000`) || f.seq > mark) continue;
      f.abort.abort(new Error("its plugin was removed"));
      placing.push(f.promise.catch(() => undefined));
    }
    const before = this.#forgetting.get(pluginId) ?? Promise.resolve();
    const done = before.then(() => this.#forget(pluginId, placing));
    this.#forgetting.set(pluginId, done);
    void done.finally(() => { if (this.#forgetting.get(pluginId) === done) this.#forgetting.delete(pluginId); });
    return done;
  }

  /** A plugin's loaded manifest names `declared` downloads: the folders in its own downloads folder of any other name are
   *  orphans (a download the manifest dropped) and are removed, each with one log line and its size. Only real folders of a
   *  download's name (a letter first: never a child's `@` folder or a dot folder) directly inside the plugin's folder; links
   *  inside are removed as links, never followed. A name being fetched is left, and a folder that cannot be removed (a
   *  program still running from it, an open file on Windows) is left and tried again the next time this is called. Call it
   *  only with the names of a manifest that loaded and was accepted. */
  async dropUndeclared(pluginId: string, declared: Iterable<string>, inUse: (name: string) => boolean = () => false): Promise<void> {
    await this.#forgetting.get(pluginId);
    const keep = new Set(declared);
    const base = pluginDownloadsFolder(this.#o.home, pluginId);
    let names: string[];
    try {
      names = readdirSync(base);
    } catch {
      return;
    }
    for (const name of names) {
      if (!/^[A-Za-z]/.test(name) || keep.has(name)) continue;
      // Something still runs from it (a server or program the engine keeps): left, and looked at again at the next start.
      if (inUse(name)) continue;
      if ([...this.#flights.keys()].some((k) => k.startsWith(`${pluginId}\u0000${name}\u0000`))) continue;
      const dir = join(base, name);
      try {
        if (!lstatSync(dir).isDirectory()) continue;
        const size = await folderBytes(dir);
        await rm(dir, { recursive: true, force: true });
        for (const key of [...this.#known]) if (key.startsWith(`${pluginId}\u0000${name}\u0000`)) this.#known.delete(key);
        this.#o.log?.(`downloads: dropped ${pluginId}'s ${name}, which its manifest no longer declares (${size} bytes)`);
      } catch (err) {
        this.#o.log?.(`downloads: ${pluginId}'s ${name} is no longer declared and was not removed (tried again later): ${(err as Error).message}`);
      }
    }
  }

  async #forget(pluginId: string, placing: readonly Promise<unknown>[]): Promise<void> {
    await Promise.all(placing);
    for (const key of [...this.#failed.keys()]) if (key.startsWith(`${pluginId}\u0000`)) this.#failed.delete(key);
    for (const key of [...this.#known]) if (key.startsWith(`${pluginId}\u0000`)) this.#known.delete(key);
    try {
      await rm(pluginDownloadsFolder(this.#o.home, pluginId), { recursive: true, force: true });
    } catch (err) {
      this.#o.log?.(`downloads: ${pluginId}'s downloads weren't removed: ${(err as Error).message}`);
    }
  }

  async #place(pluginId: string, name: string, d: Download, signal: AbortSignal, progress: (got: number) => void, archive?: string): Promise<void> {
    if (!SHA256_RE.test(d.sha256)) throw new Error("its pinned hash isn't a SHA-256");
    // A removal of its plugin in progress ends first: its folder goes, then this one is made.
    await this.#forgetting.get(pluginId);
    if (signal.aborted) throw new Error("it was cancelled");
    const tmpDir = downloadsTmp(this.#o.home);
    const parent = downloadNameFolder(this.#o.home, pluginId, name);
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    await this.#sweep(tmpDir);
    await this.#sweep(parent);
    const tag = randomBytes(8).toString("hex");
    const tmp = join(tmpDir, `${tag}.part`);
    const stage = join(parent, `.stage-${tag}`);
    try {
      let sha256: string;
      if (archive) {
        const file = await lstat(archive);
        if (!file.isFile() || file.size !== d.size) throw new Error("The bundled preview archive has the wrong size");
        await copyFile(archive, tmp, constants.COPYFILE_EXCL);
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of createReadStream(tmp, { signal })) {
          size += chunk.length;
          hash.update(chunk);
        }
        if (size !== d.size) throw new Error("The bundled preview archive changed size");
        sha256 = hash.digest("hex");
      } else ({ sha256 } = await streamDownload(d.url, { size: d.size, dest: tmp, signal, progress, again: { ...(this.#o.sleep !== undefined ? { sleep: this.#o.sleep } : {}), log: (line) => this.#o.log?.(`downloads: ${pluginId}'s ${name}: ${line}`) }, ...(this.#o.platform !== undefined ? { platform: this.#o.platform } : {}), ...(this.#o.limits !== undefined ? { limits: this.#o.limits } : {}) }));
      if (sha256 !== d.sha256) throw new Error(`its SHA-256 is ${sha256}, not the ${d.sha256} its manifest pins, so nothing was unpacked`);
      if (signal.aborted) throw new Error("it was cancelled");
      mkdirSync(stage, { mode: 0o700 });
      const files = await unpackDownload(tmp, d, join(stage, DOWNLOAD_FILES), stage, signal);
      // Each file's time as placed (a rename into place keeps it): a program in it runs only while it still matches.
      const mtimes: Record<string, number> = {};
      for (const f of files) mtimes[f.path] = statSync(join(stage, DOWNLOAD_FILES, ...f.path.split("/"))).mtimeMs;
      const stamp: DownloadStamp = { v: 1, name, url: d.url, sha256: d.sha256, size: d.size, unpack: d.unpack, ...(d.root !== undefined ? { root: d.root } : {}), files, mtimes };
      writeFileSync(join(stage, DOWNLOAD_STAMP), `${JSON.stringify(stamp, null, 2)}\n`, { mode: 0o600 });
      if (signal.aborted) throw new Error("it was cancelled");
      const final = downloadFolder(this.#o.home, pluginId, name, d.sha256);
      if (existsSync(final)) await rm(final, { recursive: true, force: true }); // a half-made or stale copy: never served (no stamp match)
      renameSync(stage, final);
      this.#o.log?.(`downloads: placed ${pluginId}'s ${name} (${files.length} files) at ${final}`);
      // Its other versions go.
      for (const other of readdirSync(parent)) if (SHA256_RE.test(other) && other !== d.sha256) await rm(join(parent, other), { recursive: true, force: true });
    } finally {
      await rm(tmp, { force: true });
      await rm(stage, { recursive: true, force: true });
    }
  }

  /** Temp files and staging folders a stopped fetch left, older than an hour. */
  async #sweep(dir: string): Promise<void> {
    const now = (this.#o.now ?? Date.now)();
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".part") && !name.startsWith(".stage-")) continue;
        const p = join(dir, name);
        try {
          if (now - statSync(p).mtimeMs > STALE_MS) await rm(p, { recursive: true, force: true });
        } catch { /* gone already */ }
      }
    } catch { /* nothing there */ }
  }
}
