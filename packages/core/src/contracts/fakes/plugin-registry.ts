// FakePluginRegistry: plugins given as validated manifests (no folders, no validation), with the registry's rules for
// states, children, waiting points, unique entry ids and namespaces, private points, the OK bound to a tree hash, and
// change order. `put` and `remove` stand for a folder appearing, changing or going away; `setStopped` is what the
// plugin host reports after crashes. The catalog's declarations come in as `catalog` (the plugin SDK's
// `catalogPointDecl`), since the contracts don't import the SDK at run time.
import { createHash } from "node:crypto";
import { APP_PARTS_SUFFIX, BUNDLED_ROOT_PLUGIN, type PluginClass, type PluginProvenance, type PluginSource, type PluginState, type ValidationIssue } from "@waifucave/moss-protocol";
import { ContractError, Listeners, type Unsubscribe } from "../common";
import {
  type ApproveResult, type Contribution, type InstallFrom, type PluginRecord, type PluginRegistry, type RegisteredPoint, type RegistryChange,
  type SwitchResult,
} from "../plugin-registry";
import type { CoreEntries, Manifest, PointDecl } from "../sdk-types";
import { GRANT_REVISION } from "@waifucave/moss-protocol";
import { EMPTY_SNAPSHOT, computeRegistry, parentOf, registryChanges, type RegistryPlugin, type RegistrySnapshot } from "../plugin-registry-rules";

export interface FakePluginInput {
  /** `<id>`, or `<parent>/<folder>` for a child; a child's parent must be put first. */
  id: string;
  manifest: Manifest;
  source?: PluginSource;
  /** False for a folder found on disk that waits for the user's OK (§5.1). Default true; a child follows its parent. */
  approved?: boolean;
  /** Default true; for a child, its manifest's `enabledByDefault`. */
  enabled?: boolean;
  /** The validator refused it: its reason. */
  invalid?: string;
  folder?: string;
  issues?: ValidationIssue[];
  class?: PluginClass;
  provenance?: PluginProvenance;
  dev?: boolean;
  /** `sha256:<hex>`; default a hash of the manifest, so a changed manifest is a changed tree. */
  treeHash?: string;
  /** For a folder that changed after its OK, what the change is (§5.6): `asks-again` (the default) hits a trigger or
   *  changes what runs, so it waits for a new OK; `applies` is another data edit; `card-styling` changes only how it
   *  styles approval cards, which wait for their own OK while the rest applies. */
  change?: "asks-again" | "applies" | "card-styling";
}

export interface FakePluginRegistryOptions {
  /** The catalog's declaration of a well-known name, or undefined for any other: the plugin SDK's `catalogPointDecl`. */
  catalog: (name: string) => (PointDecl & { platform?: boolean; unshown?: boolean }) | undefined;
  plugins?: FakePluginInput[];
  adultConfirmed?: boolean;
}

interface Held {
  input: FakePluginInput;
  hash: string;
  enabled: boolean;
  approved: boolean;
  refused: boolean;
  okHash?: string;
  cardHeld: boolean;
  stopped?: string;
  /** Its parts beside its bot are switched on (§5.5). */
  appParts: boolean;
}

const manifestHash = (m: Manifest) => `sha256:${createHash("sha256").update(JSON.stringify(m)).digest("hex")}`;

export class FakePluginRegistry implements PluginRegistry {
  readonly #plugins = new Map<string, Held>();
  readonly #listeners = new Listeners<RegistryChange>();
  readonly #treeListeners = new Listeners<{ id: string }>();
  readonly #catalog: (name: string) => (PointDecl & { platform?: boolean; unshown?: boolean }) | undefined;
  /** The OK cards raised, by top-level plugin: the card and the tree it shows. */
  readonly #okCards = new Map<string, { card: string; treeHash: string }>();
  /** The user's one-at-a-time choices, by point. */
  readonly #chosen = new Map<string, { pluginId: string; entryId: string }>();
  #okSeq = 0;
  #adultConfirmed: boolean;
  #snap: RegistrySnapshot = EMPTY_SNAPSHOT;


  constructor(opts: FakePluginRegistryOptions) {
    this.#catalog = opts.catalog;
    this.#adultConfirmed = opts.adultConfirmed ?? false;
    // The plugins a test seeds are installed and OK'd already, unless one says `approved: false`; a plugin put later
    // for the first time waits for its OK unless it says `approved: true` (nothing is approved by default).
    for (const p of opts.plugins ?? []) this.#hold(p.approved === undefined ? { ...p, approved: true } : p);
    this.#snap = this.#compute();
  }

