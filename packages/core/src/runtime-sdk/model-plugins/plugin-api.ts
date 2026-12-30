// The plugin API a model plugin's host half calls, as far as an adapter needs it: `net.fetch` (the keyed fetch,
// spec §5.4) and `secrets.get` (only in a process of the plugin's own, §5.2). Owner: lane A. These are HANDLERS in
// lane B's router (`DaemonPluginHost.addApiHandlers`), never a router of their own (#302's review B1): B's gate runs
// first (the call exists in the process it came from, the plugin is on and running, the capability is granted, and a
// fetch's host is among its granted `network:` entries), so `ctx.record` is the calling plugin's own install record.
//
// * The fetch is built per plugin from its install record's manifest, never from anything the call says: its hosts
//   are its `network:` capabilities; its keys are its `auth` entries (top-level and each model's), each placed where
//   the entry says, from the closed list (`keyPlacementsFor`'s rule; a placement off it builds no fetch at all).
// * A key is named by the entry's `secret` (a `custom` entry by its handler); the core reads it from `tokens`, and the
//   plugin never sees it: it exists only in the request the core sends, and every response header echoing it is gone.
// * `secrets.get` answers only a plugin the core put in a process of its own (`hostProcessFor` from the install
//   record), and only for a secret its own manifest names: an `auth` entry's, or a `secret` among its settings, which the person typed.
import type { ApiHandlers } from "../../plugin-host/api/router";
import { pinnedConnect, pinnedFetch, PinnedFetchRefused } from "../../plugin-host/pinned-fetch";
import { bringsModels, socketLimitsFor } from "../../plugin-host/socket-wire";
import { ipAddressClass } from "../../agent/tools/web";
import { usesAccount } from "../account-use";
import { originOf, socketOriginOf } from "./user-endpoint";
import { maskError, maskResponse, maskSocket, noteKeys } from "./key-redaction";
import { publicFetch } from "./public-fetch";
import { mayUseWaifucaveAuth, reachesPublicNetwork, WAIFUCAVE_AUTH, type WaifucaveTarget } from "@waifucave/moss-plugin-sdk";
import { OWN_ADDRESS_DETAIL } from "@waifucave/moss-plugin-sdk/own-address";
import { hostAllowed, hostRules } from "../../plugin-host/net-proxy";

/** Whether a URL's host is on the plugin's declared `network:` list (the keyed fetch's hosts), read as B's gate and the
 *  plugin's proxy read a host (`hostRules`/`hostAllowed`: a trailing dot dropped, no port meaning 443 and 80), so a
 *  spelling the gate counts as a listed host never takes the keyless public path instead. */
function declaredHost(record: Pick<PluginRecord, "capabilities">, raw: string): boolean {
  try {
    const u = new URL(raw);
    const port = u.port !== "" ? Number(u.port) : u.protocol === "https:" ? 443 : u.protocol === "http:" ? 80 : undefined;
    return port !== undefined && hostAllowed(hostRules(record.capabilities), u.hostname, port);
  } catch {
    return false;
  }
}

/** Whether a socket's host is one the plugin's OK granted by name, read as `declaredHost` reads one. */
function socketHostGranted(record: Pick<PluginRecord, "granted">, raw: string): boolean {
  const u = new URL(raw);
  return u.protocol === "wss:" && hostAllowed(hostRules(record.granted), u.hostname, u.port === "" ? 443 : Number(u.port));
}

import { ContractError } from "../../contracts/common";
import type { PluginRecord, PluginRegistry } from "../../contracts/plugin-registry";
import { secretTokenSource, type KeyedTokenSource as AccountTokenSource, type SecretStore } from "../../contracts/secret-store";
import { clampKeyedIdleTimeoutMs, createKeyedFetch, createKeyedSocket, isLoopbackHost, type HostKeyedSocket, type KeyedFetch, type KeyedFetchInit, type KeyedFetchOptions, type KeyedSocketInit, type KeyedSocketOptions, type KeyedTokenSource, type KeyPlacement, type WsConnect } from "@waifucave/clover-provider-runtime";

