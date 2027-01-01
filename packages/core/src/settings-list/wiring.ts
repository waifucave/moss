// The one settings list in the daemon (G1): the list over this engine's own handlers, the other environments' records in
// one file, the record stream once the links and this environment's node are up, the two link methods, and when to
// build the list again.
//
// * The handlers are called as the person's app on this environment (`dispatch`), so a change goes through exactly the
//   checks it has today; the level's raise alone goes to the registry, with the list's own proof.
// * The list's parts are read again when a handler's own event says its value may have changed (`heard`), when settings.json
//   changes (`settingsChanged`), and when links come up; it is built again only when something it shows did change.
// * What another process answers (the sign-ins, the system's grants, the relay) is remembered: a look waits for it only a moment.
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { SETTINGS_LIST_STREAM_PREFIX, type BotRecordView, type ComputerView, type Level } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { DeviceChange, DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { PluginRecord } from "../contracts/plugin-registry";
import type { SecretStore } from "../contracts/secret-store";
import { during } from "../loop-watch";
import { queuedText, queueFileWrite } from "../file-writes";
import { RecordStream } from "../sync/record-stream";
import { setUpList } from "../registry/connector-list";
import type { SettingsSources } from "./entries";
import { mountSettingsLink } from "./rpc";
import { SettingsList, type SettingsRecordStore, type StoredSettingsRecord, type SettingsListOptions } from "./service";

/** The records' file: `<home>/settings/settings-lists.json`, one text per environment by device id. Never a secret. */
export function fileRecordStore(home: string): SettingsRecordStore {
  const file = join(home, "settings", "settings-lists.json");
  const apart = new Map<string, unknown>();
  return {
    read() {
      try {
        const queued = queuedText(file);
        const v: unknown = JSON.parse(queued === undefined ? readFileSync(file, "utf8") : String(queued.text));
        if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
        const out: Record<string, StoredSettingsRecord> = {};
        apart.clear();
        for (const [id, r] of Object.entries(v as Record<string, unknown>)) {
          const x = r as { text?: unknown; at?: unknown } | null;
          if (x !== null && typeof x === "object" && typeof x.text === "string" && typeof x.at === "number" && Number.isSafeInteger(x.at) && x.at >= 0) out[id] = { ...x, text: x.text, at: x.at };
          else apart.set(id, r);
        }
        return out;
      } catch {
        return {};
      }
    },
    write(all) {
      return queueFileWrite(file, `${JSON.stringify({ ...Object.fromEntries(apart), ...all })}\n`, { dirMode: 0o700, what: "the environments' settings lists" });
    },
  };
}

/** The events whose handlers own a listed value. */
const HEARD = new Set([
  "ui_settings_changed", "plugin_settings_changed", "tool_settings_changed", "plugin_ui_changed", "plugin_auth_changed",
  "bot_record_changed", "bot_record_removed", "setup_changed", "plugin_changed", "plugin_removed", "plugin_found",
  "local_model_changed",
]);

// Only self and the main environment enter the local record. Link metrics, lease renewals and the
// online state of a peer do not. list() always reads the current peers and their features separately.
const REGISTRY_EVENTS = new Set(["computer_changed", "computer_removed", "lease_changed", "device_changed", "device_removed"]);

export interface SettingsComputersNode {
  registry: {
    self(): ComputerView;
    codingStart?(): Level;
    effectiveBotLevel?(): Level;
    setCodingStart?(level: Level, proof?: "terminal" | "confirmed"): void;
    list(): ComputerView[];
    setLevel(name: string, level: Level, proof?: { via: "terminal" } | { via: "confirmed" }): Promise<void>;
  };
}

export interface SettingsLinks {
  transport: LinkTransport;
  key: { id: string; sign(data: Uint8Array): Uint8Array };
  registry: {
    get(id: string): DeviceRecord | undefined;
    verify(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean>;
    watch?(fn: (change: DeviceChange) => void): Unsubscribe;
  };
  clock: { now(): number };
}

export interface SettingsListWiringOptions extends Pick<SettingsSources, "zone" | "jobs" | "reviewWay" | "setReviewWay" | "telemetry" | "browserProxy" | "setBrowserProxy" | "botLan" | "keyTaken" | "coding" | "alerts" | "appearance" | "defaultModel" | "toolRows" | "toolType" | "setToolType" | "apps" | "setApp" | "appIcon" | "ownBrowser" | "setOwnBrowser" | "unlockKept" | "forgetUnlock" | "unlockWho" | "takeUnlock" | "questionWho" | "takeQuestion" | "whileLocked" | "setWhileLocked" | "localModel" | "setLocalModel" | "localFiles" | "setLocalFiles" | "offline" | "setOffline" | "agentsPerBot" | "setAgentsPerBot" | "helperLimit" | "setHelperLimit" | "talks" | "setTalks" | "smallWindow" | "setSmallWindow" | "attachedPointer" | "setAttachedPointer" | "pluginChoices"> {
  home: string;
  /** This environment's node (the environments' registry), once the parts are up. */
  node(): SettingsComputersNode | undefined;
  /** This engine's methods, as the person's app on this environment. */
  dispatch(method: string, params: unknown): Promise<unknown>;
  /** `KeptThere.carry`, once the sessions are up. */
  carry?: SettingsListOptions["carry"];
  /** `list.changed` to another environment, once the sessions are up. */
  tell?: SettingsListOptions["tell"];
  /** Every plugin this engine has. */
  plugins(): readonly PluginRecord[];
  attach(): string | undefined;
  setAttach(mode: "attached" | "by-folder"): Promise<void>;
  emit(event: { type: "settings_changed"; ts: number; computer: string; ids: string[] }): void;
  now(): number;
  log(line: string): void;
}

export interface SettingsListWiring {
  list: SettingsList;
  /** A core event went out: builds again when its handler owns a listed value. */
  heard(type: string, pluginId?: unknown): void;
  /** settings.json changed. */
  settingsChanged(): void;
  /** The links and the node are up: the stream and the link methods. */
  linksUp(links: SettingsLinks, store: Pick<SecretStore, "get" | "set">): Promise<void>;
  /** The links went away (the parts stopped). */
  linksDown(): void;
  stop(): void;
}

/** How long a look waits for an answer from outside the engine it already has one of. */
const ASK_MS = 150;
/** The calls another process answers. */
const OUTSIDE = new Set(["device.relay.get", "screen.permissions", "sandbox.state"]);

/** An answer remembered: the first is waited for; after it a new one too, but only a moment, then the last one stands and `late` is told
 *  when the new one is in and differs. One question at a time. */
export function remembered<T>(ask: () => Promise<T>, late: () => void, waitMs = ASK_MS): (() => Promise<T>) & { forget(): void } {
  let last: { value: T; text: string } | undefined, asking: Promise<T> | undefined;
  const read = async (): Promise<T> => {
    const before = last;
    let waited = false;
    const mine = asking ??= ask().then((value) => {
      if (asking !== mine) return value;
      const text = JSON.stringify(value) ?? "";
      const moved = last?.text !== text;
      last = { value, text };
      if (waited && moved) late();
      return value;
    }).finally(() => { if (asking === mine) asking = undefined; });
    if (before === undefined) return mine;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([mine, new Promise<T>((resolve) => { timer = setTimeout(() => { waited = true; mine.catch(() => undefined); resolve(before.value); }, waitMs); })]);
    } finally { clearTimeout(timer); }
  };
  // After a change made here: the next look waits for the new answer, never shows the one from before it.
  return Object.assign(read, { forget: () => { last = undefined; asking = undefined; } });
}

export function settingsListWiring(o: SettingsListWiringOptions): SettingsListWiring {
  let links: SettingsLinks | undefined;
  let stream: RecordStream<string> | undefined;
  let offLink: Unsubscribe | undefined, offWatch: Unsubscribe | undefined;
  let starting = false;
  // The stored keys, from each plugin's own sign-ins: asked again only when a sign-in changed.
  type Keys = { pluginId: string; index: number; name: string }[];
  let keys: Promise<Keys> | undefined;
  // Which plugins have settings, and which take a key: every record is copied to find out, so once until a plugin changes.
  let facts: { settings: string[]; keyed: { id: string; name: string }[] } | undefined;
  const pluginFacts = () => {
    if (facts !== undefined) return facts;
    const all = o.plugins(), on = all.filter((r) => r.enabled);
    return facts = {
      // What the person sets up by hand has its fields while it is off: it can't be on without them.
      settings: all.filter((r) => r.enabled || setUpList([r]).length > 0).filter((r) => r.manifest?.settings !== undefined && Object.keys(r.manifest.settings).length > 0).map((r) => r.id),
      keyed: on.filter((r) => (r.manifest?.auth ?? []).some((a) => a.method === "api-key")).map((r) => ({ id: r.id, name: name(r) })),
    };
  };
  const outside = new Map<string, ReturnType<typeof remembered<unknown>>>();
  // A plugin's shown fields (`plugin.settings.get`, with or without a bot): read once and kept across the builds
  // a burst of answers settles into, instead of re-reading the plugin's file and re-walking its manifest on every
  // build. Cleared when a settings or plugin event says a value may have moved, and for that plugin after a set
  // through the list's own setters. A failed read is never kept.
  const viewsCache = new Map<string, Map<string, Promise<unknown>>>();
  let appearanceCache: ReturnType<NonNullable<SettingsListWiringOptions["appearance"]>> | undefined;
  const forgetViews = (id: unknown) => {
    if (typeof id === "string" && id !== "") viewsCache.delete(id);
    else viewsCache.clear();
  };

  const node = () => {
    const n = o.node();
    if (n === undefined) throw new Error("this environment's node isn't up yet");
    return n;
  };
  const name = (r: PluginRecord): string => (typeof r.name === "string" ? r.name : r.name.en);
  const sources: SettingsSources = {
    ...(o.appearance ? { appearance: () => (appearanceCache ??= o.appearance!()) } : {}),
    ...(o.toolRows ? { toolRows: o.toolRows } : {}),
    ...(o.apps && o.setApp ? { apps: o.apps, setApp: o.setApp } : {}), ...(o.appIcon ? { appIcon: o.appIcon } : {}), ...(o.ownBrowser && o.setOwnBrowser ? { ownBrowser: o.ownBrowser, setOwnBrowser: o.setOwnBrowser } : {}), ...(o.pluginChoices ? { pluginChoices: o.pluginChoices } : {}),
    ...(o.whileLocked && o.setWhileLocked ? { whileLocked: o.whileLocked, setWhileLocked: o.setWhileLocked } : {}),
    ...(o.unlockKept && o.forgetUnlock ? { unlockKept: o.unlockKept, forgetUnlock: o.forgetUnlock } : {}),
    ...(o.unlockWho && o.takeUnlock ? { unlockWho: o.unlockWho, takeUnlock: o.takeUnlock } : {}),
    ...(o.questionWho && o.takeQuestion ? { questionWho: o.questionWho, takeQuestion: o.takeQuestion } : {}),
    ...(o.telemetry ? { telemetry: o.telemetry } : {}),
    alerts: o.alerts,
    ...(o.coding ? { coding: o.coding } : {}),
    toolType: o.toolType, setToolType: o.setToolType, agentsPerBot: o.agentsPerBot, setAgentsPerBot: o.setAgentsPerBot, helperLimit: o.helperLimit, setHelperLimit: o.setHelperLimit, talks: o.talks, setTalks: o.setTalks, smallWindow: o.smallWindow, setSmallWindow: o.setSmallWindow,
    ...(o.browserProxy && o.setBrowserProxy ? { browserProxy: o.browserProxy, setBrowserProxy: o.setBrowserProxy } : {}), ...(o.botLan ? { botLan: o.botLan } : {}),
    attachedPointer: o.attachedPointer, setAttachedPointer: o.setAttachedPointer, ...(o.keyTaken === undefined ? {} : { keyTaken: o.keyTaken }),
    ...(o.zone ? { zone: o.zone } : {}),
    ...(o.jobs ? { jobs: o.jobs } : {}),
    ...(o.reviewWay && o.setReviewWay ? { reviewWay: o.reviewWay, setReviewWay: o.setReviewWay } : {}),
    ...(o.defaultModel ? { defaultModel: o.defaultModel } : {}),
    ...(o.offline && o.setOffline ? { offline: o.offline, setOffline: o.setOffline } : {}),
    ...(o.localModel && o.setLocalModel ? { localModel: o.localModel, setLocalModel: o.setLocalModel } : {}),
    ...(o.localFiles && o.setLocalFiles ? { localFiles: o.localFiles, setLocalFiles: o.setLocalFiles } : {}),
    self() {
      const s = node().registry.self();
      return { name: s.name, device: s.device, os: s.os, level: s.level, codingStart: node().registry.codingStart?.() ?? s.level, heldBot: node().registry.effectiveBotLevel?.() === "read-only" };
    },
    mainName: () => o.node()?.registry.list().find((c) => c.isMain)?.name,
    call: (method, params) => {
      if (OUTSIDE.has(method)) {
        let ask = outside.get(method);
        if (ask === undefined) outside.set(method, ask = remembered(() => o.dispatch(method, {}), () => list.heard()));
        return ask();
      }
      if (method === "plugin.settings.get") {
        const { id, bot = "" } = params as { id: string; bot?: string };
        let views = viewsCache.get(id);
        if (views === undefined) viewsCache.set(id, views = new Map());
        const hit = views.get(bot);
        if (hit !== undefined) return hit;
        const asked = o.dispatch(method, params);
        views.set(bot, asked);
        void asked.catch(() => { if (views.get(bot) === asked) views.delete(bot); });
        return asked;
      }
      if (method === "plugin.settings.set") {
        const done = o.dispatch(method, params);
        const id = (params as { id?: unknown } | null)?.id;
        void done.then(() => forgetViews(id), () => undefined);
        return done;
      }
      if (method === "device.relay.set" || method === "plugin.auth.signIn" || method === "plugin.auth.signOut") {
        return o.dispatch(method, params).finally(() => {
          if (method === "device.relay.set") outside.get("device.relay.get")?.forget();
          else { keys = undefined; askKeys.forget(); }
        });
      }
      return o.dispatch(method, params);
    },
    setCodingStart: async (level, proof) => {
      const registry = node().registry;
      if (!registry.setCodingStart) throw new Error("This environment cannot change the starting level.");
      registry.setCodingStart(level, proof);
    },
    setLevel: (level, proof) => node().registry.setLevel(node().registry.self().name, level, proof ? { via: proof } : undefined),
    attach: () => o.attach(),
    setAttach: (mode) => o.setAttach(mode),
    pluginsWithSettings: () => pluginFacts().settings,
    storedKeys(failed) {
      keysFailed = failed;
      return askKeys();
    },
    async botsHere(): Promise<BotRecordView[]> {
      const all = o.node()?.registry.list() ?? [];
      const self = all.find((c) => c.device === o.node()?.registry.self().device);
      // The bots run on the main environment; with none, on this one.
      if (self === undefined || !(self.isMain || !all.some((c) => c.isMain))) return [];
      const r = (await o.dispatch("bot.records", {})) as { bots?: BotRecordView[] };
      return r.bots ?? [];
    },
  };

  // A key's state is asked of the system's store, one plugin after another: read once, and again only after a sign-in or a plugin changed.
  let keysFailed: (() => void) | undefined;
  const askKeys = remembered<Keys>(() => keys ??= (async () => {
    const out: Keys = [];
    for (const r of pluginFacts().keyed) {
      try {
        const res = (await o.dispatch("plugin.auth.list", { id: r.id })) as { auth?: { index: number; method: string; state: string }[] };
        for (const a of res.auth ?? []) if (a.method === "api-key" && a.state === "signed-in") out.push({ pluginId: r.id, index: a.index, name: r.name });
      } catch {
        // Keep the other plugins' rows, but retry the incomplete read on the next request.
        keys = undefined;
        keysFailed?.();
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.pluginId.localeCompare(b.pluginId) || a.index - b.index);
  })(), () => list.heard());

  const registryKey = (self = sources.self()) => JSON.stringify([self, sources.mainName()]);
  let lastRegistry: string | undefined;
  const list = new SettingsList({
    sources: {
      ...sources,
      self() {
        // A client can open Settings before linksUp. Compare the first link event with
        // the registry values that read already used, even without a startup refresh.
        const self = sources.self();
        lastRegistry = registryKey(self);
        return self;
      },
    },
    computers: () => {
      const n = o.node();
      if (n === undefined) return [];
      const self = n.registry.self().device;
      return n.registry.list().map((c) => ({ name: c.name, device: c.device, self: c.device === self, online: c.device === self || c.state === "online" }));
    },
    peerFeatures: (device) => {
      const v = links?.transport.links().find((l) => l.peer === device && l.up);
      return v === undefined ? undefined : (v.features ?? []);
    },
    ...(o.carry ? { carry: o.carry } : {}), ...(o.tell ? { tell: o.tell } : {}),
    linkName: (device) => links?.registry.get(device)?.computer,
    request: async (device, method, params) => {
      if (links === undefined) throw new Error("no links");
      const link = await links.transport.connect(device);
      return link.request(method, params);
    },
    recordTime: (device) => stream?.meta(device)?.ts,
    store: fileRecordStore(o.home),
    published: (device) => void stream?.changed(device),
    emit: (e) => o.emit(e),
    now: () => o.now(),
    log: (line) => o.log(line),
  });

  const changed = () => {
    if (o.node() === undefined) { list.invalidate(); return; }
    lastRegistry = registryKey();
    list.heard();
  };

  return {
    list,
    heard(type, pluginId) {
      if (type === "plugin_auth_changed" || type === "plugin_changed" || type === "plugin_removed") keys = undefined;
      // The named plugin owns all its fields (including every bot's). The plugin lists themselves
      // can change across the whole registry. An event with no id still drops every view.
      if (type === "plugin_settings_changed" || type === "plugin_changed" || type === "plugin_removed" || type === "plugin_found") {
        forgetViews(pluginId);
        appearanceCache = undefined;
        if (type !== "plugin_settings_changed") facts = undefined;
      }
      if (HEARD.has(type)) changed();
      else if (REGISTRY_EVENTS.has(type) && o.node() !== undefined && registryKey() !== lastRegistry) changed();
    },
    settingsChanged: () => {
      viewsCache.clear();
      facts = undefined;
      appearanceCache = undefined;
      changed();
    },
    async linksUp(l, store) {
      if (links === l || starting) return;
      starting = true;
      try {
        links = l;
        offLink?.();
        offLink = mountSettingsLink(l.transport, {
          list: () => list,
          isPairedComputer: (device) => { const d = l.registry.get(device); return d !== undefined && d.runsCore && d.revokedAt === undefined; },
          peerFeatures: (device) => l.transport.links().find((v) => v.peer === device && v.up)?.features,
        });
        offWatch?.();
        // (A link taken over by an engine that started again is a new one too, with no down between: it says since when it is up.)
        const since = new Map(l.transport.links().map((v) => [v.peer, v.since]));
        offWatch = l.transport.watch((v) => {
          if (!v.up || v.since !== since.get(v.peer)) list.away(v.peer);
          since.set(v.peer, v.since);
        });
        // Yield one loop turn before building this environment's record so start-up handlers don't pile into one tick.
        await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
        if (links !== l) return;
        // This environment's record is built first, so the stream's first look finds it.
        lastRegistry = registryKey();
        await during("settings list: initial refresh", () => list.refresh()).catch((e: unknown) => o.log(`[settings list] build: ${e instanceof Error ? e.message : String(e)}`));
        if (links !== l) return;
        stream?.close();
        stream = await RecordStream.start<string>({
          home: o.home, prefix: SETTINGS_LIST_STREAM_PREFIX, fileName: "settings-list-records", self: l.key.id, key: l.key, store, transport: l.transport, registry: l.registry,
          now: () => l.clock.now(), scanEveryMs: 60_000, firstScanInBackground: true, source: list.recordSource(), log: (line) => o.log(line),
        });
      } finally {
        starting = false;
      }
    },
    linksDown() {
      keys = undefined;
      askKeys.forget();
      facts = undefined;
      viewsCache.clear();
      appearanceCache = undefined;
      outside.clear();
      lastRegistry = undefined;
      list.stop();
      list.invalidate();
      offLink?.();
      offLink = undefined;
      offWatch?.();
      offWatch = undefined;
      stream?.close();
      stream = undefined;
      links = undefined;
    },
    stop() {
      this.linksDown();
    },
  };
}

