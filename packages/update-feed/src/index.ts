// The update feed's signature (spec §3.1: the app and a server's daemon update only from a feed they can check).
// Each update file a release holds (`latest-mac.yml`, `beta.yml`, …, scripts/release/lib.ts) has an Ed25519
// signature in a `.sig` file beside it (base64), made at the owner's release step with the key in their login
// Keychain. What is signed is the file's name with its bytes (`signedMessage`): a beta file can't be put up under
// the latest name, nor one OS's under another's. The app's updater and the daemon's self-update check it before they read anything in the
// file, so a sha512 in it is trusted only once the file is: that covers the Linux AppImage, which has no OS signature
// check, and a release account someone else got into.
import { createGunzip, gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { UPDATE_FEED_PUBLIC_KEY } from "./key";

export { UPDATE_FEED_PUBLIC_KEY };

/** The signature's file: the update file's name with this after it. */
export const SIGNATURE_SUFFIX = ".sig";

/** Ed25519's SubjectPublicKeyInfo header, before the 32 raw bytes. */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function publicKeyFromRaw(rawBase64: string): KeyObject {
  const raw = Buffer.from(rawBase64, "base64");
  if (raw.length !== 32 || raw.toString("base64") !== rawBase64) throw new Error("an update feed key is 32 bytes in base64");
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

export function rawPublicKey(key: KeyObject): string {
  const der = key.export({ format: "der", type: "spki" });
  if (der.length !== 44 || !der.subarray(0, 12).equals(SPKI_PREFIX)) throw new Error("not an Ed25519 public key");
  return der.subarray(12).toString("base64");
}

/** A new key pair: the private half as PKCS#8 DER in base64 (for the Keychain alone), the public half raw. */
export function generateFeedKey(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync("ed25519");
  return { privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), publicKey: rawPublicKey(pair.publicKey) };
}

/** The daemon's own release targets (scripts/build-daemon.ts's): a server's daemon updates itself from these. */
export const CORE_TARGETS = ["darwin-arm64", "linux-x64", "linux-arm64", "windows-x64"] as const;
export type CoreTarget = (typeof CORE_TARGETS)[number];
export type FeedChannel = "latest" | "beta";

/** The daemon's update file for `target` on `channel` (`latest-core-linux-x64.yml`). */
export function coreFeedFile(channel: FeedChannel, target: CoreTarget): string {
  return `${channel}-core-${target}.yml`;
}

/** The daemon's binary in a release (`moss-core-1.2.3-linux-x64`, `…-windows-x64.exe`). */
export function coreBinaryFile(version: string, target: CoreTarget): string {
  return `moss-core-${version}-${target}${target === "windows-x64" ? ".exe" : ""}`;
}

/** Plain Bun for plugins' update file for `target` on `channel` (`latest-plugin-bun-linux-x64.yml`): what a server
 *  install fetches beside its daemon, and again when the daemon's Bun version changes. */
export function pluginBunFeedFile(channel: FeedChannel, target: CoreTarget): string {
  return `${channel}-plugin-bun-${target}.yml`;
}

/** Plain Bun for plugins in a release (`moss-plugin-bun-1.4.4-linux-x64`, `…-windows-x64.exe`): named by its Bun
 *  version, the daemon's. */
export function pluginBunBinaryFile(bunVersion: string, target: CoreTarget): string {
  return `moss-plugin-bun-${bunVersion}-${target}${target === "windows-x64" ? ".exe" : ""}`;
}

/** The bundled plugins' update file for `target` on `channel` (`latest-plugins-linux-x64.yml`): what a server install
 *  fetches into `<home>/bin/plugins`, and again with each update of its daemon (whose core embeds their manifest). */
export function pluginsFeedFile(channel: FeedChannel, target: CoreTarget): string {
  return `${channel}-plugins-${target}.yml`;
}

/** The bundled plugins in a release (`moss-plugins-1.2.3-linux-x64.tar.gz`): the tree that target's core's manifest
 *  names, exactly. */
export function pluginsTarballFile(version: string, target: CoreTarget): string {
  return `moss-plugins-${version}-${target}.tar.gz`;
}

/**
 * The names a signature may cover: the apps' update files (a channel and an OS, scripts/release/lib.ts's `feedFile`:
 * MOSS Code's as electron-builder names them, MOSS's with `MOSS_APP_FEED_PREFIX` in front, so neither app's file passes as
 * the other's: the signed message carries the name),
 * the daemon's (`coreFeedFile`), plugin Bun's (`pluginBunFeedFile`) and the bundled plugins' (`pluginsFeedFile`), and
 * the files they name (`coreBinaryFile`, `pluginBunBinaryFile`, `pluginsTarballFile`), which a server checks before
 * it trusts their bytes.
 */
export const FEED_NAME = /^(?:(?:moss-)?(?:latest|beta)(?:-mac|-linux|-linux-arm64)?\.yml|(?:latest|beta)-(?:core|plugin-bun|plugins)-(?:darwin-arm64|linux-x64|linux-arm64|windows-x64)\.yml|moss-(?:core|plugin-bun)-\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-(?:darwin-arm64|linux-x64|linux-arm64|windows-x64\.exe)|moss-plugins-\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-(?:darwin-arm64|linux-x64|linux-arm64|windows-x64)\.tar\.gz)$/;

/** What MOSS's own update files start with (`moss-latest-mac.yml`, …): MOSS and MOSS Code are two artifacts of the same
 *  release, each with its own feed in it (spec item 120). MOSS Code's carry no prefix. */
export const MOSS_APP_FEED_PREFIX = "moss-";

/** The daemon's update file (`coreFeedFile`): one binary, its version, SHA-512 (base64) and size. */
export interface CoreFeed {
  version: string;
  file: string;
  sha512: string;
  size: number;
}

export function formatCoreFeed(f: CoreFeed): string {
  return `version: ${f.version}\nfile: ${f.file}\nsha512: ${f.sha512}\nsize: ${f.size}\n`;
}

/** A daemon's update file, read strictly: exactly its four fields, each well formed; anything else throws. */
export function parseCoreFeed(text: string): CoreFeed {
  return parseBinaryFeed(text, "moss-core-", "daemon");
}

/** Plain Bun's update file (`pluginBunFeedFile`): the same four fields, `version` being Bun's. */
export function parsePluginBunFeed(text: string): CoreFeed {
  return parseBinaryFeed(text, "moss-plugin-bun-", "plugin Bun");
}

/** The bundled plugins' update file (`pluginsFeedFile`): the same four fields, naming `moss-plugins-…tar.gz`. */
export function parsePluginsFeed(text: string): CoreFeed {
  return parseBinaryFeed(text, "moss-plugins-", "bundled plugins");
}

function parseBinaryFeed(text: string, prefix: string, what: string): CoreFeed {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const m = /^(version|file|sha512|size): (\S+)$/.exec(line);
    if (!m || fields.has(m[1]!)) throw new Error(`not a ${what} update file`);
    fields.set(m[1]!, m[2]!);
  }
  const version = fields.get("version"), file = fields.get("file"), sha512 = fields.get("sha512"), size = Number(fields.get("size"));
  if (version === undefined || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error(`a ${what} update file needs a version`);
  if (file === undefined || !FEED_NAME.test(file) || !file.startsWith(prefix)) throw new Error(`a ${what} update file names a ${prefix.slice(0, -1)} binary`);
  if (sha512 === undefined || Buffer.from(sha512, "base64").length !== 64) throw new Error(`a ${what} update file needs a sha512`);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`a ${what} update file needs a size`);
  return { version, file, sha512, size };
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/**
 * What is signed for an update file: a fixed label, its file name and the SHA-512 of its bytes, each ended by a
 * zero byte (`clover-update-feed-v1\0latest-mac.yml\0<hex>\0`), so the signature holds only for that file under
 * that name.
 */
export function signedMessage(name: string, bytes: Uint8Array): Buffer {
  return signedMessageOfDigest(name, createHash("sha512").update(bytes).digest());
}

/** `signedMessage` from the file's SHA-512 (its 64 bytes), for a file hashed as it streamed past, never held whole. */
export function signedMessageOfDigest(name: string, sha512: Uint8Array): Buffer {
  if (!FEED_NAME.test(name)) throw new Error(`${name} is not an update file's name`);
  if (sha512.length !== 64) throw new Error("a SHA-512 is 64 bytes");
  return Buffer.from(`clover-update-feed-v1\0${name}\0${Buffer.from(sha512).toString("hex")}\0`, "utf8");
}

/** The signature for the update file `name` with these bytes, as its `.sig` file holds it. */
export function signFeed(name: string, bytes: Uint8Array, privateKeyPkcs8: string): string {
  return signFeedDigest(name, createHash("sha512").update(bytes).digest(), privateKeyPkcs8);
}

/** `signFeed` from the file's SHA-512. */
export function signFeedDigest(name: string, sha512: Uint8Array, privateKeyPkcs8: string): string {
  return sign(null, signedMessageOfDigest(name, sha512), { key: Buffer.from(privateKeyPkcs8, "base64"), format: "der", type: "pkcs8" }).toString("base64");
}

/** The public half of a private key (the release step checks it matches the embedded one before signing). */
export function publicKeyOf(privateKeyPkcs8: string): string {
  return rawPublicKey(createPublicKey(createPrivateKey({ key: Buffer.from(privateKeyPkcs8, "base64"), format: "der", type: "pkcs8" })));
}

export type FeedVerdict = { ok: true } | { ok: false; reason: "no key" | "bad key" | "bad name" | "no signature" | "malformed signature" | "bad signature" };

/**
 * Whether `bytes`, the update file `name` as downloaded (the name the updater asked for), carries a good signature
 * (`signature` is its `.sig` file's text). An updater refuses the file on anything but `ok`, before reading it.
 * `publicKey` is the embedded one but in tests. Never throws.
 */
export function verifyFeed(name: string, bytes: Uint8Array, signature: string | undefined, publicKey: string | null = UPDATE_FEED_PUBLIC_KEY): FeedVerdict {
  return verifyFeedDigest(name, createHash("sha512").update(bytes).digest(), signature, publicKey);
}

/** `verifyFeed` from the file's SHA-512 (its 64 bytes), for a file hashed as it was downloaded. Never throws. */
export function verifyFeedDigest(name: string, sha512: Uint8Array, signature: string | undefined, publicKey: string | null = UPDATE_FEED_PUBLIC_KEY): FeedVerdict {
  if (publicKey === null) return { ok: false, reason: "no key" };
  let key: KeyObject;
  try {
    key = publicKeyFromRaw(publicKey);
  } catch {
    return { ok: false, reason: "bad key" };
  }
  if (!FEED_NAME.test(name)) return { ok: false, reason: "bad name" };
  if (signature === undefined || signature.trim() === "") return { ok: false, reason: "no signature" };
  const sig = Buffer.from(signature.trim(), "base64");
  if (sig.length !== 64 || sig.toString("base64") !== signature.trim()) return { ok: false, reason: "malformed signature" };
  try {
    return verify(null, signedMessageOfDigest(name, sha512), key, sig) ? { ok: true } : { ok: false, reason: "bad signature" };
  } catch {
    return { ok: false, reason: "bad signature" };
  }
}

// ---- the bundled plugins' tarball ----
//
// A plain ustar archive, gzipped, of regular files only: no folder entries (a file's folders are implied), no links,
// no devices, no extended headers. `packTarball` writes it the same way every time (sorted paths, mode 0644 or 0755,
// owner 0, time 0); `readTarball` reads it strictly as it streams, a piece at a time, and hands each file's bytes to its
// caller as they come (a server writes them into a staging folder and swaps that in only once every file passed), so
// neither the tarball nor the tar inside it is ever held whole.

/** One file of the tarball: its path (relative, with `/`), its bytes, and whether it is executable. */
export interface TarballFile { path: string; bytes: Uint8Array; executable: boolean }

const BLOCK = 512;
/** The most a tarball may unpack to, the tar's own headers and padding counted (and the most files it may hold). Every
 *  caller checks the tarball's signature, SHA-512 and signed size before it unpacks (packages/cli/src/plugins-install.ts,
 *  steps 1 and 2), so this is a disk sanity bound, not a trust check: nothing is held in memory any more. 8 GiB: well
 *  over the bundled plugins with every editor staged in, under what a small server's disk holds three times over (the
 *  tree in place, the one staged, and a self-update's `.old`). */
export const MAX_TARBALL_BYTES = 8 * 1024 * 1024 * 1024;
export const MAX_TARBALL_FILES = 100_000;

/** Whether `path` is a plain relative path every OS can hold: `/`-separated, no empty, `.` or `..` segment, no
 *  backslash, colon or NUL, no Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`-`COM9`, `LPT0`-`LPT9`, with any
 *  extension, in any case) and no segment ending in a dot or a space (which Windows drops). */
export function plainRelativePath(path: string): boolean {
  if (path === "" || /[\\:\0]/.test(path)) return false;
  return path.split("/").every((s) => s !== "" && s !== "." && s !== ".."
    && !/^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/i.test(s) && !/[. ]$/.test(s));
}

function octal(n: number, width: number): string {
  return `${n.toString(8).padStart(width - 1, "0")}\0`;
}

/** The ustar name and prefix for `path` (name at most 100 bytes, prefix at most 155, split at a `/`). */
function splitName(path: string): { name: Uint8Array; prefix: Uint8Array } {
  const enc = new TextEncoder();
  const whole = enc.encode(path);
  if (whole.length <= 100) return { name: whole, prefix: new Uint8Array() };
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== "/") continue;
    const prefix = enc.encode(path.slice(0, i)), name = enc.encode(path.slice(i + 1));
    if (prefix.length <= 155 && name.length <= 100 && name.length > 0) return { name, prefix };
  }
  throw new Error(`${path} is too long for a ustar header`);
}

