// The person's sign-ins (subscription logins), kept alike on his paired computers (lead L12's key sync; spec §8.5
// "Credentials", the MCP sign-ins too). One record per sign-in on the record stream `signins:` (`record-stream.ts`):
// its stored material, as stored, and `refresher`, the one computer that ever renews it (`refresher.ts`).
//
// * **What is a sign-in** (`signInRefOf`): the OAuth slots in the named store, `codex-oauth:default` and
//   `xai-oauth:default`; a remote MCP server's sign-in (`mcp-oauth:<id>` with its client registration
//   `mcp-oauth-client:<id>` and pre-registered secret `mcp-oauth-client-secret:<id>`, one record); a plugin's
//   oauth-pkce sign-in (its access token, the plugin's own item, with its renewal material, the device item
//   `plugin-oauth:<slug>:<secret>`, one record: on another computer the renewal material stays a device item). Never
//   `anthropic:console` (each computer's own `ant` renews it), a device key, a pairing or app token, anything else.
//   The record ids are the keys stream's (`named:<name>`, `plugin:<pluginId>:<name>`): an MCP sign-in is
//   `named:mcp-oauth:<id>`. Which items are sign-ins is `key-items.ts`'s one allow list (`keyItemKind`), shared with
//   the keys stream, so no item is in both.
// * **Who renews it** is kept per sign-in on this computer in `<home>/sync/sign-in-roles.json`: the refresher's device
//   id and a keyed digest of the material it holds (HMAC under a key derived from the device item
//   `device:record-sync-key`; never a value, never a plain hash). A version taken from another computer sets both. A
//   material that changed here without one (a sign-in on this computer's own door) makes this computer the refresher
//   (rule 1: a new token family; its version is the newest, so the others adopt it).
// * **Reads throw** while a store can't be read (a locked store), never answer "none": that would sync a sign-out.
//
// Exported: `startSignInSync(deps)` (the stream, the router and `renewsOn`), `SignInSource`, `signInRefOf`,
// `signInRecordId`, `NAMED_SIGN_INS`, `SIGN_IN_PREFIX`.
import { createHmac, hkdfSync } from "node:crypto";
import { join } from "node:path";
import { isMcpOAuthTokenAccount, type McpOAuthStore } from "@waifucave/clover-agent-runtime/mcp-auth";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { SecretStore as NamedSecretStore } from "../auth/secret-store";
import { getOrCreateSecret, type SecretRef, type SecretStore as ContractSecretStore } from "../contracts/secret-store";
import { fromBase64, toBase64, utf8 } from "../identity/bytes";
import { oauthEndedRef, oauthKeptRef } from "../runtime-sdk/model-plugins/oauth-renewal";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import type { KeyItemId } from "./key-origin";
import { keyItemKind, keyItemOf, NAMED_SIGN_IN_NAMES, signInRecordIdOf } from "./key-items";
import { RECORD_KEY_ITEM, type RecordFrom, type RecordSource } from "./record-stream";

export const SIGN_IN_PREFIX = "signins:";
export const SIGN_IN_FILE = "sign-ins";
const ROLES_FILE = "sign-in-roles.json";
/** The OAuth slots in the named store that sync as sign-ins. Never `anthropic:console`. */
export const NAMED_SIGN_INS: readonly string[] = NAMED_SIGN_IN_NAMES;
const MCP_TOKEN = "mcp-oauth:";
const MCP_CLIENT = "mcp-oauth-client:";
const MCP_SECRET = "mcp-oauth-client-secret:";
const DEVICE_RE = /^[a-z0-9]{16,64}$/;

/** What a sign-in record names. */
export type SignInRef =
  | { kind: "named"; account: string }
  | { kind: "plugin"; pluginId: string; secret: string }
  /** `account` is the token item's, `mcp-oauth:<16 hex>`. */
  | { kind: "mcp"; account: string };

/** A sign-in's value: the refresher, and its stored items verbatim (`a`: the slot's material, the plugin's access
 *  token, the MCP token record; `b`: the plugin's renewal material, the MCP client registration; `c`: the MCP client
 *  secret). */
export interface SignInValue {
  refresher: string;
  a: string;
  b?: string;
  c?: string;
}

