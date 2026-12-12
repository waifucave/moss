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
//   routines, the archive and the deleted list. A bot's memory has its own sync (`memory.ts`); its agents aren't synced here.
// * **Instructions a bot writes itself** (a plain Write in its folder) raise no event: the stream looks every minute.
// * **An instructions file that can't be read** is left as it is: the bot's version isn't made from it, so it is never sent
//   blank to the other computers, and nothing here is blanked by it (`BotRecordStore.syncedInstructions` throws).
// * **The first meeting** (the controller's ruling (a)): two computers that each made a bot of the same id before they met
//   (the default bot is one) keep the later write in the stream's order. When that replaces instructions this computer
//   wrote itself and they differ, the replaced text is kept as a plain file in the bot's own folder
//   (`bots/<seg>/kept-instructions/`, never synced, at most `KEPT_MAX` there), and the person is told once per bot, in an
//   engine notice. Later ordinary edits, once the bot is in step, are plain last-writer-wins with no copy. A first meeting
//   is two versions made apart (`onConflict`), or a version replacing a bot the stream here held no version of yet.
//
// `startBotSync(deps)` opens the stream, follows the records (each change is looked at in the stream's own queue, never
// awaited), and gives `stream` and `stop()`. Its first look and each catch-up run in the background.
import { existsSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { BotRecord, BotId, type Text } from "@waifucave/moss-protocol";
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
import { RecordStream, type RecordSource } from "./record-stream";

/** The stream's prefix on the sync methods, and its state file's name. */
export const BOTS_PREFIX = "bots:";
export const BOTS_FILE = "bot-definitions";
/** How often the stream looks at every bot (a bot's own edit of its instructions tells nothing). */
export const BOTS_SCAN_MS = 60_000;
/** The most bytes one bot's definition takes on the wire: instructions of up to 200,000 characters and a long greeting. */
export const BOT_VALUE_BYTES = 1024 * 1024;
/** The folder in a bot's own folder where instructions a first meeting replaced are kept, and how many are kept there. */
export const KEPT_DIR = "kept-instructions";
export const KEPT_MAX = 5;

/** A definition as it arrives: the record's fields (no unknown ones) and the instructions. */
export const SyncedBot = BotRecord.omit({ record: true, id: true, createdAt: true }).extend({ instructions: z.string().max(INSTRUCTIONS_MAX_CHARS) }).strict();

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
  applySyncedBot(id: string, value: SyncedBotFields): Promise<{ replaced?: string }>;
  archiveSyncedBot(id: string): Promise<void>;
}

export interface BotSyncDeps {
  home: string;
  /** This computer's records (the bot side's store). */
  records: Pick<BotRecordStore, "list" | "record" | "get" | "syncedInstructions" | "watch">;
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
  log?: (line: string) => void;
}

export interface BotSync {
  stream: RecordStream<SyncedBotFields>;
  stop(): void;
}

const textOf = (t: Text): string => (typeof t === "string" ? t : t.en);

/** The record store's bots as the stream's source. `apply` goes through the bot service, one change at a time. */
export function botDefinitionSource(d: Pick<BotSyncDeps, "home" | "records" | "bots">, onApplied: (id: string, replaced: string | undefined, writer: string) => void): RecordSource<SyncedBotFields> {
  return {
    list: () => d.records.list().map((v) => v.id),
    read: (id) => {
      const record = d.records.record(id);
      if (record === undefined) return undefined;
      // Throws on an instructions file that can't be read: the stream leaves the bot as it is.
      const instructions = d.records.syncedInstructions(id);
      const { record: _format, id: _id, createdAt: _made, ...fields } = record;
      return { ...fields, instructions };
    },
    apply: async (id, value, from) => {
      if (value === undefined) {
        onApplied(id, undefined, from.writer);
        await d.bots.archiveSyncedBot(id);
        return;
      }
      const { replaced } = await d.bots.applySyncedBot(id, value);
      onApplied(id, replaced, from.writer);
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
  /** Instructions the last `apply` of each bot replaced (this computer's text), for a first meeting's `onConflict`. */
  const replacedBy = new Map<string, string>();
  const nameOf = (device: string): string => {
    const r = d.devices.get(device);
    return r?.computer ?? r?.name ?? "another computer";
  };
  // Set once the stream is up (`apply` runs only after that).
  let streamRef: RecordStream<SyncedBotFields> | undefined;
  const keep = (id: string, text: string, from: string): void => {
    try {
      const k = keepReplacedInstructions(d.home, id, text, d.now());
      if (!k.first) return;
      const name = textOf(d.records.get(id)?.name ?? id);
      d.notices?.add({
        kind: "bot-instructions-kept",
        text: `${name} was also set up on ${from}, and its instructions from there are used now. The instructions this computer had for ${name} are kept in ${k.path}.`,
        where: { bot: id },
      });
    } catch (e) {
      log(`bots sync: ${id}'s replaced instructions weren't kept (${e instanceof Error ? e.name : "error"})`);
    }
  };
  const source = botDefinitionSource(d, (id, replaced, from) => {
    replacedBy.delete(id);
    if (replaced === undefined) return;
    // The stream held no version of this bot yet (its first look hadn't reached it): the text it replaced was this
    // computer's own and never in step, a first meeting the stream can't tell as one. Kept now.
    if (streamRef?.meta(id) === undefined) keep(id, replaced, nameOf(from));
    else replacedBy.set(id, replaced);
  });
  const stream = await RecordStream.start<SyncedBotFields>({
    home: d.home, prefix: BOTS_PREFIX, fileName: BOTS_FILE, self: d.self, key: d.key, store: d.secrets, transport: d.transport, registry: d.devices, now: d.now,
    source, scanEveryMs: d.scanEveryMs ?? BOTS_SCAN_MS, firstScanInBackground: true, limits: { valueBytes: BOT_VALUE_BYTES },
    // Two versions made apart met. When the one dropped was this computer's and the kept one replaced its instructions
    // (a first meeting: neither had seen the other's), the replaced text is kept here and the person told, once per bot.
    onConflict: (id, kept, dropped) => {
      const text = replacedBy.get(id);
      replacedBy.delete(id);
      if (dropped === d.self && text !== undefined) keep(id, text, nameOf(kept));
    },
    log: (line) => log(`bots sync: ${line}`),
  });
  streamRef = stream;
  // Each change of a record is looked at in the stream's queue (never awaited here: the store's listeners run inside a
  // change the stream itself may be applying).
  const offRecords = d.records.watch((change) => {
    const id = "removed" in change ? change.removed : change.bot.id;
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
      stream.close();
    },
  };
}
