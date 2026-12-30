// The default bot's rename, carried to homes that already hold her (the owner's ruling of 2026-11-20: she is MOSS, coral,
// the kit's tile). A record an earlier build made says "Alpha", holds the earlier default's words and pins no face. Once,
// at the first start with this build, every part of her that is still exactly as an earlier default left it takes the
// new default, field by field; whatever the person changed is kept:
//   * name: exactly "Alpha", and the person's layer holds no name for her;
//   * instructions: the file is an earlier default's text (compared by hash, trailing space ignored), and the layer holds
//     no instructions for her;
//   * greeting: an earlier default's text, likewise;
//   * face: no pins at all (or only the look her name gives, stored since: face.ts) gets the default's look.
// The step is recorded in `user-layers/moved/default-bot.json` (beside the move's journal, in the fenced folder) the first
// time her live record is looked at, whatever it changed, so it never runs twice: a person who later un-pins a trait or
// renames her is never overruled at the next start. Her instructions alone are looked at on every start: a text that is still,
// word for word, an earlier default's was changed by nobody, so new words reach a home the step ran in long ago. A home where she is archived or absent is not marked: she is
// refreshed at the start after the person brings her back, if she is still untouched. Only the earlier defaults' hashes are
// kept here, to recognise them.
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { BotFace, BotPatch, BotRecord, Text } from "@waifucave/moss-protocol";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import { DEFAULT_BOT_FACE, DEFAULT_BOT_GREETING, DEFAULT_BOT_ID, DEFAULT_BOT_INSTRUCTIONS, DEFAULT_BOT_NAME, PLUGIN_ERA_MODEL } from "./default-bot";
import type { UserLayerStore } from "./user-layer";
import { completeFace, sameFace } from "./face";

export const DEFAULT_BOT_REFRESH_FILE = ["user-layers", "moved", "default-bot.json"] as const;
/** The default bots a person or a bot changed on this computer (`markDefaultBotTouched`): this computer's own fact, never
 *  synced, beside the refresh's marker. */
export const DEFAULT_BOT_TOUCHED_FILE = ["user-layers", "moved", "default-bot-touched.json"] as const;
const touchedPath = (home: string) => join(home, ...DEFAULT_BOT_TOUCHED_FILE);

/** Whether a person or a bot changed this default bot here (an edit through the service, or her instructions written by
 *  a bot or the person), whatever the values now are. A marker that can't be read counts as touched. */