/** The sign-in a record id names, or undefined when it names none. */
export function signInRefOf(id: string): SignInRef | undefined {
  const item = keyItemOf(id);
  // A plugin item here is judged by its id alone: the plugin's own list may not be loaded on this computer yet.
  if (item === undefined || keyItemKind(item) !== "sign-in") return undefined;
  if (item.store === "plugin") return { kind: "plugin", pluginId: item.pluginId, secret: item.name };
  if (NAMED_SIGN_IN_NAMES.includes(item.name)) return { kind: "named", account: item.name };
  // An MCP sign-in's record is its token's; its registration and secret ride in it.
  if (isMcpOAuthTokenAccount(item.name)) return { kind: "mcp", account: item.name };
  return undefined;
}

/** The record id of a sign-in. */
export function signInIdOf(ref: SignInRef): string {
  return ref.kind === "plugin" ? `plugin:${ref.pluginId}:${ref.secret}` : `named:${ref.account}`;
}

/** The record an item belongs to (an MCP client registration or secret: its sign-in's), or undefined when the item
 *  isn't part of a sign-in. A plugin item counts only when `isPluginSignIn` says so. */
export function signInRecordId(item: KeyItemId, isPluginSignIn?: (pluginId: string, name: string) => boolean): string | undefined {
  const id = signInRecordIdOf(item, isPluginSignIn ? { isPluginSignIn } : {});
  return id !== undefined && signInRefOf(id) ? id : undefined;
}

/** The stores a sign-in's items live in: the named store (the provider slots; on macOS the login keychain), the
 *  contract store (a plugin's own items and the device items) and the daemon's ONE MCP OAuth store. */
export interface SignInStores {
  /** With `onChange` (`sync/keys.ts`'s `notifyingSecretStore`), a sign-in made here reaches the stream at once. */
  named: Pick<NamedSecretStore, "get" | "set" | "delete"> & { onChange?(fn: (name: string) => void): Unsubscribe };
  /** With `watch`, a plugin's sign-in made here reaches the stream at once, and an unlock starts a scan. */
  contract: Pick<ContractSecretStore, "get" | "set" | "delete"> & Partial<Pick<ContractSecretStore, "watch">>;
  /** With `onChange` (`notifyingMcpStore`), an MCP sign-in made here reaches the stream at once. */
  mcp?: McpOAuthStore & { onChange?(fn: (account: string) => void): Unsubscribe };
}

/** The daemon's MCP OAuth store, telling `onChange` of each write and removal (the sign-in doors write through it).
 *  One instance per store: the agent runtime's refresh single-flight is keyed on the store object. */