export interface ModelPluginApiOptions {
  /** With `watch`, a plugin's open sockets close when it is turned off or its OK no longer names their host. */
  registry: Pick<PluginRegistry, "get"> & Partial<Pick<PluginRegistry, "watch">>;
  /** Where one `auth` entry's key or token comes from (the core's credential store and refresher). */
  tokens(pluginId: string, authName: string): KeyedTokenSource;
  /** A plugin's own secret's value, for a process of its own. */
  secret(pluginId: string, name: string): Promise<string | undefined>;
  /** The platform fetch under the keyed fetch: the pinned fetch (`plugin-host/pinned-fetch.ts`), which reaches only
   *  public addresses, unless a test passes its own. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The connection under `net.socket`: by default the pinned one, which reaches only public addresses. A test passes its own. */
  socketConnect?: WsConnect;
  /** The keyed fetch's idle limit (a test seam), held to the keyed fetch's own bounds (`clampKeyedIdleTimeoutMs`). */
  idleTimeoutMs?: number;
  /** A `network:public` fetch's audit line (`<home>/audit.jsonl`) and the user's dangerous-domain additions
   *  (public-fetch.ts). */
  audit?: (line: Record<string, unknown>) => void;
  dangerousAdded?: () => readonly string[];
  /** The daemon's log: a public fetch's refusal detail the plugin doesn't get. */
  log?: (line: string) => void;
  /** The origin the USER set for a plugin's provider (`providers.<id>.baseUrl`, `user-endpoint.ts`), read at each
   *  call: the plugin's fetch reaches that origin with its key (the provider's API calls), and its declared hosts
   *  without it. */
  userEndpoint?: (pluginId: string) => string | undefined;
  /** The gate's (`ApiRouterOptions.settingHosts`): a call's record comes filled from there; a held socket asks again. */
  settingHosts?: (record: PluginRecord) => { record: PluginRecord };
  /** The platform fetch to a host on this computer a plugin declared (`withThisComputer`): by default the pinned fetch
   *  reaching loopback addresses only. A test passes its own. */
  loopbackFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The platform fetch to a user's own endpoint: by default the pinned fetch, reaching that one host even at a
   *  loopback or private address. A test passes its own. */
  userFetch?: (origin: string) => (url: string, init: RequestInit) => Promise<Response>;
  /** This computer's waifucave account tokens, one per audience (`mintedTokenSource` over the account session), read at
   *  each call: absent while no account is set up here. What `auth: "waifucave"` adds (`accountFetch`). */
  accountTokens?: () => AccountTokenSource | undefined;
  /** Whether the person has a plugin whose models are reached with their account on (`runtime-sdk/account-use.ts`): until then it gets no token, as if
   *  nobody were signed in. Asked for such a plugin only. */
  accountUse?: (pluginId: string) => Promise<boolean>;
  /** Where the account token may go: the waifucave.com domain's https hosts unless the core's own development setting
   *  names its emulators (`WaifucaveTarget`); never a plugin's choice. */
  waifucaveTarget?: () => WaifucaveTarget | undefined;
}

/** The error `net.fetch` with `auth: "waifucave"` fails with while no account is signed in here: the keyed fetch's
 *  `no_account`, which the plugin reads as its `code` and waits on, rather than retrying on a timer. */
export function noAccount(): Error & { code: "no_account" } {
  return Object.assign(new Error("no waifucave account is signed in on this environment"), { code: "no_account" as const });
}

/** The pinned fetch to one origin the user set: its host may be at a loopback or private address, and every hop
 *  (the keyed fetch follows redirects by hand, through here) must be that origin. */