  list(): PluginRecord[] {
    return [...this.#snap.records.values()].map((r) => structuredClone(r));
  }

  get(id: string): PluginRecord | undefined {
    const r = this.#snap.records.get(id);
    return r ? structuredClone(r) : undefined;
  }

  entries<P extends keyof CoreEntries>(point: P): Contribution<CoreEntries[P]>[];
  entries(point: string): Contribution[];
  entries(point: string): Contribution[] {
    return (this.#snap.entries.get(point) ?? []).map((c) => structuredClone(c));
  }

  points(): RegisteredPoint[] {
    return this.#snap.points.map((p) => structuredClone(p));
  }

  async setEnabled(id: string, enabled: boolean, opts: { part?: "app" } = {}): Promise<SwitchResult> {
    const held = this.#mustGet(id);
    const state = this.#snap.records.get(id)?.state;
    if (opts.part === "app") {
      // Only its parts beside its bot (§5.5): the bot and the plugin's own switch stay.
      if (this.#snap.records.get(id)?.parts === undefined) throw new ContractError("refused", `${id} has no parts beside a bot to switch`);
      if (state === "refused" || state === "invalid") throw new ContractError("refused", `${id} is ${state}; it can't be switched`);
      if (enabled && state === "found") return { applied: false, card: this.#raiseOk(parentOf(id) ?? id) };
      held.appParts = enabled;
      this.#update();
      return { applied: true };
    }
    if (id === BUNDLED_ROOT_PLUGIN && held.input.source === "bundled" && !enabled) throw new ContractError("refused", "MOSS's own plugin holds Settings; it stays on");
    if (state === "refused" || state === "invalid") throw new ContractError("refused", `${id} is ${state}; it can't be switched`);
    // A found plugin's switch is its sealed OK card (S2): nothing loads until the user's yes on it.
    if (enabled && state === "found") return { applied: false, card: this.#raiseOk(parentOf(id) ?? id) };
    held.enabled = enabled;
    this.#update();
    return { applied: true };
  }

  async installed(id: string, _from: InstallFrom): Promise<{ state: PluginState; card?: string }> {
    this.#mustGet(id);
    const state = this.#snap.records.get(id)!.state;
    // From anywhere, the same sealed OK card (S1): no install is the OK.
    if (state !== "found") return { state };
    return { state, card: this.#raiseOk(id) };
  }

  /** The OK cards waiting, by plugin. */
  okCards(): { id: string; card: string; treeHash: string }[] {
    return [...this.#okCards].map(([id, c]) => ({ id, ...c }));
  }

  /** One OK card per plugin and tree: a second ask while it waits gets the same card. */
  #raiseOk(id: string): string {
    const treeHash = this.#mustGet(id).hash;
    const waiting = this.#okCards.get(id);
    if (waiting?.treeHash === treeHash) return waiting.card;
    const card = `card_ok${String(++this.#okSeq).padStart(6, "0")}`;
    this.#okCards.set(id, { card, treeHash });
    return card;
  }

  async approve(id: string, treeHash: string, selection: Readonly<Record<string, boolean>> = {}): Promise<ApproveResult> {
    const held = this.#mustGet(id);
    if (held.hash !== treeHash) return "changed";
    held.approved = true;
    held.refused = false;
    held.okHash = treeHash;
    held.cardHeld = false;
    this.#okCards.delete(id);
    for (const [child, on] of Object.entries(selection)) {
      const c = this.#plugins.get(child);
      if (c && parentOf(child) === id) c.enabled = on;
      // The checkbox for a plugin's parts beside its bot (`<id>#app`, §5.5): its own or a child's.
      if (child.endsWith(APP_PARTS_SUFFIX)) {
        const owner = this.#plugins.get(child.slice(0, -APP_PARTS_SUFFIX.length));
        if (owner && (child.slice(0, -APP_PARTS_SUFFIX.length) === id || parentOf(child.slice(0, -APP_PARTS_SUFFIX.length)) === id)) owner.appParts = on;
      }
    }
    this.#update();
    return "approved";
  }

  async refuse(id: string): Promise<void> {
    this.#mustGet(id).refused = true;
    this.#okCards.delete(id);
    this.#update();
  }

  watch(fn: (change: RegistryChange) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }

  /** A plugin's tree changed under its id (its tree hash or version) while nothing `watch` reports changed with it, as
   *  the registry core reports it (registry/core.ts `watchTrees`). */
  watchTrees(fn: (changed: { id: string }) => void): Unsubscribe {
    return this.#treeListeners.add(fn);
  }

  /** The user's choice for a one-at-a-time point (§5.4 "One at a time"); a removed plugin's go with it. */
  chosen(point: string): { pluginId: string; entryId: string } | undefined {
    const r = this.#chosen.get(point);
    return r === undefined ? undefined : { ...r };
  }

  choose(point: string, ref: { pluginId: string; entryId: string } | undefined): void {
    if (ref === undefined) this.#chosen.delete(point);
    else this.#chosen.set(point, { pluginId: ref.pluginId, entryId: ref.entryId });
    this.#listeners.emit({ type: "entries", point });
  }

  /** A folder appeared or changed. A refused plugin is asked about again once its folder changes (§5.1). */
  put(input: FakePluginInput): void {
    this.#hold(input);
    this.#update();
  }

  /** A folder went away; its children go with it. */
  remove(id: string): void {
    for (const key of [...this.#plugins.keys()]) if (key === id || parentOf(key) === id) this.#plugins.delete(key);
    for (const [point, r] of [...this.#chosen]) if (!this.#plugins.has(r.pluginId)) this.#chosen.delete(point);
    this.#update();
  }

  /** The plugin host stopped it after crashes (reason), or the user restarted it (null). */
  setStopped(id: string, reason: string | null): void {
    const held = this.#mustGet(id);
    if (reason === null) delete held.stopped;
    else held.stopped = reason;
    this.#update();
  }

  /** The user confirmed they are 18 or older (§5.7). */
  confirmAdult(): void {
    this.#adultConfirmed = true;
    this.#update();
  }

  /** A folder appears or changes. New: OK'd only with `approved: true` (bundled, or an install with its OK); else it
   *  waits for its OK. Changed
   *  after its OK: by `change` (§5.6). A refused plugin is asked about again once its tree changes. */
  #hold(input: FakePluginInput): void {
    const parent = parentOf(input.id);
    const defaultEnabled = parent === undefined ? true : (input.manifest.enabledByDefault ?? true);
    const hash = input.treeHash ?? manifestHash(input.manifest);
    const prev = this.#plugins.get(input.id);
    let approved: boolean;
    let okHash: string | undefined;
    let cardHeld = false;
    if (input.approved !== undefined) {
      approved = input.approved;
      okHash = approved ? hash : prev?.okHash;
    } else if (prev === undefined) {
      approved = false;
      okHash = undefined;
    } else if (prev.hash === hash) {
      ({ approved, okHash, cardHeld } = prev);
    } else {
      const change = input.change ?? "asks-again";
      okHash = prev.okHash;
      if (!prev.approved || prev.refused || change === "asks-again") approved = false;
      else if (change === "card-styling") [approved, cardHeld] = [true, true];
      else [approved, okHash, cardHeld] = [true, hash, prev.cardHeld];
    }
    this.#plugins.set(input.id, {
      input: structuredClone(input),
      hash,
      enabled: input.enabled ?? prev?.enabled ?? defaultEnabled,
      approved,
      refused: prev !== undefined && prev.refused && prev.hash === hash,
      ...(okHash === undefined ? {} : { okHash }),
      cardHeld,
      appParts: this.#plugins.get(input.id)?.appParts ?? true,
    });
  }

  #mustGet(id: string): Held {
    const held = this.#plugins.get(id);
    if (!held) throw new Error(`no plugin ${id}`);
    return held;
  }

  /** Recomputes, then tells listeners in dependency order. */
  #update(): void {
    const before = this.#snap;
    this.#snap = this.#compute();
    const changes = registryChanges(before, this.#snap);
    for (const change of changes) this.#listeners.emit(change);
    // A plugin whose tree changed under the same id and is still there, when the changes above didn't name it (the
    // registry core's rule).
    const named = new Set(changes.flatMap((c) => (c.type === "plugin" ? [c.id] : [])));
    for (const [id, rec] of this.#snap.records) {
      const was = before.records.get(id);
      if (was !== undefined && !named.has(id) && (was.treeHash !== rec.treeHash || was.version !== rec.version)) this.#treeListeners.emit({ id });
    }
  }

  #compute(): RegistrySnapshot {
    const plugins = new Map<string, RegistryPlugin>();
    for (const [id, h] of this.#plugins) {
      const i = h.input;
      const p: RegistryPlugin = { id, manifest: i.manifest, approved: h.approved, refused: h.refused, enabled: h.enabled, hash: h.hash, cardHeld: h.cardHeld };
      if (!h.appParts) p.appParts = false;
      if (i.source !== undefined) p.source = i.source;
      if (h.okHash !== undefined) p.okHash = h.okHash;
      // The fake's OKs are all given now: at the catalog revision the split's reads by kind need (the real core's records keep it).
      if (h.approved) p.okRevision = GRANT_REVISION;
      if (i.invalid !== undefined) p.invalid = i.invalid;
      if (h.stopped !== undefined) p.stopped = h.stopped;
      if (i.folder !== undefined) p.folder = i.folder;
      if (i.issues !== undefined) p.issues = i.issues;
      if (i.class !== undefined) p.class = i.class;
      if (i.provenance !== undefined) p.provenance = i.provenance;
      if (i.dev !== undefined) p.dev = i.dev;
      plugins.set(id, p);
    }
    return computeRegistry(plugins, { catalog: this.#catalog, adultConfirmed: this.#adultConfirmed });
  }
}
