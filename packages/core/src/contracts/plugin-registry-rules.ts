// The registry's rules, as pure functions over the plugins it holds (lane B): states, children, waiting points and
// spots, unique entry ids and namespaces, private points, the catalog's declarations, and the order changes come in.
// The fake and the real registry (`packages/core/src/registry/`) both compute their snapshots here, so the rules the
// conformance suite pins are written once; what differs is where plugins come from (folders, OKs, the synced list).
import { BUNDLED_ROOT_PLUGIN, NOT_AVAILABLE_YET, grantReadsBots, grantReadsSessions, type PluginClass, type PluginPlace, type PluginProvenance, type PluginSource, type PluginState, type ValidationIssue } from "@waifucave/moss-protocol";
import { CORE_SPOTS, UNIQUE_ENTRY_FIELD, type Contribution, type PluginRecord, type RegisteredPoint, type RegistryChange } from "./plugin-registry";
import type { CoreEntries, Manifest, PointDecl } from "./sdk-types";

/** A plugin as the rules see it, in the synced list's order (a child after its parent). */
export interface RegistryPlugin {
  /** `<id>`, or `<parent>/<folder>` for a child. */
  id: string;
  /** As validated: refused contributions and entries left out. */
  manifest: Manifest;
  source?: PluginSource;
  /** Its tree's OK: the user's, an install's, or none yet (found). */
  approved: boolean;
  /** The user refused this tree. */
  refused: boolean;
  enabled: boolean;
  /** The top-level folder's tree hash now (`sha256:<hex>`). */
  hash: string;
  okHash?: string;
  /** The catalog revision its OK was given at (`GRANT_REVISION` when the user answered the card or the build granted it;
   *  absent: an OK from before revisions were kept). A grant older than revision 19 reads neither kind of data until the
   *  plugin asks again (`grantsAtRevision`). */
  okRevision?: number;
  /** A card-styling change waits for its OK. */
  cardHeld: boolean;
  /** The validator refused it: its reason. */
  invalid?: string;
  /** The plugin host stopped it after crashes: the reason. */
  stopped?: string;
  folder?: string;
  issues?: ValidationIssue[];
  class?: PluginClass;
  provenance?: PluginProvenance;
  dev?: boolean;
  /** Its parts beside its bot are switched on (§5.5); default true. */
  appParts?: boolean;
  /** The person's choice of where its servers are used from (`plugin.setPlace`). */
  place?: PluginPlace;
  /** For a plugin with a bot: its parts beside the bot (§5.5), as the plugin SDK's `pluginParts` reads its manifest (the
   *  caller's: the contracts read no SDK), by their entries' `ref` and what they are; absent or empty, none. */
  beside?: { refs: readonly string[]; kinds: readonly string[] };
}

export interface RegistryRuleOptions {
  /** The catalog's declaration of a well-known name (the plugin SDK's `catalogPointDecl`). */
  catalog: (name: string) => (PointDecl & { platform?: boolean; unshown?: boolean }) | undefined;
  /** The user confirmed they are 18 or older (§5.7). */
  adultConfirmed: boolean;
  /** This computer's platform (`darwin-arm64`, …): a plugin whose `platforms` leaves it out is off here, with why.
   *  Absent: no plugin is held to its `platforms` (a test's rules). */
  platform?: string;
  /** MOSS's own plugins that wait only for their service to be live (`SERVICE_NOT_LIVE`) are there all the same: the dev copy, which tries it. */
  tryServices?: boolean;
  /** What a plugin brings, for the Plugins page's small labels (the plugin SDK's `contributionLabels`, over the plugin's
   *  manifest and its children's). Absent: the records carry none (a test's rules). */
  labels?: (manifests: readonly (Manifest | undefined)[], declarations: ReadonlyMap<string, PointDecl>) => string[];
}

/** Why a plugin is off on this computer by its `platforms` (its own, else its top plugin's), or undefined when it runs
 *  here. Calls to it from another computer would go to one it supports; that needs the computers' synced list (parked). */