function userOriginFetch(origin: string, platform: (url: string, init: RequestInit) => Promise<Response>): (url: string, init: RequestInit) => Promise<Response> {
  return (url, init) => {
    if (originOf(url) !== origin) return Promise.reject(new PinnedFetchRefused(`the user's endpoint for this provider is ${origin}; ${originOf(url) ?? "that URL"} is another`));
    return platform(url, init);
  };
}

/** A `network:` entry naming a host on this computer with its port (`localhost:11434`, `127.0.0.1:1234`, `[::1]:8080`):
 *  the one kind of local host a plugin may declare for its keyed fetch (a model server on this computer). A LAN or other
 *  private address stays refused, and so does a loopback entry without a port. */
const THIS_COMPUTER_ENTRY = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]):(\d{1,5})$/i;

/** The host and port of each of a plugin's declared hosts on this computer. */
function thisComputerHosts(record: Pick<PluginRecord, "capabilities">): { host: string; port: number }[] {
  return networkHostsOf(record).flatMap((e) => {
    const m = THIS_COMPUTER_ENTRY.exec(e.trim());
    return m === null ? [] : [{ host: m[1]!.toLowerCase().replace(/^\[|\]$/g, ""), port: Number(m[2]) }];
  });
}

/** The pinned fetch reaching loopback addresses only (a name that resolves elsewhere is still refused). */
const LOOPBACK_FETCH = pinnedFetch({ reach: (_host, address) => ipAddressClass(address) === "loopback" });

/** A plugin's platform fetch: a request to a host on this computer its OK names (with its port) goes through
 *  `loopback`, which reaches only loopback addresses; every other request through `platform`, which refuses them.
 *  Every hop of a redirect comes through here and is held to the same rule. */
function withThisComputer(record: Pick<PluginRecord, "capabilities">, platform: (url: string, init: RequestInit) => Promise<Response>, loopback: (url: string, init: RequestInit) => Promise<Response>): (url: string, init: RequestInit) => Promise<Response> {
  const local = thisComputerHosts(record);
  if (local.length === 0) return platform;
  return (url, init) => {
    let u: URL;
    try { u = new URL(url); } catch { return platform(url, init); }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const port = u.port !== "" ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return local.some((l) => l.host === host && l.port === port) ? loopback(url, init) : platform(url, init);
  };
}

/** The fetch a plugin's OAuth token requests go through (its sign-in's code exchange and its renewals): the pinned
 *  fetch, which reaches public addresses only, and a host on this computer only when its OK names it with its port
 *  (`withThisComputer`, as its keyed fetch). */
export function pluginTokenFetch(record: Pick<PluginRecord, "capabilities"> | undefined): (url: string, init: RequestInit) => Promise<Response> {
  const platform = pinnedFetch();
  return record === undefined ? platform : withThisComputer(record, platform, LOOPBACK_FETCH);
}

/** The keyed fetch's host entry for an origin: its host, with its port when the URL names one. */
function hostEntryOf(origin: string): string {
  const u = new URL(origin);
  return u.port === "" ? u.hostname : `${u.hostname}:${u.port}`;
}

interface AuthLike {
  method: string;
  secret?: string;
  handler?: string;
  placement?: KeyPlacement;
}

/** Every `auth` entry of a plugin, top-level, each model's and each cloud computer provider's (`computerProviders`,
 *  spec §9.2: the provider's API key or sign-in is its own entry, asked and kept like a model's), by the name a fetch
 *  names it with. */
export function authEntriesOf(record: Pick<PluginRecord, "manifest">): Map<string, AuthLike> {
  const out = new Map<string, AuthLike>();
  const m = record.manifest;
  const add = (list: readonly unknown[] | undefined) => {
    for (const a of (list ?? []) as AuthLike[]) {
      const name = a.secret ?? a.handler;
      if (name !== undefined && !out.has(name)) out.set(name, a);
    }
  };
  add(m?.auth as unknown[] | undefined);
  for (const model of m?.contributes?.models ?? []) add(model.auth as unknown[]);
  for (const provider of m?.contributes?.computerProviders ?? []) add(provider.auth as unknown[]);
  return out;
}

