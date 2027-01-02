// The person's API keys and plain secrets, copied to his paired computers (lead L12's key sync; the owner's decision of
// 2026-12-10; spec §8.5 "Credentials", §8.1). A record stream (record-stream.ts, prefix `keys:`) over the `key` items of
// the allow list (key-items.ts) in the two secret stores:
//
// * the named store (`auth/secret-store.ts`): provider API-key slots and tool keys, read by name (it can't list);
// * the contract store (`contracts/secret-store.ts`): a plugin's own secrets that aren't a sign-in.
//
// Each computer keeps the values in its own secret store only: what another computer sent is written through the same
// store a typed key goes to (so on a Mac the item is made by moss-core and trusted by it alone), never to a file of its
// own. Only computers in this computer's registry that run the core and aren't revoked take part, values travel only
// inside the live end-to-end encrypted link (never mail, never the outbox), and between the person's own computers
// nothing asks him anything.
//
// * **Local changes:** the named store is wrapped in a notifying store (`notifyingSecretStore`) whose writes and
//   removals tell this stream; the contract store is watched; and every `scanEveryMs` (5 minutes) the stream's own timer looks at the synced items
//   again by keyed digest and pulls from every linked computer, which catches a key the CLI wrote from its own process (`moss login`). A write the
//   stream applied comes back as a change with the same digest and makes no new version.
// * **A locked store:** an incoming entry isn't taken (nor kept anywhere); after the contract store unlocks, and on
//   every scan, the stream pulls again.
// * **Conflicts:** two computers changing one key while apart keep the later; the person reads an engine notice naming
//   the key and the two computers (never a value).
// * **Revocation:** a computer that revoked this one tells it as the link closes, or at its door the next time this one
//   dials it, however long it was off (`onRevokedByPeer`). This computer then removes every synced key whose current
//   value another computer wrote, keeps the ones it wrote itself, says which it removed, and syncs no more this run. A
//   removal that can't be made then is made as soon as it can, after a restart too (left-copies.ts). A revoked computer
//   that never connects again is never told, and keeps its copies until the person changes those keys: the notice on
//   the computer that revoked it says so.
// * **Where a key came from** (`KeyOrigins`, key-origin.ts): the computer that wrote the current value and when, for
//   the credential rows; a sign-in stream's records and its renewing computer plug in (`signIns`, `renewsOn`,
//   `combineKeyOrigins`).
import { join } from "node:path";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeviceChange, DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { SecretStore as NamedSecretStore } from "../auth/secret-store";
import type { SecretStore } from "../contracts/secret-store";
import type { NoticeInput } from "../engine-notices/store";
import { ConflictNotifier } from "./conflict-notices";
import type { KeyFrom, KeyItemId, KeyOrigins, KeyRenewsOn } from "./key-origin";
import { isConversationKey, heldNames, isApiKeyMaterial, isProviderKeySlot, keyItemDisplayName, keyItemKind, keyItemOf, keyRecordId, namedKeyNames, rotationItemOf, sentenceWithNames, signInRecordIdOf, type KeyItemDeps } from "./key-items";
import { copiesListed, copiesOwed } from "../devices/new-key";
import { LeftCopies } from "./left-copies";
import { RecordStream, type RecordFrom, type RecordLimits, type RecordMeta, type RecordSource } from "./record-stream";

/** How long after a copy couldn't be removed it is tried again. */
export const LEFT_RETRY_MS = 30_000;
/** How often the synced items are looked at again (and missing versions pulled). */
export const KEY_SCAN_MS = 5 * 60_000;
// Only this reserved subset of the core store participates. Other core and device items stay local.
function syncedRecord(ref: import("../contracts/secret-store").SecretRef) {
  if (ref.owner.kind === "core" && isConversationKey(ref.name)) return "named:" + ref.name;
  if (ref.owner.kind === "plugin") return keyRecordId({ store: "plugin", pluginId: ref.owner.pluginId, name: ref.name });
  return undefined;
}

export const KEYS_PREFIX = "keys:";
const PREFETCH_MS = 2_000;