export function platformsOff(held: Pick<RegistryPlugin, "manifest">, top: Pick<RegistryPlugin, "manifest"> | undefined, platform: string | undefined): string | undefined {
  if (platform === undefined) return undefined;
  const listed = (held.manifest as { platforms?: unknown }).platforms ?? (top?.manifest as { platforms?: unknown } | undefined)?.platforms;
  if (!Array.isArray(listed) || listed.length === 0 || listed.includes(platform)) return undefined;
  return `Not for this environment: it supports ${listed.join(", ")}`;
}

export interface RegistrySnapshot {
  records: Map<string, PluginRecord>;
  entries: Map<string, Contribution[]>;
  points: RegisteredPoint[];
}

export const EMPTY_SNAPSHOT: RegistrySnapshot = { records: new Map(), entries: new Map(), points: [] };

const ARRAY_POINTS = new Set([
  "models", "skills", "agents", "agentBackends", "hooks", "commands", "triggers", "computerProviders",
  "relays", "notifiers", "companions", "figures", "themes", "locales", "ui",
]);
const SINGLE_POINTS = new Set(["bot", "computer"]);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A child's parent id, or undefined for a top-level plugin. */
export const parentOf = (id: string): string | undefined => (id.includes("/") ? id.slice(0, id.indexOf("/")) : undefined);

/** What changed between two snapshots, in dependency order (§5.4): when something stops, the entries that depended on
 *  it change first, then its dependents, then what stopped; when something starts, the declarer comes first. */
export function registryChanges(before: RegistrySnapshot, after: RegistrySnapshot): RegistryChange[] {
  const pluginChanges: RegistryChange[] = [];
  const removed: RegistryChange[] = [];
  let anyStopped = false;
  for (const [id, rec] of after.records) {
    const was = before.records.get(id);
    if (!was || was.state !== rec.state || was.reason !== rec.reason || JSON.stringify(was.waitingFor) !== JSON.stringify(rec.waitingFor) || was.placeChoice !== rec.placeChoice || was.scope !== rec.scope) {
      pluginChanges.push({ type: "plugin", id, state: rec.state });
      if (was && (was.state === "running" || was.state === "waiting") && rec.state !== "running" && rec.state !== "waiting") anyStopped = true;
    }
  }
  for (const id of before.records.keys()) if (!after.records.has(id)) {
    removed.push({ type: "removed", id });
    anyStopped = true;
  }
  const entryChanges: RegistryChange[] = [];
  for (const point of new Set([...before.entries.keys(), ...after.entries.keys()])) {
    if (JSON.stringify(before.entries.get(point) ?? []) !== JSON.stringify(after.entries.get(point) ?? [])) entryChanges.push({ type: "entries", point });
  }
  // Stopping: the entries that depended on what stopped change first, then the dependents, then what stopped.
  const live = (c: RegistryChange) => c.type === "plugin" && (c.state === "running" || c.state === "waiting");
  const order = anyStopped
    ? [...entryChanges, ...pluginChanges.filter(live), ...pluginChanges.filter((c) => !live(c)), ...removed]
    : [...pluginChanges, ...removed, ...entryChanges];
  return order;
}

/** Whether a plugin carries the not-yet mark in MOSS's own tree: the mark, the tree's install source bundled, and
 *  its top id MOSS's. */
/** The reason a parked plugin shows: its manifest's own `availability.note` (English, one line, at most 200 characters),
 *  else the fixed `NOT_AVAILABLE_YET`. */
export function notYetReason(manifest: unknown): string {
  const note = (manifest as { availability?: { note?: unknown } } | undefined)?.availability?.note;
  const text = typeof note === "string" ? note : typeof note === "object" && note !== null ? (note as { en?: unknown }).en : undefined;
  if (typeof text !== "string") return NOT_AVAILABLE_YET;
  const line = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 200);
  return line === "" ? NOT_AVAILABLE_YET : line;
}

