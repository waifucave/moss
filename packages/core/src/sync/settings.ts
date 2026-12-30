// Settings sync between a person's computers (lead L12, lane KS4; spec §8.5 "Settings and access", §5.4). One signed
// record stream (`sync/record-stream.ts`, prefix `settings:`, state file `sync/settings-records.json`) over one source
// with four kinds of record: `s:<path>` one per synced settings key (`SYNCED_SETTINGS_KEYS`), `p:<json>` one per
// plugin account/bot setting, `t:<plugin id>` one per plugin synced store, and `b:paused` the bots' pause switch (`bots.pause`), which holds on every environment. Nothing here signs, orders or sends: the stream
// does (the later write on the shared clock wins, then the writer id), and calls `apply` for a record that won. A remote value is written through the same doors a local
// edit uses (`loadSettings`/`saveSettings`, `PluginSettings.set`, `SyncedStores.replaceFromSync`), so the file watcher's live
// reload and the plugins' own change events fire as for any change; there is no second reader of settings.json.
import { dirname } from "node:path";
import { settingTemplated, SYNCED_STORE_LIMIT_BYTES } from "@waifucave/moss-plugin-sdk";
import { ContractError, type Unsubscribe } from "../contracts/common";
import { finishCutSaves } from "../sessions/atomic-file";
import { AnyPluginId, BotId } from "@waifucave/moss-protocol";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { PORTRAIT_SETTING_MAX, type PluginSettings, type PluginSettingsBackend } from "../plugin-host/api/settings";
import type { SyncedStores } from "../plugin-host/api/storage";
import { lastKeptAside, readJsonOrKeepAside, writeJsonFlushed } from "../plugin-host/paths";
import { loadSettings, storedSettings, writeStoredSettings, type Settings, SYNCED_SETTINGS_KEYS } from "../settings";
import type { NoticeInput } from "../engine-notices/store";
import { computerNameIn, ConflictNotifier } from "./conflict-notices";
import { RecordStream, type RecordFrom, type RecordSource, type RecordStreamOptions } from "./record-stream";

/** One kind of record's side of the source: ids, current value, and writing a version that won. */
export interface PartSource<V> {
  list(): string[];
  read(id: string): V | undefined | Promise<V | undefined>;
  /** Done once the value is kept: the stream says it holds the version after that. */
  apply(id: string, value: V | undefined, from: string): void | Promise<void>;
  /** When a value that isn't here now may have been lost to a damaged file (`RecordSource.lostAt`). */
  lostAt?(id: string): number | undefined;
}

