// The user layer (spec §6.1): the user's changes to a bot's name, instructions, model, effort, theme and layout.
// A field it sets wins over the plugin's, and Reset clears it. Bots can't write it (§9.1): its folder is
// in the fenced set (`userLayersDir`), and the core changes it only for the user (`bot.setUserLayer` is `userOnly`).
// A bot changes itself by editing its plugin folder, which sits under the layer. Owner: lane D.
//
// One file per bot, `<home>/user-layers/<bot>.json`, rewritten whole (atomic-file.ts). It stays on this computer: the
// layer doesn't sync. What crosses the person's computers is a record bot's definition (sync/bots.ts: its record's fields
// and its instructions), never this file.
import { UserLayerPatch, type Text } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { readJson, removeFileDurably, writeJsonAtomic } from "../sessions/atomic-file";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { userLayerFile, userLayersDir } from "./paths";

export const USER_LAYER_FIELDS = ["name", "instructions", "model", "effort", "theme", "layout", "lan"] as const;
export type UserLayerField = (typeof USER_LAYER_FIELDS)[number];

export interface UserLayer {
  name?: Text;
  instructions?: string;
  model?: string;
  effort?: string;
  theme?: string;
  layout?: string;
  /** The bot's browser tabs may reach the LAN (lane L's `lanBots`). The person's alone: in the user layer, which only
   *  the user writes, and never in a plugin's `bot` entry. */
  lan?: boolean;
}

/** A model the layer names is a qualified catalog id (`<provider>/<model>`, §5.9); the catalogs live in the model
 *  plugins, so the shape is all the core checks here. */
/** A qualified model id, `<provider>/<model>`: what a bot's user layer and its plugin's manifest may name (#311 B2). */
export const MODEL_ID_RE = /^[a-z0-9][a-z0-9.-]*\/\S+$/;
const EFFORT_RE = /^[a-z0-9][a-z0-9-]*$/;

interface StoredLayer {
  userLayer: 1;
  bot: string;
  fields: UserLayer;
}

/** The layer with a patch applied: `null` clears a field, `undefined` leaves it. */
export function applyUserLayerPatch(layer: UserLayer, patch: UserLayerPatch): UserLayer {
  const next: Record<string, unknown> = { ...layer };
  for (const field of USER_LAYER_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    if (value === null) delete next[field];
    else next[field] = structuredClone(value);
  }
  return next as UserLayer;
}

export function userLayerFields(layer: UserLayer): UserLayerField[] {
  return USER_LAYER_FIELDS.filter((f) => layer[f] !== undefined);
}

/** Checks a patch as the protocol's schema does, plus the shapes of a model id and an effort. A bot's tab layout is retired
 *  with the bot tab (G8): a new one is refused; one stored before stays in its file (`layout` in `USER_LAYER_FIELDS`, so an
 *  upgrade drops nothing), unread, and clearing it (`null`) still works. */
export function parseUserLayerPatch(value: unknown): UserLayerPatch {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const unknown = Object.keys(value).filter((k) => !(USER_LAYER_FIELDS as readonly string[]).includes(k));
    if (unknown.length > 0) throw new ContractError("invalid", `a user layer has no ${unknown.map((k) => `"${k}"`).join(", ")}; its fields are ${USER_LAYER_FIELDS.join(", ")}`);
  }
  const parsed = UserLayerPatch.safeParse(value);
  if (!parsed.success) throw new ContractError("invalid", `not a user-layer change: ${parsed.error.issues.map((i) => `${i.path.join(".") || "patch"}: ${i.message}`).join("; ")}`);
  const patch = parsed.data;
  if (typeof patch.model === "string" && !MODEL_ID_RE.test(patch.model)) throw new ContractError("invalid", `"${patch.model}" is not a qualified model id (<provider>/<model>)`);
  if (typeof patch.effort === "string" && !EFFORT_RE.test(patch.effort)) throw new ContractError("invalid", `"${patch.effort}" is not an effort`);
  if (typeof patch.instructions === "string" && patch.instructions.trim() === "") throw new ContractError("invalid", "a bot's instructions can't be empty; clear the field to use the plugin's");
  if (typeof patch.layout === "string") throw new ContractError("invalid", "a bot's tab layout is retired with the bot tab: MOSS Code's window has no bot tab, and MOSS draws its bots in its own window");
  return patch;
}