/** A plugin's `network:` hosts. */
export function networkHostsOf(record: Pick<PluginRecord, "capabilities">): string[] {
  // One that takes a label from a setting and wasn't filled (`setting-hosts.ts`) names no host, and the keyed fetch
  // refuses a whole list for it: the plugin's other entries say which hosts it reaches.
  return record.capabilities.filter((c) => c.startsWith("network:") && !c.includes("${")).map((c) => c.slice("network:".length));
}

function keyedInit(init: RequestInit | undefined): KeyedFetchInit {
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, name) => {
    headers[name] = value;
  });
  const body = init?.body;
  const out: KeyedFetchInit = { method: init?.method ?? "GET", headers };
  if (typeof body === "string" || body instanceof Uint8Array || body instanceof ReadableStream) out.body = body as KeyedFetchInit["body"];
  else if (body instanceof ArrayBuffer) out.body = new Uint8Array(body);
  else if (body !== undefined && body !== null) throw new ContractError("refused", "the keyed fetch takes a string, bytes or a stream as a body");
  if (init?.signal) out.signal = init.signal;
  return out;
}

/** The interim router for a model plugin's `net.fetch` and `secrets.get` (see this file's header). */
/**
 * The model plugins' two calls of the plugin API, `net.fetch` (keyed) and `secrets.get`, as handlers in B's router
 * (`DaemonPluginHost.addApiHandlers`, #302's review B1): B's gate runs first (the call exists where it was made, the
 * plugin is on and running, the capability is granted, and `net.fetch`'s host is in its GRANTED `network:` entries).
 * They serve every plugin, a third party's as a bundled one's (spec §5.4; B's fence and network rules, 2f and 2g,
 * hold its processes to its own hosts too): a plugin's fetch reaches only its declared hosts, with only its own keys
 * (a third party's are its own items, which the user stored for it; never a provider slot, `keychain-tokens.ts`), and
 * `secrets.get` reads only the secrets its own `auth` entries and settings name, in a process of its own. The keyless `network:public` path
 * is any plugin's that holds the capability (granted after its OK card's warning line; the owner, 2026-11-15).
 */