export function defaultBotTouched(home: string, id: string): boolean {
  try {
    lstatSync(touchedPath(home));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
  const ids = (readJson(touchedPath(home)) as { ids?: unknown } | undefined)?.ids;
  return !Array.isArray(ids) || ids.includes(id);
}

/** Notes that a person or a bot changed default bot `id` here (the build's own refresh never calls this). */
export function markDefaultBotTouched(home: string, id: string): void {
  if (defaultBotTouched(home, id)) return;
  const ids = (readJson(touchedPath(home)) as { ids?: unknown } | undefined)?.ids;
  const before = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  writeJsonAtomic(touchedPath(home), { touched: 1, ids: [...before, id].sort() }, { mode: 0o600 });
}

const OLD_NAME = "Alpha";

const hash = (text: string): string => createHash("sha256").update(text.trim()).digest("hex").slice(0, 16);

/** SHA-256 (first 16 hex digits) of every earlier default's instructions: the engine's own default of the build before
 *  this ruling, and the bundled `alpha` plugin's `bot/instructions.md` as it stood across its history (a home that moved
 *  her from the plugin era holds one of those). */
const OLD_INSTRUCTIONS = new Set([
  "5ca7ad28abbc3599", "39892f50c1799862", "718da5ebb6b5bc07", "dd710010569ae5f2", "a4b9409ba7f222ce", "6855e8ea00979d75", "51918ae507e4b90d",
  // Until 2026-12-26: its line about reminders.
  "59ba9d8ab353a133",
  // Until 2026-12-29: its setup in a fixed order.
  "1c6d75c73dcf29ee",
  // Until 2026-12-30: its line about asking before what is hard to undo.
  "4da57399b185b0ba",
]);
/** Whether these are the default bot's words as this build or an earlier one wrote them. */
export const defaultInstructions = (text: string): boolean => { const h = hash(text); return h === hash(DEFAULT_BOT_INSTRUCTIONS) || OLD_INSTRUCTIONS.has(h); };
/** Likewise the greetings (the engine's, and the plugin's `bot/greeting.md`). */
const OLD_GREETINGS = new Set(["17c9dece97ca5f00", "9adeec30946d0684", "eff1932000077e54", "6f261b7d51371a99"]);

interface Marker {
  refresh: 1;
  id: string;
  at: number;
  /** The fields it changed (none: all were the person's, or already new). */
  changed: string[];
}

/** What the store gives the step: her record and instructions, and a way to change them. */
export interface RefreshStore {
  record(id: string): BotRecord | undefined;
  instructions(id: string): string;
  edit(id: string, patch: BotPatch): Promise<unknown>;
}

const markerPath = (home: string) => join(home, ...DEFAULT_BOT_REFRESH_FILE);

/** Whether the step has run (or its marker is there and can't be read: then it is left alone). */
export function defaultBotRefreshed(home: string): boolean {
  try {
    lstatSync(markerPath(home));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** Her whole look as a build makes her: the default's pins, the rest stored from her name (face.ts). */
function defaultLook(): BotFace {
  return completeFace(DEFAULT_BOT_NAME, DEFAULT_BOT_FACE);
}

/** Whether her face pins nothing beyond what her name gives: none at all, or the look her name gives stored as it is
 *  (face.ts keeps each bot's look as its own; a build that stored it from her name pinned nothing she chose). */
function nameOnlyFace(record: BotRecord): boolean {
  const face = record.face;
  return face === undefined || Object.keys(face).length === 0 || sameFace(face, completeFace(record.name));
}

/** The patch that takes her to the new default where she is still an earlier default's; empty when nothing is. */
export function refreshPatch(record: BotRecord, instructions: string, layer: { name?: Text; instructions?: string }): BotPatch {
  const patch: BotPatch = {};
  if (layer.name === undefined && record.name === OLD_NAME) patch.name = DEFAULT_BOT_NAME;
  if (layer.instructions === undefined && OLD_INSTRUCTIONS.has(hash(instructions))) patch.instructions = DEFAULT_BOT_INSTRUCTIONS;
  if (record.greeting !== undefined && OLD_GREETINGS.has(hash(record.greeting))) patch.greeting = DEFAULT_BOT_GREETING;
  if (nameOnlyFace(record)) patch.face = defaultLook();
  return patch;
}

/**
 * Whether a default bot's values are still exactly as a build left her (the sync adds `defaultBotTouched`: a person's
 * choice that equals a default is still theirs): made by the default, and every field this build's default
 * or an earlier default's (the step above taking an earlier one to this one is a build's change, not the person's): her
 * name, instructions and greeting, her face (the default's pins or none), her model (none, or the plugin era's the move
 * kept) and nothing else set. Nothing the person or a bot changed. The bots' sync never offers such a bot as a version of
 * this computer's own (sync/bots.ts): it only takes what the person's other computers wrote of her.
 */
export function untouchedDefaultBot(record: BotRecord, instructions: string): boolean {
  if (record.madeBy.kind !== "default") return false;
  if (record.name !== DEFAULT_BOT_NAME && record.name !== OLD_NAME) return false;
  if (!defaultInstructions(instructions)) return false;
  if (record.greeting !== undefined && hash(record.greeting) !== hash(DEFAULT_BOT_GREETING) && !OLD_GREETINGS.has(hash(record.greeting))) return false;
  const face = record.face ?? {};
  // A build's face: the default's pins, those pins with the rest stored from her name (face.ts), or the look her name
  // alone gives (an earlier build's record with no pins, its look stored since).
  const defaultFace = nameOnlyFace(record) || sameFace(face, DEFAULT_BOT_FACE) || sameFace(face, defaultLook());
  if (!defaultFace) return false;
  const pluginEra = record.model === PLUGIN_ERA_MODEL.model && (record.effort === undefined || record.effort === PLUGIN_ERA_MODEL.effort);
  if (!(record.model === undefined && record.effort === undefined) && !pluginEra) return false;
  return record.visualAnswers === undefined && record.ownWork === undefined;
}

/** Runs the step once, and after that for her instructions alone. Returns the fields it changed, or undefined when it had nothing
 *  to do (done already, her record isn't there, or it isn't the default's own). */
export async function refreshDefaultBot(o: { home: string; store: RefreshStore; layers: Pick<UserLayerStore, "get">; now: () => number; warn?: (m: string) => void }): Promise<string[] | undefined> {
  // Everything here is inside the guard: a fault in this step is a line in the log, never a start that fails.
  try {
    const before = defaultBotRefreshed(o.home);
    const record = o.store.record(DEFAULT_BOT_ID);
    // Hers only: made by the default, or moved from her plugin; a bot of the person's own that took the id is theirs.
    if (record === undefined || !(record.madeBy.kind === "default" || (record.madeBy.kind === "move" && record.madeBy.plugin === DEFAULT_BOT_ID))) return undefined;
    const whole = refreshPatch(record, o.store.instructions(DEFAULT_BOT_ID), o.layers.get(DEFAULT_BOT_ID));
    const patch: BotPatch = !before ? whole : whole.instructions === undefined ? {} : { instructions: whole.instructions };
    const changed = Object.keys(patch);
    if (changed.length > 0) await o.store.edit(DEFAULT_BOT_ID, patch);
    if (before) return changed.length > 0 ? changed : undefined;
    writeJsonAtomic(markerPath(o.home), { refresh: 1, id: DEFAULT_BOT_ID, at: o.now(), changed } satisfies Marker, { mode: 0o600 });
    return changed;
  } catch (err) {
    o.warn?.(`the default bot's rename wasn't carried over: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}