export function notifyingMcpStore(inner: McpOAuthStore): McpOAuthStore & { onChange(fn: (account: string) => void): Unsubscribe } {
  const fns = new Set<(account: string) => void>();
  const tell = (account: string) => {
    for (const fn of fns) {
      try {
        fn(account);
      } catch {
        // A listener's failure never fails the write.
      }
    }
  };
  return {
    read: (account) => inner.read(account),
    async write(account, value) {
      await inner.write(account, value);
      tell(account);
    },
    async remove(account) {
      await inner.remove(account);
      tell(account);
    },
    onChange(fn) {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  };
}

const pluginOwn = (pluginId: string, secret: string): SecretRef => ({ owner: { kind: "plugin", pluginId }, name: secret });
const mcpClientOf = (account: string): string => `${MCP_CLIENT}${account.slice(MCP_TOKEN.length)}`;
const mcpSecretOf = (account: string): string => `${MCP_SECRET}${account.slice(MCP_TOKEN.length)}`;
const blankless = (v: string | null | undefined): string | undefined => (v === null || v === undefined || v === "" ? undefined : v);

/** A sign-in's items as stored, or undefined when it has none (signed out). Throws while a store can't be read. */
export async function readSignInParts(stores: SignInStores, ref: SignInRef): Promise<Omit<SignInValue, "refresher"> | undefined> {
  if (ref.kind === "named") {
    const a = blankless(await stores.named.get(ref.account));
    return a === undefined ? undefined : { a };
  }
  if (ref.kind === "plugin") {
    const token = await stores.contract.get(pluginOwn(ref.pluginId, ref.secret));
    const a = blankless(token?.value.reveal());
    if (a === undefined) return undefined;
    const kept = await stores.contract.get(oauthKeptRef(ref.pluginId, ref.secret));
    const b = blankless(kept?.value.reveal());
    return b === undefined ? { a } : { a, b };
  }
  if (stores.mcp === undefined) return undefined;
  const a = blankless(await stores.mcp.read(ref.account));
  if (a === undefined) return undefined;
  const b = blankless(await stores.mcp.read(mcpClientOf(ref.account)));
  const c = blankless(await stores.mcp.read(mcpSecretOf(ref.account)));
  return { a, ...(b !== undefined ? { b } : {}), ...(c !== undefined ? { c } : {}) };
}

/** Writes a sign-in's items exactly as given (a part the value lacks is removed here), or removes the sign-in. */
async function writeSignInParts(stores: SignInStores, ref: SignInRef, parts: Omit<SignInValue, "refresher"> | undefined): Promise<void> {
  if (ref.kind === "named") {
    if (parts === undefined) await stores.named.delete(ref.account);
    else await stores.named.set(ref.account, parts.a);
    return;
  }
  if (ref.kind === "plugin") {
    const own = pluginOwn(ref.pluginId, ref.secret);
    const kept = oauthKeptRef(ref.pluginId, ref.secret);
    if (parts === undefined) {
      await stores.contract.delete(own);
      await stores.contract.delete(kept);
      return;
    }
    await stores.contract.set(own, parts.a);
    if (parts.b !== undefined) await stores.contract.set(kept, parts.b, { synced: false });
    else await stores.contract.delete(kept);
    // A sign-in that arrived ends an earlier refusal here (what `remember` does at a sign-in on this computer).
    await stores.contract.delete(oauthEndedRef(ref.pluginId, ref.secret)).catch(() => false);
    return;
  }
  const mcp = stores.mcp;
  if (mcp === undefined) throw new ContractError("unsupported", "this environment keeps no MCP sign-ins");
  if (parts === undefined) {
    await mcp.remove(ref.account);
    return;
  }
  // The registration first, the token last: a reader never meets a token without the registration that renews it.
  const client = mcpClientOf(ref.account);
  const secret = mcpSecretOf(ref.account);
  if (parts.c !== undefined) await mcp.write(secret, parts.c);
  else await mcp.remove(secret);
  if (parts.b !== undefined) await mcp.write(client, parts.b);
  else await mcp.remove(client);
  await mcp.write(ref.account, parts.a);
}

/** Removes every item of a sign-in from the stores, for a computer that is told it was removed from the person's devices:
 *  unlike a sign-out that syncs, an MCP sign-in goes WITH its client registration and client secret, and a plugin's with
 *  its renewal material. The token goes first, so no reader meets a token without the registration that renews it. Each
 *  item is tried; the first failure is thrown once the rest were. */
export async function removeAllSignInItems(stores: SignInStores, ref: SignInRef): Promise<void> {
  const steps: (() => Promise<unknown>)[] = [];
  if (ref.kind === "named") {
    steps.push(() => stores.named.delete(ref.account));
  } else if (ref.kind === "plugin") {
    steps.push(() => stores.contract.delete(pluginOwn(ref.pluginId, ref.secret)), () => stores.contract.delete(oauthKeptRef(ref.pluginId, ref.secret)));
  } else {
    const mcp = stores.mcp;
    if (mcp === undefined) throw new ContractError("unsupported", "this environment keeps no MCP sign-ins");
    steps.push(() => mcp.remove(ref.account), () => mcp.remove(mcpClientOf(ref.account)), () => mcp.remove(mcpSecretOf(ref.account)));
  }
  let first: unknown;
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      first ??= e;
    }
  }
  if (first !== undefined) throw first;
}

function partsText(p: Omit<SignInValue, "refresher">): string {
  return JSON.stringify([p.a, p.b ?? null, p.c ?? null]);
}

/** Who renews a sign-in, as this computer last recorded it (`sync/sign-in-roles.json`), read without the stream or any
 *  key: what the renewal seams go by before the sign-in sync is up. Undefined when none is recorded. */
export function recordedRefresherOf(home: string, id: string): string | undefined {
  const saved = readJson(join(home, "sync", ROLES_FILE)) as { roles?: Record<string, { refresher?: unknown }> } | undefined;
  const r = saved?.roles && typeof saved.roles === "object" ? saved.roles[id]?.refresher : undefined;
  return typeof r === "string" && DEVICE_RE.test(r) ? r : undefined;
}

/** Who renews each sign-in here, and the keyed digest of the material it was last seen with. Metadata only. */
export class SignInRoles {
  readonly #file: string;
  readonly #store: Pick<ContractSecretStore, "get" | "set">;
  readonly #roles = new Map<string, { refresher: string; mac: string }>();
  #key: Buffer | undefined;

  constructor(home: string, store: Pick<ContractSecretStore, "get" | "set">) {
    this.#file = join(home, "sync", ROLES_FILE);
    this.#store = store;
  }

