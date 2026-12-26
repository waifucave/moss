// The icons the person chose for their sessions (`session.setIcon`): one small file, `<home>/settings/session-icons.json`
// (`{ "<session id>": "<icon>" }`), written whole and atomically as the other settings files are.
//
// Why a store of its own and not a field on the session's log (as `title` is): only the computer that runs a session writes
// its log ("Another computer's session is never written here", durable-host.ts), but any of the person's devices may pick an
// icon, a copy of a session another computer runs included. So the icon lives beside the settings, and travels as one record per
// session on a signed record stream of its own (sync/icons.ts), where the later write on the shared clock wins.
//
// The store stands alone: it works with no links and no stream (a single computer, a test daemon). `watch` is how the host
// re-sends the session's view and how the stream hears a local change.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionIcon, SessionId } from "@waifucave/moss-protocol";
import { Listeners } from "../contracts/common";
import { writeJsonAtomic } from "./atomic-file";

export const SESSION_ICONS_FILE = ["settings", "session-icons.json"] as const;

/** Where a home keeps its session icons. */
export const sessionIconsPath = (home: string): string => join(home, ...SESSION_ICONS_FILE);

export class SessionIcons {
  readonly #path: string;
  #map: Map<string, string> | undefined;
  readonly #apart = new Map<string, unknown>();
  readonly #watchers = new Listeners<string>();

  constructor(path: string) {
    this.#path = path;
  }

  /** The file's icons. A missing file holds none. A file that can't be read or parsed THROWS while nothing was read before
   *  (the stream must never take an unreadable store for "every icon removed"); once read, the last good read stands. */
  #read(): Map<string, string> {
    if (this.#map !== undefined) return this.#map;
    const map = new Map<string, string>();
    if (existsSync(this.#path)) {
      const v: unknown = JSON.parse(readFileSync(this.#path, "utf8"));
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("session icons: not an object");
      for (const [id, icon] of Object.entries(v)) {
        if (SessionId.safeParse(id).success && SessionIcon.safeParse(icon).success) map.set(id, icon as string);
        else this.#apart.set(id, icon);
      }
    }
    this.#map = map;
    return map;
  }

  /** A session's icon, or undefined (none chosen, or the file can't be read: a view then simply has none). */
  get(id: string): string | undefined {
    try {
      return this.#read().get(id);
    } catch {
      return undefined;
    }
  }

  /** A session's icon for the icons' sync stream: unlike `get`, a store that was never readable THROWS (never "none"). */
  read(id: string): string | undefined {
    const icon = this.#read().get(id);
    if (this.#apart.has(id)) throw new Error("this icon needs a newer MOSS");
    return icon;
  }

  /** Every session id that has an icon. Throws while the file has never been readable. */
  list(): string[] {
    return [...this.#read().keys()].sort();
  }

  /** Sets (or, for undefined, clears) a session's icon; true when that changed anything. Watchers hear a change after it is
   *  written. A file that has never been readable refuses the write rather than replace what it held. */
  set(id: string, icon: string | undefined): boolean {
    const map = this.#read();
    if (map.get(id) === icon && !this.#apart.has(id)) return false;
    const next = new Map(map);
    if (icon === undefined) next.delete(id);
    else next.set(id, icon);
    writeJsonAtomic(this.#path, Object.fromEntries([...this.#apart].filter(([key]) => key !== id).concat([...next]).sort(([a], [b]) => (a < b ? -1 : 1))), { mode: 0o600 });
    this.#apart.delete(id);
    this.#map = next;
    this.#watchers.emit(id);
    return true;
  }

  /** Called with a session id after its icon changed (set here, or applied from another computer). */
  watch(fn: (id: string) => void): () => void {
    return this.#watchers.add(fn);
  }
}