export function notYet(held: Pick<RegistryPlugin, "id" | "manifest" | "source">, top: Pick<RegistryPlugin, "source"> | undefined): boolean {
  return (held.manifest as { availability?: { status?: string } }).availability?.status === "not-yet"
    && (top?.source ?? held.source) === "bundled"
    && (parentOf(held.id) ?? held.id) === BUNDLED_ROOT_PLUGIN;
}

/** The `availability.reason` of a plugin that could run, once the service it speaks to is live. */
export const SERVICE_NOT_LIVE = "service-not-live";
/** Whether a not-yet mark holds here. */
export function parkedHere(held: Pick<RegistryPlugin, "id" | "manifest" | "source">, top: Pick<RegistryPlugin, "source"> | undefined, o: Pick<RegistryRuleOptions, "tryServices">): boolean {
  return notYet(held, top) && !(o.tryServices === true && (held.manifest as { availability?: { reason?: string } }).availability?.reason === SERVICE_NOT_LIVE);
}

export function computeRegistry(plugins: ReadonlyMap<string, RegistryPlugin>, opts: RegistryRuleOptions): RegistrySnapshot {
  const ids = [...plugins.keys()];
  const topOf = (id: string) => plugins.get(parentOf(id) ?? id);
  // Who is on, before points: approved, valid, not refused, stopped or off, its parent on too, and its
  // namespace not taken by a plugin earlier in the synced list (§6.7).
  const offReason = new Map<string, { state: PluginState; reason?: string }>();
  const namespaces = new Map<string, string>();
  const namespaceOf = (id: string) => topOf(id)?.manifest.namespace ?? (parentOf(id) ?? id);
  for (const id of ids) {
    const held = plugins.get(id)!;
    const top = topOf(id);
    const parentId = parentOf(id);
    const parentOff = parentId !== undefined && offReason.has(parentId);
    const adult = top?.manifest.adult === true;
    if (held.invalid !== undefined) offReason.set(id, { state: "invalid", reason: held.invalid });
    // MOSS's own plugin this build can't run yet (`availability`): listed, off, never started, whatever its switch and
    // OK say (both kept as they are). It counts only in a tree installed as MOSS's own (its install source, beside the
    // validator's rule on the top id), so no other plugin can read as one of MOSS's.
    else if (parkedHere(held, top, opts)) offReason.set(id, { state: "off", reason: notYetReason(held.manifest) });
    else if (held.refused || (top?.refused ?? false)) offReason.set(id, { state: "refused" });
    else if (!held.approved || !(top?.approved ?? true)) offReason.set(id, { state: "found", reason: "waiting for your OK" });
    // Its `platforms` leave this computer out: off here, after its OK (installing it still asks, as any install).
    else if (platformsOff(held, top, opts.platform) !== undefined) offReason.set(id, { state: "off", reason: platformsOff(held, top, opts.platform)! });
    else if (held.stopped !== undefined) offReason.set(id, { state: "stopped", reason: `plugin stopped: ${held.stopped}` });
    else if (!held.enabled) offReason.set(id, { state: "off" });
    else if (parentOff) offReason.set(id, { state: "off", reason: "its parent is off" });
    else if (adult && !opts.adultConfirmed) offReason.set(id, { state: "off", reason: "may contain adult content: off until you confirm you are 18 or older" });
    else if (parentId === undefined && namespaces.has(namespaceOf(id))) {
      offReason.set(id, { state: "off", reason: `the namespace \`${namespaceOf(id)}\` is \`${namespaces.get(namespaceOf(id))}\`'s` });
    }
    if (parentId === undefined && !offReason.has(id)) namespaces.set(namespaceOf(id), id);
  }
  const on = ids.filter((id) => !offReason.has(id));

  // Every entry of every plugin that is on; a part beside its plugin's bot while those parts are switched off is listed
  // `off` and takes part in nothing else (no entry id, no point, no state of its plugin's).
  const all: Contribution[] = [];
  const offParts: Contribution[] = [];
  for (const id of on) {
    const held = plugins.get(id)!;
    const beside = held.appParts === false ? new Set(held.beside?.refs ?? []) : undefined;
    for (const c of entriesOf(plugins, id)) {
      if (beside?.has(c.ref)) offParts.push({ ...c, state: "off", reason: "its app parts are off" });
      else all.push(c);
    }
  }

  // Unique entry ids among enabled plugins: the first in the synced order keeps one (§5.1).
  const owners = new Map<string, string>();
  for (const c of all) {
    const field = UNIQUE_ENTRY_FIELD[c.point as keyof CoreEntries];
    const unique = field !== undefined || c.point === "commands";
    if (!unique || c.entryId === undefined) continue;
    const k = `${c.point}\u0000${c.entryId}`;
    const owner = owners.get(k);
    if (owner === undefined) owners.set(k, c.pluginId);
    else if (owner !== c.pluginId) {
      c.state = "refused";
      c.reason = `\`${c.entryId}\` is taken by \`${owner}\``;
    }
  }

  // Points: the core's, then what active entries and running hosts declare, grown to a fixed point.
  const declarations = (active: Contribution[]) => {
    const out: { name: string; decl: PointDecl; pluginId: string; ref: string }[] = [];
    for (const id of on) {
      const host = plugins.get(id)!.manifest.host;
      for (const [name, decl] of Object.entries(host?.declares ?? {})) out.push({ name, decl, pluginId: id, ref: "host" });
    }
    for (const c of active) {
      const decl = isObject(c.value) ? (c.value as { declares?: Record<string, PointDecl> }).declares : undefined;
      for (const [name, d] of Object.entries(decl ?? {})) out.push({ name, decl: d, pluginId: c.pluginId, ref: c.ref });
    }
    return out;
  };
  const needsPoint = (c: Contribution): string | undefined => {
    if (c.point === "ui") {
      const spot = (c.value as { spot?: string }).spot ?? "";
      return CORE_SPOTS.includes(spot) ? undefined : spot;
    }
    // A point the platform itself reads (the catalog's `platform`) has no declarer to wait for.
    if (opts.catalog(c.point)?.platform === true) return undefined;
    return c.point.includes(".") ? c.point : undefined;
  };
  const treeOf = (id: string) => parentOf(id) ?? id;
  for (const c of all) if (c.state !== "refused" && needsPoint(c) === undefined) c.state = "active";
  for (;;) {
    const declared = new Map<string, { decl: PointDecl; pluginId: string }>();
    for (const d of declarations(all.filter((c) => c.state === "active"))) if (!declared.has(d.name)) declared.set(d.name, d);
    let grew = false;
    for (const c of all) {
      if (c.state !== "waiting") continue;
      const need = needsPoint(c);
      const point = need === undefined ? undefined : declared.get(need);
      if (point === undefined) continue;
      if (point.decl.private === true && treeOf(point.pluginId) !== treeOf(c.pluginId)) {
        c.state = "refused";
        c.reason = `\`${need}\` is private to \`${treeOf(point.pluginId)}\``;
        continue;
      }
      c.state = "active";
      delete c.reason;
      grew = true;
    }
    if (!grew) break;
  }
  for (const c of all) {
    if (c.state !== "waiting") continue;
    // Nothing shows it any more, so there is nothing to wait for: the rest of its plugin runs as if it weren't there.
    if (opts.catalog(needsPoint(c)!)?.unshown === true) { c.state = "off"; c.reason = "nothing shows it any more"; } else c.reason = `waiting for \`${needsPoint(c)}\``;
  }

  const points: RegisteredPoint[] = [];
  const firstDeclarer = new Map<string, string>();
  // The catalog controls the shape of well-known points. Their owner's
  // presentation words are independent of that shape.
  const labelPoints = new Map<string, PointDecl>();
  for (const d of declarations(all.filter((c) => c.state === "active"))) {
    // A well-known name is recorded with the catalog's declaration, whatever the declarer wrote (review S2).
    const decl = opts.catalog(d.name) ?? d.decl;
    const spot = decl.props !== undefined;
    const prior = firstDeclarer.get(d.name);
    if (prior === undefined) {
      firstDeclarer.set(d.name, d.pluginId);
      labelPoints.set(d.name, d.decl);
    }
    points.push({
      name: d.name, shape: decl.shape, declaredBy: { pluginId: d.pluginId, ref: d.ref }, spot,
      // A point other than a UI spot has one active declarer; a second one waits until the user picks (§5.4).
      active: spot || prior === undefined || prior === d.pluginId,
      decl: structuredClone(decl),
    });
  }

  const entries = new Map<string, Contribution[]>();
  for (const c of [...all, ...offParts]) {
    const list = entries.get(c.point) ?? [];
    list.push(c);
    entries.set(c.point, list);
  }

  // Keep labels on switched-off parts too. An active declaration always
  // wins, and an unapproved or invalid tree cannot label another plugin.
  for (const id of ids) {
    const held = plugins.get(id)!;
    if (!held.approved || held.invalid || held.refused) continue;
    const remember = (declares?: Record<string, PointDecl>) => {
      for (const [name, decl] of Object.entries(declares ?? {})) if (!labelPoints.has(name)) labelPoints.set(name, decl);
    };
    remember(held.manifest.host?.declares);
    for (const part of held.manifest.contributes?.ui ?? []) remember(part.declares);
  }
  const records = new Map<string, PluginRecord>();
  for (const id of ids) {
    const held = plugins.get(id)!;
    const top = topOf(id)!;
    const mine = all.filter((c) => c.pluginId === id);
    const waitingFor = [...new Set(mine.filter((c) => c.state === "waiting").map((c) => needsPoint(c)!))];
    const off = offReason.get(id);
    let state: PluginState;
    let reason: string | undefined;
    if (off) ({ state, reason } = off);
    else if (mine.length > 0 && mine.every((c) => c.state === "waiting")) {
      state = "waiting";
      reason = `waiting for ${waitingFor.map((w) => `\`${w}\``).join(", ")}`;
    } else state = "running";
    const m = held.manifest;
    const hasCode = m.host !== undefined || m.client !== undefined || m.helper !== undefined;
    const parent = parentOf(id);
    // Its parts beside its bot (§5.5), when it holds a bot and has some: their own switch and what they are.
    const botField = (m.contributes as { bot?: { name?: unknown } } | undefined)?.bot?.name;
    const botName = typeof botField === "string" ? botField : typeof (botField as { en?: unknown } | undefined)?.en === "string" ? (botField as { en: string }).en : undefined;
    const parts = (held.beside?.refs.length ?? 0) > 0 ? { app: { enabled: held.appParts !== false, has: [...new Set(held.beside!.kinds)], ...(botName !== undefined ? { bot: botName } : {}) } } : undefined;
    records.set(id, {
      id,
      ...(parent === undefined ? {} : { parent }),
      name: m.name,
      version: m.version ?? top.manifest.version ?? "0.0.0",
      state,
      ...(reason === undefined ? {} : { reason }),
      ...(waitingFor.length > 0 && !off ? { waitingFor } : {}),
      enabled: held.enabled,
      source: held.source ?? top.source ?? "local",
      class: held.class ?? (hasCode ? "code" : "data"),
      treeHash: top.hash,
      ...(top.okHash === undefined ? {} : { okHash: top.okHash }),
      ...(top.cardHeld ? { cardStylingHeld: true } : {}),
      namespace: top.manifest.namespace ?? (parentOf(id) ?? id),
      scope: m.scope ?? "both",
      ...(held.place === undefined ? {} : { placeChoice: held.place }),
      adult: top.manifest.adult === true,
      children: ids.filter((c) => parentOf(c) === id),
      // What it brings, for the Plugins page's small labels: a top plugin's include its children's.
      labels: (opts.labels ?? (() => []))([held.invalid === undefined ? held.manifest : undefined, ...ids.filter((c) => parentOf(c) === id).map((c) => (plugins.get(c)?.invalid === undefined ? plugins.get(c)?.manifest : undefined))], labelPoints),
      dev: held.dev ?? false,
      ...(parts === undefined ? {} : { parts }),
      folder: held.folder ?? `/plugins/${id.replace("/", "/plugins/")}`,
      manifest: held.invalid === undefined ? structuredClone(m) : undefined,
      capabilities: [...(m.capabilities ?? [])],
      // Granted: what the user's OK covers and the plugin may use now. A change that adds a capability asks again
      // (§5.6), so an OK'd tree's capabilities are always the OK's or fewer; nothing is granted before the OK, after a
      // refusal or a block, or for an invalid plugin.
      // Any plugin may hold any capability (the owner, 2026-11-15: "Yes, all with a warning"): the OK is the gate.
      granted: held.approved && top.approved && !["found", "refused", "invalid"].includes(state) ? grantsAtRevision(m.capabilities ?? [], top.okRevision) : [],
      ...(top.okRevision === undefined ? {} : { okRevision: top.okRevision }),
      issues: structuredClone(held.issues ?? []),
      provenance: held.provenance ?? { by: "user-app", at: 0 },
    });
  }
  return { records, entries, points };
}

function entriesOf(plugins: ReadonlyMap<string, RegistryPlugin>, id: string): Contribution[] {
  const held = plugins.get(id)!;
  const top = plugins.get(parentOf(id) ?? id)!;
  const namespace = top.manifest.namespace ?? (parentOf(id) ?? id);
  const out: Contribution[] = [];
  const push = (point: string, ref: string, value: unknown, entryId?: string, key?: string) =>
    out.push({
      point, pluginId: id, ref, value: structuredClone(value), state: "waiting",
      ...(entryId === undefined ? {} : { entryId }), ...(key === undefined ? {} : { key }),
    });
  for (const [point, raw] of Object.entries(held.manifest.contributes ?? {})) {
    if (raw === undefined) continue;
    if (SINGLE_POINTS.has(point)) push(point, point, raw);
    else if (point === "mcpServers" && isObject(raw)) {
      for (const [name, server] of Object.entries(raw)) push(point, `mcpServers/${name}`, { ...(server as object), name }, name);
    } else if (ARRAY_POINTS.has(point) && Array.isArray(raw)) {
      (raw as unknown[]).forEach((value, i) => {
        const v: Record<string, unknown> = isObject(value) ? value : {};
        const field = UNIQUE_ENTRY_FIELD[point as keyof CoreEntries];
        let entryId: string | undefined = field ? (v[field] as string | undefined) : (v.id as string | undefined);
        let key: string | undefined;
        if (point === "commands") entryId = `${namespace}.${String(v.name)}`;
        if (point === "triggers") key = v.type as string;
        if (point === "locales") key = v.lang as string;
        if (point === "ui") key = v.key as string | undefined;
        push(point, `${point}/${i}`, value, entryId, key);
      });
    } else if (point.includes(".")) {
      if (Array.isArray(raw)) raw.forEach((value, i) => push(point, `${point}/${i}`, value, (value as { id?: string }).id));
      else push(point, point, raw, (raw as { id?: string }).id);
    }
  }
  return out;
}

/** What an OK given at catalog `okRevision` grants of `capabilities` (spec revision 19 §3.6, the controller's ruling of
 *  2026-11-17): a grant made before the split reads NEITHER kind of data until the plugin asks again, so its
 *  `conversation.read` (which then meant every conversation) and `sessions.read` are left out; everything else it was OK'd
 *  for keeps running. The one rule every gate inherits, since each reads a plugin's grant from the record. */
export function grantsAtRevision(capabilities: readonly string[], okRevision: number | undefined): string[] {
  return capabilities.filter((c) => (c !== "conversation.read" || grantReadsBots(okRevision)) && (c !== "sessions.read" || grantReadsSessions("sessions.read", okRevision)));
}

/** Whether an OK given at `okRevision` holds a grant the split narrowed: the plugin asks again for it. */
export function grantAsksAgain(capabilities: readonly string[], okRevision: number | undefined): boolean {
  return grantsAtRevision(capabilities, okRevision).length !== capabilities.length;
}
