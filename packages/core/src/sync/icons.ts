// The person's session icons across their computers: one signed record stream of its own (prefix `icons:`, state file
// `sync/session-icon-records.json`), one record per session with an icon, whose id is the session's id and whose value is the
// icon's name. Signing, the later write on the shared clock winning and the catch-up on link-up are the record stream's
// (`sync/record-stream.ts`); nothing here signs, orders or sends. A clash is no notice: the later write simply wins.
//
// Why a stream of its own and not a kind on the settings stream: a stream holds at most `RECORD_LIMITS.records` records,
// tombstones included, and a person with hundreds of sessions leaves a tombstone for every one deleted. On the settings stream
// icons would fill that cap in time, and a push over it is refused whole: icons must never be able to stop a setting from
// syncing. Here the cap is the icons' own (and wider), and a computer that doesn't know the stream (an older build) answers its
// heads with nothing and refuses a push or an askpull for it with one plain error: the sender reads that as "not there", logs at
// most one line per computer, and the other streams on the link are untouched.
//
// Why not on the session's own log as `title` is: only the computer running a session writes its log, but any of the person's
// devices may pick an icon, a copy of another computer's session included (sessions/session-icons.ts).
import { SessionIcon, SessionId } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { SessionIcons } from "../sessions/session-icons";
import { RecordStream, type RecordSource, type RecordStreamOptions } from "./record-stream";

export const ICONS_STREAM_PREFIX = "icons:";
export const ICONS_STREAM_FILE = "session-icon-records";
/** Wide enough for years of sessions and their tombstones; a value is a name of at most 32 characters. */
export const ICONS_RECORD_LIMITS = { records: 32_768, valueBytes: 256 } as const;

/** One record per session with an icon, over the icon store. `list` and `read` throw while the store has never been readable
 *  (an unreadable file is never taken for "every icon removed"). A removal arrives as an apply of undefined. */
export function sessionIconsRecordSource(icons: Pick<SessionIcons, "list" | "read" | "set">): RecordSource<string> {
  return {
    list: () => icons.list(),
    read: (id) => icons.read(id),
    apply(id, value) {
      if (value !== undefined && !SessionIcon.safeParse(value).success) return;
      icons.set(id, value);
    },
    encode: (value) => JSON.stringify(value),
    decode(text) {
      try {
        const v: unknown = JSON.parse(text);
        return typeof v === "string" && SessionIcon.safeParse(v).success ? v : undefined;
      } catch {
        return undefined;
      }
    },
    accepts: (id) => SessionId.safeParse(id).success,
  };
}

export interface IconSyncDeps {
  icons: Pick<SessionIcons, "list" | "read" | "set" | "watch">;
  /** What `RecordStream.start` needs besides the source, the prefix and the file: home, self, key, store, transport, registry, now. */
  stream: Omit<RecordStreamOptions<string>, "source" | "prefix" | "fileName">;
}

export interface IconSync {
  stream: RecordStream<string>;
  stop(): void;
}

/** Starts the icons' stream over the store, and tells it of each local change (without waiting for it). */
export async function startIconSync(d: IconSyncDeps): Promise<IconSync> {
  const stream = await RecordStream.start<string>({
    ...d.stream,
    prefix: ICONS_STREAM_PREFIX, fileName: ICONS_STREAM_FILE,
    limits: { ...ICONS_RECORD_LIMITS, ...d.stream.limits },
    source: sessionIconsRecordSource(d.icons),
  });
  const off: Unsubscribe = d.icons.watch((session) => void stream.changed(session));
  return {
    stream,
    stop() {
      off();
      stream.close();
    },
  };
}
