// The ids the person's account says were removed (identity/account.ts `listDevices`), kept on this computer, those of devices it never had among them: a removed
// device stays out here without internet, after a restart, and whoever of the others still has it (links/one-group.ts, links/pairing.ts). An id is a key's, so one
// that was removed never comes back; the ones an answer no longer names are kept too, as long as there is room.
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";

/** As many as one answer can hold: the account service's 1,024 of devices it had listed, its 1,024 of others, and its 256 rows. */
export const MAX_REMOVED_IDS = 1024 + 1024 + 256;
const ID = /^[a-z0-9]{16,64}$/;

export class RemovedIds {
  readonly #file: string;
  #ids: Set<string>;

  constructor(home: string) {
    this.#file = join(home, "devices", "removed-on-account.json");
    const ids = (readJson(this.#file) as { ids?: unknown } | undefined)?.ids;
    this.#ids = new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && ID.test(x)).slice(0, MAX_REMOVED_IDS) : []);
  }

  has(id: string): boolean { return this.#ids.has(id); }

  /** What an answer of the account names, the newest first; whether any of them is new here. On the drive when this returns. */
  heard(said: Iterable<string>): boolean {
    const now = [...new Set(said)].filter((id) => ID.test(id));
    if (now.every((id) => this.#ids.has(id))) return false;
    this.#ids = new Set([...now, ...this.#ids].slice(0, MAX_REMOVED_IDS));
    writeJsonAtomic(this.#file, { v: 1, ids: [...this.#ids] });
    return true;
  }
}
