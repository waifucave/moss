// The person's bots on his paired computers (lead L12, lane KS6; spec §6.4 "a bot is live on every device"): each record
// bot's definition rides the signed record stream between his computers (`record-stream.ts`, prefix `bots:`, state file
// `<home>/sync/bot-definitions.json`: the latest write in the stream's one order wins per bot, writers checked against
// this computer's device registry, computers only, never a phone or a browser, values only inside the live link).
//
// * **One record per bot**, keyed by its id (never its folder's name). Its value is the record's fields but the format and
//   `createdAt` (each computer stamps its own), and the text of `instructions/instructions.md`.
// * **Made, changed, archived, back.** A bot made on another computer is adopted here under its id; a change to its name,
//   model, face or instructions follows; an archive is a removal (a tombstone), and this computer archives it too, never
//   deletes it; a later version of an archived bot brings it back. The person's own delete stays on the computer it was
//   made on: the others keep it archived. A bot the person deleted here is never taken again (`accepts`).
// * **What stays on each computer**: the user layer (`user-layers/<seg>.json`), saved rules, levels, development folders,
//   routines, the archive and the deleted list. A bot's memory has its own sync (`memory.ts`); its background agents' transcripts (`bots/<seg>/agents/`) stay on the computer that ran them.
// * **Instructions a bot writes itself** (a plain Write in its folder) raise no event: the stream looks every minute.
// * **An instructions file that can't be read** is left as it is: the bot's version isn't made from it, so it is never sent
//   blank to the other computers, and nothing here is blanked by it (`BotRecordStore.syncedInstructions` throws).
// * **The first meeting** (the controller's ruling (a)): two computers that each made a bot of the same id before they met
//   (the default bot is one) keep the later write in the stream's order. When that replaces instructions this computer
//   wrote itself and they differ, the replaced text is kept as a plain file in the bot's own folder
//   (`bots/<seg>/kept-instructions/`, never synced, at most `KEPT_MAX` there), and the person is told once per bot, in an
//   engine notice. Later ordinary edits, once the bot is in step, are plain last-writer-wins with no copy. A first meeting
//   is a version taken here while this computer held none of the bot, or only its own, made without seeing them
//   (`RecordFrom.firstMeeting`). The copy is made before the replace: one that can't be made refuses the version, and
//   the stream takes it again later, so the text is never lost.
// * **Untouched**, for the default bot below, is this computer's own fact: no person or bot edited her here
//   (`defaultBotTouched`), and her values are still a build's.
// * **The default bot, untouched** (as the build made her, the build's own once-per-build refresh included): never offered as
//   a version of this computer's (`offers`), only takes. So a new computer's fresh one never brings back one the person
//   archived, and two untouched defaults never fight; once the person or a bot changes her, she syncs as any bot.
// * **Brought back.** A bot archived on one computer before this stream existed, and live on another, comes back on the
//   first when the second's version arrives: nothing is lost, and the person can archive it again. A synced restore keeps
//   what the syncs made again here meanwhile (its memory, its conversation's copy), and puts the archive's copy of those
//   aside (`BotRecordStore.restoreSynced`); the person is told when anything but memory went aside.
//
// `startBotSync(deps)` opens the stream, follows the records (each change is looked at in the stream's own queue, never
// awaited), and gives `stream` and `stop()`. Its first look and each catch-up run in the background.
import { existsSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { BotId, type Text } from "@waifucave/moss-protocol";
import { StoredBot } from "../bots/stored-record";
import type { Unsubscribe } from "../contracts/common";
import type { DeviceChange, DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { SecretStore } from "../contracts/secret-store";
import type { NoticeInput } from "../engine-notices/store";
import { isDeletedBot } from "../deletion/tombstones";
import { syncDir, syncFile } from "../sessions/durable-io";
import { botSegment } from "../sessions/ids";
import { INSTRUCTIONS_MAX_CHARS } from "../bots/plugin-bot";
import type { BotRecordStore, SyncedBotFields } from "../bots/records";
import { defaultBotTouched, untouchedDefaultBot } from "../bots/default-bot-refresh";
import { computerNameIn, ConflictNotifier } from "./conflict-notices";
import { RecordStream, type RecordSource } from "./record-stream";

/** The stream's prefix on the sync methods, and its state file's name. */
export const BOTS_PREFIX = "bots:";
export const BOTS_FILE = "bot-definitions";
/** How often the stream looks at every bot (a bot's own edit of its instructions tells nothing). */
export const BOTS_SCAN_MS = 60_000;
/** The most bytes one bot's definition takes on the wire: instructions of up to 200,000 characters and a long greeting. */
export const BOT_VALUE_BYTES = 1024 * 1024;
/** Entries in one push or pull page of the bots' stream: eight values at the limit stay well inside the link's frame
 *  (`MAX_FRAME`, 16 MiB). */
export const BOT_PUSH_ENTRIES = 8;
/** The folder in a bot's own folder where instructions a first meeting replaced are kept, and how many are kept there. */
export const KEPT_DIR = "kept-instructions";
export const KEPT_MAX = 5;

/** A definition as it arrives: the record's fields and the instructions, loose — a field a newer build adds is
 *  kept and passed on, never a reason to skip the bot. */
export const SyncedBot = StoredBot.omit({ record: true, id: true, createdAt: true }).extend({ instructions: z.string().max(INSTRUCTIONS_MAX_CHARS) }).loose();

/** The value's canonical text: keys sorted at every level, nothing undefined. */
export function canonicalBot(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = norm(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

/** What the bot service gives the sync (`BotService`'s doors for it). */
export interface BotSyncPort {
  applySyncedBot(id: string, value: SyncedBotFields, keep?: (replaced: string) => void): Promise<{ replaced?: string; aside?: string; tell?: boolean }>;
  archiveSyncedBot(id: string): Promise<void>;
}

export interface BotSyncDeps {
  home: string;
  /** This computer's records (the bot side's store). */
  records: Pick<BotRecordStore, "list" | "record" | "storedRecord" | "get" | "syncedInstructions" | "watch">;
  bots: BotSyncPort;
  /** This computer's device id and its link key (signs its versions). */
  self: string;
  key: { sign(data: Uint8Array): Uint8Array };
  /** The contract secret store (the stream's digest key); its status events bring a catch-up on unlock. */
  secrets: Pick<SecretStore, "get" | "set"> & Partial<Pick<SecretStore, "watch">>;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  devices: {
    get(id: string): DeviceRecord | undefined;
    verify(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean>;
    watch?(fn: (change: DeviceChange) => void): Unsubscribe;
  };
  /** The shared clock. */
  now: () => number;
  /** Where the person hears of instructions a first meeting replaced. */
  notices?: { add(input: NoticeInput): unknown };
  scanEveryMs?: number;
  /** How long a burst of clashes is gathered into one notice (kind `bot-sync-conflict`, said through `notices`; default 2 s). */
  conflictBurstMs?: number;
  log?: (line: string) => void;
}

export interface BotSync {
  stream: RecordStream<SyncedBotFields>;
  stop(): void;
}

const textOf = (t: Text): string => (typeof t === "string" ? t : t.en);

/** The record store's bots as the stream's source. `apply` goes through the bot service, one change at a time. */
/** What one `apply` did, for the sync's first-meeting copy and its notices. */
export interface BotApplied {
  /** Who wrote the version taken. */
  writer: string;
  /** A restore that kept what the syncs had made again here: where the archive's copy went, and whether to tell. */
  aside?: string;
  tell?: boolean;
}

/** Whether the bot is a default the build made and nobody changed since (`untouchedDefaultBot`): such a bot never offers
 *  a version of this computer's own, so a new computer's fresh default never brings back one the person archived elsewhere,
 *  and two untouched defaults never fight; it takes what the person's other computers wrote of it. An instructions file
 *  that can't be read counts as changed (the stream's read then leaves the bot as it is). */
export function untouchedDefault(home: string, records: Pick<BotRecordStore, "record" | "syncedInstructions">, id: string): boolean {
  const record = records.record(id);
  if (record === undefined || record.madeBy.kind !== "default") return false;
  if (defaultBotTouched(home, id)) return false;
  try {
    return untouchedDefaultBot(record, records.syncedInstructions(id));
  } catch {
    return false;
  }
}

/** `keep`: a first meeting's copy of instructions this computer had, made before they are replaced; it throws when the
 *  copy can't be made, and the version is then refused (the stream takes it again later). */
export function botDefinitionSource(
  d: Pick<BotSyncDeps, "home" | "records" | "bots">,
  onApplied: (id: string, applied: BotApplied) => void,
  keep: (id: string, text: string, writer: string) => void = () => {},
): RecordSource<SyncedBotFields> {
  return {
    requiresLocalComparison: true,
    list: () => d.records.list().map((v) => v.id),
    read: (id) => {
      const record = d.records.storedRecord(id);
      if (record === undefined) return undefined;
      // Throws on an instructions file that can't be read: the stream leaves the bot as it is.
      const instructions = d.records.syncedInstructions(id);
      const { record: _format, id: _id, createdAt: _made, ...fields } = record;
      return { ...fields, instructions };
    },
    apply: async (id, value, from) => {
      if (value === undefined) {
        onApplied(id, { writer: from.writer });
        await d.bots.archiveSyncedBot(id);
        return;
      }
      // Only at a first meeting (ruling (a)), and never for an untouched default (her text is the build's, not the
      // person's): once the bot is in step, a later edit is plain last-writer-wins with no copy.
      const first = from.firstMeeting === true && !untouchedDefault(d.home, d.records, id);
      const r = await d.bots.applySyncedBot(id, value, first ? (text) => keep(id, text, from.writer) : undefined);
      onApplied(id, { writer: from.writer, ...(r.aside === undefined ? {} : { aside: r.aside, tell: r.tell === true }) });
    },
    encode: (value) => canonicalBot(value),
    decode: (text, id) => {
      if (!BotId.safeParse(id).success) return undefined;
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { return undefined; }
      const parsed = SyncedBot.safeParse(raw);
      return parsed.success ? (parsed.data as SyncedBotFields) : undefined;
    },
    accepts: (id) => BotId.safeParse(id).success && !isDeletedBot(d.home, id),
    offers: (id) => !untouchedDefault(d.home, d.records, id),
  };
}

/** Keeps `text`, instructions a first meeting replaced, in the bot's own folder; the oldest beyond `KEPT_MAX` go. Returns
 *  the kept file's path under the home, and whether it is the first kept for this bot. */
export function keepReplacedInstructions(home: string, id: string, text: string, at: number): { path: string; first: boolean } {
  const seg = botSegment(id);
  const dir = join(home, "bots", seg, KEPT_DIR);
  let st: ReturnType<typeof lstatSync> | undefined;
  try { st = lstatSync(dir); } catch { st = undefined; }
  if (st === undefined) mkdirSync(dir, { mode: 0o700 });
  else if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("the kept instructions' folder isn't a plain folder");
  const KEPT_RE = /^\d{13}-\d+\.md$/;
  const before = readdirSync(dir).filter((n) => KEPT_RE.test(n));
  let name = `${String(at).padStart(13, "0")}-1.md`;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${String(at).padStart(13, "0")}-${n}.md`;
  const fd = openSync(join(dir, name), "wx", 0o600);
  try {
    const data = Buffer.from(text, "utf8");
    let written = 0;
    while (written < data.length) written += writeSync(fd, data, written, data.length - written);
    syncFile(fd);
  } finally {
    closeSync(fd);
  }
  // Only plain files of this folder's own names, oldest first, past the cap.
  const all = [...before, name].sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEPT_MAX))) {
    const p = join(dir, old);
    try { if (lstatSync(p).isFile()) rmSync(p, { force: true }); } catch { /* gone already */ }
  }
  syncDir(dir);
  return { path: `bots/${seg}/${KEPT_DIR}/${name}`, first: before.length === 0 };
}

/** Starts the bots' definitions' sync on this computer: the stream, and following the records. */
export async function startBotSync(d: BotSyncDeps): Promise<BotSync> {
  const log = d.log ?? (() => {});
  const nameOf = (device: string): string => {
    const r = d.devices.get(device);
    return r?.computer ?? r?.name ?? "another environment";
  };
  // A bot's first meeting that kept replaced instructions has already told the person (once, in its own notice); the
  // clash that comes with that same version says nothing more. Marked when that notice is posted, forgotten once that
  // version's apply has finished (or when the bot's next version starts to be applied).
  let version = 0;
  const told = new Map<string, number>();
  const clashes = new ConflictNotifier({
    kind: "bot-sync-conflict", computerName: (dev) => computerNameIn(d.devices, dev),
    ...(d.notices ? { notices: d.notices } : {}), ...(d.conflictBurstMs !== undefined ? { debounceMs: d.conflictBurstMs } : {}),
  });
  // A first meeting's copy, made before the replace. One that can't be made throws: the version is refused, nothing is
  // replaced, and the stream takes it again later.
  const keep = (id: string, text: string, writer: string): void => {
    let k: { path: string; first: boolean };
    try {
      k = keepReplacedInstructions(d.home, id, text, d.now());
    } catch (e) {
      log(`bots sync: ${id}'s instructions weren't kept, so they aren't replaced yet (${e instanceof Error ? e.name : "error"})`);
      throw e;
    }
    if (!k.first) return;
    told.set(id, ++version);
    const name = textOf(d.records.get(id)?.name ?? id);
    d.notices?.add({
      kind: "bot-instructions-kept",
      text: `${name} was also set up on another of your environments, and its instructions from there are used now. The instructions this environment had for ${name} are kept in the file shown.`,
      where: { bot: id, computer: nameOf(writer), file: join(d.home, k.path) },
    });
  };
  const plain = botDefinitionSource(d, (id, a) => {
    if (a.aside !== undefined && a.tell === true) {
      const name = textOf(d.records.get(id)?.name ?? id);
      d.notices?.add({
        kind: "bot-restored-aside",
        text: `${name} was brought back on ${nameOf(a.writer)}, and some of its files had been made here again meanwhile. Those are kept as they are; what its archive held of them is kept in ${a.aside}.`,
        where: { bot: id },
      });
    }
  }, keep);
  const source: RecordSource<SyncedBotFields> = { ...plain, apply: async (id, value, from) => {
    told.delete(id);
    try {
      await plain.apply(id, value, from);
    } finally {
      // The stream says a clash of this very version right after the apply returns, before anything else runs; a mark
      // still there after that belongs to a version with no clash, and must not swallow a later one.
      const mine = told.get(id);
      if (mine !== undefined) setTimeout(() => { if (told.get(id) === mine) told.delete(id); }, 0).unref?.();
    }
  } };
  const stream = await RecordStream.start<SyncedBotFields>({
    home: d.home, prefix: BOTS_PREFIX, fileName: BOTS_FILE, self: d.self, key: d.key, store: d.secrets, transport: d.transport, registry: d.devices, now: d.now,
    // At most `BOT_PUSH_ENTRIES` a push: at the 1 MiB value limit, a push stays inside the link's 16 MiB frame.
    source, scanEveryMs: d.scanEveryMs ?? BOTS_SCAN_MS, firstScanInBackground: true, limits: { valueBytes: BOT_VALUE_BYTES, pushEntries: BOT_PUSH_ENTRIES },
    onConflict: (id, kept, dropped) => {
      if (told.delete(id)) return;
      clashes.add(textOf(d.records.get(id)?.name ?? id), kept, dropped, { bot: id });
    },
    log: (line) => log(`bots sync: ${line}`),
  });
  // Each change of a record is looked at in the stream's queue (never awaited here: the store's listeners run inside a
  // change the stream itself may be applying).
  // An untouched default the person archives here was never offered, so the stream holds no version of it: its removal is
  // made all the same (`removedUnoffered`), and reaches the other computers as any archive does.
  const untouched = new Set(d.records.list().map((v) => v.id).filter((id) => untouchedDefault(d.home, d.records, id)));
  const offRecords = d.records.watch((change) => {
    if ("removed" in change) {
      const id = change.removed;
      if (untouched.delete(id)) void stream.removedUnoffered(id).catch(() => undefined);
      else void stream.changed(id).catch(() => undefined);
      return;
    }
    const id = change.bot.id;
    if (untouchedDefault(d.home, d.records, id)) untouched.add(id);
    else untouched.delete(id);
    void stream.changed(id).catch(() => undefined);
  });
  const offStore = d.secrets.watch?.((c) => {
    if ("status" in c && c.status.state !== "locked") void stream.catchUp().catch(() => undefined);
  });
  return {
    stream,
    stop: () => {
      offStore?.();
      offRecords();
      clashes.stop();
      stream.close();
    },
  };
}