/** The gzipped tarball of `files` (sorted by path; each path plain and relative, no duplicates). */
export function packTarball(files: readonly TarballFile[]): Uint8Array {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const parts: Uint8Array[] = [];
  let last: string | undefined;
  for (const f of sorted) {
    if (!plainRelativePath(f.path)) throw new Error(`${JSON.stringify(f.path)} is not a plain relative path`);
    if (f.path === last) throw new Error(`${f.path} is in the tarball twice`);
    last = f.path;
    const header = new Uint8Array(BLOCK);
    const { name, prefix } = splitName(f.path);
    const put = (at: number, text: string) => header.set(new TextEncoder().encode(text), at);
    header.set(name, 0);
    put(100, octal(f.executable ? 0o755 : 0o644, 8));
    put(108, octal(0, 8));
    put(116, octal(0, 8));
    put(124, octal(f.bytes.length, 12));
    put(136, octal(0, 12));
    put(148, "        ");
    put(156, "0");
    put(257, "ustar\0");
    put(263, "00");
    header.set(prefix, 345);
    let sum = 0;
    for (const b of header) sum += b;
    put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
    parts.push(header, f.bytes);
    const pad = (BLOCK - (f.bytes.length % BLOCK)) % BLOCK;
    if (pad > 0) parts.push(new Uint8Array(pad));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  const tar = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { tar.set(p, at); at += p.length; }
  return new Uint8Array(gzipSync(tar, { level: 9 }));
}

/** One file's header as `readTarball` hands it on: its path (relative, with `/`), its size, and whether it is executable. */
export interface TarballEntry { path: string; size: number; executable: boolean }

/** Where `readTarball` puts what it reads, in order: `file` for each file, then `data` with its bytes in pieces (a view
 *  of the stream's own buffer: used or copied before the call returns), then `end` once they are all given (at once for
 *  an empty file). An error any of them throws stops the read and is the one `readTarball` throws. */
export interface TarballSink {
  file(entry: TarballEntry): void | Promise<void>;
  data(bytes: Uint8Array): void | Promise<void>;
  end(): void | Promise<void>;
}

type TarEvent = { kind: "file"; entry: TarballEntry } | { kind: "data"; bytes: Uint8Array } | { kind: "end" };

/** The tar inside the gzip, read a piece at a time: ustar headers with good checksums, regular files only (type `0`),
 *  plain relative paths, no duplicates, within MAX_TARBALL_BYTES and MAX_TARBALL_FILES; throws on anything else. */
class TarReader {
  readonly #header = new Uint8Array(BLOCK);
  #filled = 0;
  /** The current file's bytes still to come, then its padding. */
  #left = 0;
  #pad = 0;
  #path = "";
  #ended = false;
  #total = 0;
  readonly #seen = new Set<string>();
  readonly #dec = new TextDecoder("utf-8", { fatal: true });

  get files(): number {
    return this.#seen.size;
  }

  get bytes(): number {
    return this.#total;
  }

  /** What `chunk` holds, one event at a time: a refusal is thrown when the reading reaches it, after what came before. */
  *push(chunk: Uint8Array): Generator<TarEvent> {
    this.#total += chunk.length;
    if (this.#total > MAX_TARBALL_BYTES) throw new Error(`the tarball unpacks to over ${MAX_TARBALL_BYTES} bytes`);
    let at = 0;
    while (at < chunk.length && !this.#ended) {
      if (this.#left > 0) {
        const n = Math.min(this.#left, chunk.length - at);
        const bytes = chunk.subarray(at, at + n);
        this.#left -= n;
        at += n;
        yield { kind: "data", bytes };
        if (this.#left === 0) yield { kind: "end" };
        continue;
      }
      if (this.#pad > 0) {
        const n = Math.min(this.#pad, chunk.length - at);
        this.#pad -= n;
        at += n;
        continue;
      }
      const n = Math.min(BLOCK - this.#filled, chunk.length - at);
      this.#header.set(chunk.subarray(at, at + n), this.#filled);
      this.#filled += n;
      at += n;
      if (this.#filled < BLOCK) continue;
      this.#filled = 0;
      const entry = this.#entry(this.#header);
      if (entry === undefined) {
        this.#ended = true;
        break;
      }
      this.#path = entry.path;
      this.#left = entry.size;
      this.#pad = (BLOCK - (entry.size % BLOCK)) % BLOCK;
      yield { kind: "file", entry };
      if (entry.size === 0) yield { kind: "end" };
    }
  }

  /** The stream ended: throws unless the end blocks came. */
  finish(): void {
    if (this.#ended) return;
    if (this.#left > 0) throw new Error(`${this.#path} runs past the end of the tarball`);
    throw new Error("the tarball ends without its end blocks");
  }

  /** The header's file, or undefined for the end block (all zeros). */
  #entry(h: Uint8Array): TarballEntry | undefined {
    if (h.every((b) => b === 0)) return undefined;
    const field = (at: number, len: number) => {
      const raw = h.subarray(at, at + len);
      const end = raw.indexOf(0);
      return this.#dec.decode(end === -1 ? raw : raw.subarray(0, end));
    };
    const num = (at: number, len: number) => {
      const text = field(at, len).trim();
      if (!/^[0-7]+$/.test(text)) throw new Error("a tar header holds a bad number");
      return parseInt(text, 8);
    };
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
    if (num(148, 8) !== sum) throw new Error("a tar header's checksum is wrong");
    if (field(257, 6) !== "ustar") throw new Error("not a ustar archive");
    const type = String.fromCharCode(h[156]!);
    const prefix = field(345, 155), name = field(0, 100);
    const path = prefix === "" ? name : `${prefix}/${name}`;
    if (type !== "0" && h[156] !== 0) throw new Error(`${path}: only regular files ship (type ${JSON.stringify(type)})`);
    if (!plainRelativePath(path)) throw new Error(`${JSON.stringify(path)} is not a plain relative path`);
    if (this.#seen.has(path)) throw new Error(`${path} is in the tarball twice`);
    this.#seen.add(path);
    if (this.#seen.size > MAX_TARBALL_FILES) throw new Error(`the tarball holds over ${MAX_TARBALL_FILES} files`);
    const size = num(124, 12);
    const mode = num(100, 8);
    return { path, size, executable: (mode & 0o111) !== 0 };
  }
}

/**
 * Reads the gzipped tarball `gz` (its bytes in pieces, as a file or a download streams them) strictly, as
 * `TarReader` says, handing each file to `sink` as it comes; the gzip stream is read to its end, so its own check of
 * what it unpacked runs too. Holds one piece at a time, never the whole. Throws on anything the rules refuse (the
 * files handed on before that are the caller's to throw away); returns the files' count and the tar's unpacked size.
 */
export async function readTarball(gz: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, sink: TarballSink): Promise<{ files: number; bytes: number }> {
  const reader = new TarReader();
  const gunzip = createGunzip();
  let gzipError: unknown;
  gunzip.once("error", (err) => { gzipError = err; });
  // Bun's pipeline answers an error thrown in its last step with an abort of its own: the first one is kept here.
  let readError: unknown;
  try {
    await pipeline(Readable.from(gz), gunzip, async (out: AsyncIterable<Uint8Array>) => {
      for await (const chunk of out) {
        try {
          for (const e of reader.push(chunk)) {
            if (e.kind === "file") await sink.file(e.entry);
            else if (e.kind === "data") await sink.data(e.bytes);
            else await sink.end();
          }
        } catch (err) {
          readError ??= err;
          throw err;
        }
      }
    });
  } catch (err) {
    if (readError !== undefined) throw readError;
    if (gzipError !== undefined) throw new Error(`not a gzip stream (${(gzipError as Error).message})`);
    throw err;
  }
  reader.finish();
  return { files: reader.files, bytes: reader.bytes };
}

/** A small tarball's files in memory (tests and the release's own checks of a tree it just packed); a server never
 *  uses it, it streams (`readTarball`). */
export async function tarballFiles(gz: Uint8Array): Promise<TarballFile[]> {
  const out: TarballFile[] = [];
  let parts: Uint8Array[] = [];
  let entry: TarballEntry | undefined;
  await readTarball([gz], {
    file: (e) => { entry = e; parts = []; },
    data: (b) => { parts.push(new Uint8Array(b)); },
    end: () => { out.push({ path: entry!.path, bytes: new Uint8Array(Buffer.concat(parts)), executable: entry!.executable }); },
  });
  return out;
}