  /** The digest key and the file, once. Throws while the key can't be read (a locked store). */
  async ready(): Promise<void> {
    if (this.#key) return;
    const item = await getOrCreateSecret(this.#store, { owner: { kind: "device" }, name: RECORD_KEY_ITEM }, () => toBase64(crypto.getRandomValues(new Uint8Array(32))), { synced: false });
    const raw = fromBase64(item.value.reveal());
    if (!raw || raw.length < 32) throw new ContractError("invalid", "the record sync key is damaged");
    this.#key = Buffer.from(hkdfSync("sha256", raw, new Uint8Array(0), utf8("moss-signins-v1 local digest"), 32));
    const saved = readJson(this.#file) as { roles?: unknown } | undefined;
    if (saved && saved.roles && typeof saved.roles === "object") {
      for (const [id, r] of Object.entries(saved.roles as Record<string, { refresher?: unknown; mac?: unknown }>)) {
        if (signInRefOf(id) && typeof r?.refresher === "string" && DEVICE_RE.test(r.refresher) && typeof r.mac === "string") this.#roles.set(id, { refresher: r.refresher, mac: r.mac });
      }
    }
  }

  mac(parts: Omit<SignInValue, "refresher">): string {
    if (!this.#key) throw new ContractError("locked", "the sign-in roles aren't loaded");
    return createHmac("sha256", this.#key).update(partsText(parts), "utf8").digest("hex");
  }

  get(id: string): { refresher: string; mac: string } | undefined {
    return this.#roles.get(id);
  }

  set(id: string, refresher: string, mac: string): void {
    const cur = this.#roles.get(id);
    if (cur?.refresher === refresher && cur.mac === mac) return;
    this.#roles.set(id, { refresher, mac });
    this.#save();
  }

  delete(id: string): void {
    if (this.#roles.delete(id)) this.#save();
  }

  ids(): string[] {
    return [...this.#roles.keys()].sort();
  }

  /** The sign-ins this computer renewed under an id it had before (devices/new-key.ts) are its own under `self`; not the ones `except` names. */
  renamed(former: readonly string[], self: string, except: (id: string) => boolean): void {
    let changed = false;
    for (const [id, r] of this.#roles) if (former.includes(r.refresher) && !except(id)) { this.#roles.set(id, { ...r, refresher: self }); changed = true; }
    if (changed) this.#save();
  }

  #save(): void {
    const roles = Object.fromEntries([...this.#roles].sort(([a], [b]) => (a < b ? -1 : 1)));
    writeJsonAtomic(this.#file, { v: 1, roles }, { mode: 0o600 });
  }
}

export interface SignInSourceOptions {
  self: string;
  stores: SignInStores;
  roles: SignInRoles;
  /** The sign-ins this computer may hold that the stores can't list: the configured MCP servers' token accounts, the
   *  installed plugins' oauth-pkce entries. The named slots are always looked at. */
  more?(): string[] | Promise<string[]>;
  /** A sign-in's refresher changed here (a sign-in on this computer, a version from another one). */
  onRole?(id: string): void;
  log?(line: string): void;
}

/** The record source of the sign-in stream. */
export class SignInSource implements RecordSource<SignInValue> {
  readonly #o: SignInSourceOptions;
  readonly #waiters = new Set<() => void>();

  constructor(o: SignInSourceOptions) {
    this.#o = o;
  }

  async list(): Promise<string[]> {
    await this.#o.roles.ready();
    const more = (await this.#o.more?.()) ?? [];
    return [...new Set([...NAMED_SIGN_INS.map((n) => `named:${n}`), ...more, ...this.#o.roles.ids()])].filter((id) => this.accepts(id));
  }

  /** The sign-in as stored, with its refresher. A material that changed here without a version taken (a sign-in on
   *  this computer's own door) makes this computer its refresher. */
  async read(id: string): Promise<SignInValue | undefined> {
    const ref = signInRefOf(id);
    if (!ref) return undefined;
    await this.#o.roles.ready();
    const parts = await readSignInParts(this.#o.stores, ref);
    if (parts === undefined) return undefined;
    const mac = this.#o.roles.mac(parts);
    const role = this.#o.roles.get(id);
    if (role === undefined || role.mac !== mac) {
      if (role !== undefined && role.refresher !== this.#o.self) this.#o.log?.(`[signins] ${id} was signed in on this environment; it renews it from now on`);
      this.#o.roles.set(id, this.#o.self, mac);
      if (role?.refresher !== this.#o.self) this.#o.onRole?.(id);
    }
    return { refresher: this.#o.roles.get(id)!.refresher, ...parts };
  }

  /** A version that won here: the items first, then the refresher with their digest (so a crash between the two reads
   *  as a sign-in here, never as an old token under a refresher it doesn't belong to). */
  async apply(id: string, value: SignInValue | undefined, _from: RecordFrom): Promise<void> {
    const ref = signInRefOf(id);
    if (!ref) throw new ContractError("invalid", "not a sign-in");
    await this.#o.roles.ready();
    if (value === undefined) {
      await writeSignInParts(this.#o.stores, ref, undefined);
      this.#o.roles.delete(id);
    } else {
      const parts = { a: value.a, ...(value.b !== undefined ? { b: value.b } : {}), ...(value.c !== undefined ? { c: value.c } : {}) };
      await writeSignInParts(this.#o.stores, ref, parts);
      const before = this.#o.roles.get(id)?.refresher;
      this.#o.roles.set(id, value.refresher, this.#o.roles.mac(parts));
      if (before !== value.refresher) this.#o.onRole?.(id);
    }
    for (const w of [...this.#waiters]) w();
  }

  encode(v: SignInValue): string {
    return JSON.stringify([v.refresher, v.a, v.b ?? null, v.c ?? null]);
  }

  decode(text: string, id?: string): SignInValue | undefined {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!Array.isArray(raw) || raw.length !== 4) return undefined;
    const [refresher, a, b, c] = raw as unknown[];
    if (typeof refresher !== "string" || !DEVICE_RE.test(refresher) || typeof a !== "string" || a === "") return undefined;
    if ((b !== null && (typeof b !== "string" || b === "")) || (c !== null && (typeof c !== "string" || c === ""))) return undefined;
    const ref = id === undefined ? undefined : signInRefOf(id);
    // Only an MCP sign-in has a third part.
    if (c !== null && ref !== undefined && ref.kind !== "mcp") return undefined;
    if (b !== null && ref?.kind === "named") return undefined;
    return { refresher, a, ...(b !== null ? { b: b as string } : {}), ...(c !== null ? { c: c as string } : {}) };
  }

  accepts(id: string): boolean {
    return signInRefOf(id) !== undefined;
  }

  // ---- for the router: no role changes ----

  /** Removes the sign-in `id` from the stores with everything that renews it, and its role. For a revocation: the
   *  stream is already closed, so the removal makes no version. Throws when an item could not be removed (the role stays). */
  async removeAll(id: string): Promise<void> {
    const ref = signInRefOf(id);
    if (!ref) throw new ContractError("invalid", "not a sign-in");
    await removeAllSignInItems(this.#o.stores, ref);
    this.#o.roles.delete(id);
  }

  /** Who renews `id` here; undefined when this computer holds no such sign-in. */
  refresherOf(id: string): string | undefined {
    return this.#o.roles.get(id)?.refresher;
  }

  /** Every sign-in this computer knows a refresher for. */
  ids(): string[] {
    return this.#o.roles.ids();
  }

  /** The items as stored now, without touching the refresher. */
  async peek(id: string): Promise<Omit<SignInValue, "refresher"> | undefined> {
    const ref = signInRefOf(id);
    return ref ? readSignInParts(this.#o.stores, ref) : undefined;
  }

  /** Names a new refresher for `id`, with the digest of the items as they are now (so it isn't taken for a sign-in
   *  here). False when the sign-in isn't here. */
  async assign(id: string, refresher: string): Promise<boolean> {
    await this.#o.roles.ready();
    const parts = await this.peek(id);
    if (parts === undefined) return false;
    const before = this.#o.roles.get(id)?.refresher;
    this.#o.roles.set(id, refresher, this.#o.roles.mac(parts));
    if (before !== refresher) this.#o.onRole?.(id);
    return true;
  }

  /** Resolves when `cond` holds, checked after every version applied here; false after `ms`. */
  until(cond: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: boolean) => {
        if (done) return;
        done = true;
        this.#waiters.delete(check);
        clearTimeout(timer);
        resolve(v);
      };
      const check = () => {
        void Promise.resolve(cond()).then((ok) => ok && finish(true), () => undefined);
      };
      const timer = setTimeout(() => finish(false), ms);
      (timer as { unref?: () => void }).unref?.();
      this.#waiters.add(check);
      check();
    });
  }
}
