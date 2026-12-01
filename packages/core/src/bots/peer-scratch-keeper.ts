// What another computer's tool calls leave in the folders `peerScratchDir` names (`<home>/scratch/_/peer-<hash>/`): kept
// small and short-lived. Nothing else ever empties them, and a paired computer returns files at the rate its tools do.
//
// * A sweep at the engine's start and then every `PEER_SCRATCH_SWEEP_MS`: in each such folder, regular files older than
//   `PEER_SCRATCH_MAX_AGE_MS` go, then the oldest go until the folder holds at most `PEER_SCRATCH_MAX_BYTES`. One log
//   line, with the count, when anything went.
// * A folder is named exactly (`peer-` and 24 hex digits, a real directory, never a link) and so is every file in it (a regular
//   file, by `lstat`): a link, a folder or anything else inside is left alone and said in the log, never followed.
// * A device that is unpaired takes its folder with it (`removeFor`), and the sweep removes the folder of a device that
//   is no longer paired (unpaired while this engine was off).
import { lstatSync, readdirSync, rmSync, unlinkSync, type Stats } from "node:fs";
import { join } from "node:path";
import { peerScratchDir } from "./paths";

export const PEER_SCRATCH_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
/** Per device. A result file is an image or a document (a few megabytes); 256 MiB holds dozens of them for the three days
 *  they live, and a paired computer that returns more than that is filling this disk rather than working. */
export const PEER_SCRATCH_MAX_BYTES = 256 * 1024 * 1024;
export const PEER_SCRATCH_SWEEP_MS = 60 * 60 * 1000;

const PEER_FOLDER = /^peer-[0-9a-f]{24}$/;

export interface PeerScratchOptions {
  home: string;
  now?: () => number;
  log?: (line: string) => void;
  maxAgeMs?: number;
  maxBytes?: number;
}

/** One sweep. `paired`: the ids of the devices still paired (a folder none of them owns is removed whole); left out, no
 *  folder is removed for that reason. Returns how many files and folders went. */
export function sweepPeerScratch(o: PeerScratchOptions & { paired?: readonly string[] }): { files: number; folders: number } {
  const now = (o.now ?? Date.now)();
  const maxAge = o.maxAgeMs ?? PEER_SCRATCH_MAX_AGE_MS;
  const maxBytes = o.maxBytes ?? PEER_SCRATCH_MAX_BYTES;
  const parent = join(o.home, "scratch", "_");
  let names: string[];
  try { names = readdirSync(parent); } catch { return { files: 0, folders: 0 }; }
  const owned = o.paired === undefined ? undefined : new Set(o.paired.map((d) => peerFolderName(o.home, d)));
  let files = 0;
  let folders = 0;
  const left: string[] = [];
  for (const name of names) {
    if (!PEER_FOLDER.test(name)) continue;
    const dir = join(parent, name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      if (owned !== undefined && !owned.has(name)) { rmSync(dir, { recursive: true, force: true }); folders++; continue; }
      const keep: { path: string; at: number; size: number }[] = [];
      for (const f of readdirSync(dir)) {
        const path = join(dir, f);
        let st: Stats;
        try { st = lstatSync(path); } catch { continue; }
        if (!st.isFile()) { left.push(`${name}/${f}`); continue; }
        if (now - st.mtimeMs > maxAge) { unlinkSync(path); files++; continue; }
        keep.push({ path, at: st.mtimeMs, size: st.size });
      }
      let total = keep.reduce((n, k) => n + k.size, 0);
      for (const k of keep.sort((a, b) => a.at - b.at)) {
        if (total <= maxBytes) break;
        unlinkSync(k.path);
        total -= k.size;
        files++;
      }
    } catch (e) {
      o.log?.(`[peer-scratch] ${name} couldn't be swept: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (files > 0 || folders > 0) o.log?.(`[peer-scratch] swept another computers' saved files: ${files} file(s) and ${folders} folder(s) removed`);
  if (left.length > 0) o.log?.(`[peer-scratch] left alone (not regular files): ${left.length} item(s), such as ${left[0]}`);
  return { files, folders };
}

function peerFolderName(home: string, device: string): string {
  return peerScratchDir(home, device).split(/[\\/]/).at(-1)!;
}

/** The unpaired device's folder, removed whole: exactly the folder `peerScratchDir` names for it, and only when it is a real
 *  directory (a link there is removed as a link, never followed). */
export function removePeerScratch(home: string, device: string, log?: (line: string) => void): boolean {
  const dir = peerScratchDir(home, device);
  try {
    lstatSync(dir);
  } catch {
    return false;
  }
  try {
    rmSync(dir, { recursive: true, force: true });
    log?.("[peer-scratch] an unpaired computer's saved files were removed");
    return true;
  } catch (e) {
    log?.(`[peer-scratch] an unpaired computer's folder couldn't be removed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** The sweep at start and on a slow timer, and the removal when a device is unpaired. */
export class PeerScratchKeeper {
  readonly #o: PeerScratchOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #off: (() => void) | undefined;

  constructor(o: PeerScratchOptions) {
    this.#o = o;
  }

  start(devices: { list(): readonly { id: string }[]; watch(fn: (change: { type: string; id?: string }) => void): () => void }, everyMs = PEER_SCRATCH_SWEEP_MS): void {
    this.stop();
    const sweep = () => { try { sweepPeerScratch({ ...this.#o, paired: devices.list().map((d) => d.id) }); } catch (e) { this.#o.log?.(`[peer-scratch] the sweep failed: ${e instanceof Error ? e.message : String(e)}`); } };
    sweep();
    this.#timer = setInterval(sweep, everyMs);
    (this.#timer as { unref?: () => void }).unref?.();
    this.#off = devices.watch((change) => {
      if (change.type === "revoked" && typeof change.id === "string") removePeerScratch(this.#o.home, change.id, this.#o.log);
    });
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#off?.();
    this.#off = undefined;
  }
}