/** Stable JSON: object keys sorted, so the same value always encodes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const isPlain = (v: unknown): v is string | number | boolean => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function getPath(root: unknown, path: string): unknown {
  let cur = root;
  for (const part of path.split(".")) {
    if (!isObject(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function setPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cur = root;
  for (const part of parts.slice(0, -1)) {
    if (!isObject(cur[part])) {
      if (value === undefined) return;
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1]!;
  if (value === undefined) delete cur[last];
  else cur[last] = value;
}

// ---- settings.json ----------------------------------------------------------------------------------------------------

export interface SettingsSourceDeps {
  settingsPath: string;
  load?(path: string): Settings;
  save?(path: string, s: Settings): void;
  log?(msg: string): void;
}

export type SettingsSource = PartSource<unknown>;

/** One record per synced key: the id is the dotted path, the value what sits there. */
export function settingsSource(d: SettingsSourceDeps): SettingsSource {
  // Keep the exact document behind the validated view. Reading the view alone would
  // strip a newer field and make our next scan sign that loss as a local edit.
  const load = d.load ?? ((p: string) => {
    let document: Record<string, unknown> | undefined;
    const view = loadSettings(p, { document: (raw) => { document = raw; } });
    return document ?? view;
  });
  const log = d.log ?? (() => {});
  let lastGood: Record<string, unknown> | undefined;
  // A torn or unreadable file keeps answering with its last good read, so a bad moment never reads as "everything deleted".
  const current = (writing = false): Record<string, unknown> => {
    try {
      lastGood = load(d.settingsPath);
    } catch (err) {
      // Never read yet: the stream must not take "nothing" for "everything removed", so this throws (list/read throw while
      // the items can't be read). Once read, a torn file keeps answering with the last good read.
      if (writing || lastGood === undefined) throw err;
    }
    return lastGood;
  };
  const synced = new Set<string>(SYNCED_SETTINGS_KEYS);
  const read = (id: string): unknown => (synced.has(id) ? getPath(current(), id) : undefined);
  return {
    list: () => SYNCED_SETTINGS_KEYS.filter((k) => read(k) !== undefined),
    read,
    apply(id, value, from) {
      if (!synced.has(id)) {
        log(`settings sync: ${from} sent ${JSON.stringify(id.slice(0, 64))}, which doesn't sync; ignored`);
        return;
      }
      finishCutSaves(dirname(d.settingsPath)); // before it is read
      const cur = current(true);
      const next = structuredClone(cur);
      setPath(next, id, value === undefined ? undefined : structuredClone(value));
      const parsed = storedSettings({ ...next, schemaVersion: 3 });
      if (!parsed.success) {
        log(`settings sync: ${id} from ${from} isn't a valid setting here; not applied`);
        throw new ContractError("failed", "This environment couldn't apply the setting.");
      }
      const was = getPath(cur, id);
      if ((was === undefined) === (value === undefined) && canonicalJson(was) === canonicalJson(value)) return;
      if (d.save) d.save(d.settingsPath, parsed.data);
      else writeStoredSettings(d.settingsPath, next);
      lastGood = next;
    },
  };
}

// ---- plugin settings (account and bot values) --------------------------------------------------------------------------

type Slot = "account" | "bot";
/** A plugin setting record's id: `[pluginId, "account", key]` or `[pluginId, "bot", botId, key]`, as JSON. */
const settingId = (pluginId: string, slot: Slot, key: string, bot?: string): string => JSON.stringify(slot === "bot" ? [pluginId, slot, bot, key] : [pluginId, slot, key]);
function parseSettingId(id: string): { pluginId: string; slot: Slot; key: string; bot?: string } | undefined {
  try {
    const a: unknown = JSON.parse(id);
    if (!Array.isArray(a) || !a.every((x) => typeof x === "string")) return undefined;
    if (a.length === 3 && a[1] === "account") return { pluginId: a[0]!, slot: "account", key: a[2]! };
    if (a.length === 4 && a[1] === "bot") return { pluginId: a[0]!, slot: "bot", bot: a[2]!, key: a[3]! };
  } catch {
    /* not an id of ours */
  }
  return undefined;
}

export interface PluginSettingsSourceDeps {
  registry: Pick<PluginRegistry, "list" | "get">;
  backend: PluginSettingsBackend;
  /** The plugin host's settings once it is up: a value goes in only through its `set` (the field's checks, change events). */
  settings(): Pick<PluginSettings, "set"> | undefined;
  /** Where values for a plugin or field this computer doesn't know yet wait (plain values only, never a secret): a file under
   *  the settings folder. Absent: they wait in memory only. */
  pendingPath?: string;
  log?(msg: string): void;
}

/** A plugin settings source that also settles what waited for a manifest. */
export interface PluginSettingsPart extends PartSource<unknown> {
  /** An explicit choice here replaces a choice only a newer manifest understands. */
  changed(id: string): void;
  /** Whether this id may sync at all (a record for a field known here to be a secret, device-scoped or templated may not). */
  accepts(id: string): boolean;
  /** Applies each parked value whose plugin and field are known now, with the full checks, and drops the ones that fail them.
   *  Returns the ids it settled or dropped. */
  settle(): string[];
}

/** The most a plugin setting's value may hold, as JSON, from another computer (a string field holds up to 8,192 characters). */
const REMOTE_SETTING_MAX = 8_300;
/** A bot's picture is larger; so may a field be that this environment doesn't know yet. (An older MOSS doesn't take one that large and does without it.) */
const REMOTE_PORTRAIT_MAX = PORTRAIT_SETTING_MAX + 16;
/** The most values that wait for a plugin this computer doesn't know. */
const PENDING_MAX = 512;