export function modelPluginApiHandlers(opts: ModelPluginApiOptions): ApiHandlers {
  const fetches = new Map<string, { key: string; fetch: KeyedFetch }>();
  /** Each plugin's keys and tokens as its sources hand them out (key-redaction.ts): masked in all it gets back. */
  const keySets = new Map<string, Set<string>>();
  const keysOf = (pluginId: string): Set<string> => {
    let s = keySets.get(pluginId);
    if (s === undefined) keySets.set(pluginId, (s = new Set()));
    return s;
  };
  const fetchFor = (record: PluginRecord): KeyedFetch => {
    // Keyed on everything the fetch is built from (the A-M2 review): a changed grant or `auth` entry builds a new
    // fetch even when the tree hash is the same (a capability granted later, an override).
    const key = JSON.stringify([record.treeHash ?? null, networkHostsOf(record), [...authEntriesOf(record)].map(([n, a]) => [n, a.method, a.placement ?? null])]);
    const held = fetches.get(record.id);
    if (held !== undefined && held.key === key) return held.fetch;
    const auth: Record<string, { source: KeyedTokenSource; placement?: KeyPlacement }> = {};
    for (const [name, a] of authEntriesOf(record)) auth[name] = { source: noteKeys(opts.tokens(record.id, name), keysOf(record.id)), ...(a.placement !== undefined ? { placement: a.placement } : {}) };
    const fetch = createKeyedFetch({ hosts: networkHostsOf(record), auth, fetch: withThisComputer(record, opts.fetch ?? pinnedFetch(), opts.loopbackFetch ?? LOOPBACK_FETCH), ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: clampKeyedIdleTimeoutMs(opts.idleTimeoutMs) } : {}) });
    fetches.set(record.id, { key, fetch });
    return fetch;
  };
  const userFetches = new Map<string, { key: string; fetch: KeyedFetch }>();
  /** A plugin's keyed fetch to the user's own endpoint for its provider: that origin alone, its own keys. */
  const userFetchFor = (record: PluginRecord, origin: string): KeyedFetch => {
    const key = JSON.stringify([origin, record.treeHash ?? null, [...authEntriesOf(record)].map(([n, a]) => [n, a.method, a.placement ?? null])]);
    const held = userFetches.get(record.id);
    if (held !== undefined && held.key === key) return held.fetch;
    const auth: Record<string, { source: KeyedTokenSource; placement?: KeyPlacement }> = {};
    for (const [name, a] of authEntriesOf(record)) auth[name] = { source: noteKeys(opts.tokens(record.id, name), keysOf(record.id)), ...(a.placement !== undefined ? { placement: a.placement } : {}) };
    const platform = opts.userFetch?.(origin) ?? pinnedFetch({ reach: (host) => host === new URL(origin).hostname.replace(/^\[|\]$/g, "") });
    const fetch = createKeyedFetch({ hosts: [hostEntryOf(origin)], auth, fetch: userOriginFetch(origin, platform), ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: clampKeyedIdleTimeoutMs(opts.idleTimeoutMs) } : {}) });
    userFetches.set(record.id, { key, fetch });
    return fetch;
  };
  const publicOf = publicFetch({ fetch: opts.fetch ?? pinnedFetch(), ...(opts.log !== undefined ? { log: opts.log } : {}), ...(opts.audit !== undefined ? { audit: opts.audit } : {}), ...(opts.dangerousAdded !== undefined ? { dangerousAdded: opts.dangerousAdded } : {}) });
  return {
    "net.fetch": async (ctx, args) => {
      const [url, init, fetchOpts] = args as [string, RequestInit | undefined, KeyedFetchOptions | undefined];
      const keys = keysOf(ctx.record.id);
      // The waifucave account token (spec §5.4, item 84; the SDK's `WAIFUCAVE_AUTH` rules): only MOSS's own plugins, only
      // from the `moss` process (B's gate refuses it from any other first), only to an https waifucave.com host on the
      // plugin's `network:` list, a token minted for that host alone, which the plugin never sees.
      if ((fetchOpts as { auth?: unknown } | undefined)?.auth === WAIFUCAVE_AUTH) {
        if (!mayUseWaifucaveAuth(ctx.record.id, url, ctx.process, opts.waifucaveTarget?.() ?? undefined)) {
          throw new ContractError("refused", "the waifucave account token goes only with MOSS's own plugins' requests to https waifucave.com hosts");
        }
        // The manifest's own hosts first: nothing is minted for a waifucave host the plugin doesn't list.
        if (!declaredHost(ctx.record, url)) throw Object.assign(new Error("that host isn't on the plugin's network list"), { code: "host_not_declared" });
        const audience = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
        const source = opts.accountTokens?.();
        const on = !usesAccount(ctx.record) || (await opts.accountUse?.(ctx.record.id)) === true;
        const first = source === undefined || !on ? null : await source.current(audience);
        if (source === undefined || first === null) throw noAccount();
        // Masked in what this request hands back: the plugin's own keys and the tokens this request sent, never kept past it
        // (a token lives at most five minutes; holding each one for the plugin's life would grow without end).
        const masked = new Set(keys);
        const tokens = noteKeys({
          current: async () => ({ value: first.value.reveal(), generation: first.generation }),
          newer: async (generation) => {
            const t = await source.newer(generation, audience);
            return t === null ? null : { value: t.value.reveal(), generation: t.generation };
          },
        }, masked);
        const accountFetch = createKeyedFetch({
          hosts: networkHostsOf(ctx.record), auth: { [WAIFUCAVE_AUTH]: { source: tokens } },
          fetch: withThisComputer(ctx.record, opts.fetch ?? pinnedFetch(), opts.loopbackFetch ?? LOOPBACK_FETCH),
          ...(opts.idleTimeoutMs !== undefined ? { idleTimeoutMs: clampKeyedIdleTimeoutMs(opts.idleTimeoutMs) } : {}),
        });
        try {
          return maskResponse(await accountFetch(url, keyedInit(init), { ...fetchOpts, auth: WAIFUCAVE_AUTH }), masked);
        } catch (err) {
          throw maskError(err, masked);
        }
      }
      // The user pointed this plugin's provider at an endpoint of their own: a request to that origin (the provider's API
      // calls, which carry its key) goes there; every other request keeps the plugin's declared hosts (a token
      // exchange, discovery), below, without the key: that one belongs to the user's address.
      const userOrigin = opts.userEndpoint?.(ctx.record.id);
      if (userOrigin !== undefined && originOf(url) === userOrigin) {
        // Plain http reaches only this computer (the keyed fetch's rule); say so in words, not as `insecure_url`.
        if (new URL(userOrigin).protocol === "http:" && !isLoopbackHost(new URL(userOrigin))) {
          throw new ContractError("refused", `your endpoint for this provider (${userOrigin}) is on the local network over plain http: an endpoint on the local network needs https; plain http reaches only this environment (localhost or 127.0.0.1)`);
        }
        try {
          return maskResponse(await userFetchFor(ctx.record, userOrigin)(url, keyedInit(init), fetchOpts), keys);
        } catch (err) {
          throw maskError(err, keys);
        }
      }
      if (userOrigin !== undefined && (fetchOpts as { auth?: unknown } | undefined)?.auth !== false && authEntriesOf(ctx.record).size > 0 && declaredHost(ctx.record, url)) {
        throw new ContractError("refused", `you set this provider to an address of your own (${userOrigin}): its key goes there and nowhere else`, OWN_ADDRESS_DETAIL);
      }
      try {
        // A host on the plugin's declared network: list goes through its keyed fetch; any other only with
        // `network:public` granted (B's gate checked it too), keyless, through MOSS's web safeguards.
        if (!declaredHost(ctx.record, url) && reachesPublicNetwork(ctx.record.granted)) {
          // A download (a larger body, a longer fetch) only from a host half: a component's fetch (`ui`) never gets it.
          const download = ctx.process !== "ui" && (fetchOpts as { download?: unknown } | undefined)?.download === true;
          return maskResponse(await publicOf(ctx.record.id, url, init ?? {}, fetchOpts as Record<string, unknown> | undefined, download), keys);
        }
        return maskResponse(await fetchFor(ctx.record)(url, keyedInit(init), fetchOpts), keys);
      } catch (err) {
        throw maskError(err, keys);
      }
    },
    // The same hosts and keys as `net.fetch`'s, the person's own address for a provider among them, without its other ways:
    // no `network:public`, no account token, no host on this computer. The caller (`socketChannel`) holds it and its
    // messages' limits.
    "net.socket": async (ctx, args): Promise<HostKeyedSocket> => {
      const [url, init, socketOpts] = args as [string, KeyedSocketInit | undefined, KeyedSocketOptions | undefined];
      const record = ctx.record;
      if (new URL(url).protocol !== "wss:") throw Object.assign(new Error("net.socket takes a wss URL"), { code: "insecure_url" });
      // The person's own address for this provider: its key goes there, over TLS as every socket.
      const userOrigin = opts.userEndpoint?.(record.id);
      const own = userOrigin !== undefined && socketOriginOf(url) === userOrigin;
      if (!own && !socketHostGranted(record, url)) throw Object.assign(new Error("that host isn't on the plugin's network list"), { code: "host_not_declared" });
      if (!own && userOrigin !== undefined && socketOpts?.auth !== false && authEntriesOf(record).size > 0) {
        throw new ContractError("refused", `you set this provider to an address of your own (${userOrigin}): its key goes there and nowhere else`, OWN_ADDRESS_DETAIL);
      }
      const keys = keysOf(record.id);
      const auth: Record<string, { source: KeyedTokenSource; placement?: KeyPlacement }> = {};
      for (const [name, a] of authEntriesOf(record)) auth[name] = { source: noteKeys(opts.tokens(record.id, name), keys), ...(a.placement !== undefined ? { placement: a.placement } : {}) };
      const limits = socketLimitsFor(bringsModels(record));
      // As its fetch there (`userFetchFor`): that one host, even at a loopback or private address.
      const ownHost = own ? new URL(userOrigin).hostname.replace(/^\[|\]$/g, "") : undefined;
      const open = createKeyedSocket({
        hosts: own ? [hostEntryOf(userOrigin)] : networkHostsOf(record), auth,
        connect: opts.socketConnect ?? pinnedConnect(ownHost === undefined ? {} : { reach: (host) => host === ownHost }),
        maxMessageBytes: limits.messageBytes, maxLifetimeMs: limits.lifetimeMs, idleTimeoutMs: limits.idleMs,
      });
      let socket: HostKeyedSocket;
      try {
        socket = await open(url, init, socketOpts);
      } catch (err) {
        throw maskError(err, keys);
      }
      // It ends when the plugin is turned off or its OK no longer names the host. (One whose plugin stops goes with its host half.)
      let off: (() => void) | undefined;
      let over = false;
      const held = maskSocket(socket, keys, () => {
        over = true;
        off?.();
      });
      const check = () => {
        const as = opts.registry.get(record.id);
        const now = as === undefined ? undefined : opts.settingHosts?.(as).record ?? as;
        if (now === undefined || !now.enabled || (own ? opts.userEndpoint?.(record.id) !== userOrigin : !socketHostGranted(now, url))) held.refuse("the plugin is off, or its OK no longer names this host");
      };
      // One that has ended already (the server spoke and left) has nothing to watch.
      if (!over) off = opts.registry.watch?.(check);
      check();
      return held;
    },
    "secrets.get": async (ctx, args) => {
      // B's gate already holds it to a process of the plugin's own; said again here, where the secret is read.
      if (ctx.process !== "own") throw new ContractError("refused", "secrets.get exists only in a process of the plugin's own (spec §5.2)");
      const [name] = args as [string];
      const settings = ctx.record.manifest?.settings;
      const typed = typeof name === "string" && settings !== undefined && Object.hasOwn(settings, name) && settings[name]?.type === "secret";
      if (!typed && authEntriesOf(ctx.record).get(name)?.secret !== name) throw new ContractError("refused", `${ctx.record.id} has no secret ${JSON.stringify(name)}`);
      return opts.secret(ctx.record.id, name);
    },
  };
}

/** `tokens` and `secret` over the core's secret store (lane C's `SecretStore`): a plugin's items, by name. */
export function secretStoreCredentials(store: Pick<SecretStore, "get">, refresh?: (pluginId: string, name: string, generation: number) => Promise<void>): Pick<ModelPluginApiOptions, "tokens" | "secret"> {
  return {
    tokens(pluginId, name) {
      const ref = { owner: { kind: "plugin" as const, pluginId }, name };
      const source = secretTokenSource(store, ref, refresh === undefined ? undefined : (g) => refresh(pluginId, name, g));
      return {
        current: async () => {
          const t = await source.current("");
          return t === null ? null : { value: t.value.reveal(), generation: t.generation };
        },
        newer: async (generation) => {
          const t = await source.newer(generation, "");
          return t === null ? null : { value: t.value.reveal(), generation: t.generation };
        },
      };
    },
    async secret(pluginId, name) {
      const v = await store.get({ owner: { kind: "plugin", pluginId }, name });
      return v === null ? undefined : v.value.reveal();
    },
  };
}
