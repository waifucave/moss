// Where each paired computer was last reached directly (`<home>/devices/addresses.json`, beside the registry): the
// `ip:port` the link process saw on that device's authenticated connections, a few per device, newest first. Two paired
// computers on a LAN with no internet, with BOTH engines restarted, have no directory to ask: this file is what each
// dials at its start (`fallbackDialTarget`, `withKnownAddresses`).
//
// An address here is only a place to knock. A dial to it succeeds only when the far side proves the paired device's key
// (the wire's authenticated connection, then the hello), exactly as for an address from the directory; nothing in this
// file is ever read for who a device is. It is neither the signed device record nor anything that syncs between devices.
// A device that is revoked or unpaired loses its entry; an entry for a device the registry no longer holds is dropped at
// the next open; the file is read bounded and anything in it that isn't a plain address is ignored.
import { isIPv4, isIPv6 } from "node:net";
import { statSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, writeJsonFile } from "../devices/json-file";
import type { DialTarget } from "./wire";

/** Addresses kept for one device (newest first) and devices kept in all. */
export const KNOWN_PER_DEVICE = 4;
export const KNOWN_DEVICES = 64;
/** The most the file is read at: 64 devices of 4 addresses is well under it. */
const MAX_FILE_BYTES = 64 * 1024;

export function knownAddressesFile(home: string): string {
  return join(home, "devices", "addresses.json");
}

/** `ip:port` or `[v6]:port` with a port from 1 to 65535, as the link process writes it; undefined for anything else
 *  (a relay's URL, a scoped link-local address, text of another shape). */
export function parseAddress(text: unknown): string | undefined {
  if (typeof text !== "string" || text.length > 64) return undefined;
  const v6 = /^\[([0-9a-fA-F:.]+)\]:(\d{1,5})$/.exec(text);
  const v4 = v6 ? null : /^([0-9.]+):(\d{1,5})$/.exec(text);
  const m = v6 ?? v4;
  if (!m) return undefined;
  const host = m[1]!;
  if (v6 ? !isIPv6(host) : !isIPv4(host)) return undefined;
  const port = Number(m[2]);
  return port >= 1 && port <= 65535 ? text : undefined;
}

interface FileShape {
  version: 1;
  devices: Record<string, string[]>;
}

export class KnownAddresses {
  readonly #file: string;
  readonly #log: ((line: string) => void) | undefined;
  /** Oldest device first (insertion order), each device's addresses newest first. */
  readonly #byDevice = new Map<string, string[]>();

  private constructor(file: string, log?: (line: string) => void) {
    this.#file = file;
    this.#log = log;
  }

  /** Opens the home's file: `alive` names the devices still paired, and an entry for any other is dropped. A missing,
   *  oversized or unreadable file is an empty one (said in one line when it exists but can't be used). */
  static open(home: string, alive: (id: string) => boolean, log?: (line: string) => void): KnownAddresses {
    const book = new KnownAddresses(knownAddressesFile(home), log);
    let pruned = false;
    try {
      if (statSync(book.#file).size > MAX_FILE_BYTES) throw new Error("the file is too large");
      const raw = readJsonFile<Partial<FileShape>>(book.#file);
      if (raw === undefined || raw === null || typeof raw !== "object" || raw.version !== 1 || typeof raw.devices !== "object" || raw.devices === null || Array.isArray(raw.devices)) {
        if (raw !== undefined) throw new Error("not an address file");
      } else {
        for (const [id, list] of Object.entries(raw.devices)) {
          if (!alive(id) || !Array.isArray(list)) {
            pruned = true;
            continue;
          }
          const clean = [...new Set(list.map(parseAddress).filter((a): a is string => a !== undefined))].slice(0, KNOWN_PER_DEVICE);
          if (clean.length !== list.length) pruned = true;
          if (clean.length > 0 && book.#byDevice.size < KNOWN_DEVICES) book.#byDevice.set(id, clean);
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") log?.(`[links] the recorded addresses of the paired computers couldn't be read (${e instanceof Error ? e.message : String(e)}); starting with none`);
    }
    if (pruned) book.#save();
    return book;
  }

  /** The device's recorded addresses, newest first. */
  list(device: string): string[] {
    return [...(this.#byDevice.get(device) ?? [])];
  }

  /** Puts `addr` first in the device's list (bounded); anything that isn't a plain address is ignored. Writes only when
   *  the list changed. */
  record(device: string, addr: unknown): void {
    const a = parseAddress(addr);
    if (a === undefined) return;
    const had = this.#byDevice.get(device);
    if (had?.[0] === a) return;
    const next = [a, ...(had ?? []).filter((x) => x !== a)].slice(0, KNOWN_PER_DEVICE);
    this.#byDevice.delete(device);
    this.#byDevice.set(device, next);
    while (this.#byDevice.size > KNOWN_DEVICES) this.#byDevice.delete(this.#byDevice.keys().next().value as string);
    this.#save();
  }

  /** The device was removed or unpaired: its addresses go. */
  forget(device: string): void {
    if (this.#byDevice.delete(device)) this.#save();
  }

  #save(): void {
    const devices: Record<string, string[]> = {};
    for (const [id, list] of this.#byDevice) devices[id] = list;
    try {
      writeJsonFile(this.#file, { version: 1, devices } satisfies FileShape);
    } catch (e) {
      this.#log?.(`[links] the paired computers' addresses couldn't be kept for the next start: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** A dial target with the recorded addresses added after what it already names (a private address as `lan`, any other
 *  as `direct`), none twice. The directory's own addresses stay first. */
export function withKnownAddresses(target: DialTarget, known: readonly string[], isPrivate: (addr: string) => boolean): DialTarget {
  if (known.length === 0) return target;
  // A target with nothing of its own (no address, no relay) gets only what this computer kept: those knocks are the known-address dial.
  const bare = (target.lan ?? []).length === 0 && (target.direct ?? []).length === 0 && target.relay === undefined;
  const lan = [...(target.lan ?? [])];
  const direct = [...(target.direct ?? [])];
  for (const a of known) {
    if (lan.includes(a) || direct.includes(a)) continue;
    (isPrivate(a) ? lan : direct).push(a);
  }
  return {
    ...target,
    ...(lan.length > 0 ? { lan } : {}),
    ...(direct.length > 0 ? { direct } : {}),
    ...(bare ? { knownOnly: true } : {}),
  };
}