export function pluginSettingsSource(d: PluginSettingsSourceDeps): PluginSettingsPart {
  const log = d.log ?? (() => {});
  /** The manifest's field when it syncs: not a `secret` (keys travel in the keys stream), not one that feeds a host or a
   *  program (`settingTemplated`: only the user, on a sealed card, changes those), scope `account` or `bot`, a bot's `bot-device` ones being kept here alone. */
  const syncing = (pluginId: string, key: string): { scope: Slot; choices?: string[]; portrait?: true } | "unknown" | undefined => {
    const record = d.registry.get(pluginId);
    const fields = record?.manifest?.settings;
    if (record === undefined || fields === undefined) return "unknown";
    const f = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (f === undefined) return "unknown";
    const scope = f.scope ?? "account";
    if (f.type === "secret" || scope === "device" || scope === "bot-device" || settingTemplated(record.manifest, key)) return undefined;
    return { scope, ...(f.about === "portrait" ? { portrait: true as const } : {}), ...(f.type === "enum" ? { choices: (f.options ?? []).map((o) => typeof o === "string" ? o : o.value) } : {}) };
  };
  // Values for a plugin or field not known here yet: plain settings values only, kept apart from the plugin's own settings
  // file until its manifest says what the field is. Never a secret (a secret doesn't sync here at all).
  let pending: Record<string, unknown> | undefined;
  const loadPending = (): Record<string, unknown> => {
    if (pending !== undefined) return pending;
    // One that can't be read throws, as the source must: what waits in it isn't removed. A damaged one is moved aside, and starts empty.
    const v = d.pendingPath === undefined ? {} : readJsonOrKeepAside(d.pendingPath, "what waits for its plugin");
    pending = {};
    for (const [k, x] of Object.entries(v)) if (isPlain(x) && parseSettingId(k) !== undefined) pending[k] = x;
    return pending;
  };
  const savePending = (): void => {
    if (d.pendingPath === undefined) return;
    writeJsonFlushed(d.pendingPath, pending ?? {});
  };
  /** The same for who asks outside the stream; undefined while it can't be read. */
  const pendingNow = (): Record<string, unknown> | undefined => {
    try { return loadPending(); } catch (err) {
      log(`plugin settings sync: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
  const changed = (id: string) => {
    const waiting = pendingNow();
    if (waiting === undefined) return;
    if (!Object.hasOwn(waiting, id)) return;
    delete waiting[id];
    savePending();
  };
  const setValue = (p: NonNullable<ReturnType<typeof parseSettingId>>, value: unknown, from: string): boolean => {
    try {
      d.settings()!.set(p.pluginId, p.key, value, p.bot);
      return true;
    } catch (err) {
      log(`plugin settings sync: ${p.pluginId}'s ${p.key} from ${from} refused: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
  return {
    changed,
    list() {
      const out: string[] = [];
      for (const r of d.registry.list()) {
        if (r.manifest?.settings === undefined) continue;
        const values = d.backend.read(r.id);
        for (const key of Object.keys(r.manifest.settings)) {
          const s = syncing(r.id, key);
          if (s === undefined || s === "unknown") continue;
          if (s.scope === "account" && Object.hasOwn(values.account, key)) out.push(settingId(r.id, "account", key));
          if (s.scope === "bot") for (const [bot, slot] of Object.entries(values.bot)) if (Object.hasOwn(slot, key)) out.push(settingId(r.id, "bot", key, bot));
        }
      }
      // What waits for its manifest is still this computer's copy of the record: left out, a scan would take it for removed.
      for (const id of Object.keys(loadPending())) if (!out.includes(id)) out.push(id);
      return out;
    },
    read(id) {
      const p = parseSettingId(id);
      if (p === undefined) return undefined;
      const s = syncing(p.pluginId, p.key);
      if (s === "unknown") return loadPending()[id];
      if (s === undefined || s.scope !== p.slot) return undefined;
      if (Object.hasOwn(loadPending(), id)) return loadPending()[id];
      const values = d.backend.read(p.pluginId);
      const slot = p.slot === "account" ? values.account : values.bot[p.bot!];
      return slot !== undefined && Object.hasOwn(slot, p.key) ? slot[p.key] : undefined;
    },
    accepts(id) {
      const p = parseSettingId(id);
      if (p === undefined) return false;
      const s = syncing(p.pluginId, p.key);
      return s === "unknown" || (s !== undefined && s.scope === p.slot);
    },
    apply(id, value, from) {
      const p = parseSettingId(id);
      if (p === undefined) return log(`plugin settings sync: ${from} sent an id this environment doesn't know; ignored`);
      const s = syncing(p.pluginId, p.key);
      if (s === undefined) return log(`plugin settings sync: ${p.pluginId}'s ${p.key} doesn't sync; ${from}'s value ignored`);
      if (s !== "unknown" && s.scope !== p.slot) return log(`plugin settings sync: ${p.pluginId}'s ${p.key} isn't a ${p.slot} setting here; ignored`);
      let size = Infinity;
      try { size = JSON.stringify(value ?? null).length; } catch { /* not JSON */ }
      if (size > (s === "unknown" || s.portrait === true ? REMOTE_PORTRAIT_MAX : REMOTE_SETTING_MAX)) throw new ContractError("failed", "This plugin setting is too large to sync.");
      if (s !== "unknown" && d.settings() !== undefined && !(typeof value === "string" && s.choices && !s.choices.includes(value))) {
        if (!setValue(p, value, from)) throw new ContractError("failed", "This environment couldn't apply the plugin setting.");
        changed(id);
        return;
      }
      // The plugin or the field isn't known here yet (the plugin list syncs separately), or the plugin host isn't up: the
      // value waits apart, and goes in through `set` with the full checks once the manifest is there.
      if (value !== undefined && !isPlain(value)) throw new ContractError("failed", "This plugin setting isn't a plain value.");
      if (p.slot === "bot" && !BotId.safeParse(p.bot).success) throw new ContractError("failed", "This plugin setting names an unknown bot.");
      const w = loadPending();
      if (value === undefined) delete w[id];
      else if (Object.hasOwn(w, id) || Object.keys(w).length < PENDING_MAX) w[id] = value;
      else throw new ContractError("failed", "Too many settings are waiting for plugins on this environment.");
      savePending();
    },
    lostAt(id) {
      const p = parseSettingId(id);
      if (p === undefined) return undefined;
      // Each value from the file it is in: one that waits for its plugin isn't in the plugin's own.
      if (syncing(p.pluginId, p.key) !== "unknown") return d.backend.damagedAt?.(p.pluginId);
      return d.pendingPath === undefined ? undefined : lastKeptAside(d.pendingPath);
    },
    settle() {
      const w = pendingNow();
      if (w === undefined) return [];
      const done: string[] = [];
      for (const [id, value] of Object.entries(w)) {
        const p = parseSettingId(id)!;
        const s = syncing(p.pluginId, p.key);
        if (s === "unknown") continue; // still no manifest, or no such field yet
        if (s?.scope === p.slot && typeof value === "string" && s.choices && !s.choices.includes(value)) continue;
        if (s !== undefined && s.scope === p.slot && d.settings() !== undefined) {
          if (!setValue(p, value, "a waiting value")) continue;
        }
        else if (s !== undefined && d.settings() === undefined) continue; // the host isn't up: wait on
        else log(`plugin settings sync: ${p.pluginId}'s ${p.key} doesn't sync here; its waiting value was dropped`);
        delete w[id];
        done.push(id);
      }
      if (done.length > 0) savePending();
      return done;
    },
  };
}

// ---- plugin synced stores -----------------------------------------------------------------------------------------------

export interface PluginStoresSourceDeps {
  registry: Pick<PluginRegistry, "list">;
  stores: Pick<SyncedStores, "syncedView" | "replaceFromSync" | "written"> & Partial<Pick<SyncedStores, "damagedAt">>;
  log?(msg: string): void;
}

/** One record per plugin: its whole store (minus the `moss.` keys that stay on each computer), up to 1 MB. A store just under
 *  1 MB can still be refused on the receiver: its own `moss.` keys are merged back before the limit is checked. */
export function pluginStoresSource(d: PluginStoresSourceDeps): PartSource<Record<string, unknown>> {
  const log = d.log ?? (() => {});
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  return {
    list: () => d.registry.list().map((r) => r.id).filter((id) => Object.keys(d.stores.syncedView(id)).length > 0),
    async read(id) {
      // What the plugin just stored is kept here first: a version of it goes to the others only then.
      await d.stores.written(id);
      const v = d.stores.syncedView(id);
      if (bytes(v) > SYNCED_STORE_LIMIT_BYTES) throw new ContractError("failed", "The local plugin store is too large to sync.");
      return Object.keys(v).length === 0 ? undefined : v;
    },
    lostAt: (id) => d.stores.damagedAt?.(id),
    async apply(id, value, from) {
      // Returning normally tells the stream this version is on disk. A subsequent
      // scan would then send our unchanged (possibly empty) store back as an edit.
      try {
        if (value !== undefined && (!isObject(value) || bytes(value) > SYNCED_STORE_LIMIT_BYTES)) throw new ContractError("failed", "The plugin store is too large or isn't an object.");
        d.stores.replaceFromSync(id, value ?? {});
      } catch (err) {
        log(`plugin store sync: ${id}'s store from ${from} refused: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
      await d.stores.written(id); // couldn't be written: not taken, and pulled again
    },
  };
}


// ---- one source over the three kinds, and the wiring ---------------------------------------------------------------------

/** The stream's prefix on the sync methods and its state file (`<home>/sync/settings-records.json`). */
export const SETTINGS_STREAM_PREFIX = "settings:";
export const SETTINGS_STREAM_FILE = "settings-records";
/** The most a plugin's store may hold as a record: the store's own limit and the JSON around it. */
const STORE_RECORD_BYTES = SYNCED_STORE_LIMIT_BYTES + 4_096;

type Kind = "s" | "p" | "t" | "b";
/** The pause switch's record. */
export const PAUSE_RECORD = "b:paused";
const kindOf = (id: string): Kind | undefined => (id === PAUSE_RECORD ? "b" : id.startsWith("s:") ? "s" : id.startsWith("p:") ? "p" : id.startsWith("t:") ? "t" : undefined);

export interface SettingsParts {
  settings: SettingsSource;
  plugin: Pick<PluginSettingsPart, "list" | "read" | "apply"> & Partial<Pick<PluginSettingsPart, "accepts" | "lostAt">>;
  stores: PartSource<Record<string, unknown>>;
  pause?: PausePart;
}

/** The bots' pause switch. `read`: undefined while it was never moved here, or can't be read. */
export interface PausePart { read(): boolean | undefined; set(paused: boolean): void }

/** The three kinds as the one `RecordSource` the stream takes. `list` and `read` throw while settings.json has never been
 *  readable. A part's `apply` never awaits the stream (the stream's queue runs it). */
export function settingsRecordSource(parts: SettingsParts): RecordSource<unknown> {
  return {
    requiresLocalComparison: true,
    list: () => [
      ...parts.settings.list().map((k) => `s:${k}`),
      ...parts.plugin.list().map((i) => `p:${i}`),
      ...parts.stores.list().map((i) => `t:${i}`),
      ...(parts.pause?.read() === undefined ? [] : [PAUSE_RECORD]),
    ],
    read(id) {
      switch (kindOf(id)) {
        case "s": return parts.settings.read(id.slice(2));
        case "p": return parts.plugin.read(id.slice(2));
        case "t": return parts.stores.read(id.slice(2));
        case "b": return parts.pause?.read();
        default: return undefined;
      }
    },
    apply(id, value, from: RecordFrom) {
      switch (kindOf(id)) {
        case "s": return parts.settings.apply(id.slice(2), value, from.writer);
        case "p": return parts.plugin.apply(id.slice(2), value, from.writer);
        case "t": return parts.stores.apply(id.slice(2), value as Record<string, unknown> | undefined, from.writer);
        // (Taken away there says nothing of it: it stays as it is here.)
        case "b": return typeof value === "boolean" ? parts.pause?.set(value) : undefined;
        default: return undefined;
      }
    },
    lostAt(id) {
      switch (kindOf(id)) {
        case "p": return parts.plugin.lostAt?.(id.slice(2));
        case "t": return parts.stores.lostAt?.(id.slice(2));
        default: return undefined;
      }
    },
    encode: canonicalJson,
    decode(text, id) {
      try {
        const v: unknown = JSON.parse(text);
        if (kindOf(id) === "t" && !isObject(v)) return undefined;
        if (kindOf(id) === "b" && typeof v !== "boolean") return undefined;
        return v;
      } catch {
        return undefined;
      }
    },
    accepts(id) {
      switch (kindOf(id)) {
        case "s": return (SYNCED_SETTINGS_KEYS as readonly string[]).includes(id.slice(2));
        case "p": return parts.plugin.accepts?.(id.slice(2)) ?? parseSettingId(id.slice(2)) !== undefined;
        case "t": return AnyPluginId.safeParse(id.slice(2)).success;
        case "b": return parts.pause !== undefined;
        default: return false;
      }
    },
  };
}

export interface SettingsSyncDeps extends SettingsSourceDeps {
  registry: Pick<PluginRegistry, "list" | "get" | "watchTrees"> & Partial<Pick<PluginRegistry, "watch">>;
  pluginSettings: PluginSettingsBackend;
  pluginSettingsHost(): Pick<PluginSettings, "set" | "watch"> | undefined;
  /** Values for plugins this computer doesn't know yet wait in this file (under the settings folder). */
  pendingPath?: string;
  stores: Pick<SyncedStores, "syncedView" | "replaceFromSync" | "written" | "watchAll"> & Partial<Pick<SyncedStores, "damagedAt">>;
  /** The bots' pause switch here (bots/gate.ts); `watch`: it was moved here. */
  pause?: PausePart & { watch(fn: () => void): Unsubscribe };
  /** Calls `fn` after each settled change of settings.json (the settings watcher's apply). */
  onSettingsChanged(fn: () => void): Unsubscribe;
  /** What `RecordStream.start` needs besides the source and the prefix: home, self, key, store, transport, registry, now,
   *  and optionally entitled, scanEveryMs, onConflict. */
  stream: Omit<RecordStreamOptions<unknown>, "source" | "prefix" | "fileName" | "limits">;
  /** Where the person hears which version was kept when a setting was changed on two computers apart (kind
   *  `settings-sync-conflict`; a burst of clashes is one notice). */
  notices?: { add(input: NoticeInput): unknown };
  /** How long a burst of clashes is gathered into one notice (default 2 s). */
  conflictBurstMs?: number;
}

/** The plain words for a synced setting's key, as the Settings screen names them. */
const SETTING_WORDS: Readonly<Record<string, string>> = {
  provider: "default model setting",
  pins: "pinned models setting",
  roleEfforts: "reasoning effort setting",
  "titles.enabled": "automatic titles setting",
  "titles.model": "title model setting",
  "reviewer.enabled": "command reviewer setting",
  "reviewer.model": "command reviewer model setting",
  "reviewer.classes": "command reviewer classes setting",
  "mcp.toolPermissions": "tool permissions setting",
  "mcp.toolAvailability": "tool availability setting",
  "mcp.toolsSeen": "tools seen setting",
  "mcp.disabled": "disabled connectors setting",
  toolSearch: "tool search setting",
  "worktree.baseRef": "worktree base setting",
  webSearch: "web search setting",
  workflows: "workflows setting",
  "cleaner.enabled": "session cleaner setting",
  "setup.dismissed": "setup guide setting",
};

/** A record's id as the person knows the item. */
export function settingRecordWords(id: string, registry: Pick<PluginRegistry, "get">): string {
  const plugin = (pluginId: string): string => {
    const n = registry.get(pluginId)?.manifest?.name;
    return (typeof n === "string" ? n : n?.en) ?? pluginId;
  };
  switch (kindOf(id)) {
    case "s": {
      const key = id.slice(2);
      return SETTING_WORDS[key] ?? `${key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[._-]+/g, " ").toLowerCase()} setting`;
    }
    case "p": {
      const p = parseSettingId(id.slice(2));
      if (p === undefined) return "plugin setting";
      const title = registry.get(p.pluginId)?.manifest?.settings?.[p.key]?.title;
      const words = typeof title === "string" ? title : title?.en;
      return `${words !== undefined && words !== "" ? words : p.key} setting of ${plugin(p.pluginId)}`;
    }
    case "t": return `${plugin(id.slice(2))} saved data`;
    case "b": return "pause of your bots";
    default: return "setting";
  }
}

export interface SettingsSync {
  stream: RecordStream<unknown>;
  stop(): void;
}

/** Starts the stream over this computer's settings, plugin settings and plugin stores, and tells it of each local change
 *  (without waiting for it: a change is looked at in the stream's own queue). */
export async function startSettingsSync(d: SettingsSyncDeps): Promise<SettingsSync> {
  const settings = settingsSource(d);
  const plugin = pluginSettingsSource({ registry: d.registry, backend: d.pluginSettings, settings: () => d.pluginSettingsHost(), ...(d.pendingPath ? { pendingPath: d.pendingPath } : {}), ...(d.log ? { log: d.log } : {}) });
  const stores = pluginStoresSource({ registry: d.registry, stores: d.stores, ...(d.log ? { log: d.log } : {}) });
  const clashes = new ConflictNotifier({
    kind: "settings-sync-conflict", computerName: (dev) => computerNameIn(d.stream.registry, dev),
    ...(d.notices ? { notices: d.notices } : {}), ...(d.conflictBurstMs !== undefined ? { debounceMs: d.conflictBurstMs } : {}),
  });
  const stream = await RecordStream.start<unknown>({
    ...d.stream,
    onConflict: (id, kept, dropped) => {
      clashes.add(settingRecordWords(id, d.registry), kept, dropped);
      d.stream.onConflict?.(id, kept, dropped);
    },
    prefix: SETTINGS_STREAM_PREFIX, fileName: SETTINGS_STREAM_FILE, limits: { valueBytes: STORE_RECORD_BYTES },
    source: settingsRecordSource({ settings, plugin, stores, ...(d.pause === undefined ? {} : { pause: d.pause }) }),
  });
  const offs: Unsubscribe[] = [];
  // A plugin that arrives (or whose manifest changes) settles what waited for it.
  if (d.registry.watch !== undefined) offs.push(d.registry.watch(() => void plugin.settle()));
  // An update can change the options without changing the plugin's state.
  if (d.registry.watchTrees !== undefined) offs.push(d.registry.watchTrees(() => void plugin.settle()));
  plugin.settle();
  // A change is only ever "looked at": the stream makes a new version when the value's digest differs, so what it applied
  // itself never comes back as one.
  offs.push(d.onSettingsChanged(() => { for (const k of SYNCED_SETTINGS_KEYS) void stream.changed(`s:${k}`); }));
  const host = d.pluginSettingsHost();
  if (host !== undefined) {
    offs.push(host.watch((c) => {
      const f = d.registry.get(c.pluginId)?.manifest?.settings?.[c.key];
      const slot: Slot | undefined = f?.scope === "bot" ? "bot" : f?.scope === "device" || f?.scope === "bot-device" ? undefined : "account";
      if (slot !== undefined) {
        const id = settingId(c.pluginId, slot, c.key, c.bot);
        plugin.changed(id);
        void stream.changed(`p:${id}`);
      }
    }));
  }
  if (d.pause !== undefined) offs.push(d.pause.watch(() => void stream.changed(PAUSE_RECORD)));
  offs.push(d.stores.watchAll((pluginId) => void stream.changed(`t:${pluginId}`)));
  return {
    stream,
    stop() {
      for (const off of offs.splice(0)) off();
      clashes.stop();
      stream.close();
    },
  };
}