/** What a stored file holds, keeping only the fields that still parse. */
function fieldsOf(value: unknown): UserLayer {
  const v = value as Partial<StoredLayer> | undefined;
  if (v?.userLayer !== 1 || typeof v.fields !== "object" || v.fields === null) return {};
  const out: Record<string, unknown> = {};
  for (const field of USER_LAYER_FIELDS) {
    const one = UserLayerPatch.safeParse({ [field]: (v.fields as Record<string, unknown>)[field] });
    const parsed = one.success ? (one.data as Record<string, unknown>)[field] : undefined;
    if (parsed !== undefined && parsed !== null) out[field] = parsed;
  }
  return out as UserLayer;
}

export class UserLayerStore {
  readonly #home: string;
  readonly #cache = new Map<string, UserLayer>();
  readonly #documents = new Map<string, StoredLayer>();

  constructor(home: string) {
    this.#home = home;
  }

  get(botId: string): UserLayer {
    let layer = this.#cache.get(botId);
    if (layer === undefined) {
      const doc = readJson(userLayerFile(this.#home, botId)) as StoredLayer | undefined;
      if (doc && typeof doc === "object" && !Array.isArray(doc)) this.#documents.set(botId, doc);
      layer = fieldsOf(doc);
      this.#cache.set(botId, layer);
    }
    return structuredClone(layer);
  }

  /** Applies a checked patch and stores the result; an empty layer leaves no file. */
  set(botId: string, patch: UserLayerPatch): UserLayer {
    const next = applyUserLayerPatch(this.get(botId), patch);
    const path = userLayerFile(this.#home, botId);
    const doc = this.#documents.get(botId);
    if (doc && doc.userLayer > 1) throw new ContractError("conflict", "This bot's settings need a newer MOSS");
    const { userLayer, bot, fields, ...extra } = doc ?? {};
    // Earlier files used the filename alone to name the bot.
    const kept = applyUserLayerPatch(userLayer === 1 && (bot === undefined || bot === botId) ? fields ?? {} : {}, patch);
    if (Object.keys(kept).length === 0 && Object.keys(extra).length === 0) {
      removeFileDurably(path);
      this.#documents.delete(botId);
    } else {
      const saved = { ...extra, userLayer: 1, bot: botId, fields: kept } satisfies StoredLayer;
      writeJsonAtomic(path, saved);
      this.#documents.set(botId, saved);
    }
    this.#cache.set(botId, next);
    return structuredClone(next);
  }

  /** Turns the LAN switch off, keeping the rest (its plugin was removed: LAN access never carries over to whatever
   *  plugin later takes the id). True when it was on. */
  clearLan(botId: string): boolean {
    if (this.get(botId).lan === undefined) return false;
    this.set(botId, { lan: null });
    return true;
  }

  /** The bots with a stored layer whose LAN switch is on. */
  lanStored(): string[] {
    let names: string[];
    try {
      names = readdirSync(userLayersDir(this.#home)).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const n of names) {
      const stored = readJson(join(userLayersDir(this.#home), n)) as Partial<StoredLayer> | undefined;
      if (typeof stored?.bot === "string" && stored.fields?.lan === true) out.push(stored.bot);
    }
    return out;
  }

  /** Reset: every field back to the plugin's. */
  reset(botId: string): void {
    removeFileDurably(userLayerFile(this.#home, botId));
    this.#cache.set(botId, {});
  }
}