// ---- the named store, telling of its writes ----

export interface NotifyingSecretStore extends NamedSecretStore {
  /** Called with the name after each write or removal through this store. */
  onChange(fn: (name: string) => void): Unsubscribe;
  /** Called with what each read through this store found. */
  onRead(fn: (name: string, value: string | null) => void): Unsubscribe;
}

/** The named store, wrapped so its writes and removals are told (`onChange`); everything else as the inner store does,
 *  `getOrCreate` included only where the inner store has it. */
export function notifyingSecretStore(inner: NamedSecretStore): NotifyingSecretStore {
  if (isNotifying(inner)) return inner;
  const fns = new Set<(name: string) => void>();
  const tell = (name: string) => {
    for (const fn of fns) {
      try {
        fn(name);
      } catch {
        // A listener's failure never fails the write.
      }
    }
  };
  const readers = new Set<(name: string, value: string | null) => void>();
  const store: NotifyingSecretStore = {
    async get(name) {
      const value = await inner.get(name);
      for (const fn of readers) {
        try { fn(name, value); } catch { /* nor does it fail the read */ }
      }
      return value;
    },
    onRead(fn) {
      readers.add(fn);
      return () => readers.delete(fn);
    },
    async set(name, value) {
      await inner.set(name, value);
      tell(name);
    },
    async delete(name) {
      const r = await inner.delete(name);
      tell(name);
      return r;
    },
    onChange(fn) {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  };
  const getOrCreate = inner.getOrCreate;
  if (typeof getOrCreate === "function") {
    store.getOrCreate = async (name, make) => {
      const r = await getOrCreate.call(inner, name, make);
      if (r.made) tell(name);
      return r;
    };
  }
  return store;
}

function isNotifying(s: NamedSecretStore): s is NotifyingSecretStore {
  return typeof (s as Partial<NotifyingSecretStore>).onChange === "function";
}

// ---- where a key came from ----

/** A stream's records, for `fromOf`: what `RecordStream` gives. */
export interface OriginSource {
  meta(id: string): RecordMeta | undefined;
  watch(fn: (ids: string[]) => void): Unsubscribe;
}

/** Which computer renews a sign-in: the sign-in stream's (lane KS2). */
export interface RenewsOnSource {
  renewsOn(item: KeyItemId): KeyRenewsOn | undefined;
  watch(fn: () => void): Unsubscribe;
}

export interface KeyOriginsOptions {
  self: string;
  registry: { get(id: string): DeviceRecord | undefined; watch?(fn: (change: DeviceChange) => void): Unsubscribe };
  /** The keys stream's records. */
  keys?: OriginSource;
  /** The sign-in stream's records. */
  signIns?: OriginSource;
  renewsOn?: RenewsOnSource;
  deps?: KeyItemDeps;
}

/** `KeyOrigins` over the keys stream's records, and the sign-in stream's when given. */
export function createKeyOrigins(o: KeyOriginsOptions): KeyOrigins {
  const sourceOf = (item: KeyItemId): OriginSource | undefined => {
    const kind = keyItemKind(item, o.deps);
    return kind === "key" ? o.keys : kind === "sign-in" ? o.signIns : undefined;
  };
  const metaOf = (item: KeyItemId): RecordMeta | undefined => {
    // A sign-in's items share one record (an MCP server's registration is its token's).
    const id = keyItemKind(item, o.deps) === "sign-in" ? signInRecordIdOf(item, o.deps) : keyRecordId(item);
    return id === undefined ? undefined : sourceOf(item)?.meta(id);
  };
  return {
    fromOf(item): KeyFrom | undefined {
      const m = metaOf(item);
      if (!m || m.deleted || m.by === o.self) return undefined;
      const d = o.registry.get(m.by);
      return { computer: d?.computer ?? d?.name ?? m.by, at: m.ts };
    },
    renewsOn(item) {
      return keyItemKind(item, o.deps) === "sign-in" ? o.renewsOn?.renewsOn(item) : undefined;
    },
    versionOf(item) {
      const m = metaOf(item);
      return m === undefined ? undefined : `${m.by} ${m.ts}${m.deleted ? " removed" : ""}`;
    },
    watch(fn) {
      const offs: Unsubscribe[] = [];
      const call = () => {
        try {
          fn();
        } catch {
          // A watcher's failure is its own.
        }
      };
      if (o.keys) offs.push(o.keys.watch(call));
      if (o.signIns) offs.push(o.signIns.watch(call));
      if (o.renewsOn) offs.push(o.renewsOn.watch(call));
      if (o.registry.watch) offs.push(o.registry.watch(call));
      return () => {
        for (const off of offs.splice(0)) off();
      };
    },
  };
}

/** `base`, answering for sign-ins too: `fromOf` from the sign-in stream's records, `renewsOn` from its refresher. */
export function combineKeyOrigins(base: KeyOrigins, more: { self: string; registry: KeyOriginsOptions["registry"]; signIns?: OriginSource; renewsOn?: RenewsOnSource; deps?: KeyItemDeps }): KeyOrigins {
  const extra = createKeyOrigins({ self: more.self, registry: more.registry, ...(more.signIns ? { signIns: more.signIns } : {}), ...(more.renewsOn ? { renewsOn: more.renewsOn } : {}), ...(more.deps ? { deps: more.deps } : {}) });
  return {
    fromOf: (item) => base.fromOf(item) ?? extra.fromOf(item),
    renewsOn: (item) => base.renewsOn(item) ?? extra.renewsOn(item),
    versionOf: (item) => base.versionOf(item) ?? extra.versionOf(item),
    watch(fn) {
      const a = base.watch(fn);
      const b = extra.watch(fn);
      return () => {
        a();
        b();
      };
    },
  };
}

/** A `KeyOrigins` that answers from whatever `current()` gives at each call (the keys stream starts after its readers
 *  are made), `NO_KEY_ORIGINS`'s answers until then; `changed()` tells its watchers the source moved. */
export function lateKeyOrigins(current: () => KeyOrigins | undefined): KeyOrigins & { changed(): void } {
  const fns = new Set<() => void>();
  let inner: { origins: KeyOrigins; off: Unsubscribe } | undefined;
  const tell = () => {
    for (const fn of fns) {
      try {
        fn();
      } catch {
        // A watcher's failure is its own.
      }
    }
  };
  const follow = () => {
    const now = current();
    if (inner?.origins === now) return;
    inner?.off();
    inner = now ? { origins: now, off: now.watch(tell) } : undefined;
  };
  return {
    fromOf: (item) => current()?.fromOf(item),
    renewsOn: (item) => current()?.renewsOn(item),
    versionOf: (item) => current()?.versionOf(item),
    watch(fn) {
      fns.add(fn);
      follow();
      return () => fns.delete(fn);
    },
    changed() {
      follow();
      tell();
    },
  };
}

// ---- the keys stream ----

export interface KeySyncOptions {
  /** The MOSS home: the stream's state file is `sync/keys.json` there. */
  home: string;
  self: string;
  key: { sign(data: Uint8Array): Uint8Array };
  /** The contract store: the plugins' secrets, and the device item the digest key comes from. */
  contract: Pick<SecretStore, "get" | "set" | "delete" | "list" | "watch">;
  /** The daemon's named store, wrapped (`notifyingSecretStore`). */
  named: NamedSecretStore;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  registry: {
    get(id: string): DeviceRecord | undefined;
    verify(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean>;
    watch?(fn: (change: DeviceChange) => void): Unsubscribe;
  };
  /** The shared clock. */
  now(): number;
  /** Whether `peer` told this computer it was revoked there (the transport's `link(peer).revokedByPeer`). */
  revokedByPeer?(peer: string): boolean;
  /** Whether this computer left by itself (the person pressed Leave here), so the notice doesn't say another one removed it. */
  leftItself?(): boolean;
  /** Tells `fn` the moment a peer says so (the transport's `onRevokedByPeer`). */
  onRevokedByPeer?(fn: (peer: string) => void): Unsubscribe;
  /** Which plugin secrets are sign-ins (`OAuthRenewal.handles`); read at each call, so it can come late. */
  isPluginSignIn?(pluginId: string, name: string): boolean;
  /** A plugin's display name, for notices. */
  pluginName?(pluginId: string): string | undefined;
  /** The configured name of the MCP server a sign-in account (`mcp-oauth:<id>`) belongs to, for notices. */
  mcpName?(account: string): string | undefined;
  /** Tells `fn` of each computer the person revokes HERE (the revoke door; `DeviceLinks.onRevokedHere`). */
  onRevokedHere?(fn: (device: string, online: boolean) => void): Unsubscribe;
  /** The registry's rotation records (`FileDeviceRegistry.rotations`): what each revoked device held, by owner and name. */
  rotations?(): { device: string; startedAt: number; items: { owner: string; name: string }[] }[];
  /** This computer was revoked: the sign-in sync forgets and closes its stream, then removes every sign-in another
   *  computer wrote here (`SignInSync.revokedBy`), and gives the ones removed. Called again for what is left. */
  signInsRevoked?(peer: string): Promise<KeyItemId[]>;
  /** Copies of sign-ins still to remove here, from before this start too (`SignInSync.left`). */
  signInsLeft?: { owed(): boolean; remove(): Promise<KeyItemId[]> };
  /** How long after a removal that didn't go through it is tried again (`LEFT_RETRY_MS`). */
  leftRetryMs?: number;
  notices?: { add(n: NoticeInput): unknown };
  /** The sign-in stream's records and refresher, for `origins` (lane KS2). */
  signIns?: OriginSource;
  renewsOn?: RenewsOnSource;
  scanEveryMs?: number;
  /** How long a burst of key clashes is gathered into one notice (kind `key-sync-conflict`; default 2 s). */
  conflictBurstMs?: number;
  /** `start` returns before its first scan is done (the daemon's: the plugins and the bot side don't wait on it). */
  firstScanInBackground?: boolean;
  limits?: Partial<RecordLimits>;
  log?(line: string): void;
}

export class KeySync {
  readonly stream: RecordStream<string>;
  readonly origins: KeyOrigins;
  readonly #o: KeySyncOptions;
  readonly #source: KeySource;
  readonly #offs: Unsubscribe[] = [];
  #timer: ReturnType<typeof setInterval> | undefined;
  /** The computer that removed this one, once it said so. */
  #revoked: string | undefined;
  /** This computer's records are given up (`RecordStream.leave`). */
  #gaveUp = false;
  readonly #left: LeftCopies;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  /** The revocations this run already told the person of (device and when it was revoked). */
  readonly #told = new Set<string>();
  readonly #clashes: ConflictNotifier;

  private constructor(o: KeySyncOptions, stream: RecordStream<string>, source: KeySource, left: LeftCopies) {
    this.#o = o;
    this.#left = left;
    this.#clashes = new ConflictNotifier({
      kind: "key-sync-conflict", computerName: (dev) => this.#treeName(dev),
      ...(o.notices ? { notices: o.notices } : {}), ...(o.conflictBurstMs !== undefined ? { debounceMs: o.conflictBurstMs } : {}),
    });
    this.stream = stream;
    this.#source = source;
    this.origins = createKeyOrigins({
      self: o.self, registry: o.registry, keys: stream, deps: source.deps,
      ...(o.signIns ? { signIns: o.signIns } : {}), ...(o.renewsOn ? { renewsOn: o.renewsOn } : {}),
    });
  }

  static async start(o: KeySyncOptions): Promise<KeySync> {
    const source = new KeySource(o);
    let self: KeySync | undefined;
    const left: LeftCopies = new LeftCopies({
      file: join(o.home, "sync", "keys-left.json"), pairingOf: (peer) => o.registry.get(peer)?.addedAt,
      digest: async (id) => {
        let text: string | undefined;
        // A slot that holds something other than an API key now isn't the copy any more.
        try { text = await source.read(id); } catch (e) { if (errCode(e) !== "conflict") throw e; return ""; }
        return text === undefined ? undefined : stream.digest(text);
      },
      remove: async (id) => { const item = keyItemOf(id); if (item) await source.remove(item); },
      held: (id) => stream.meta(id)?.deleted === false,
      log: (line) => o.log?.(`[keys sync] ${line}`),
    });
    const stream = await RecordStream.start<string>({
      home: o.home, prefix: KEYS_PREFIX, fileName: "keys", self: o.self, key: o.key, store: o.contract, transport: o.transport,
      registry: o.registry, now: o.now, source, ...(o.firstScanInBackground ? { firstScanInBackground: true } : {}),
      onConflict: (id, kept, dropped) => {
        if (self) self.#conflict(id, kept, dropped);
      },
      leftBehind: (id, mac) => left.has(id, mac),
      // This computer was removed, and nobody wrote down yet which keys are the others': before any is offered.
      loaded: async (records) => {
        const owed = copiesOwed(o.home, "keys");
        if (owed === undefined) return;
        await records.letGo((id) => records.meta(id)?.by !== o.self, (items) => left.keep(owed.by ?? "", items));
        copiesListed(o.home, "keys");
      },
      ...(o.limits ? { limits: o.limits } : {}), ...(o.log ? { log: o.log } : {}),
      // The stream's own timer scans and pulls (one folded pull per computer); the timer below only checks for revocation.
      scanEveryMs: o.scanEveryMs ?? KEY_SCAN_MS,
    });
    self = new KeySync(o, stream, source, left);
    self.#watch();
    return self;
  }

  /** The items this computer holds through the stream (current, not removed), by name: for the rotation list, with no
   *  store read. */
  heldItems(): KeyItemId[] {
    const out: KeyItemId[] = [];
    for (const id of this.stream.ids()) {
      const item = keyItemOf(id);
      if (item && this.stream.meta(id)?.deleted === false) out.push(item);
    }
    return out;
  }

  /** Looks at every synced item now. */
  scan(): Promise<void> {
    return this.stream.scan();
  }

  /** Pulls from every linked computer now. */
  catchUp(): Promise<number> {
    return this.stream.catchUp();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    if (this.#retry) clearTimeout(this.#retry);
    for (const off of this.#offs.splice(0)) off();
    this.#clashes.stop();
    this.stream.close();
  }

  #watch(): void {
    const o = this.#o;
    if (isNotifying(o.named)) {
      this.#offs.push(o.named.onChange((name) => {
        if (this.#source.accepts(`named:${name}`)) void this.stream.changed(`named:${name}`);
      }));
    }
    this.#offs.push(o.contract.watch((c) => {
      if ("status" in c) {
        if (c.status.state !== "locked") void this.stream.scan().then(() => this.stream.catchUp()).catch(() => undefined);
        return;
      }
      const id = syncedRecord(c.meta.ref);
      if (!id) return;
      this.#source.noteSynced(id, c.deleted || c.meta.synced);
      if (this.#source.accepts(id)) void this.stream.changed(id);
    }));
    // A computer the person removes here: what it held copies of is told once.
    if (o.onRevokedHere) this.#offs.push(o.onRevokedHere((device, online) => this.heldByRevoked(device, online)));
    // Told it was revoked: the moment the computer that revoked it says so (as the link closes, or at its door when this one dials it
    // again), before this start, or found on the next look.
    if (o.onRevokedByPeer) this.#offs.push(o.onRevokedByPeer((peer) => this.#checkRevoked(peer)));
    this.#offs.push(o.transport.watch((v) => {
      if (!v.up) this.#checkRevoked(v.peer);
    }));
    const every = o.scanEveryMs ?? KEY_SCAN_MS;
    if (every > 0) {
      this.#timer = setInterval(() => {
        for (const l of o.transport.links()) this.#checkRevoked(l.peer);
      }, every);
      (this.#timer as { unref?: () => void }).unref?.();
    }
    for (const l of o.transport.links()) this.#checkRevoked(l.peer);
    // What an earlier run couldn't remove.
    if (this.#revoked === undefined && this.#owed()) void this.#dropCopies();
  }

  /** The person revoked the computer `device` HERE: one notice says which keys and sign-ins it held copies of, from the
   *  rotation list the registry just recorded for it (no store is read, so a locked store still names them). Names only;
   *  the computer is in `where`, never in the sentence. None for a device that isn't a computer (a phone holds no keys),
   *  for an empty list, and none a second time for the same revocation. A computer that was off then removes its copies when it is
   *  next online, so the person is told that. */
  heldByRevoked(device: string, online = true): void {
    const o = this.#o;
    const d = o.registry.get(device);
    if (!d || !d.runsCore || !(d.kind === "desktop" || d.kind === "server" || d.kind === "cloud")) return;
    const records = (o.rotations?.() ?? []).filter((r) => r.device === device);
    const rec = records.sort((a, b) => b.startedAt - a.startedAt)[0];
    if (!rec) return;
    const told = `${device}:${rec.startedAt}`;
    if (this.#told.has(told)) return;
    this.#told.add(told);
    const items = rec.items.map((i) => rotationItemOf(i)).filter((i): i is KeyItemId => i !== undefined);
    const { names } = heldNames(items, this.#names());
    if (names.length === 0) return;
    o.notices?.add({
      kind: "keys-held-revoked",
      text: online ? sentenceWithNames(
        "You removed an environment from your devices. It held copies of these keys and sign-ins: ",
        names,
        ". If that environment is no longer yours, change these keys and sign out of these sign-ins at their providers.",
      ) : sentenceWithNames(
        "You removed an environment that was off. It deletes its copies of these keys and sign-ins when it is next online: ",
        names,
        ". If you lost it, change these keys and sign out of these sign-ins at their providers now.",
      ),
      where: { computer: this.#treeName(device) },
    });
  }

  #names(): Parameters<typeof heldNames>[1] {
    const o = this.#o;
    return {
      ...(o.isPluginSignIn ? { isPluginSignIn: (p: string, n: string) => o.isPluginSignIn!(p, n) } : {}),
      ...(o.pluginName ? { pluginName: (id: string) => o.pluginName!(id) } : {}),
      ...(o.mcpName ? { mcpName: (a: string) => o.mcpName!(a) } : {}),
    };
  }

  #checkRevoked(peer: string): void {
    if (this.#revoked !== undefined || this.#closed || !this.#o.revokedByPeer?.(peer)) return;
    void this.revokedBy(peer);
  }

  /** `peer` revoked this computer: every synced key another computer wrote is removed here, the ones this computer wrote
   *  are kept, the person is told which went, and nothing syncs any more this run. Returns the removed items. */
  async revokedBy(peer: string): Promise<KeyItemId[]> {
    if (this.#revoked !== undefined) return [];
    this.#revoked = peer;
    return this.#dropCopies();
  }

  /** Removes what can be removed now, the keys and the sign-ins each on their own, and says which went; what is left is tried again. */
  async #dropCopies(): Promise<KeyItemId[]> {
    const by = this.#revoked ?? this.#left.peer;
    const [removed, signIns] = await Promise.all([
      this.#dropKeys().catch((e: unknown) => { this.#log(`removing the keys after the revocation failed (${errCode(e)}); it is tried again`); return []; }),
      this.#dropSignIns().catch((e: unknown) => { this.#log(`removing the sign-ins after the revocation failed (${errCode(e)}); it is tried again`); return []; }),
    ]);
    if (removed.length > 0 || signIns.length > 0) {
      const { names, signIns: nSignIns } = heldNames([...removed, ...signIns], this.#names());
      this.#log(`this environment was removed on another one: ${removed.length} key(s) and ${signIns.length} sign-in(s) it had from others were removed here`);
      // Names of the keys alone keep the sentence as it was; with sign-ins among them it says so.
      this.#o.notices?.add({
        kind: "keys-removed-revoked",
        text: sentenceWithNames(
          `This environment ${this.#o.leftItself?.() === true ? "left your devices" : "was removed from your devices on another of your environments"}, so the ${nSignIns > 0 ? "keys and sign-ins" : "keys"} it had from your other environments were removed here: `,
          names, ".",
        ),
        ...(by === undefined || this.#o.registry.get(by) === undefined ? {} : { where: { computer: this.#treeName(by) } }),
      });
    }
    if (!this.#closed && this.#owed()) {
      this.#retry = setTimeout(() => void this.#dropCopies(), this.#o.leftRetryMs ?? LEFT_RETRY_MS);
      (this.#retry as { unref?: () => void }).unref?.();
    }
    return [...removed, ...signIns];
  }

  async #dropKeys(): Promise<KeyItemId[]> {
    // Noted by the removal itself (devices/new-key.ts): listed as the records are read; noted since then, this run was removed.
    if (copiesOwed(this.#o.home, "keys") !== undefined && !(await this.stream.load())) return [];
    const owed = copiesOwed(this.#o.home, "keys");
    if (owed !== undefined) this.#revoked ??= owed.by ?? "";
    const peer = this.#revoked;
    if (peer !== undefined && !this.#gaveUp) {
      // Its records go first, so the removals below make no versions of this computer's for others to take, and nothing still on its way
      // in is taken after them.
      this.#gaveUp = await this.stream.leave((id) => this.stream.meta(id)?.by !== this.#o.self, (items) => this.#left.keep(peer, items));
      if (!this.#gaveUp) return [];
      copiesListed(this.#o.home, "keys");
    }
    return (await this.#left.remove()).map(keyItemOf).filter((i): i is KeyItemId => i !== undefined);
  }

  async #dropSignIns(): Promise<KeyItemId[]> {
    if (this.#revoked !== undefined) return await this.#o.signInsRevoked?.(this.#revoked) ?? [];
    return await this.#o.signInsLeft?.remove() ?? [];
  }

  /** Whether a copy is still to be removed here. */
  get owes(): boolean { return this.#owed(); }

  #owed(): boolean {
    return this.#left.size > 0 || copiesOwed(this.#o.home, "keys") !== undefined || (this.#revoked !== undefined && !this.#gaveUp) || this.#o.signInsLeft?.owed() === true;
  }

  #conflict(id: string, kept: string, dropped: string): void {
    const item = keyItemOf(id);
    if (!item) return;
    const name = keyItemDisplayName(item, this.#o.pluginName);
    this.#clashes.add(name, kept, dropped);
  }

  #treeName(device: string): string {
    const d = this.#o.registry.get(device);
    return d?.computer ?? d?.name ?? device;
  }

  #log(line: string): void {
    this.#o.log?.(`[keys sync] ${line}`);
  }
}

/** The keys stream's source: the `key` items of both stores, values as their stored text. */
class KeySource implements RecordSource<string> {
  readonly #o: KeySyncOptions;
  /** Values `list` just read, taken once by the `read` right after (a scan reads each item once). */
  readonly #prefetch = new Map<string, string>();
  /** The plugin secrets the contract store keeps to this computer alone (`synced: false`). */
  readonly #unsynced = new Set<string>();
  #prefetchAt = 0;

  constructor(o: KeySyncOptions) {
    this.#o = o;
  }

  get deps(): KeyItemDeps {
    const f = this.#o.isPluginSignIn;
    return f ? { isPluginSignIn: (p, n) => f(p, n) } : {};
  }

  accepts(id: string): boolean {
    const item = keyItemOf(id);
    if (!item || keyItemKind(item, this.deps) !== "key") return false;
    // A plugin secret kept to this computer (`synced: false`) is never read, sent or written by the sync.
    return item.store === "plugin" || isConversationKey(item.name) ? !this.#unsynced.has(id) : namedKeyNames().includes(item.name);
  }

  /** What the contract store says of a plugin secret's `synced` flag (a removed item forgets it). */
  noteSynced(id: string, synced: boolean): void {
    if (synced) this.#unsynced.delete(id);
    else this.#unsynced.add(id);
  }

  async list(): Promise<string[]> {
    this.#prefetch.clear();
    this.#prefetchAt = Date.now();
    const ids: string[] = [];
    for (const name of namedKeyNames()) {
      let text: string | null;
      try {
        text = await this.#o.named.get(name);
      } catch (e) {
        // Locked: the whole look waits. One item this computer can't read is left out (and left as it is).
        if ((e as { code?: unknown } | undefined)?.code === "locked") throw e;
        continue;
      }
      // A provider slot holding something other than an API key (a sign-in's material) is left out, and left as it is.
      if (text && isProviderKeySlot(name) && !isApiKeyMaterial(text)) continue;
      const v = text ? text : undefined;
      if (v === undefined) continue;
      ids.push(`named:${name}`);
      this.#prefetch.set(`named:${name}`, v);
    }
    const metas = await this.#o.contract.list();
    this.#unsynced.clear();
    for (const m of metas) {
      const id = syncedRecord(m.ref);
      if (!id) continue;
      this.noteSynced(id, m.synced);
      if (this.accepts(id)) ids.push(id);
    }
    return ids;
  }

  async read(id: string): Promise<string | undefined> {
    const pre = this.#prefetch.get(id);
    this.#prefetch.delete(id);
    // Only within the scan that read it: a value left over from a scan cut short is read again.
    if (pre !== undefined && Date.now() - this.#prefetchAt < PREFETCH_MS) return pre;
    const item = keyItemOf(id);
    if (!item) return undefined;
    if (item.store === "named") {
      if (isConversationKey(item.name)) return (await this.#o.contract.get({ owner: { kind: "core" }, name: item.name }))?.value.reveal();
      const text = await this.#o.named.get(item.name);
      if (!text) return undefined;
      // Read as unreadable, never as removed: the stream leaves the record as it is (no removal goes anywhere).
      if (isProviderKeySlot(item.name) && !isApiKeyMaterial(text)) throw new ContractError("conflict", "this slot holds something other than an API key here");
      return text;
    }
    const v = await this.#o.contract.get({ owner: { kind: "plugin", pluginId: item.pluginId }, name: item.name });
    const text = v?.value.reveal();
    return text ? text : undefined;
  }

  async apply(id: string, value: string | undefined, _from: RecordFrom): Promise<void> {
    const item = keyItemOf(id);
    if (!item) return;
    // A provider slot that holds a sign-in's material here is neither overwritten nor removed by another computer's key.
    if (await this.#holdsOther(item)) return;
    if (value === undefined) return this.remove(item);
    if (item.store === "named" && isConversationKey(item.name)) await this.#o.contract.set({ owner: { kind: "core" }, name: item.name }, value);
    else if (item.store === "named") await this.#o.named.set(item.name, value);
    else await this.#o.contract.set({ owner: { kind: "plugin", pluginId: item.pluginId }, name: item.name }, value);
  }

  /** Removes a synced item here; never a provider slot that holds something other than an API key now. */
  async remove(item: KeyItemId): Promise<void> {
    if (await this.#holdsOther(item)) return;
    if (item.store === "named" && isConversationKey(item.name)) await this.#o.contract.delete({ owner: { kind: "core" }, name: item.name });
    else if (item.store === "named") await this.#o.named.delete(item.name);
    else await this.#o.contract.delete({ owner: { kind: "plugin", pluginId: item.pluginId }, name: item.name });
  }

  /** A provider slot holding something other than an API key here (a sign-in's material): left as it is, said once. */
  async #holdsOther(item: KeyItemId): Promise<boolean> {
    if (item.store !== "named" || !isProviderKeySlot(item.name)) return false;
    const here = await this.#o.named.get(item.name);
    if (!here || isApiKeyMaterial(here)) return false;
    this.#o.log?.(`[keys sync] ${item.name} holds something other than an API key here: left as it is`);
    return true;
  }

  encode(v: string): string {
    return v;
  }

  decode(text: string, id: string): string | undefined {
    const item = keyItemOf(id);
    if (!item || text.length === 0) return undefined;
    if (item.store === "named" && isProviderKeySlot(item.name) && !isApiKeyMaterial(text)) return undefined;
    return text;
  }

}

function errCode(e: unknown): string {
  const code = (e as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code.length <= 64) return code;
  return e instanceof Error ? e.name : "error";
}
